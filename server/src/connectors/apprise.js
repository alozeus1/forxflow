// Apprise API (github.com/caronc/apprise-api, MIT; Apprise library BSD-2-Clause): one self-hosted gateway
// for 100+ notification services (Teams, PagerDuty, Signal, Pushover, ntfy, Gotify, email, SMS…).
// Stateful mode sends to a saved configuration key (recommended: service tokens stay inside Apprise);
// stateless mode sends to Apprise URLs stored encrypted on the ForxFlow connection.
import { F } from './registry.js';

const base = (c) => String(c.baseUrl || '').replace(/\/+$/, '');
const headers = (c) => (c.username ? { authorization: `Basic ${Buffer.from(`${c.username}:${c.password || ''}`).toString('base64')}` } : {});
const urlsOf = (v) => String(v || '').split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);

export const apprise = {
  id: 'apprise', name: 'Apprise (100+ notification services)', category: 'Communication', icon: 'bell', color: '#2563eb',
  description: 'Send notifications through your self-hosted Apprise API to Microsoft Teams, PagerDuty, Signal, ntfy, Pushover, Gotify, email, SMS and 100+ more.',
  docsUrl: 'https://github.com/caronc/apprise-api',
  auth: {
    type: 'custom',
    fields: [
      F.str('baseUrl', 'Apprise API URL', { required: true, placeholder: 'http://apprise.internal:8000', help: 'Your Apprise API server (container port 8000 by default). Keep it on the internal network and add its host to FORXFLOW_EGRESS_ALLOW_HOSTS.' }),
      F.sel('mode', 'Mode', [{ value: 'stateful', label: 'Saved configuration key (recommended)' }, { value: 'stateless', label: 'Apprise URLs stored in ForxFlow' }], { default: 'stateful' }),
      F.str('configKey', 'Configuration key', { showIf: { mode: 'stateful' }, help: 'The {KEY} of a configuration saved in Apprise (its web UI at /cfg/{KEY}). Notification tokens stay inside Apprise.' }),
      F.text('urls', 'Apprise URLs (one per line)', { showIf: { mode: 'stateless' }, help: 'e.g. msteams://…, pagerduty://…, ntfys://…  — stored encrypted. Treat them like passwords: they contain service tokens.' }),
      F.str('username', 'Basic auth username (optional)', { help: 'Only if Apprise runs with APPRISE_AUTH_REQUIRED or sits behind a proxy with basic auth.' }),
      F.pw('password', 'Basic auth password'),
    ],
    help: 'Run Apprise API next to ForxFlow (docker image caronc/apprise). Free and self-hosted — no per-message fees.',
    test: async (c, { http }) => {
      if (!/^https?:\/\//.test(base(c))) throw new Error('Apprise API URL must start with http:// or https://');
      const st = await http.request({ url: `${base(c)}/status`, headers: { ...headers(c), accept: 'application/json' } });
      if (st.status === 401 || st.status === 403) throw new Error('Apprise rejected the credentials (HTTP 401/403)');
      if (st.status === 417) throw new Error(`Apprise reports a problem: ${typeof st.body === 'string' ? st.body : JSON.stringify(st.body)}`.slice(0, 300));
      if ((c.mode || 'stateful') === 'stateful') {
        if (!c.configKey) throw new Error('Enter the configuration key');
        const r = await http.request({ url: `${base(c)}/json/urls/${encodeURIComponent(c.configKey)}`, query: { privacy: '1' }, headers: { ...headers(c), accept: 'application/json' } });
        if (r.status === 204 || r.status === 404) throw new Error(`No configuration saved under key "${c.configKey}"`);
        if (!r.ok) throw new Error(`Apprise returned HTTP ${r.status} for key "${c.configKey}"`);
        const n = Array.isArray(r.body?.urls) ? r.body.urls.length : 0;
        return { account: `key ${c.configKey} · ${n} destination${n === 1 ? '' : 's'}${r.body?.tags?.length ? ` · tags: ${r.body.tags.slice(0, 6).join(', ')}` : ''}` };
      }
      const n = urlsOf(c.urls).length;
      if (!n) throw new Error('Add at least one Apprise URL');
      return { account: `${n} destination${n === 1 ? '' : 's'} (stateless)` };
    },
  },
  actions: [{
    id: 'notify', name: 'Send notification', mode: 'perItem',
    description: 'Deliver a message to every destination (or only those matching tags) in your Apprise configuration.',
    fields: [
      F.str('title', 'Title'),
      F.text('body', 'Message', { required: true }),
      F.sel('type', 'Type', ['info', 'success', 'warning', 'failure'], { default: 'info' }),
      F.sel('format', 'Format', ['text', 'markdown', 'html'], { default: 'text' }),
      F.str('tag', 'Tags (saved configurations only)', { help: 'Comma = OR, space = AND. Example: "devops, oncall" or "prod critical". Blank = all.' }),
    ],
    async run({ params: p, credential: c, http }) {
      if (!p.body) throw Object.assign(new Error('Message is required'), { noRetry: true });
      const stateful = (c.mode || 'stateful') === 'stateful';
      const json = { body: String(p.body), title: p.title || undefined, type: p.type || 'info', format: p.format || 'text' };
      let url;
      if (stateful) {
        if (!c.configKey) throw Object.assign(new Error('The Apprise connection has no configuration key'), { noRetry: true });
        url = `${base(c)}/notify/${encodeURIComponent(c.configKey)}`;
        if (p.tag) json.tag = String(p.tag);
      } else {
        const urls = urlsOf(c.urls);
        if (!urls.length) throw Object.assign(new Error('The Apprise connection has no URLs'), { noRetry: true });
        url = `${base(c)}/notify/`; json.urls = urls.join(',');
      }
      const r = await http.request({ url, method: 'POST', json, headers: { ...headers(c), accept: 'application/json' } });
      if (!r.ok) {
        const detail = typeof r.body === 'string' ? r.body.slice(0, 300) : JSON.stringify(r.body)?.slice(0, 300);
        // Apprise API: 424 = no requested tag matched OR at least one notification failed; 404 = no saved configuration for the key.
        const why = r.status === 424 ? 'no destination matched the tags, or at least one notification failed' : r.status === 404 ? `no configuration saved under key "${c.configKey}"` : r.status === 400 ? 'bad request (check the URLs, format and tags)' : `HTTP ${r.status}`;
        throw Object.assign(new Error(`Apprise: ${why}${detail ? ` — ${detail}` : ''}`), { status: r.status, noRetry: [400, 401, 403, 404].includes(r.status) });
      }
      return { sent: true, status: r.status, mode: stateful ? 'stateful' : 'stateless', tag: p.tag || null };
    },
  }],
};
