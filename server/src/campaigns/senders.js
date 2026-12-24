// Delivery through an existing ForxFlow connection: AWS (SES v2 API, IAM role preferred), SMTP, or Resend.
// Every message carries List-Unsubscribe + List-Unsubscribe-Post (one-click) headers.
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { getDb } from '../db.js';
import { decryptJson } from '../crypto.js';
import { request, requestOk, assertEgressAllowed } from '../lib/http.js';
import { providerUrl } from '../lib/oauth2.js';
import { signV4, credsOf } from '../connectors/aws.js';

export const SENDER_CONNECTORS = ['aws', 'smtp', 'resend'];

export function loadSender(product, settings) {
  if (!settings.senderConnectionId) throw Object.assign(new Error('Choose a sending connection (Amazon SES via AWS, SMTP or Resend) in the product settings'), { code: 'NO_SENDER' });
  const row = getDb().prepare('SELECT * FROM connections WHERE id = ? AND workspace_id = ?').get(settings.senderConnectionId, product.workspace_id);
  if (!row || !SENDER_CONNECTORS.includes(row.connector)) throw Object.assign(new Error('The sending connection was removed or is not an email connection'), { code: 'NO_SENDER' });
  if (!settings.fromEmail) throw Object.assign(new Error('Set a From email address in the product settings'), { code: 'NO_SENDER' });
  return { row, cred: decryptJson(row.data_enc) };
}

const fromHeader = (s) => (s.fromName ? `"${s.fromName.replace(/["\\\r\n]/g, '')}" <${s.fromEmail}>` : s.fromEmail);

/** mail = { to, subject, html, text, headers, replyTo, messageId (ours) } → { provider, providerId } */
export async function deliver(sender, settings, mail) {
  const { row, cred } = sender;
  const from = fromHeader(settings);
  const replyTo = mail.replyTo || settings.replyTo || undefined;
  const headers = { ...mail.headers, 'X-ForxFlow-Message': mail.messageId };
  if (row.connector === 'smtp') {
    await assertEgressAllowed(cred.host);
    const t = nodemailer.createTransport({ host: cred.host, port: Number(cred.port || 587), secure: cred.security === 'tls', requireTLS: cred.security === 'starttls' || !cred.security, ignoreTLS: cred.security === 'none', auth: cred.user ? { user: cred.user, pass: cred.pass } : undefined,
      connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000, tls: { minVersion: 'TLSv1.2' } });
    const info = await t.sendMail({ from, to: mail.to, replyTo, subject: mail.subject, html: mail.html, text: mail.text, headers });
    return { provider: 'smtp', providerId: String(info.messageId || '').replace(/^<|>$/g, '') };
  }
  if (row.connector === 'resend') {
    const r = await requestOk({ url: providerUrl('https://api.resend.com/emails'), method: 'POST', headers: { authorization: `Bearer ${cred.apiKey}` },
      json: { from, to: [mail.to], subject: mail.subject, html: mail.html, text: mail.text, reply_to: replyTo, headers, tags: [{ name: 'ff_message', value: mail.messageId.replace(/[^A-Za-z0-9_-]/g, '_') }] } }, 'Resend send');
    return { provider: 'resend', providerId: r.id };
  }
  if (row.connector === 'aws') {
    const raw = await new MailComposer({ from, to: mail.to, replyTo, subject: mail.subject, html: mail.html, text: mail.text, headers }).compile().build();
    const region = cred.region || 'us-east-1';
    const url = providerUrl(`https://email.${region}.amazonaws.com/v2/email/outbound-emails`);
    const body = JSON.stringify({
      Destination: { ToAddresses: [mail.to] }, Content: { Raw: { Data: raw.toString('base64') } },
      ...(settings.sesConfigurationSet ? { ConfigurationSetName: settings.sesConfigurationSet } : {}),
      EmailTags: [{ Name: 'ff_message', Value: mail.messageId.replace(/[^A-Za-z0-9_-]/g, '_') }],
    });
    const h = signV4({ method: 'POST', url, headers: { 'content-type': 'application/json' }, body, service: 'ses', region, creds: await credsOf(cred) });
    const r = await request({ url, method: 'POST', headers: h, body });
    if (!r.ok) {
      const msg = typeof r.body === 'string' ? r.body : r.body?.message || r.body?.Message || JSON.stringify(r.body);
      throw Object.assign(new Error(`Amazon SES: HTTP ${r.status} — ${String(msg).slice(0, 300)}`), { status: r.status, permanent: r.status === 400 && /not verified|MessageRejected|Address blacklisted/i.test(String(msg)) });
    }
    return { provider: 'ses', providerId: r.body?.MessageId };
  }
  throw new Error(`Unsupported sender ${row.connector}`);
}
