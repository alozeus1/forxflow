// HTTP Request, Data store, RSS, and simple chat apps (Slack, Discord, Telegram, Mastodon).
import { F, kvToObject, requireParams } from './registry.js';

const bodyOf = (p) => {
  if (p.bodyType === 'json') return { json: typeof p.body === 'string' ? (p.body.trim() ? JSON.parse(p.body) : {}) : p.body };
  if (p.bodyType === 'form') return { form: kvToObject(p.formBody) };
  if (p.bodyType === 'raw') return { body: String(p.body ?? ''), headers: { 'content-type': p.contentType || 'text/plain' } };
  return {};
};

export const http = {
  id: 'http', name: 'HTTP Request', category: 'Developer', icon: 'globe', color: '#0ea5e9',
  description: 'Call any REST API. Optional saved auth (bearer, basic, header, query).',
  auth: {
    type: 'custom', optional: true,
    fields: [
      F.sel('authType', 'Auth type', ['bearer', 'basic', 'header', 'query'], { default: 'bearer' }),
      F.str('baseUrl', 'Base URL (optional)', { placeholder: 'https://api.example.com' }),
      F.pw('token', 'Bearer token', { showIf: { authType: 'bearer' } }),
      F.str('username', 'Username', { showIf: { authType: 'basic' } }), F.pw('password', 'Password', { showIf: { authType: 'basic' } }),
      F.str('headerName', 'Header name', { showIf: { authType: 'header' }, placeholder: 'X-API-Key' }), F.pw('headerValue', 'Header value', { showIf: { authType: 'header' } }),
      F.str('queryName', 'Query param', { showIf: { authType: 'query' }, placeholder: 'api_key' }), F.pw('queryValue', 'Query value', { showIf: { authType: 'query' } }),
    ],
  },
  actions: [{
    id: 'request', name: 'HTTP request', mode: 'perItem', requiresAuth: false,
    fields: [
      F.sel('method', 'Method', ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'], { default: 'GET' }),
      F.str('url', 'URL', { required: true, placeholder: 'https://api.example.com/v1/items or /path when a base URL is saved' }),
      F.kv('query', 'Query parameters'), F.kv('headers', 'Headers'),
      F.sel('bodyType', 'Body', ['none', 'json', 'form', 'raw'], { default: 'none' }),
      F.json('body', 'JSON / raw body', { showIf: { bodyType: ['json', 'raw'] } }),
      F.kv('formBody', 'Form fields', { showIf: { bodyType: 'form' } }),
      F.str('contentType', 'Content-Type', { showIf: { bodyType: 'raw' }, default: 'text/plain' }),
      F.sel('responseType', 'Response', ['auto', 'json', 'text', 'base64'], { default: 'auto' }),
      F.bool('fullResponse', 'Include status & headers', { default: false }),
      F.bool('failOnError', 'Fail on non-2xx status', { default: true }),
      F.num('timeoutMs', 'Timeout (ms)', { default: 30000 }),
      F.str('splitField', 'Split array in response into items (path, optional)', { placeholder: 'data' }),
    ],
    async run({ params: p, credential: c, http }) {
      requireParams(p, ['url']);
      let url = p.url;
      if (c?.baseUrl && url.startsWith('/')) url = c.baseUrl.replace(/\/$/, '') + url;
      const headers = kvToObject(p.headers); const query = kvToObject(p.query);
      if (c) {
        if (c.authType === 'bearer' && c.token) headers.authorization = `Bearer ${c.token}`;
        if (c.authType === 'basic') headers.authorization = 'Basic ' + Buffer.from(`${c.username}:${c.password}`).toString('base64');
        if (c.authType === 'header' && c.headerName) headers[c.headerName] = c.headerValue;
        if (c.authType === 'query' && c.queryName) query[c.queryName] = c.queryValue;
      }
      const b = bodyOf(p);
      const r = await http.request({ url, method: p.method, query, headers: { ...headers, ...(b.headers || {}) }, json: b.json, form: b.form, body: b.body, responseType: p.responseType, timeoutMs: Number(p.timeoutMs) || undefined });
      if (!r.ok && p.failOnError !== false) {
        const e = new Error(`HTTP ${r.status} from ${new URL(url).host}: ${(typeof r.body === 'string' ? r.body : JSON.stringify(r.body) || '').slice(0, 400)}`);
        e.status = r.status; throw e;
      }
      if (p.fullResponse) return { status: r.status, headers: r.headers, body: r.body };
      if (p.splitField) {
        const arr = String(p.splitField).split('.').reduce((a, k) => a?.[k], r.body);
        if (Array.isArray(arr)) return arr;
      }
      if (Array.isArray(r.body)) return r.body;
      return r.body && typeof r.body === 'object' ? r.body : { body: r.body, status: r.status };
    },
  }],
};

export const datastore = {
  id: 'datastore', name: 'Data store', category: 'Core', icon: 'database', color: '#14b8a6',
  description: 'Built-in key/value tables per workspace — remember state between runs (dedupe, counters, lookups).',
  actions: [
    { id: 'set', name: 'Save row', mode: 'perItem', fields: [F.str('table', 'Table', { required: true, default: 'default' }), F.str('key', 'Key', { required: true }), F.json('data', 'Data', { default: '{{ $json }}' }), F.bool('merge', 'Merge with existing', { default: true })],
      run: ({ params: p, store }) => store.set(p.table, p.key, typeof p.data === 'object' && p.data ? p.data : { value: p.data }, p.merge !== false) },
    { id: 'get', name: 'Get row', mode: 'perItem', fields: [F.str('table', 'Table', { required: true, default: 'default' }), F.str('key', 'Key', { required: true }), F.bool('passThroughIfMissing', 'Output input item if not found', { default: false })],
      run: ({ params: p, store, item }) => store.get(p.table, p.key) || (p.passThroughIfMissing ? { ...item.json, _found: false } : { key: p.key, _found: false }) },
    { id: 'delete', name: 'Delete row', mode: 'perItem', fields: [F.str('table', 'Table', { required: true, default: 'default' }), F.str('key', 'Key', { required: true })],
      run: ({ params: p, store }) => ({ key: p.key, deleted: store.delete(p.table, p.key) }) },
    { id: 'list', name: 'List rows', mode: 'all', fields: [F.str('table', 'Table', { required: true, default: 'default' }), F.num('limit', 'Limit', { default: 100 })],
      run: ({ params: p, store }) => store.list(p.table, Math.min(Number(p.limit) || 100, 5000)) },
    { id: 'increment', name: 'Increment counter', mode: 'perItem', fields: [F.str('table', 'Table', { required: true, default: 'counters' }), F.str('key', 'Key', { required: true }), F.str('field', 'Field', { default: 'count' }), F.num('by', 'By', { default: 1 })],
      run: ({ params: p, store }) => store.increment(p.table, p.key, p.field || 'count', Number(p.by ?? 1)) },
    { id: 'seen', name: 'Only new (dedupe across runs)', mode: 'perItem', description: 'Passes the item through only the first time its key is seen.',
      fields: [F.str('table', 'Table', { default: 'seen' }), F.str('key', 'Unique key', { required: true, placeholder: '{{ $json.id }}' })],
      run: ({ params: p, store, item }) => { if (store.get(p.table || 'seen', p.key)) return []; store.set(p.table || 'seen', p.key, { at: new Date().toISOString() }); return item; } },
  ],
};

// Minimal RSS/Atom parsing (no external deps).
const tag = (xml, t) => { const m = new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, 'i').exec(xml); return m ? m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '').trim() : ''; };
const attr = (xml, t, a) => { const m = new RegExp(`<${t}[^>]*\\s${a}="([^"]*)"`, 'i').exec(xml); return m ? m[1] : ''; };
export function parseFeed(xml) {
  const blocks = [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi), ...xml.matchAll(/<entry[\s>][\s\S]*?<\/entry>/gi)].map((m) => m[0]);
  return blocks.map((b) => ({ title: tag(b, 'title'), link: tag(b, 'link') || attr(b, 'link', 'href'), id: tag(b, 'guid') || tag(b, 'id') || tag(b, 'link') || attr(b, 'link', 'href'),
    published: tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated'), summary: tag(b, 'description') || tag(b, 'summary') || tag(b, 'content') }));
}
export const rss = {
  id: 'rss', name: 'RSS / Atom', category: 'Data', icon: 'rss', color: '#f97316', description: 'Watch feeds (blogs, release notes, status pages).',
  triggers: [{ id: 'newItem', name: 'New feed item', triggerKind: 'poll', requiresAuth: false, fields: [F.str('url', 'Feed URL', { required: true }), F.num('intervalMinutes', 'Check every (minutes)', { default: 15 })],
    async poll({ params, http, state }) {
      const r = await http.requestOk({ url: params.url, responseType: 'text' }, 'Fetch feed');
      const items = parseFeed(String(r));
      const seen = new Set(state?.seen || []);
      const fresh = state ? items.filter((i) => !seen.has(i.id)) : [];
      return { items: fresh.reverse(), state: { seen: items.map((i) => i.id).slice(0, 500) } };
    } }],
  actions: [{ id: 'read', name: 'Read feed', mode: 'perItem', fields: [F.str('url', 'Feed URL', { required: true }), F.num('limit', 'Max items', { default: 20 })],
    run: async ({ params, http }) => parseFeed(String(await http.requestOk({ url: params.url, responseType: 'text' }, 'Fetch feed'))).slice(0, Number(params.limit) || 20) }],
};

export const slack = {
  id: 'slack', name: 'Slack', category: 'Communication', icon: 'hash', color: '#4a154b', description: 'Post messages with a Slack bot token.',
  auth: { type: 'custom', fields: [F.pw('botToken', 'Bot token (xoxb-…)', { required: true })], help: 'Create a Slack app → OAuth & Permissions → add chat:write → install → copy the Bot User OAuth Token.',
    test: async (c, { http }) => { const r = await http.requestOk({ url: 'https://slack.com/api/auth.test', method: 'POST', headers: { authorization: `Bearer ${c.botToken}` } }); if (!r.ok) throw new Error(r.error); return { account: `${r.team} / ${r.user}` }; } },
  actions: [{ id: 'postMessage', name: 'Post message', mode: 'perItem', fields: [F.str('channel', 'Channel ID or #name', { required: true }), F.text('text', 'Message', { required: true }), F.str('threadTs', 'Thread ts (reply)')],
    async run({ params: p, credential: c, http }) {
      const r = await http.requestOk({ url: 'https://slack.com/api/chat.postMessage', method: 'POST', headers: { authorization: `Bearer ${c.botToken}` }, json: { channel: p.channel, text: p.text, thread_ts: p.threadTs || undefined } });
      if (!r.ok) throw Object.assign(new Error(`Slack error: ${r.error}`), { noRetry: r.error !== 'ratelimited' });
      return { ok: true, channel: r.channel, ts: r.ts };
    } }],
};

export const discord = {
  id: 'discord', name: 'Discord', category: 'Communication', icon: 'message-circle', color: '#5865f2', description: 'Post to a channel via an incoming webhook.',
  auth: { type: 'custom', fields: [F.pw('webhookUrl', 'Webhook URL', { required: true })], help: 'Channel settings → Integrations → Webhooks → New webhook → Copy URL.' },
  actions: [{ id: 'send', name: 'Send message', mode: 'perItem', fields: [F.text('content', 'Message', { required: true }), F.str('username', 'Display name override')],
    run: async ({ params: p, credential: c, http }) => { await http.requestOk({ url: c.webhookUrl, method: 'POST', query: { wait: 'true' }, json: { content: p.content, username: p.username || undefined } }, 'Discord'); return { sent: true }; } }],
};

export const telegram = {
  id: 'telegram', name: 'Telegram', category: 'Communication', icon: 'send', color: '#229ed9', description: 'Send messages from a Telegram bot.',
  auth: { type: 'custom', fields: [F.pw('botToken', 'Bot token', { required: true, help: 'From @BotFather' })],
    test: async (c, { http }) => { const r = await http.requestOk({ url: `https://api.telegram.org/bot${c.botToken}/getMe` }); return { account: `@${r.result?.username}` }; } },
  actions: [{ id: 'sendMessage', name: 'Send message', mode: 'perItem', fields: [F.str('chatId', 'Chat ID or @channel', { required: true }), F.text('text', 'Text', { required: true }), F.sel('parseMode', 'Formatting', ['', 'Markdown', 'MarkdownV2', 'HTML'], { default: '' })],
    run: async ({ params: p, credential: c, http }) => (await http.requestOk({ url: `https://api.telegram.org/bot${c.botToken}/sendMessage`, method: 'POST', json: { chat_id: p.chatId, text: p.text, parse_mode: p.parseMode || undefined } }, 'Telegram')).result }],
};

export const mastodon = {
  id: 'mastodon', name: 'Mastodon', category: 'Social media', icon: 'at-sign', color: '#6364ff', description: 'Publish posts to a Mastodon instance.',
  auth: { type: 'custom', fields: [F.str('instanceUrl', 'Instance URL', { required: true, placeholder: 'https://mastodon.social' }), F.pw('accessToken', 'Access token (write:statuses)', { required: true })],
    test: async (c, { http }) => { const r = await http.requestOk({ url: `${c.instanceUrl.replace(/\/$/, '')}/api/v1/accounts/verify_credentials`, headers: { authorization: `Bearer ${c.accessToken}` } }); return { account: `@${r.acct}` }; } },
  actions: [{ id: 'post', name: 'Publish post', mode: 'perItem', fields: [F.text('status', 'Text', { required: true }), F.sel('visibility', 'Visibility', ['public', 'unlisted', 'private'], { default: 'public' })],
    run: async ({ params: p, credential: c, http }) => { const r = await http.requestOk({ url: `${c.instanceUrl.replace(/\/$/, '')}/api/v1/statuses`, method: 'POST', headers: { authorization: `Bearer ${c.accessToken}` }, json: { status: p.status, visibility: p.visibility } }, 'Mastodon'); return { id: r.id, url: r.url }; } }],
};
