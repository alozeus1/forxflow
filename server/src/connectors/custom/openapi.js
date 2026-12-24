// OpenAPI 3.x / Swagger 2.0 → ForxFlow connector.
// analyze(spec) produces a plain-JSON definition (stored in custom_connectors.definition);
// buildConnector(row) turns a stored definition into a registry connector with runnable actions.
import YAML from 'yaml';
import { F, kvToObject } from '../registry.js';

export const LIMITS = { specBytes: 5 * 1024 * 1024, operations: 500, bodyFields: 40, refDepth: 12 };
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
const safe = (s) => String(s || '').replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'x';

export function parseSpec(input) {
  let doc = input;
  if (typeof input === 'string' || Buffer.isBuffer(input)) {
    const t = String(input).trim();
    if (!t) throw httpErr(400, 'The OpenAPI document is empty');
    if (Buffer.byteLength(t) > LIMITS.specBytes) throw httpErr(413, `OpenAPI document is larger than ${LIMITS.specBytes / 1024 / 1024} MB`);
    try { doc = t.startsWith('{') ? JSON.parse(t) : YAML.parse(t, { maxAliasCount: 100, uniqueKeys: false }); }
    catch (e) { throw httpErr(400, `Could not parse the document as JSON or YAML: ${e.message.split('\n')[0]}`); }
  }
  if (!doc || typeof doc !== 'object') throw httpErr(400, 'Not an OpenAPI document');
  const v = String(doc.openapi || doc.swagger || '');
  if (!/^3\./.test(v) && v !== '2.0') throw httpErr(400, 'Only OpenAPI 3.x and Swagger 2.0 documents are supported (missing "openapi" or "swagger" field)');
  if (!doc.paths || typeof doc.paths !== 'object') throw httpErr(400, 'The document has no "paths"');
  return doc;
}

function httpErr(status, message) { return Object.assign(new Error(message), { status }); }

function makeResolver(root, warnings) {
  const ptr = (ref) => ref.slice(2).split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~')).reduce((o, k) => (o == null ? undefined : o[k]), root);
  const deref = (node, depth = 0, seen = []) => {
    if (!node || typeof node !== 'object') return node;
    if (depth > LIMITS.refDepth) return { description: '(nested too deeply)' };
    if (typeof node.$ref === 'string') {
      const ref = node.$ref;
      if (!ref.startsWith('#/')) { warnings.add(`External reference ${ref} is not followed; affected fields are free-form JSON`); return { description: `external ${ref}` }; }
      if (seen.includes(ref)) return { type: 'object', description: '(recursive)' };
      const target = ptr(ref);
      if (target === undefined) { warnings.add(`Broken reference ${ref}`); return {}; }
      return deref(target, depth + 1, [...seen, ref]);
    }
    return node;
  };
  // Shallow schema flatten: merge allOf, deref properties one level.
  const schema = (s, depth = 0, seen = []) => {
    s = deref(s, depth, seen);
    if (!s || typeof s !== 'object') return {};
    if (Array.isArray(s.allOf)) {
      const merged = { type: 'object', properties: {}, required: [] };
      for (const part of s.allOf) { const p = schema(part, depth + 1, seen); Object.assign(merged.properties, p.properties || {}); merged.required.push(...(p.required || [])); if (p.description && !merged.description) merged.description = p.description; }
      return merged;
    }
    return s;
  };
  return { deref, schema };
}

const fieldTypeOf = (sch) => {
  const t = Array.isArray(sch?.type) ? sch.type.find((x) => x !== 'null') : sch?.type;
  if (sch?.enum && sch.enum.length && sch.enum.length <= 60 && sch.enum.every((x) => ['string', 'number', 'boolean'].includes(typeof x))) return 'enum';
  if (t === 'integer' || t === 'number') return 'number';
  if (t === 'boolean') return 'boolean';
  if (t === 'array') return 'array';
  if (t === 'object' || sch?.properties || sch?.oneOf || sch?.anyOf) return 'json';
  return 'string';
};

function detectAuth(doc, R) {
  const schemes = doc.components?.securitySchemes || doc.securityDefinitions || {};
  const map = (name, raw) => {
    const s = R.deref(raw) || {};
    if (s.type === 'apiKey') return { type: 'apiKey', in: s.in || 'header', name: s.name || 'X-API-Key', scheme: name };
    if (s.type === 'http' && /^bearer$/i.test(s.scheme)) return { type: 'bearer', scheme: name };
    if ((s.type === 'http' && /^basic$/i.test(s.scheme)) || s.type === 'basic') return { type: 'basic', scheme: name };
    if (s.type === 'oauth2') {
      const f = s.flows || {};
      const code = f.authorizationCode || (s.flow === 'accessCode' ? { authorizationUrl: s.authorizationUrl, tokenUrl: s.tokenUrl, scopes: s.scopes } : null);
      if (code?.authorizationUrl && code?.tokenUrl) return { type: 'oauth2', authUrl: code.authorizationUrl, tokenUrl: code.tokenUrl, scopes: Object.keys(code.scopes || {}), scheme: name };
      const cc = f.clientCredentials || (s.flow === 'application' ? { tokenUrl: s.tokenUrl, scopes: s.scopes } : null);
      if (cc?.tokenUrl) return { type: 'clientCredentials', tokenUrl: cc.tokenUrl, scopes: Object.keys(cc.scopes || {}), scheme: name };
      return { type: 'bearer', scheme: name, note: 'OAuth flow not supported for automatic sign-in; paste an access token' };
    }
    if (s.type === 'openIdConnect' || s.type === 'http') return { type: 'bearer', scheme: name };
    return null;
  };
  const options = Object.entries(schemes).map(([n, s]) => map(n, s)).filter(Boolean);
  const preferredName = (doc.security || []).flatMap((req) => Object.keys(req || {}))[0];
  const primary = options.find((o) => o.scheme === preferredName) || options[0] || { type: 'none' };
  return { primary, options };
}

function serversOf(doc) {
  if (doc.swagger === '2.0') {
    if (!doc.host) return [];
    const schemes = doc.schemes?.length ? doc.schemes : ['https'];
    return schemes.map((sc) => `${sc}://${doc.host}${doc.basePath && doc.basePath !== '/' ? doc.basePath : ''}`);
  }
  return (doc.servers || []).map((s) => String(s.url || '').replace(/\{(\w+)\}/g, (_, k) => s.variables?.[k]?.default ?? `{${k}}`)).filter(Boolean);
}

export function analyze(doc, { sourceUrl } = {}) {
  const warnings = new Set();
  const R = makeResolver(doc, warnings);
  const servers = serversOf(doc).map((u) => {
    if (/^https?:\/\//i.test(u)) return u.replace(/\/+$/, '');
    if (sourceUrl) { try { return new URL(u || '/', sourceUrl).toString().replace(/\/+$/, ''); } catch { /* fall through */ } }
    return u.replace(/\/+$/, '');
  });
  const auth = detectAuth(doc, R);
  const ops = []; const usedIds = new Set();
  for (const [path, rawItem] of Object.entries(doc.paths || {})) {
    const item = R.deref(rawItem) || {};
    for (const method of METHODS) {
      const op = item[method];
      if (!op || typeof op !== 'object') continue;
      if (ops.length >= LIMITS.operations) { warnings.add(`Only the first ${LIMITS.operations} operations were imported`); break; }
      let id = safe(op.operationId || `${method}_${path}`);
      for (let i = 2; usedIds.has(id); i++) id = `${safe(op.operationId || `${method}_${path}`)}_${i}`;
      usedIds.add(id);
      const keys = new Set(); const uniqueKey = (k) => { let x = k; for (let i = 2; keys.has(x); i++) x = `${k}_${i}`; keys.add(x); return x; };
      // Parameters (path-level then operation-level; operation overrides by in+name).
      const byKey = new Map();
      for (const p of [...(item.parameters || []), ...(op.parameters || [])]) { const d = R.deref(p); if (d?.name && d.in) byKey.set(`${d.in}:${d.name}`, d); }
      const params = []; let body = null;
      for (const p of byKey.values()) {
        if (p.in === 'cookie') { warnings.add(`Cookie parameters are not supported (${p.name} on ${method.toUpperCase()} ${path})`); continue; }
        if (p.in === 'body') { body = { contentType: 'application/json', schema: p.schema, required: !!p.required, description: p.description }; continue; }
        if (p.in === 'formData') { (body ||= { contentType: (op.consumes || doc.consumes || []).includes('multipart/form-data') ? 'multipart/form-data' : 'application/x-www-form-urlencoded', formParams: [] }).formParams?.push(p); continue; }
        const sch = R.schema(p.schema || p);
        params.push({ key: uniqueKey(`${p.in}_${safe(p.name)}`), name: p.name, in: p.in, required: p.in === 'path' || !!p.required, type: fieldTypeOf(sch), enum: sch.enum, default: sch.default, description: String(p.description || '').slice(0, 300) });
      }
      if (op.requestBody) {
        const rb = R.deref(op.requestBody) || {};
        const content = rb.content || {};
        const ct = ['application/json', 'application/x-www-form-urlencoded', 'multipart/form-data'].find((c) => content[c]) || Object.keys(content).find((c) => /json/.test(c)) || Object.keys(content)[0];
        if (ct) body = { contentType: ct, schema: content[ct]?.schema, required: !!rb.required, description: rb.description };
      }
      let bodySpec = null;
      if (body) {
        if (body.contentType === 'multipart/form-data') warnings.add(`File uploads are not supported; ${method.toUpperCase()} ${path} sends form fields only`);
        const sch = body.formParams ? { type: 'object', properties: Object.fromEntries(body.formParams.map((p) => [p.name, p])), required: body.formParams.filter((p) => p.required).map((p) => p.name) } : R.schema(body.schema);
        const props = sch.properties ? Object.entries(sch.properties) : [];
        const isForm = /form/.test(body.contentType);
        if (props.length && props.length <= LIMITS.bodyFields && (fieldTypeOf(sch) === 'json' || isForm)) {
          bodySpec = { contentType: body.contentType, mode: 'fields', required: body.required, fields: props.map(([name, raw]) => { const s = R.schema(raw, 1); return { key: uniqueKey(`body_${safe(name)}`), name, type: fieldTypeOf(s), enum: s.enum, default: s.default, required: (sch.required || []).includes(name), description: String(s.description || '').slice(0, 300) }; }) };
          if (!isForm) bodySpec.extraKey = uniqueKey('body_extra');
        } else bodySpec = { contentType: body.contentType, mode: 'raw', required: body.required, key: uniqueKey('body'), description: String(body.description || sch.description || '').slice(0, 300) };
      }
      const okResp = Object.keys(op.responses || {}).find((c) => /^2/.test(c));
      ops.push({ id, method, path, summary: String(op.summary || '').slice(0, 120), description: String(op.description || '').slice(0, 500), tag: (op.tags || [])[0] || 'General', deprecated: !!op.deprecated,
        params, body: bodySpec, returns: okResp ? String(R.deref(op.responses[okResp])?.description || '').slice(0, 200) : '' });
    }
  }
  if (!ops.length) throw httpErr(400, 'No operations found under "paths"');
  // A connection test: a GET with no required inputs, preferring identity/health endpoints.
  const candidates = ops.filter((o) => o.method === 'get' && !o.params.some((p) => p.required));
  const testOp = candidates.find((o) => /(\/me|\/user|\/account|whoami|health|status|ping)\b/i.test(o.path)) || candidates[0];
  return {
    title: String(doc.info?.title || 'Custom API').slice(0, 80), apiVersion: String(doc.info?.version || ''), description: String(doc.info?.description || '').slice(0, 600),
    specVersion: doc.openapi || doc.swagger, servers, baseUrl: servers.find((s) => /^https?:\/\//.test(s) && !s.includes('{')) || servers[0] || '',
    auth: auth.primary, authOptions: auth.options, operations: ops, testOperation: testOp?.id || null, warnings: [...warnings],
  };
}

/** Narrow a full analysis to the chosen operations + overrides before saving. */
export function finalizeDefinition(analysis, { include, baseUrl, auth, name } = {}) {
  const keep = Array.isArray(include) && include.length ? new Set(include) : null;
  const operations = analysis.operations.filter((o) => !keep || keep.has(o.id));
  if (!operations.length) throw httpErr(400, 'Select at least one operation to import');
  const a = auth && typeof auth === 'object' && auth.type ? sanitizeAuth(auth) : analysis.auth;
  return { ...analysis, title: name ? String(name).slice(0, 80) : analysis.title, baseUrl: baseUrl !== undefined ? String(baseUrl).trim().replace(/\/+$/, '') : analysis.baseUrl, auth: a, operations,
    testOperation: operations.some((o) => o.id === analysis.testOperation) ? analysis.testOperation : null };
}

function sanitizeAuth(a) {
  const type = ['none', 'apiKey', 'bearer', 'basic', 'oauth2', 'clientCredentials'].includes(a.type) ? a.type : 'none';
  const out = { type };
  if (type === 'apiKey') { out.in = ['header', 'query'].includes(a.in) ? a.in : 'header'; out.name = String(a.name || 'X-API-Key').slice(0, 100); }
  if (type === 'oauth2') { out.authUrl = String(a.authUrl || ''); out.tokenUrl = String(a.tokenUrl || ''); out.scopes = (a.scopes || []).map(String).slice(0, 50); if (!/^https:\/\//.test(out.authUrl) || !/^https:\/\//.test(out.tokenUrl)) throw httpErr(400, 'OAuth2 needs https authorization and token URLs'); }
  if (type === 'clientCredentials') { out.tokenUrl = String(a.tokenUrl || ''); out.scopes = (a.scopes || []).map(String).slice(0, 50); if (!/^https?:\/\//.test(out.tokenUrl)) throw httpErr(400, 'Client credentials needs a token URL'); }
  return out;
}

// ---------------- runtime ----------------

const toField = (p, keyPrefix = '') => {
  const help = [p.description, p.in && p.in !== 'body' ? `${p.in} parameter "${p.name}"` : null].filter(Boolean).join(' · ').slice(0, 300) || undefined;
  const label = p.name + (p.type === 'array' ? ' (comma-separated or JSON array)' : '');
  const o = { required: !!p.required, help, default: p.default !== undefined && typeof p.default !== 'object' ? p.default : undefined };
  if (p.type === 'enum') return F.sel(keyPrefix + p.key, label, [...(p.required ? [] : [{ value: '', label: '—' }]), ...p.enum.map((v) => ({ value: String(v), label: String(v) }))], o);
  if (p.type === 'number') return F.num(keyPrefix + p.key, label, o);
  if (p.type === 'boolean') return F.sel(keyPrefix + p.key, label, [{ value: '', label: '—' }, { value: 'true', label: 'true' }, { value: 'false', label: 'false' }], { ...o, default: p.default === undefined ? '' : String(p.default) });
  if (p.type === 'json') return F.json(keyPrefix + p.key, label, o);
  return F.str(keyPrefix + p.key, label, o);
};

const coerce = (v, type) => {
  if (v === undefined || v === null || v === '') return undefined;
  if (type === 'number') { const n = Number(v); return Number.isFinite(n) ? n : v; }
  if (type === 'boolean') return v === true || v === 'true' ? true : v === false || v === 'false' ? false : v;
  if (type === 'json') { if (typeof v === 'string') { try { return JSON.parse(v); } catch { return v; } } return v; }
  if (type === 'array') { if (Array.isArray(v)) return v; const s = String(v).trim(); if (s.startsWith('[')) { try { return JSON.parse(s); } catch { /* comma list */ } } return s.split(',').map((x) => x.trim()).filter(Boolean); }
  return v;
};

const tokenCache = new Map(); // client-credentials tokens: key → { token, exp }

async function clientCredentialsToken(c, auth, http) {
  const tokenUrl = c.tokenUrl || auth.tokenUrl;
  const key = `${tokenUrl}|${c.clientId}|${c.scopes || ''}`;
  const hit = tokenCache.get(key);
  if (hit && hit.exp > Date.now() + 30000) return hit.token;
  const form = { grant_type: 'client_credentials' };
  const scope = c.scopes || (auth.scopes || []).join(' ');
  if (scope) form.scope = scope;
  const r = await http.requestOk({ url: tokenUrl, method: 'POST', form, headers: { authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`, accept: 'application/json' } }, 'Token request');
  if (!r?.access_token) throw new Error('Token endpoint did not return an access_token');
  tokenCache.set(key, { token: r.access_token, exp: Date.now() + (Number(r.expires_in) || 3600) * 1000 });
  if (tokenCache.size > 500) tokenCache.delete(tokenCache.keys().next().value);
  return r.access_token;
}

async function applyAuth(def, c, req, http) {
  const a = def.auth || { type: 'none' };
  for (const [k, v] of Object.entries(kvToObject(c.headers))) if (k) req.headers[k] = String(v);
  if (a.type === 'apiKey' && c.apiKey) { if (a.in === 'query') req.url.searchParams.set(a.name, c.apiKey); else req.headers[a.name] = c.apiKey; }
  if (a.type === 'bearer' && c.token) req.headers.authorization = `Bearer ${c.token}`;
  if (a.type === 'basic' && c.username) req.headers.authorization = `Basic ${Buffer.from(`${c.username}:${c.password || ''}`).toString('base64')}`;
  if (a.type === 'oauth2' && c.accessToken) req.headers.authorization = `Bearer ${c.accessToken}`;
  if (a.type === 'clientCredentials' && c.clientId) req.headers.authorization = `Bearer ${await clientCredentialsToken(c, a, http)}`;
}

async function callOperation(def, op, params, c, http) {
  const base = String(c?.baseUrl || def.baseUrl || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw Object.assign(new Error(`No base URL for ${def.title} — set "Base URL" on the connection`), { noRetry: true });
  if (base.includes('{')) throw Object.assign(new Error(`Base URL still has a placeholder (${base}) — set the real URL on the connection`), { noRetry: true });
  const path = op.path.replace(/\{([^}]+)\}/g, (_, n) => {
    const p = op.params.find((x) => x.in === 'path' && x.name === n);
    const v = p ? params[p.key] : undefined;
    if (v === undefined || v === null || v === '') throw Object.assign(new Error(`Missing path parameter "${n}"`), { noRetry: true });
    return encodeURIComponent(String(v));
  });
  const url = new URL(base + (path.startsWith('/') ? path : `/${path}`));
  const req = { url, headers: { accept: 'application/json' } };
  for (const p of op.params) {
    const v = coerce(params[p.key], p.type);
    if (v === undefined) { if (p.required) throw Object.assign(new Error(`Missing required ${p.in} parameter "${p.name}"`), { noRetry: true }); continue; }
    if (p.in === 'query') { if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(p.name, String(x))); else url.searchParams.append(p.name, typeof v === 'object' ? JSON.stringify(v) : String(v)); }
    if (p.in === 'header') req.headers[p.name] = String(v);
  }
  let payload;
  if (op.body?.mode === 'fields') {
    const obj = {};
    for (const f of op.body.fields) { const v = coerce(params[f.key], f.type); if (v !== undefined) obj[f.name] = v; else if (f.required && op.body.required) throw Object.assign(new Error(`Missing required body field "${f.name}"`), { noRetry: true }); }
    if (op.body.extraKey) { const extra = coerce(params[op.body.extraKey], 'json'); if (extra && typeof extra === 'object') Object.assign(obj, extra); }
    payload = Object.keys(obj).length || op.body.required ? obj : undefined;
  } else if (op.body?.mode === 'raw') {
    payload = coerce(params[op.body.key], 'json');
    if (payload === undefined && op.body.required) throw Object.assign(new Error('Request body is required'), { noRetry: true });
  }
  await applyAuth(def, c || {}, req, http);
  const opts = { url: url.toString(), method: op.method.toUpperCase(), headers: req.headers };
  if (payload !== undefined) {
    if (/form/.test(op.body.contentType)) opts.form = Object.fromEntries(Object.entries(payload).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)]));
    else if (/json/.test(op.body.contentType) || typeof payload === 'object') { opts.json = payload; if (op.body.contentType !== 'application/json') opts.headers['content-type'] = op.body.contentType; }
    else { opts.body = String(payload); opts.headers['content-type'] = op.body.contentType; }
  }
  return http.request(opts);
}

export function buildConnector(row) {
  const def = JSON.parse(row.definition);
  const a = def.auth || { type: 'none' };
  const common = [
    F.str('baseUrl', 'Base URL', { default: def.baseUrl || undefined, required: !def.baseUrl, placeholder: 'https://api.example.com/v1', help: 'Use a different URL per environment (dev, staging, prod) by creating one connection each.' }),
    F.kv('headers', 'Extra headers (optional)', { help: 'Sent with every request, e.g. a tenant or API-version header.' }),
  ];
  const byType = {
    none: [],
    apiKey: [F.pw('apiKey', `API key (${a.in === 'query' ? 'query' : 'header'} "${a.name}")`, { required: true })],
    bearer: [F.pw('token', 'Bearer token', { required: true, help: a.note })],
    basic: [F.str('username', 'Username', { required: true }), F.pw('password', 'Password')],
    oauth2: [F.str('clientId', 'OAuth client ID', { required: true }), F.pw('clientSecret', 'Client secret'), F.str('scopes', 'Scopes (space-separated)', { default: (a.scopes || []).join(' ') || undefined })],
    clientCredentials: [F.str('clientId', 'Client ID', { required: true }), F.pw('clientSecret', 'Client secret', { required: true }), F.str('tokenUrl', 'Token URL', { default: a.tokenUrl }), F.str('scopes', 'Scopes (space-separated)', { default: (a.scopes || []).join(' ') || undefined })],
  };
  const testOp = def.operations.find((o) => o.id === def.testOperation);
  const auth = {
    type: a.type === 'oauth2' ? 'oauth2' : 'custom',
    optional: a.type === 'none',
    fields: [...(byType[a.type] || []), ...common],
    ...(a.type === 'oauth2' ? { oauth2: { authUrl: a.authUrl, tokenUrl: a.tokenUrl, scopes: a.scopes || [], pkce: true, note: `Register an OAuth app with ${def.title} and set its redirect URL to <PUBLIC_URL>/oauth/callback.` } } : {}),
    help: a.type === 'none' ? 'This API declares no authentication. A connection is optional — use one to set the base URL or extra headers.' : undefined,
    test: testOp ? async (c, { http }) => {
      const r = await callOperation(def, testOp, {}, c, http);
      if (!r.ok) throw new Error(`${testOp.method.toUpperCase()} ${testOp.path} returned HTTP ${r.status}`);
      return { account: `${def.title} · ${testOp.method.toUpperCase()} ${testOp.path} OK` };
    } : undefined,
  };
  const actions = def.operations.map((op) => ({
    id: op.id,
    name: (op.summary || `${op.method.toUpperCase()} ${op.path}`).slice(0, 80),
    description: [op.description || op.summary, `${op.method.toUpperCase()} ${op.path}`, op.deprecated ? 'Deprecated by the API provider.' : ''].filter(Boolean).join('\n'),
    group: op.tag,
    mode: 'perItem',
    requiresAuth: a.type !== 'none',
    fields: [
      ...op.params.map((p) => toField(p)),
      ...(op.body?.mode === 'fields' ? [...op.body.fields.map((f) => toField(f)), ...(op.body.extraKey ? [F.json(op.body.extraKey, 'Additional body fields (JSON, optional)', { help: 'Merged into the request body.' })] : [])] : []),
      ...(op.body?.mode === 'raw' ? [F.json(op.body.key, `Request body (${op.body.contentType})`, { required: !!op.body.required, help: op.body.description || undefined })] : []),
      F.bool('_fullResponse', 'Return status and headers too', { default: false }),
      F.bool('_ignoreErrors', 'Do not fail on HTTP errors (4xx/5xx)', { default: false }),
    ],
    async run({ params, credential, http }) {
      const r = await callOperation(def, op, params, credential, http);
      if (!r.ok && !params._ignoreErrors) {
        const detail = typeof r.body === 'string' ? r.body.slice(0, 400) : JSON.stringify(r.body)?.slice(0, 400);
        throw Object.assign(new Error(`${op.method.toUpperCase()} ${op.path} failed: HTTP ${r.status} — ${detail}`), { status: r.status, noRetry: r.status >= 400 && r.status < 500 && r.status !== 429 });
      }
      if (params._fullResponse) return { status: r.status, headers: r.headers, body: r.body };
      if (Array.isArray(r.body)) return r.body.map((x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : { value: x }));
      if (r.body && typeof r.body === 'object') return r.body;
      return { status: r.status, body: r.body ?? null };
    },
  }));
  return {
    id: row.id, name: def.title, category: 'Custom API', icon: 'braces', color: '#475569',
    description: (def.description || `Imported from OpenAPI ${def.specVersion}`).slice(0, 300),
    status: 'custom', setupNotes: def.warnings?.length ? def.warnings.slice(0, 5).join(' · ') : undefined,
    custom: { kind: 'openapi', source: row.source || 'pasted document' }, scope: { workspaceId: row.workspace_id || null }, enabled: !!row.enabled,
    auth, actions,
  };
}
