// Email (SMTP, Resend) and Microsoft 365 (Outlook mail, Excel tables).
import nodemailer from 'nodemailer';
import { F } from './registry.js';
import { assertEgressAllowed } from '../lib/http.js';
import { providerUrl } from '../lib/oauth2.js';

export const smtp = {
  id: 'smtp', name: 'Email (SMTP)', category: 'Email', icon: 'mail', color: '#64748b', description: 'Send email through any SMTP server (SES, Postmark, Microsoft 365, your mail relay).',
  auth: {
    type: 'custom',
    fields: [F.str('host', 'SMTP host', { required: true, placeholder: 'email-smtp.us-east-1.amazonaws.com' }), F.num('port', 'Port', { default: 587 }),
      F.sel('security', 'Security', [{ value: 'starttls', label: 'STARTTLS (587)' }, { value: 'tls', label: 'TLS (465)' }, { value: 'none', label: 'None — local test servers only (e.g. Mailpit)' }], { default: 'starttls', help: 'Never use "None" for a real mail server: passwords and email would travel unencrypted.' }),
      F.str('user', 'Username'), F.pw('pass', 'Password'), F.str('from', 'Default From', { required: true, placeholder: 'ForxFlow <automation@webforxtech.com>' })],
    test: async (c) => { await assertEgressAllowed(c.host); await transport(c).verify(); return { account: c.from }; },
  },
  actions: [{ id: 'send', name: 'Send email', mode: 'perItem', fields: [F.str('to', 'To', { required: true }), F.str('cc', 'Cc'), F.str('bcc', 'Bcc'), F.str('from', 'From (override)'), F.str('replyTo', 'Reply-To'), F.str('subject', 'Subject', { required: true }), F.text('text', 'Text body'), F.text('html', 'HTML body'), F.str('attachBinary', 'Attach binary property (optional)')],
    async run({ params: p, credential: c, item }) {
      await assertEgressAllowed(c.host);
      const attachments = [];
      if (p.attachBinary && item.binary?.[p.attachBinary]) { const b = item.binary[p.attachBinary]; attachments.push({ filename: b.fileName || 'attachment', content: Buffer.from(b.data, 'base64'), contentType: b.mimeType }); }
      const info = await transport(c).sendMail({ from: p.from || c.from, to: p.to, cc: p.cc || undefined, bcc: p.bcc || undefined, replyTo: p.replyTo || undefined, subject: p.subject, text: p.text || undefined, html: p.html || undefined, attachments });
      return { messageId: info.messageId, accepted: info.accepted, rejected: info.rejected };
    } }],
};
function transport(c) {
  return nodemailer.createTransport({ host: c.host, port: Number(c.port || 587), secure: c.security === 'tls', requireTLS: c.security === 'starttls' || !c.security, ignoreTLS: c.security === 'none', auth: c.user ? { user: c.user, pass: c.pass } : undefined,
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000, tls: { minVersion: 'TLSv1.2' } });
}

export const resend = {
  id: 'resend', name: 'Resend', category: 'Email', icon: 'mail-check', color: '#000000', description: 'Transactional email via the Resend API.',
  auth: { type: 'custom', fields: [F.pw('apiKey', 'API key', { required: true }), F.str('from', 'Default From', { placeholder: 'Web Forx <hello@webforxtech.com>' })],
    test: async (c, { http }) => { await http.requestOk({ url: providerUrl('https://api.resend.com/domains'), headers: { authorization: `Bearer ${c.apiKey}` } }, 'Resend'); return { account: c.from || 'Resend' }; } },
  actions: [{ id: 'send', name: 'Send email', mode: 'perItem', fields: [F.str('to', 'To (comma-separated)', { required: true }), F.str('from', 'From (override)'), F.str('subject', 'Subject', { required: true }), F.text('html', 'HTML'), F.text('text', 'Text'), F.str('replyTo', 'Reply-To')],
    run: async ({ params: p, credential: c, http }) => http.requestOk({ url: providerUrl('https://api.resend.com/emails'), method: 'POST', headers: { authorization: `Bearer ${c.apiKey}` },
      json: { from: p.from || c.from, to: String(p.to).split(',').map((s) => s.trim()), subject: p.subject, html: p.html || undefined, text: p.text || undefined, reply_to: p.replyTo || undefined } }, 'Resend send') }],
};

const GRAPH = () => providerUrl('https://graph.microsoft.com/v1.0');
export const microsoft = {
  id: 'microsoft', name: 'Microsoft 365', category: 'Productivity', icon: 'grid-2x2', color: '#0078d4', status: 'verify-on-setup',
  description: 'Outlook mail and Excel (OneDrive/SharePoint) tables via Microsoft Graph.', docsUrl: 'https://learn.microsoft.com/en-us/graph/api/table-post-rows',
  auth: {
    type: 'oauth2',
    fields: [F.str('tenant', 'Tenant ID or domain', { default: 'common' }), F.str('clientId', 'Application (client) ID', { required: true }), F.pw('clientSecret', 'Client secret', { required: true })],
    oauth2: { authUrl: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize', tokenUrl: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token', scopes: ['offline_access', 'User.Read', 'Mail.Send', 'Files.ReadWrite'],
      note: 'Entra ID → App registrations → New → Web redirect URI <PUBLIC_URL>/oauth/callback → API permissions: Mail.Send, Files.ReadWrite, offline_access.' },
    test: async (c, { http }) => { const r = await http.requestOk({ url: `${GRAPH()}/me`, headers: { authorization: `Bearer ${c.accessToken}` } }, 'Microsoft Graph'); return { account: r.userPrincipalName }; },
  },
  actions: [
    { id: 'sendMail', name: 'Send Outlook email', mode: 'perItem', fields: [F.str('to', 'To (comma-separated)', { required: true }), F.str('subject', 'Subject', { required: true }), F.text('body', 'Body', { required: true }), F.sel('contentType', 'Format', ['Text', 'HTML'], { default: 'Text' })],
      run: async ({ params: p, credential: c, http }) => { await http.requestOk({ url: `${GRAPH()}/me/sendMail`, method: 'POST', headers: { authorization: `Bearer ${c.accessToken}` }, json: { message: { subject: p.subject, body: { contentType: p.contentType || 'Text', content: p.body }, toRecipients: String(p.to).split(',').map((e) => ({ emailAddress: { address: e.trim() } })) } } }, 'Outlook send'); return { sent: true }; } },
    { id: 'excelAddRow', name: 'Add row to Excel table', mode: 'perItem', fields: [F.str('itemId', 'Workbook drive item ID', { required: true, help: 'OneDrive file ID of the .xlsx' }), F.str('table', 'Table name', { required: true, default: 'Table1' }), F.json('values', 'Row values (JSON array)', { required: true, default: '["{{ $json.name }}", "{{ $json.email }}"]' })],
      run: async ({ params: p, credential: c, http }) => http.requestOk({ url: `${GRAPH()}/me/drive/items/${encodeURIComponent(p.itemId)}/workbook/tables/${encodeURIComponent(p.table)}/rows`, method: 'POST', headers: { authorization: `Bearer ${c.accessToken}` }, json: { values: [Array.isArray(p.values) ? p.values : JSON.parse(p.values)] } }, 'Excel add row') },
  ],
};
