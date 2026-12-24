// AWS: S3, SNS, SQS, Lambda with SigV4 signing (no SDK). Credentials from access keys OR the instance/task role
// (IMDSv2 on EC2, container credentials on ECS) — the recommended, key-less option on AWS.
import crypto from 'node:crypto';
import { F } from './registry.js';

const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const rfc3986 = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

export function signV4({ method, url, headers = {}, body = '', service, region, creds }) {
  const u = new URL(url);
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const payloadHash = hash(body || '');
  const h = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])), host: u.host, 'x-amz-date': amzDate, 'x-amz-content-sha256': payloadHash };
  if (creds.sessionToken) h['x-amz-security-token'] = creds.sessionToken;
  const signed = Object.keys(h).sort();
  const query = [...u.searchParams.entries()].map(([k, v]) => [rfc3986(k), rfc3986(v)]).sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  const cUri = service === 's3' ? (u.pathname || '/') : (u.pathname || '/').split('/').map((seg) => rfc3986(seg)).join('/');
  const canonical = [method, cUri, query, signed.map((k) => `${k}:${h[k]}\n`).join(''), signed.join(';'), payloadHash].join('\n');
  const scope = `${date}/${region}/${service}/aws4_request`;
  const sts = ['AWS4-HMAC-SHA256', amzDate, scope, hash(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${creds.secretAccessKey}`, date), region), service), 'aws4_request');
  h.authorization = `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${signed.join(';')}, Signature=${crypto.createHmac('sha256', key).update(sts).digest('hex')}`;
  delete h.host;
  return h;
}

let roleCache = null;
async function roleCredentials() {
  if (roleCache && roleCache.exp - 300000 > Date.now()) return roleCache.creds;
  let j;
  if (process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI) {
    j = await (await fetch(`http://169.254.170.2${process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI}`)).json();
  } else {
    const token = await (await fetch('http://169.254.169.254/latest/api/token', { method: 'PUT', headers: { 'x-aws-ec2-metadata-token-ttl-seconds': '21600' }, signal: AbortSignal.timeout(2000) })).text();
    const hdr = { 'x-aws-ec2-metadata-token': token };
    const role = (await (await fetch('http://169.254.169.254/latest/meta-data/iam/security-credentials/', { headers: hdr })).text()).split('\n')[0];
    j = await (await fetch(`http://169.254.169.254/latest/meta-data/iam/security-credentials/${role}`, { headers: hdr })).json();
  }
  const creds = { accessKeyId: j.AccessKeyId, secretAccessKey: j.SecretAccessKey, sessionToken: j.Token };
  roleCache = { creds, exp: new Date(j.Expiration).getTime() };
  return creds;
}
export const credsOf = async (c) => (c.authMethod === 'role' ? roleCredentials() : { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, sessionToken: c.sessionToken || undefined });

async function call(http, c, { service, method = 'POST', url, headers = {}, body = '', responseType }) {
  const region = c.region || 'us-east-1';
  const h = signV4({ method, url, headers, body, service, region, creds: await credsOf(c) });
  const r = await http.request({ url, method, headers: h, body: body || undefined, responseType });
  if (!r.ok) throw Object.assign(new Error(`AWS ${service} error: HTTP ${r.status} ${String(typeof r.body === 'string' ? r.body : JSON.stringify(r.body)).slice(0, 400)}`), { status: r.status });
  return r;
}
const xml = (s, t) => [...String(s).matchAll(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`, 'g'))].map((m) => m[1]);
const s3url = (c, bucket, key = '') => `https://${bucket}.s3.${c.region || 'us-east-1'}.amazonaws.com/${key.split('/').map(rfc3986).join('/')}`;

export const aws = {
  id: 'aws', name: 'AWS', category: 'Cloud', icon: 'cloud', color: '#ff9900',
  description: 'S3, SNS, SQS and Lambda. Prefer the instance/task IAM role over access keys.',
  auth: {
    type: 'custom',
    fields: [F.sel('authMethod', 'Credentials', [{ value: 'role', label: 'IAM role of this server (EC2/ECS) — recommended' }, { value: 'keys', label: 'Access keys' }], { default: 'role' }),
      F.str('region', 'Region', { default: 'us-east-1', required: true }),
      F.str('accessKeyId', 'Access key ID', { showIf: { authMethod: 'keys' } }), F.pw('secretAccessKey', 'Secret access key', { showIf: { authMethod: 'keys' } }), F.pw('sessionToken', 'Session token (optional)', { showIf: { authMethod: 'keys' } })],
    help: 'Grant least privilege: e.g. s3:PutObject on one bucket prefix, sns:Publish on one topic.',
    test: async (c, { http }) => { const r = await call(http, c, { service: 'sts', url: `https://sts.${c.region || 'us-east-1'}.amazonaws.com/`, body: 'Action=GetCallerIdentity&Version=2011-06-15', headers: { 'content-type': 'application/x-www-form-urlencoded' }, responseType: 'text' }); return { account: xml(r.body, 'Arn')[0] }; },
  },
  actions: [
    { id: 's3Put', name: 'S3: put object', mode: 'perItem', fields: [F.str('bucket', 'Bucket', { required: true }), F.str('key', 'Key', { required: true, placeholder: 'reports/{{ $today }}.json' }), F.sel('source', 'Content', [{ value: 'text', label: 'Text' }, { value: 'json', label: 'Item JSON' }, { value: 'binary', label: 'Binary property' }], { default: 'json' }),
      F.text('content', 'Text', { showIf: { source: 'text' } }), F.str('binaryProperty', 'Binary property', { default: 'data', showIf: { source: 'binary' } }), F.str('contentType', 'Content-Type', { default: 'application/json' }), F.str('kmsKeyId', 'SSE-KMS key ID/ARN (optional)')],
      async run({ params: p, credential: c, http, item }) {
        const body = p.source === 'binary' ? Buffer.from(item.binary?.[p.binaryProperty || 'data']?.data || '', 'base64') : Buffer.from(p.source === 'json' ? JSON.stringify(item.json) : String(p.content ?? ''));
        const headers = { 'content-type': p.contentType || 'application/octet-stream', ...(p.kmsKeyId ? { 'x-amz-server-side-encryption': 'aws:kms', 'x-amz-server-side-encryption-aws-kms-key-id': p.kmsKeyId } : {}) };
        const r = await call(http, c, { service: 's3', method: 'PUT', url: s3url(c, p.bucket, p.key), headers, body });
        return { bucket: p.bucket, key: p.key, etag: r.headers.etag, size: body.length };
      } },
    { id: 's3Get', name: 'S3: get object', mode: 'perItem', fields: [F.str('bucket', 'Bucket', { required: true }), F.str('key', 'Key', { required: true }), F.sel('as', 'Output as', ['text', 'json', 'binary'], { default: 'text' })],
      async run({ params: p, credential: c, http }) {
        const r = await call(http, c, { service: 's3', method: 'GET', url: s3url(c, p.bucket, p.key), responseType: p.as === 'binary' ? 'base64' : 'text' });
        if (p.as === 'binary') return { json: { bucket: p.bucket, key: p.key }, binary: { data: { data: r.body, mimeType: r.headers['content-type'], fileName: p.key.split('/').pop() } } };
        return p.as === 'json' ? JSON.parse(r.body) : { bucket: p.bucket, key: p.key, content: r.body };
      } },
    { id: 's3List', name: 'S3: list objects', mode: 'perItem', fields: [F.str('bucket', 'Bucket', { required: true }), F.str('prefix', 'Prefix'), F.num('max', 'Max keys', { default: 100 })],
      async run({ params: p, credential: c, http }) {
        const u = new URL(s3url(c, p.bucket)); u.searchParams.set('list-type', '2'); if (p.prefix) u.searchParams.set('prefix', p.prefix); u.searchParams.set('max-keys', String(Math.min(Number(p.max) || 100, 1000)));
        const r = await call(http, c, { service: 's3', method: 'GET', url: u.toString(), responseType: 'text' });
        return xml(r.body, 'Contents').map((b) => ({ key: xml(b, 'Key')[0], size: Number(xml(b, 'Size')[0]), lastModified: xml(b, 'LastModified')[0] }));
      } },
    { id: 'snsPublish', name: 'SNS: publish', mode: 'perItem', fields: [F.str('topicArn', 'Topic ARN', { required: true }), F.text('message', 'Message', { required: true }), F.str('subject', 'Subject (email subscribers)')],
      async run({ params: p, credential: c, http }) {
        const body = new URLSearchParams({ Action: 'Publish', Version: '2010-03-31', TopicArn: p.topicArn, Message: p.message, ...(p.subject ? { Subject: p.subject } : {}) }).toString();
        const r = await call(http, c, { service: 'sns', url: `https://sns.${c.region || 'us-east-1'}.amazonaws.com/`, body, headers: { 'content-type': 'application/x-www-form-urlencoded' }, responseType: 'text' });
        return { messageId: xml(r.body, 'MessageId')[0] };
      } },
    { id: 'sqsSend', name: 'SQS: send message', mode: 'perItem', fields: [F.str('queueUrl', 'Queue URL', { required: true }), F.text('body', 'Message body', { required: true, default: '{{ $json }}' }), F.str('groupId', 'Message group ID (FIFO)')],
      async run({ params: p, credential: c, http }) {
        const body = JSON.stringify({ QueueUrl: p.queueUrl, MessageBody: typeof p.body === 'string' ? p.body : JSON.stringify(p.body), ...(p.groupId ? { MessageGroupId: p.groupId } : {}) });
        const r = await call(http, c, { service: 'sqs', url: `https://sqs.${c.region || 'us-east-1'}.amazonaws.com/`, body, headers: { 'content-type': 'application/x-amz-json-1.0', 'x-amz-target': 'AmazonSQS.SendMessage' }, responseType: 'json' });
        return { messageId: r.body?.MessageId };
      } },
    { id: 'lambdaInvoke', name: 'Lambda: invoke', mode: 'perItem', fields: [F.str('functionName', 'Function name or ARN', { required: true }), F.json('payload', 'Payload', { default: '{{ $json }}' }), F.sel('invocationType', 'Type', ['RequestResponse', 'Event'], { default: 'RequestResponse' })],
      async run({ params: p, credential: c, http }) {
        const r = await call(http, c, { service: 'lambda', url: `https://lambda.${c.region || 'us-east-1'}.amazonaws.com/2015-03-31/functions/${encodeURIComponent(p.functionName)}/invocations`, body: JSON.stringify(p.payload ?? {}), headers: { 'content-type': 'application/json', 'x-amz-invocation-type': p.invocationType || 'RequestResponse' }, responseType: 'json' });
        if (r.headers['x-amz-function-error']) throw new Error(`Lambda function error: ${JSON.stringify(r.body).slice(0, 400)}`);
        return r.body && typeof r.body === 'object' ? r.body : { result: r.body, status: r.status };
      } },
  ],
};
