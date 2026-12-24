// Google Workspace: Sheets, Drive, Gmail, Calendar — one "Google account" connection shared by all four.
// Auth options: OAuth 2.0 (your own Google Cloud OAuth client) or a service account (share the sheet/folder with it).
import { F, requireParams } from './registry.js';
import { googleToken, gurl } from '../lib/google.js';

const SCOPES = {
  sheets: ['https://www.googleapis.com/auth/spreadsheets'],
  drive: ['https://www.googleapis.com/auth/drive'],
  gmail: ['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.readonly'],
  calendar: ['https://www.googleapis.com/auth/calendar.events'],
};
const auth = async (c, which) => ({ authorization: `Bearer ${await googleToken(c, SCOPES[which])}` });
const SHEETS = () => gurl('https://sheets.googleapis.com/v4/spreadsheets');
const DRIVE = () => gurl('https://www.googleapis.com/drive/v3');
const UPLOAD = () => gurl('https://www.googleapis.com/upload/drive/v3');
const GMAIL = () => gurl('https://gmail.googleapis.com/gmail/v1/users/me');
const CAL = () => gurl('https://www.googleapis.com/calendar/v3');

export const google = {
  id: 'google', name: 'Google account', category: 'Productivity', icon: 'chrome', color: '#4285f4',
  description: 'One connection for Google Sheets, Drive, Gmail and Calendar.',
  auth: {
    type: 'oauth2',
    fields: [
      F.sel('authMethod', 'Method', [{ value: 'oauth', label: 'OAuth (sign in with Google)' }, { value: 'serviceAccount', label: 'Service account JSON' }], { default: 'oauth' }),
      F.str('clientId', 'OAuth client ID', { showIf: { authMethod: 'oauth' } }), F.pw('clientSecret', 'OAuth client secret', { showIf: { authMethod: 'oauth' } }),
      F.str('scopes', 'Scopes (optional override, space-separated)', { showIf: { authMethod: 'oauth' } }),
      F.pw('serviceAccountJson', 'Service account key JSON', { type: 'password', multiline: true, showIf: { authMethod: 'serviceAccount' } }),
      F.str('impersonate', 'Impersonate user (domain-wide delegation, optional)', { showIf: { authMethod: 'serviceAccount' } }),
    ],
    oauth2: {
      authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token',
      scopes: [...SCOPES.sheets, ...SCOPES.drive, ...SCOPES.gmail, ...SCOPES.calendar, 'openid', 'email'],
      extraAuthParams: { access_type: 'offline', prompt: 'consent' },
      note: 'Google Cloud Console → APIs & Services → Credentials → OAuth client (Web). Authorized redirect URI: <PUBLIC_URL>/oauth/callback. Enable Sheets, Drive, Gmail and Calendar APIs.',
    },
    test: async (c, { http }) => {
      if (c.authMethod === 'serviceAccount') { const sa = JSON.parse(c.serviceAccountJson); await googleToken(c, SCOPES.drive); return { account: sa.client_email }; }
      const r = await http.requestOk({ url: gurl('https://www.googleapis.com/oauth2/v3/userinfo'), headers: { authorization: `Bearer ${c.accessToken}` } }, 'Google');
      return { account: r.email };
    },
  },
  actions: [],
};

const sheetRange = (p) => encodeURIComponent(p.range || p.sheet || 'Sheet1');
async function headerRow(p, c, http) {
  const sheet = (p.sheet || 'Sheet1');
  const r = await http.requestOk({ url: `${SHEETS()}/${p.spreadsheetId}/values/${encodeURIComponent(`${sheet}!1:1`)}`, headers: await auth(c, 'sheets') }, 'Sheets header');
  return (r.values?.[0] || []).map(String);
}
const rowsToObjects = (values, headerRowIndex = 0, startRow = 1) => {
  const hdr = (values[headerRowIndex] || []).map(String);
  return values.slice(headerRowIndex + 1).map((row, i) => ({ _row: startRow + headerRowIndex + 1 + i, ...Object.fromEntries(hdr.map((h, k) => [h || `col${k + 1}`, row[k] ?? ''])) }));
};

export const googleSheets = {
  id: 'googleSheets', name: 'Google Sheets', category: 'Spreadsheets', icon: 'sheet', color: '#0f9d58', authConnector: 'google',
  description: 'Append, read, look up and update rows. Trigger on new rows.',
  triggers: [{ id: 'newRow', name: 'New row', triggerKind: 'poll', fields: [F.str('spreadsheetId', 'Spreadsheet ID', { required: true, help: 'The long ID in the sheet URL: /d/<ID>/edit' }), F.str('sheet', 'Sheet (tab) name', { default: 'Sheet1' }), F.num('intervalMinutes', 'Check every (minutes)', { default: 5 })],
    async poll({ params: p, credential: c, http, state }) {
      const r = await http.requestOk({ url: `${SHEETS()}/${p.spreadsheetId}/values/${encodeURIComponent(p.sheet || 'Sheet1')}`, headers: await auth(c, 'sheets') }, 'Sheets read');
      const rows = rowsToObjects(r.values || []);
      const last = state?.lastRow ?? null;
      const fresh = last === null ? [] : rows.filter((x) => x._row > last);
      return { items: fresh, state: { lastRow: rows.length ? rows[rows.length - 1]._row : (last ?? 1) } };
    } }],
  actions: [
    { id: 'appendRow', name: 'Append row', mode: 'perItem', fields: [
      F.str('spreadsheetId', 'Spreadsheet ID', { required: true }), F.str('sheet', 'Sheet (tab) name', { default: 'Sheet1' }),
      F.sel('mapping', 'Map values', [{ value: 'columns', label: 'By column header (recommended)' }, { value: 'list', label: 'As an ordered list' }], { default: 'columns' }),
      F.list('columns', 'Columns', [F.str('header', 'Column header', { required: true }), F.str('value', 'Value')], { showIf: { mapping: 'columns' }, default: [{ header: 'Name', value: '{{ $json.name }}' }] }),
      F.json('values', 'Values (JSON array)', { showIf: { mapping: 'list' }, default: '["{{ $json.name }}", "{{ $json.email }}"]' }),
      F.sel('valueInputOption', 'Interpret values', ['USER_ENTERED', 'RAW'], { default: 'USER_ENTERED' })],
      async run({ params: p, credential: c, http }) {
        requireParams(p, ['spreadsheetId']);
        let row;
        if (p.mapping === 'list') row = Array.isArray(p.values) ? p.values : JSON.parse(p.values || '[]');
        else {
          const hdr = await headerRow(p, c, http);
          const map = Object.fromEntries((p.columns || []).map((x) => [String(x.header), x.value]));
          const missing = Object.keys(map).filter((h) => !hdr.includes(h));
          if (missing.length) throw Object.assign(new Error(`Columns not found in header row: ${missing.join(', ')} (have: ${hdr.join(', ')})`), { noRetry: true });
          row = hdr.map((h) => (h in map ? map[h] ?? '' : ''));
        }
        const r = await http.requestOk({ url: `${SHEETS()}/${p.spreadsheetId}/values/${encodeURIComponent(p.sheet || 'Sheet1')}:append`, method: 'POST',
          query: { valueInputOption: p.valueInputOption || 'USER_ENTERED', insertDataOption: 'INSERT_ROWS' }, headers: await auth(c, 'sheets'), json: { values: [row] } }, 'Sheets append');
        return { updatedRange: r.updates?.updatedRange, updatedRows: r.updates?.updatedRows, values: row };
      } },
    { id: 'readRows', name: 'Read rows', mode: 'perItem', fields: [F.str('spreadsheetId', 'Spreadsheet ID', { required: true }), F.str('range', 'Range', { default: 'Sheet1', placeholder: 'Sheet1!A1:F' }), F.bool('headers', 'First row is headers', { default: true }), F.num('limit', 'Max rows', { default: 1000 })],
      async run({ params: p, credential: c, http }) {
        const r = await http.requestOk({ url: `${SHEETS()}/${p.spreadsheetId}/values/${sheetRange(p)}`, headers: await auth(c, 'sheets') }, 'Sheets read');
        const vals = r.values || [];
        const rows = p.headers === false ? vals.map((row, i) => ({ _row: i + 1, values: row })) : rowsToObjects(vals);
        return rows.slice(0, Number(p.limit) || 1000);
      } },
    { id: 'lookupRows', name: 'Find rows by column value', mode: 'perItem', fields: [F.str('spreadsheetId', 'Spreadsheet ID', { required: true }), F.str('sheet', 'Sheet', { default: 'Sheet1' }), F.str('column', 'Column header', { required: true }), F.str('value', 'Equals', { required: true }), F.bool('caseInsensitive', 'Case-insensitive', { default: true })],
      async run({ params: p, credential: c, http }) {
        const r = await http.requestOk({ url: `${SHEETS()}/${p.spreadsheetId}/values/${encodeURIComponent(p.sheet || 'Sheet1')}`, headers: await auth(c, 'sheets') }, 'Sheets read');
        const norm = (v) => (p.caseInsensitive === false ? String(v) : String(v).toLowerCase().trim());
        const hits = rowsToObjects(r.values || []).filter((x) => norm(x[p.column]) === norm(p.value));
        return hits.length ? hits : [{ _found: false, column: p.column, value: p.value }];
      } },
    { id: 'updateRow', name: 'Update row', mode: 'perItem', fields: [F.str('spreadsheetId', 'Spreadsheet ID', { required: true }), F.str('sheet', 'Sheet', { default: 'Sheet1' }), F.num('row', 'Row number', { required: true, placeholder: '{{ $json._row }}' }),
      F.list('columns', 'Columns to set', [F.str('header', 'Column header', { required: true }), F.str('value', 'Value')])],
      async run({ params: p, credential: c, http }) {
        const hdr = await headerRow(p, c, http);
        const sheet = p.sheet || 'Sheet1';
        const cur = await http.requestOk({ url: `${SHEETS()}/${p.spreadsheetId}/values/${encodeURIComponent(`${sheet}!${p.row}:${p.row}`)}`, headers: await auth(c, 'sheets') }, 'Sheets read row');
        const row = [...(cur.values?.[0] || [])]; while (row.length < hdr.length) row.push('');
        for (const col of p.columns || []) { const i = hdr.indexOf(String(col.header)); if (i < 0) throw Object.assign(new Error(`Column "${col.header}" not found`), { noRetry: true }); row[i] = col.value ?? ''; }
        const r = await http.requestOk({ url: `${SHEETS()}/${p.spreadsheetId}/values/${encodeURIComponent(`${sheet}!A${p.row}`)}`, method: 'PUT', query: { valueInputOption: 'USER_ENTERED' }, headers: await auth(c, 'sheets'), json: { values: [row] } }, 'Sheets update');
        return { updatedRange: r.updatedRange, row: Number(p.row) };
      } },
    { id: 'clear', name: 'Clear range', mode: 'perItem', fields: [F.str('spreadsheetId', 'Spreadsheet ID', { required: true }), F.str('range', 'Range', { required: true, placeholder: 'Sheet1!A2:Z' })],
      run: async ({ params: p, credential: c, http }) => http.requestOk({ url: `${SHEETS()}/${p.spreadsheetId}/values/${sheetRange(p)}:clear`, method: 'POST', headers: await auth(c, 'sheets'), json: {} }, 'Sheets clear') },
    { id: 'createSpreadsheet', name: 'Create spreadsheet', mode: 'perItem', fields: [F.str('title', 'Title', { required: true }), F.str('headers', 'Header row (comma-separated, optional)')],
      async run({ params: p, credential: c, http }) {
        const r = await http.requestOk({ url: SHEETS(), method: 'POST', headers: await auth(c, 'sheets'), json: { properties: { title: p.title } } }, 'Sheets create');
        if (p.headers) await http.requestOk({ url: `${SHEETS()}/${r.spreadsheetId}/values/${encodeURIComponent('A1')}`, method: 'PUT', query: { valueInputOption: 'RAW' }, headers: await auth(c, 'sheets'), json: { values: [String(p.headers).split(',').map((s) => s.trim())] } }, 'Sheets header');
        return { spreadsheetId: r.spreadsheetId, url: r.spreadsheetUrl };
      } },
  ],
};

const multipart = (meta, content, mimeType) => {
  const boundary = 'forxflow' + Math.random().toString(16).slice(2);
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`),
    content, Buffer.from(`\r\n--${boundary}--`),
  ]);
  return { body, contentType: `multipart/related; boundary=${boundary}` };
};

export const googleDrive = {
  id: 'googleDrive', name: 'Google Drive', category: 'Files', icon: 'hard-drive', color: '#1a73e8', authConnector: 'google',
  description: 'Upload, list, download, share files and folders. Trigger on new files in a folder.',
  triggers: [{ id: 'newFile', name: 'New file in folder', triggerKind: 'poll', fields: [F.str('folderId', 'Folder ID', { required: true }), F.num('intervalMinutes', 'Check every (minutes)', { default: 5 })],
    async poll({ params: p, credential: c, http, state }) {
      const r = await http.requestOk({ url: `${DRIVE()}/files`, query: { q: `'${String(p.folderId).replace(/'/g, "\\'")}' in parents and trashed = false`, orderBy: 'createdTime desc', pageSize: 50, fields: 'files(id,name,mimeType,createdTime,webViewLink,size)', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' }, headers: await auth(c, 'drive') }, 'Drive list');
      const seen = new Set(state?.seen || []);
      const fresh = state ? r.files.filter((f) => !seen.has(f.id)).reverse() : [];
      return { items: fresh, state: { seen: [...new Set([...r.files.map((f) => f.id), ...(state?.seen || [])])].slice(0, 1000) } };
    } }],
  actions: [
    { id: 'listFiles', name: 'Search / list files', mode: 'perItem', fields: [F.str('folderId', 'In folder ID (optional)'), F.str('query', 'Name contains (optional)'), F.num('limit', 'Max', { default: 50 })],
      async run({ params: p, credential: c, http }) {
        const q = ['trashed = false']; if (p.folderId) q.push(`'${String(p.folderId).replace(/'/g, "\\'")}' in parents`); if (p.query) q.push(`name contains '${String(p.query).replace(/'/g, "\\'")}'`);
        const r = await http.requestOk({ url: `${DRIVE()}/files`, query: { q: q.join(' and '), pageSize: Math.min(Number(p.limit) || 50, 1000), fields: 'files(id,name,mimeType,createdTime,modifiedTime,webViewLink,size)', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' }, headers: await auth(c, 'drive') }, 'Drive list');
        return r.files;
      } },
    { id: 'uploadFile', name: 'Upload file', mode: 'perItem', fields: [F.str('name', 'File name', { required: true }), F.str('folderId', 'Folder ID (optional)'), F.sel('source', 'Content from', [{ value: 'text', label: 'Text' }, { value: 'base64', label: 'Base64 string' }, { value: 'binary', label: 'Binary property of the item' }], { default: 'text' }),
      F.text('content', 'Content', { showIf: { source: ['text', 'base64'] } }), F.str('binaryProperty', 'Binary property', { default: 'data', showIf: { source: 'binary' } }), F.str('mimeType', 'MIME type', { default: 'text/plain' }), F.str('convertTo', 'Convert to Google format (optional)', { placeholder: 'application/vnd.google-apps.document' })],
      async run({ params: p, credential: c, http, item }) {
        let buf;
        if (p.source === 'binary') { const b = item.binary?.[p.binaryProperty || 'data']; if (!b) throw new Error(`Item has no binary property "${p.binaryProperty}"`); buf = Buffer.from(b.data, 'base64'); }
        else buf = p.source === 'base64' ? Buffer.from(String(p.content || ''), 'base64') : Buffer.from(String(p.content ?? ''), 'utf8');
        const meta = { name: p.name, ...(p.folderId ? { parents: [p.folderId] } : {}), ...(p.convertTo ? { mimeType: p.convertTo } : {}) };
        const mp = multipart(meta, buf, p.mimeType || 'application/octet-stream');
        const r = await http.requestOk({ url: `${UPLOAD()}/files`, method: 'POST', query: { uploadType: 'multipart', fields: 'id,name,mimeType,webViewLink', supportsAllDrives: 'true' }, headers: { ...(await auth(c, 'drive')), 'content-type': mp.contentType }, body: mp.body }, 'Drive upload');
        return r;
      } },
    { id: 'createFolder', name: 'Create folder', mode: 'perItem', fields: [F.str('name', 'Folder name', { required: true }), F.str('parentId', 'Parent folder ID (optional)')],
      run: async ({ params: p, credential: c, http }) => http.requestOk({ url: `${DRIVE()}/files`, method: 'POST', query: { fields: 'id,name,webViewLink', supportsAllDrives: 'true' }, headers: await auth(c, 'drive'), json: { name: p.name, mimeType: 'application/vnd.google-apps.folder', ...(p.parentId ? { parents: [p.parentId] } : {}) } }, 'Drive create folder') },
    { id: 'downloadFile', name: 'Download / export file', mode: 'perItem', fields: [F.str('fileId', 'File ID', { required: true }), F.str('exportMimeType', 'Export Google Doc/Sheet as (optional)', { placeholder: 'text/plain, text/csv, application/pdf' }), F.sel('as', 'Output as', ['text', 'binary'], { default: 'text' })],
      async run({ params: p, credential: c, http }) {
        const url = p.exportMimeType ? `${DRIVE()}/files/${p.fileId}/export` : `${DRIVE()}/files/${p.fileId}`;
        const r = await http.request({ url, query: p.exportMimeType ? { mimeType: p.exportMimeType } : { alt: 'media', supportsAllDrives: 'true' }, headers: await auth(c, 'drive'), responseType: p.as === 'binary' ? 'base64' : 'text' });
        if (!r.ok) throw Object.assign(new Error(`Drive download failed: HTTP ${r.status}`), { status: r.status });
        if (p.as === 'binary') return { json: { fileId: p.fileId }, binary: { data: { data: r.body, mimeType: r.headers['content-type'] || 'application/octet-stream', fileName: p.fileId } } };
        return { fileId: p.fileId, content: r.body };
      } },
    { id: 'share', name: 'Share file', mode: 'perItem', fields: [F.str('fileId', 'File ID', { required: true }), F.str('email', 'Email', { required: true }), F.sel('role', 'Role', ['reader', 'commenter', 'writer'], { default: 'reader' }), F.bool('notify', 'Send notification email', { default: false })],
      run: async ({ params: p, credential: c, http }) => http.requestOk({ url: `${DRIVE()}/files/${p.fileId}/permissions`, method: 'POST', query: { sendNotificationEmail: String(!!p.notify), supportsAllDrives: 'true' }, headers: await auth(c, 'drive'), json: { type: 'user', role: p.role, emailAddress: p.email } }, 'Drive share') },
  ],
};

const b64url = (s) => Buffer.from(s).toString('base64url');
const encHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`);
export function buildMime({ to, cc, bcc, subject, text, html, from, replyTo }) {
  const lines = [];
  if (from) lines.push(`From: ${from}`);
  lines.push(`To: ${to}`); if (cc) lines.push(`Cc: ${cc}`); if (bcc) lines.push(`Bcc: ${bcc}`); if (replyTo) lines.push(`Reply-To: ${replyTo}`);
  lines.push(`Subject: ${encHeader(subject || '')}`, 'MIME-Version: 1.0');
  if (html) {
    const b = 'ff' + Math.random().toString(16).slice(2);
    lines.push(`Content-Type: multipart/alternative; boundary="${b}"`, '', `--${b}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(text || html.replace(/<[^>]+>/g, '')).toString('base64'),
      `--${b}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(html).toString('base64'), `--${b}--`);
  } else lines.push('Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(text || '').toString('base64'));
  return lines.join('\r\n');
}

export const gmail = {
  id: 'gmail', name: 'Gmail', category: 'Email', icon: 'mail', color: '#ea4335', authConnector: 'google',
  description: 'Send email and trigger on new messages matching a search.',
  triggers: [{ id: 'newEmail', name: 'New email matching search', triggerKind: 'poll', fields: [F.str('query', 'Gmail search', { default: 'is:unread', placeholder: 'from:alerts@aws.amazon.com is:unread' }), F.num('intervalMinutes', 'Check every (minutes)', { default: 5 })],
    async poll({ params: p, credential: c, http, state }) {
      const h = await auth(c, 'gmail');
      const list = await http.requestOk({ url: `${GMAIL()}/messages`, query: { q: p.query || '', maxResults: 25 }, headers: h }, 'Gmail list');
      const ids = (list.messages || []).map((m) => m.id);
      const seen = new Set(state?.seen || []);
      const freshIds = state ? ids.filter((id) => !seen.has(id)) : [];
      const items = [];
      for (const id of freshIds.reverse()) {
        const m = await http.requestOk({ url: `${GMAIL()}/messages/${id}`, query: { format: 'metadata', metadataHeaders: 'From' }, headers: h }, 'Gmail get');
        const hdr = Object.fromEntries((m.payload?.headers || []).map((x) => [x.name.toLowerCase(), x.value]));
        items.push({ id: m.id, threadId: m.threadId, snippet: m.snippet, from: hdr.from, subject: hdr.subject, date: hdr.date, labelIds: m.labelIds });
      }
      return { items, state: { seen: [...new Set([...ids, ...(state?.seen || [])])].slice(0, 1000) } };
    } }],
  actions: [{ id: 'send', name: 'Send email', mode: 'perItem', fields: [F.str('to', 'To', { required: true }), F.str('cc', 'Cc'), F.str('bcc', 'Bcc'), F.str('subject', 'Subject', { required: true }), F.text('text', 'Plain text body'), F.text('html', 'HTML body (optional)'), F.str('replyTo', 'Reply-To')],
    async run({ params: p, credential: c, http }) {
      const raw = b64url(buildMime(p));
      const r = await http.requestOk({ url: `${GMAIL()}/messages/send`, method: 'POST', headers: await auth(c, 'gmail'), json: { raw } }, 'Gmail send');
      return { id: r.id, threadId: r.threadId };
    } }],
};

export const googleCalendar = {
  id: 'googleCalendar', name: 'Google Calendar', category: 'Productivity', icon: 'calendar', color: '#4285f4', authConnector: 'google',
  description: 'Create events and list upcoming events.',
  actions: [
    { id: 'createEvent', name: 'Create event', mode: 'perItem', fields: [F.str('calendarId', 'Calendar ID', { default: 'primary' }), F.str('summary', 'Title', { required: true }), F.str('start', 'Start (ISO 8601)', { required: true, placeholder: '2026-12-01T15:00:00-06:00' }), F.str('end', 'End (ISO 8601)', { required: true }), F.text('description', 'Description'), F.str('attendees', 'Attendee emails (comma-separated)')],
      run: async ({ params: p, credential: c, http }) => {
        const r = await http.requestOk({ url: `${CAL()}/calendars/${encodeURIComponent(p.calendarId || 'primary')}/events`, method: 'POST', headers: await auth(c, 'calendar'), json: { summary: p.summary, description: p.description || undefined, start: { dateTime: p.start }, end: { dateTime: p.end }, attendees: p.attendees ? String(p.attendees).split(',').map((e) => ({ email: e.trim() })) : undefined } }, 'Calendar create');
        return { id: r.id, htmlLink: r.htmlLink };
      } },
    { id: 'listEvents', name: 'List upcoming events', mode: 'perItem', fields: [F.str('calendarId', 'Calendar ID', { default: 'primary' }), F.num('days', 'Next N days', { default: 7 })],
      run: async ({ params: p, credential: c, http }) => {
        const r = await http.requestOk({ url: `${CAL()}/calendars/${encodeURIComponent(p.calendarId || 'primary')}/events`, query: { timeMin: new Date().toISOString(), timeMax: new Date(Date.now() + (Number(p.days) || 7) * 86400000).toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: 100 }, headers: await auth(c, 'calendar') }, 'Calendar list');
        return (r.items || []).map((e) => ({ id: e.id, summary: e.summary, start: e.start?.dateTime || e.start?.date, end: e.end?.dateTime || e.end?.date, htmlLink: e.htmlLink }));
      } },
  ],
};
