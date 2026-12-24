// Activepieces pieces → ForxFlow connectors.
// Pieces are MIT-licensed npm packages (github.com/activepieces/activepieces, excluding packages/ee).
// ForxFlow never loads piece code in the main process: every describe / run / options / auth-check call
// happens in a short-lived child (piece-runner.js) under Node's permission model with an egress guard.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config } from '../../config.js';
import { log } from '../../logger.js';
import { currentEgressPolicy } from '../../lib/http.js';
import { F } from '../registry.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(HERE, 'piece-runner.js');
const LIB = path.resolve(HERE, '../../lib');
const NAME_RE = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const MAX_FILE = 10 * 1024 * 1024;

const dirName = (pkg, version) => `${pkg.replace(/^@/, '').replace(/\//g, '__')}@${version}`;
// Official pieces get short ids (ap_slack); other scopes keep their scope so they can never collide (ap_forxflow_demo).
export const slugOf = (pkg) => (pkg.startsWith('@activepieces/piece-') ? pkg.slice('@activepieces/piece-'.length) : pkg.replace(/^@/, '').replace('/piece-', '/'))
  .replace(/[^a-z0-9]+/gi, '-').toLowerCase().replace(/^-|-$/g, '').slice(0, 50);
export const connectorIdOf = (pkg) => `ap_${slugOf(pkg).replace(/-/g, '_')}`;

export function validatePackage(pkg, version) {
  if (typeof pkg !== 'string' || !NAME_RE.test(pkg)) throw Object.assign(new Error('Package name is not a valid npm name'), { status: 400 });
  if (!config.piecesAllow.some((p) => pkg.startsWith(p))) throw Object.assign(new Error(`Only packages starting with ${config.piecesAllow.join(' or ')} can be installed (FORXFLOW_PIECES_ALLOW)`), { status: 400 });
  if (typeof version !== 'string' || !VERSION_RE.test(version)) throw Object.assign(new Error('Give an exact version such as 0.23.4 — ranges and "latest" are not allowed, so installs are reproducible'), { status: 400 });
}

/** Directories that may contain installed pieces: the writable data dir plus read-only dirs baked into the image. */
const roots = () => [config.piecesDir, ...config.piecesExtraDirs];

export function findInstalled(pkg, version) {
  for (const r of roots()) {
    const d = path.join(r, dirName(pkg, version));
    if (fs.existsSync(path.join(d, 'node_modules', ...pkg.split('/'), 'package.json'))) return d;
  }
  return null;
}

/** Pieces present on disk (e.g. baked into the image) whether or not they are enabled. */
export function listOnDisk() {
  const out = [];
  for (const r of roots()) {
    if (!fs.existsSync(r)) continue;
    for (const e of fs.readdirSync(r, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const m = /^(.+)@(\d+\.\d+\.\d+.*)$/.exec(e.name);
      if (!m) continue;
      const pkg = m[1].includes('__') ? `@${m[1].replace('__', '/')}` : m[1];
      if (fs.existsSync(path.join(r, e.name, 'node_modules', ...pkg.split('/'), 'package.json'))) out.push({ pkg, version: m[2], dir: path.join(r, e.name), readOnly: r !== config.piecesDir });
    }
  }
  return out;
}

export async function npmInstall(pkg, version) {
  validatePackage(pkg, version);
  if (config.piecesInstall === 'disabled') throw Object.assign(new Error('Installing pieces at runtime is disabled on this server (FORXFLOW_PIECES_INSTALL=disabled). Bake them into the image instead — see docs/INTEGRATION_GUIDE.md.'), { status: 403 });
  const existing = findInstalled(pkg, version);
  if (existing) return existing;
  const dir = path.join(config.piecesDir, dirName(pkg, version));
  const tmp = `${dir}.tmp-${process.pid}-${Date.now()}`;
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'forxflow-piece-host', private: true }));
  const env = { PATH: process.env.PATH, HOME: tmp, npm_config_cache: path.join(tmp, '.npm-cache'), npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false' };
  for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'npm_config_cafile']) if (process.env[k]) env[k] = process.env[k];
  if (config.npmRegistry) env.npm_config_registry = config.npmRegistry;
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  try {
    await new Promise((resolve, reject) => execFile(npm, ['install', '--ignore-scripts', '--omit=dev', '--no-package-lock', '--save-exact', `${pkg}@${version}`], { cwd: tmp, env, timeout: 180000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => (err ? reject(new Error(`npm install failed: ${(stderr || err.message).split('\n').filter(Boolean).slice(-3).join(' ')}`)) : resolve())));
    fs.rmSync(path.join(tmp, '.npm-cache'), { recursive: true, force: true });
    fs.renameSync(tmp, dir);
  } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
  return dir;
}

/** Run one request in a sandboxed child. onCall handles store/file/respond callbacks from the piece. */
export function runChild(request, { timeoutMs = config.pieceTimeoutMs, onCall } = {}) {
  return new Promise((resolve, reject) => {
    const args = ['--permission', `--allow-fs-read=${HERE}`, `--allow-fs-read=${LIB}`, `--allow-fs-read=${request.dir}`, '--max-old-space-size=256', RUNNER];
    const child = spawn(process.execPath, args, { cwd: request.dir, env: { NODE_ENV: 'production', TZ: process.env.TZ || 'UTC' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let out = ''; let settled = false;
    const keep = (b) => { out = (out + b.toString()).slice(-4000); };
    child.stdout.on('data', keep); child.stderr.on('data', keep);
    const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); try { child.kill('SIGKILL'); } catch { /* gone */ } fn(v); };
    const timer = setTimeout(() => done(reject, Object.assign(new Error(`Piece timed out after ${Math.round(timeoutMs / 1000)}s`), { code: 'PIECE_TIMEOUT' })), timeoutMs);
    child.on('message', async (m) => {
      if (m?.type === 'done') return m.ok ? done(resolve, m.result) : done(reject, Object.assign(new Error(m.error?.message || 'Piece failed'), { status: m.error?.status, code: m.error?.code }));
      if (m?.type === 'call') {
        try { const value = onCall ? await onCall(m.kind, m.payload) : null; if (!settled) child.send({ type: 'reply', id: m.id, value }); }
        catch (e) { if (!settled) child.send({ type: 'reply', id: m.id, error: e.message }); }
      }
    });
    child.on('error', (e) => done(reject, e));
    child.on('exit', (code, sig) => done(reject, new Error(`Piece process exited (${sig || code})${out ? `: ${out.trim().split('\n').slice(-3).join(' ')}` : ''}`)));
    child.send({ type: 'request', ...request, policy: currentEgressPolicy(), publicUrl: config.publicUrl });
  });
}

export async function describePackage(pkg, version, dir) {
  return runChild({ op: 'describe', dir, pkg, version }, { timeoutMs: 60000 });
}

// ---------------- connector building ----------------

const encOpt = (v) => (typeof v === 'string' ? v : `json:${JSON.stringify(v)}`);
const primitive = (v) => (v === null || ['string', 'number', 'boolean'].includes(typeof v) ? v : undefined);

function authPropField(p, key, showIf) {
  const o = { required: !!p.required, help: p.description, default: primitive(p.defaultValue), ...(showIf ? { showIf } : {}) };
  if (p.type === 'SECRET_TEXT') return F.pw(key, p.displayName, o);
  if (p.type === 'NUMBER') return F.num(key, p.displayName, o);
  if (p.type === 'CHECKBOX') return F.bool(key, p.displayName, o);
  if (p.type === 'LONG_TEXT') return F.text(key, p.displayName, o);
  if (p.type === 'STATIC_DROPDOWN') return F.sel(key, p.displayName, (p.options || []).map((x) => ({ value: encOpt(x.value), label: String(x.label) })), o);
  return F.str(key, p.displayName, o);
}

function actionField(p, ctx) {
  const o = { required: !!p.required, help: p.description, default: primitive(p.defaultValue) };
  const label = p.displayName;
  switch (p.type) {
    case 'MARKDOWN': return { key: `_md_${p.key}`, label: '', type: 'info', text: p.description || p.displayName };
    case 'LONG_TEXT': return F.text(p.key, label, o);
    case 'NUMBER': return F.num(p.key, label, o);
    case 'CHECKBOX': return F.bool(p.key, label, { ...o, default: p.defaultValue === true });
    case 'SECRET_TEXT': return F.pw(p.key, label, o);
    case 'JSON': case 'OBJECT': case 'CUSTOM': return F.json(p.key, label, o);
    case 'DYNAMIC': return F.json(p.key, label, { ...o, help: [p.description, 'The fields here depend on earlier choices; enter them as a JSON object.'].filter(Boolean).join(' ') });
    case 'FILE': return F.str(p.key, label, { ...o, help: [p.description, 'A public URL, a data: URI or base64 content.'].filter(Boolean).join(' ') });
    case 'DATE_TIME': return F.str(p.key, label, { ...o, placeholder: '2026-12-01T09:00:00Z' });
    case 'STATIC_DROPDOWN': return F.sel(p.key, label, [...(p.required ? [] : [{ value: '', label: '—' }]), ...(p.options || []).map((x) => ({ value: encOpt(x.value), label: String(x.label) }))], { ...o, default: p.defaultValue !== undefined ? encOpt(p.defaultValue) : undefined });
    case 'STATIC_MULTI_SELECT_DROPDOWN': return F.str(p.key, label, { ...o, help: [p.description, `Comma-separated. Options: ${(p.options || []).slice(0, 25).map((x) => encOpt(x.value)).join(', ')}`].filter(Boolean).join(' ') });
    case 'DROPDOWN': case 'MULTI_SELECT_DROPDOWN':
      return F.str(p.key, label, { ...o, widget: 'pieceOptions', multi: p.type === 'MULTI_SELECT_DROPDOWN', connectorId: ctx.connectorId, actionId: ctx.actionName, refreshers: p.refreshers || [] });
    case 'ARRAY':
      if (p.properties?.length) return F.list(p.key, label, p.properties.map((sp) => actionField(sp, ctx)).filter((f) => f.type !== 'info'), o);
      return F.str(p.key, label, { ...o, help: [p.description, 'Comma-separated, or a JSON array.'].filter(Boolean).join(' ') });
    default: return F.str(p.key, label, o);
  }
}

export function buildConnector(row) {
  const def = JSON.parse(row.definition);
  const meta = def.meta;
  const methods = (meta.auth || []).map((a, i) => ({ ...a, i })).filter((a) => ['SECRET_TEXT', 'BASIC_AUTH', 'CUSTOM_AUTH', 'OAUTH2'].includes(a.type));
  const nonOAuth = methods.filter((a) => a.type !== 'OAUTH2');
  const oauth = methods.find((a) => a.type === 'OAUTH2');
  let auth = null;
  const runAuthCheck = async (c) => {
    const r = await runChild({ op: 'validateAuth', dir: def.dir, pkg: def.pkg, meta, credential: c }, { timeoutMs: 60000 });
    if (r && r.valid === false) throw new Error(r.error || 'The credentials were rejected');
    return { account: r?.note ? `${meta.displayName} (saved — ${r.note.toLowerCase()})` : `${meta.displayName} connection verified` };
  };
  if (nonOAuth.length) {
    const multi = nonOAuth.length > 1;
    const fields = [];
    if (multi) fields.push(F.sel('__method', 'Sign-in method', nonOAuth.map((a) => ({ value: String(a.i), label: a.displayName || a.type })), { default: String(nonOAuth[0].i), required: true }));
    for (const a of nonOAuth) {
      const showIf = multi ? { __method: String(a.i) } : undefined;
      if (a.type === 'SECRET_TEXT') fields.push(F.pw('secret_text', a.displayName || 'API key', { required: !multi, help: a.description, ...(showIf ? { showIf } : {}) }));
      if (a.type === 'BASIC_AUTH') fields.push(F.str('username', a.username?.displayName || 'Username', { required: !multi, ...(showIf ? { showIf } : {}) }), F.pw('password', a.password?.displayName || 'Password', { help: a.description, ...(showIf ? { showIf } : {}) }));
      if (a.type === 'CUSTOM_AUTH') for (const p of a.props || []) fields.push(authPropField({ ...p, required: p.required && !multi }, `p_${p.key}`, showIf));
    }
    if (!multi) fields.push({ key: '__method', label: 'Sign-in method', type: 'string', default: String(nonOAuth[0].i), readonly: true, hidden: true });
    auth = { type: 'custom', fields, help: [nonOAuth[0].description, oauth ? `${meta.displayName} also supports OAuth sign-in, which ForxFlow does not offer for this piece because a token-based method is available.` : ''].filter(Boolean).join(' ').slice(0, 900) || undefined,
      test: nonOAuth.some((a) => a.hasValidate) ? runAuthCheck : async () => ({ account: `${meta.displayName} (saved — this piece has no connection check)` }) };
  } else if (oauth) {
    auth = { type: 'oauth2', fields: [F.str('clientId', 'OAuth client ID', { required: true }), F.pw('clientSecret', 'Client secret', { required: true }), ...(oauth.props || []).map((p) => authPropField(p, p.key)),
      { key: '__method', label: 'Sign-in method', type: 'string', default: String(oauth.i), readonly: true, hidden: true }],
      oauth2: { authUrl: oauth.authUrl, tokenUrl: oauth.tokenUrl, scopes: oauth.scope || [], pkce: !!oauth.pkce, tokenAuth: oauth.authorizationMethod === 'BODY' ? 'body' : 'basic',
        note: `Create an OAuth app with ${meta.displayName} and set its redirect URL to <PUBLIC_URL>/oauth/callback.` },
      help: oauth.description };
  }
  const actions = (meta.actions || []).map((act) => {
    const ctx = { connectorId: row.id, actionName: act.name };
    const id = act.name.replace(/[^A-Za-z0-9_]+/g, '_');
    return {
      id, pieceAction: act.name, name: act.displayName, description: act.description, mode: 'batch',
      requiresAuth: !!auth && act.requireAuth !== false,
      fields: act.props.map((p) => actionField(p, ctx)),
      async run({ paramsList, credential, store, respond, node, workflow, execution, log: addLog }) {
        const results = await runChild({ op: 'run', dir: def.dir, pkg: def.pkg, meta, action: act.name, credential, items: paramsList, stopOnError: true,
          workspaceId: row.workspace_id || workflow?.workspaceId, workflowId: workflow?.id, nodeName: node?.name, executionId: execution?.id },
        { onCall: (kind, payload) => pieceCall(kind, payload, { store, respond, pkg: def.pkg, workflowId: workflow?.id }) });
        const outs = [];
        results.forEach((r, i) => {
          if (!r.ok) throw Object.assign(new Error(`${act.displayName}${paramsList.length > 1 ? ` (item ${i + 1})` : ''}: ${r.error?.message || 'failed'}`), { status: r.error?.status, noRetry: r.error?.status >= 400 && r.error?.status < 500 && r.error?.status !== 429 });
          const o = r.output;
          outs.push(o && typeof o === 'object' && !Array.isArray(o) ? o : { result: o });
        });
        if (addLog) addLog(`${meta.displayName} · ${act.displayName}: ${outs.length} item(s)`);
        return outs;
      },
    };
  });
  return {
    id: row.id, name: meta.displayName, category: (meta.categories?.[0] || 'Activepieces').replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()),
    icon: 'puzzle', color: '#6e41e2', description: (meta.description || `${meta.displayName} via Activepieces`).slice(0, 300), status: 'custom',
    setupNotes: meta.triggers?.length ? `${meta.triggers.length} trigger(s) in this piece are not used by ForxFlow — start workflows with a Schedule or Webhook trigger instead.` : undefined,
    custom: { kind: 'activepieces', source: `${def.pkg}@${def.version}` }, scope: { workspaceId: row.workspace_id || null }, enabled: !!row.enabled,
    auth, actions,
  };
}

async function pieceCall(kind, payload, { store, respond, pkg, workflowId }) {
  if (kind === 'store') {
    const table = `piece:${slugOf(pkg)}`;
    const key = `${payload.scope === 'FLOW' ? `${workflowId}:` : ''}${String(payload.key).slice(0, 200)}`;
    if (payload.op === 'get') return store.get(table, key)?.value ?? null;
    if (payload.op === 'put') { store.set(table, key, { value: payload.value }, false); return payload.value; }
    if (payload.op === 'delete') { store.delete?.(table, key); return null; }
  }
  if (kind === 'file') {
    if (Buffer.byteLength(payload.base64 || '', 'base64') > MAX_FILE) throw new Error('Files written by pieces are limited to 10 MB');
    return `data:application/octet-stream;base64,${payload.base64}`;
  }
  if (kind === 'respond') { respond?.(payload); return null; }
  throw new Error(`Unsupported piece callback ${kind}`);
}

export function pieceOptions(row, { action, prop, credential, params, search, workspaceId }) {
  const def = JSON.parse(row.definition);
  return runChild({ op: 'options', dir: def.dir, pkg: def.pkg, meta: def.meta, action, prop, credential, propsValue: params || {}, search, workspaceId }, { timeoutMs: 30000 });
}

export function logPieceProblem(row, e) { log.warn('piece unavailable', { id: row.id, error: e.message }); }
