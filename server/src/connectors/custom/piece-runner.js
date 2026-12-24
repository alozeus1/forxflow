// Sandboxed host for one Activepieces piece call. Started by pieces.js as:
//   node --permission --allow-fs-read=<this dir>,<lib dir>,<piece dir> --max-old-space-size=256 piece-runner.js
// with an empty environment and an IPC channel. The parent sends exactly one request; the child answers once and exits.
// Before any piece code loads, every TCP connection is forced through ForxFlow's egress policy (connect-time IP check),
// so a piece cannot reach private networks or cloud metadata unless the administrator allow-listed them.
import net from 'node:net';
import dns from 'node:dns';
import path from 'node:path';
import { createRequire } from 'node:module';
import { makeEgressPolicy, EgressError } from '../../lib/egress.js';

const require = createRequire(import.meta.url);
let policy = makeEgressPolicy({ allowPrivate: false });

function guardedLookup(orig) {
  const base = orig || dns.lookup;
  return function lookup(hostname, options, cb) {
    if (typeof options === 'function') { cb = options; options = {}; }
    const opts = typeof options === 'number' ? { family: options } : { ...(options || {}) };
    base(hostname, { ...opts, all: true }, (err, addrs) => {
      if (err) return cb(err);
      try { for (const a of addrs) policy.checkTarget(hostname, a.address); } catch (e) { return cb(e); }
      if (opts.all) return cb(null, addrs);
      cb(null, addrs[0].address, addrs[0].family);
    });
  };
}

const origConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  let a0 = args[0];
  let opts = Array.isArray(a0) ? a0[0] : a0;
  if (opts === null || typeof opts !== 'object') {
    // connect(port[, host][, cb]) form → normalise to an options object.
    const port = a0; const host = typeof args[1] === 'string' ? args[1] : 'localhost';
    const cb = args.find((x) => typeof x === 'function');
    opts = { port, host }; args = cb ? [opts, cb] : [opts];
  }
  try {
    if (opts.path) throw new EgressError('Local socket connections are not allowed from pieces');
    const host = String(opts.host || 'localhost').replace(/^\[|\]$/g, '');
    if (net.isIP(host)) policy.checkTarget(host, host);
    else opts.lookup = guardedLookup(opts.lookup);
  } catch (e) {
    process.nextTick(() => this.destroy(e));
    return this;
  }
  return origConnect.apply(this, args);
};

// ---- IPC helpers ----
let seq = 0; const pending = new Map();
process.on('message', (m) => {
  if (m?.type === 'reply' && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error)) : p.resolve(m.value); }
  else if (m?.type === 'request') handle(m).then((result) => finish({ ok: true, result }), (e) => finish({ ok: false, error: describeError(e) }));
});
const call = (kind, payload) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); process.send({ type: 'call', id, kind, payload }); });
function finish(msg) { process.send({ type: 'done', ...msg }, () => process.exit(0)); }

function describeError(e) {
  if (!e) return { message: 'Unknown error' };
  const resp = e.response || e.cause?.response;
  let detail = '';
  const body = resp?.body ?? resp?.data;
  if (body !== undefined) detail = typeof body === 'string' ? body.slice(0, 400) : (() => { try { return JSON.stringify(body).slice(0, 400); } catch { return ''; } })();
  const status = resp?.status ?? e.status;
  // fetch() hides the real reason in e.cause (e.g. an egress block) — surface it.
  let cause = e.cause; let why = '';
  for (let i = 0; cause && i < 3; i++, cause = cause.cause) if (cause.message && !String(e.message).includes(cause.message)) why += `: ${cause.message}`;
  const code = e.code || e.cause?.code;
  return { message: `${e.message || String(e)}${why}${status ? ` (HTTP ${status})` : ''}${detail ? ` — ${detail}` : ''}`.slice(0, 1200), code, status };
}

// ---- piece loading ----
function loadPiece(dir, pkg) {
  const entry = path.join(dir, 'node_modules', ...pkg.split('/'));
  const mod = require(entry);
  const piece = Object.values(mod).find((x) => x && typeof x === 'object' && typeof x.actions === 'function' && x.displayName);
  if (!piece) throw new Error(`${pkg} does not export an Activepieces piece`);
  return piece;
}

const plain = (v) => { try { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); } catch { return undefined; } };
function mapProps(props = {}, depth = 0) {
  return Object.entries(props || {}).map(([key, p]) => ({
    key, type: p.type, displayName: p.displayName || key, description: p.description ? String(p.description).slice(0, 500) : undefined,
    required: !!p.required, defaultValue: plain(p.defaultValue),
    options: ['STATIC_DROPDOWN', 'STATIC_MULTI_SELECT_DROPDOWN'].includes(p.type) ? plain(p.options?.options || []) : undefined,
    dynamic: typeof p.options === 'function' || typeof p.props === 'function' || undefined,
    refreshers: Array.isArray(p.refreshers) ? p.refreshers : undefined,
    properties: p.type === 'ARRAY' && p.properties && depth < 1 ? mapProps(p.properties, depth + 1) : undefined,
  }));
}

function describe(piece) {
  const auths = [].concat(piece.auth || []).filter(Boolean).map((a) => ({
    type: a.type, displayName: a.displayName, description: a.description ? String(a.description).slice(0, 800) : undefined,
    props: a.props ? mapProps(a.props) : undefined, authUrl: a.authUrl, tokenUrl: a.tokenUrl, scope: a.scope, pkce: a.pkce, grantType: a.grantType,
    authorizationMethod: a.authorizationMethod, extra: plain(a.extra), hasValidate: typeof a.validate === 'function',
    username: a.username ? { displayName: a.username.displayName } : undefined, password: a.password ? { displayName: a.password.displayName } : undefined,
  }));
  const actions = Object.values(piece.actions()).map((x) => ({ name: x.name, displayName: x.displayName, description: x.description ? String(x.description).slice(0, 500) : '', requireAuth: x.requireAuth !== false, props: mapProps(x.props) }));
  const triggers = Object.values(typeof piece.triggers === 'function' ? piece.triggers() : {}).map((t) => ({ name: t.name, displayName: t.displayName, type: t.type }));
  return { displayName: piece.displayName, description: piece.description || '', logoUrl: piece.logoUrl, categories: piece.categories || [], minimumSupportedRelease: piece.minimumSupportedRelease, auth: auths, actions, triggers };
}

// Connection value in the shape Activepieces pieces expect (with a backwards-compatible string form for secret text).
function authValue(meta, cred) {
  if (!cred) return undefined;
  const m = meta.auth[Number(cred.__method || 0)] || meta.auth[0];
  if (!m) return undefined;
  if (m.type === 'SECRET_TEXT') return Object.assign(new String(cred.secret_text || ''), { type: 'SECRET_TEXT', secret_text: cred.secret_text || '' }); // eslint-disable-line no-new-wrappers
  if (m.type === 'BASIC_AUTH') return { type: 'BASIC_AUTH', username: cred.username || '', password: cred.password || '' };
  if (m.type === 'CUSTOM_AUTH') { const props = Object.fromEntries((m.props || []).map((p) => [p.key, coerce(cred[`p_${p.key}`], p)])); return { type: 'CUSTOM_AUTH', props, ...props }; }
  if (m.type === 'OAUTH2') {
    const props = Object.fromEntries((m.props || []).map((p) => [p.key, coerce(cred[p.key] ?? cred[`p_${p.key}`], p)]));
    return { type: 'OAUTH2', access_token: cred.accessToken, refresh_token: cred.refreshToken || '', token_type: 'Bearer', client_id: cred.clientId, client_secret: cred.clientSecret,
      claimed_at: Math.floor((cred.obtainedAt || Date.now()) / 1000), expires_in: cred.expiresAt ? Math.max(0, Math.floor((cred.expiresAt - Date.now()) / 1000)) : undefined,
      scope: cred.scopes || '', token_url: m.tokenUrl, data: {}, props };
  }
  return undefined;
}

function coerce(v, p) {
  if (v === undefined || v === null || v === '') return p.defaultValue ?? undefined;
  switch (p.type) {
    case 'NUMBER': { const n = Number(v); return Number.isFinite(n) ? n : v; }
    case 'CHECKBOX': return v === true || v === 'true' || v === 1 || v === '1';
    case 'JSON': case 'OBJECT': case 'DYNAMIC': case 'CUSTOM': if (typeof v === 'string') { try { return JSON.parse(v); } catch { return v; } } return v;
    case 'ARRAY': case 'MULTI_SELECT_DROPDOWN': case 'STATIC_MULTI_SELECT_DROPDOWN': {
      if (Array.isArray(v)) return v.map((x) => decodeOpt(x));
      const s = String(v).trim(); if (s.startsWith('[')) { try { return JSON.parse(s); } catch { /* fall through */ } }
      return s.split(',').map((x) => decodeOpt(x.trim())).filter((x) => x !== '');
    }
    case 'STATIC_DROPDOWN': case 'DROPDOWN': return decodeOpt(v);
    default: return v;
  }
}
// Non-string option values travel as "json:<value>" through text fields.
const decodeOpt = (v) => { if (typeof v === 'string' && v.startsWith('json:')) { try { return JSON.parse(v.slice(5)); } catch { return v; } } return v; };

async function toApFile(v) {
  if (!v || typeof v !== 'string') return v;
  if (/^data:/.test(v)) { const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(v); const data = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3])); return { filename: 'file', extension: (m[1].split('/')[1] || 'bin'), data, base64: data.toString('base64') }; }
  if (/^https?:\/\//.test(v)) {
    const r = await fetch(v); if (!r.ok) throw new Error(`Could not download file ${v}: HTTP ${r.status}`);
    const data = Buffer.from(await r.arrayBuffer()); const name = decodeURIComponent(new URL(v).pathname.split('/').pop() || 'file');
    return { filename: name, extension: name.includes('.') ? name.split('.').pop() : '', data, base64: data.toString('base64') };
  }
  const data = Buffer.from(v, 'base64'); return { filename: 'file', extension: '', data, base64: v };
}

async function propsValueFor(action, raw) {
  const out = {};
  for (const p of Object.entries(action.props || {}).map(([key, x]) => ({ key, ...x, defaultValue: x.defaultValue }))) {
    if (p.type === 'MARKDOWN') continue;
    let v = coerce(raw?.[p.key], p);
    if (p.type === 'FILE' && v !== undefined) v = await toApFile(v);
    if (v !== undefined) out[p.key] = v;
  }
  return out;
}

function baseContext(req, meta, auth, propsValue) {
  const store = {
    put: (key, value, scope) => call('store', { op: 'put', key, value, scope }),
    get: (key, scope) => call('store', { op: 'get', key, scope }),
    delete: (key, scope) => call('store', { op: 'delete', key, scope }),
  };
  const unsupported = (what) => () => { throw new Error(`${what} is not supported when running Activepieces pieces in ForxFlow`); };
  return {
    auth, propsValue, store,
    project: { id: req.workspaceId || 'forxflow', externalId: async () => undefined },
    flows: { list: async () => ({ data: [], next: null, previous: null }), current: { id: req.workflowId || 'wf', version: { id: String(req.workflowVersion || 1) } } },
    step: { name: req.nodeName || 'step' },
    connections: { get: async () => null },
    server: { apiUrl: `${req.publicUrl || ''}/api/`, publicUrl: req.publicUrl || '', token: '' },
    files: { write: async ({ fileName, data }) => call('file', { fileName, base64: Buffer.from(data).toString('base64') }) },
    tags: { add: async () => {} },
    output: { update: async () => {} },
    agent: { tools: unsupported('Agent tools') },
    executionType: 'BEGIN',
    run: { id: req.executionId || 'run', stop: () => {}, respond: (p) => { call('respond', p?.response ?? null).catch(() => {}); }, pause: unsupported('Pausing'), createWaitpoint: unsupported('Waitpoints'), waitForWaitpoint: unsupported('Waitpoints') },
    generateResumeUrl: unsupported('Resume URLs'),
  };
}

async function handle(req) {
  if (req.policy) policy = makeEgressPolicy(req.policy);
  const piece = loadPiece(req.dir, req.pkg);
  if (req.op === 'describe') return describe(piece);
  const meta = req.meta || describe(piece);
  const auth = authValue(meta, req.credential);
  if (req.op === 'validateAuth') {
    const m = [].concat(piece.auth || []).filter(Boolean)[Number(req.credential?.__method || 0)];
    if (typeof m?.validate !== 'function') return { valid: true, note: 'This piece has no connection check' };
    return m.validate({ auth, server: { apiUrl: '', publicUrl: req.publicUrl || '', token: '' } });
  }
  const action = piece.actions()[req.action] || Object.values(piece.actions()).find((a) => a.name === req.action);
  if (!action) throw new Error(`Action ${req.action} not found in ${req.pkg}`);
  if (req.op === 'options') {
    const prop = action.props?.[req.prop];
    if (!prop || typeof prop.options !== 'function') throw new Error(`${req.prop} has no dynamic options`);
    const pv = await propsValueFor(action, req.propsValue || {});
    const ctx = { server: { apiUrl: '', publicUrl: req.publicUrl || '', token: '' }, project: { id: req.workspaceId || 'forxflow', externalId: async () => undefined }, searchValue: req.search || undefined, flows: { list: async () => ({ data: [] }), current: { id: 'wf', version: { id: '1' } } }, connections: { get: async () => null } };
    const st = await prop.options({ ...pv, auth }, ctx);
    return { disabled: !!st?.disabled, placeholder: st?.placeholder, options: (st?.options || []).slice(0, 1000).map((o) => ({ label: String(o.label), value: typeof o.value === 'string' ? o.value : `json:${JSON.stringify(o.value)}` })) };
  }
  if (req.op === 'run') {
    const results = [];
    for (const raw of req.items || []) {
      try {
        const propsValue = await propsValueFor(action, raw);
        const out = await action.run(baseContext(req, meta, auth, propsValue));
        results.push({ ok: true, output: plain(out) ?? null });
      } catch (e) { results.push({ ok: false, error: describeError(e) }); if (req.stopOnError) break; }
    }
    return results;
  }
  throw new Error(`Unknown op ${req.op}`);
}
