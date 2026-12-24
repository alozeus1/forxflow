import { Router } from 'express';
import { getDb, now, j } from '../db.js';
import { uid, encryptJson, decryptJson, randomToken } from '../crypto.js';
import { requireUser, wsAccess, HttpError } from '../auth.js';
import { audit } from '../audit.js';
import { wrap, str } from './util.js';
import { getConnector, visibleTo } from '../connectors/registry.js';
import { request, requestOk } from '../lib/http.js';
import { buildAuthorizeUrl, pkcePair, callbackUrl } from '../lib/oauth2.js';

const r = Router();
r.use(requireUser);
const MASK = '••••••••';
const TOKEN_KEYS = ['accessToken', 'refreshToken', 'expiresAt', 'tokenType', 'grantedScope'];

function secretKeys(connector) { return (connector.auth?.fields || []).filter((f) => f.type === 'password').map((f) => f.key); }
function cleanData(connector, data) {
  const allowed = new Set((connector.auth?.fields || []).map((f) => f.key));
  const out = {};
  for (const [k, v] of Object.entries(data || {})) if (allowed.has(k) && v !== MASK) out[k] = typeof v === 'string' ? v.trim() : v;
  return out;
}
function serialize(row, { withData = false } = {}) {
  const c = getConnector(row.connector);
  const out = { id: row.id, workspaceId: row.workspace_id, connector: row.connector, connectorName: c?.name || row.connector, name: row.name, status: row.status, lastTestedAt: row.last_tested_at, lastError: row.last_error, meta: j(row.meta, {}), createdAt: row.created_at, updatedAt: row.updated_at };
  if (withData && c) {
    const d = decryptJson(row.data_enc); const secrets = new Set(secretKeys(c));
    out.data = Object.fromEntries((c.auth?.fields || []).map((f) => [f.key, secrets.has(f.key) ? (d[f.key] ? MASK : '') : d[f.key]]));
    out.authorized = !!d.accessToken;
  }
  return out;
}
function load(req, id, minRole = 'viewer', scope = 'connections:read') {
  const row = getDb().prepare('SELECT * FROM connections WHERE id = ?').get(id);
  if (!row) throw new HttpError(404, 'Connection not found');
  wsAccess(req, row.workspace_id, minRole, scope);
  return row;
}

r.get('/', wrap(async (req, res) => {
  const ws = req.query.workspaceId || req.apiKey?.workspace_id;
  wsAccess(req, ws, 'viewer', 'connections:read');
  const rows = getDb().prepare('SELECT * FROM connections WHERE workspace_id = ? ORDER BY name').all(ws);
  const usage = Object.fromEntries(getDb().prepare('SELECT id, definition FROM workflows WHERE workspace_id = ?').all(ws).flatMap((w) => j(w.definition, { nodes: [] }).nodes.filter((n) => n.credentialId).map((n) => [n.credentialId, true])));
  res.json({ connections: rows.map((x) => ({ ...serialize(x), inUse: !!usage[x.id] })) });
}));

r.post('/', wrap(async (req, res) => {
  const ws = req.body.workspaceId || req.apiKey?.workspace_id;
  wsAccess(req, ws, 'editor', 'connections:write');
  const c = getConnector(req.body.connector);
  if (!c?.auth || !visibleTo(c, ws)) throw new HttpError(400, 'Unknown connector or connector needs no connection');
  const name = str(req.body.name, 'name', { max: 100 });
  const data = cleanData(c, req.body.data);
  for (const f of c.auth.fields) if (f.required && !data[f.key] && f.default === undefined && !(f.showIf && !Object.entries(f.showIf).every(([k, v]) => (Array.isArray(v) ? v.includes(data[k]) : data[k] === v)))) throw new HttpError(400, `${f.label} is required`);
  for (const f of c.auth.fields) if (data[f.key] === undefined && f.default !== undefined) data[f.key] = f.default;
  const id = uid('con_');
  getDb().prepare('INSERT INTO connections (id, workspace_id, connector, name, data_enc, meta, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)').run(id, ws, c.id, name, encryptJson(data), '{}', req.user.id, now(), now());
  audit(req, 'connection.created', { workspaceId: ws, targetType: 'connection', targetId: id, meta: { connector: c.id, name } });
  res.status(201).json({ connection: serialize(getDb().prepare('SELECT * FROM connections WHERE id = ?').get(id), { withData: true }) });
}));

r.get('/:id', wrap(async (req, res) => res.json({ connection: serialize(load(req, req.params.id), { withData: true }) })));

r.patch('/:id', wrap(async (req, res) => {
  const row = load(req, req.params.id, 'editor', 'connections:write');
  const c = getConnector(row.connector);
  const cur = decryptJson(row.data_enc);
  const upd = cleanData(c, req.body.data || {});
  const next = { ...cur, ...upd };
  // Changing the OAuth client invalidates tokens.
  if ((upd.clientId && upd.clientId !== cur.clientId) || (upd.clientSecret && upd.clientSecret !== cur.clientSecret)) for (const k of TOKEN_KEYS) delete next[k];
  getDb().prepare('UPDATE connections SET name = ?, data_enc = ?, status = ?, updated_at = ? WHERE id = ?').run(req.body.name ? str(req.body.name, 'name', { max: 100 }) : row.name, encryptJson(next), Object.keys(upd).length ? 'untested' : row.status, now(), row.id);
  audit(req, 'connection.updated', { workspaceId: row.workspace_id, targetType: 'connection', targetId: row.id });
  res.json({ connection: serialize(getDb().prepare('SELECT * FROM connections WHERE id = ?').get(row.id), { withData: true }) });
}));

r.delete('/:id', wrap(async (req, res) => {
  const row = load(req, req.params.id, 'editor', 'connections:write');
  const users = getDb().prepare('SELECT name, definition FROM workflows WHERE workspace_id = ?').all(row.workspace_id).filter((w) => j(w.definition, { nodes: [] }).nodes.some((n) => n.credentialId === row.id)).map((w) => w.name);
  if (users.length && !req.body?.force && req.query.force !== 'true') throw new HttpError(409, `Used by: ${users.join(', ')}. Remove it from those workflows first (or force delete).`);
  getDb().prepare('DELETE FROM connections WHERE id = ?').run(row.id);
  audit(req, 'connection.deleted', { workspaceId: row.workspace_id, targetType: 'connection', targetId: row.id, meta: { name: row.name } });
  res.json({ ok: true });
}));

r.post('/:id/test', wrap(async (req, res) => {
  const row = load(req, req.params.id, 'editor', 'connections:write');
  const c = getConnector(row.connector);
  if (!c.auth?.test) return res.json({ ok: true, message: 'This connector has no automatic test — it will be verified on first use.' });
  try {
    const r2 = await c.auth.test(decryptJson(row.data_enc), { http: { request, requestOk } });
    getDb().prepare("UPDATE connections SET status = 'ok', last_tested_at = ?, last_error = NULL, meta = ? WHERE id = ?").run(now(), JSON.stringify({ ...j(row.meta, {}), ...(r2 || {}) }), row.id);
    res.json({ ok: true, ...r2 });
  } catch (e) {
    getDb().prepare("UPDATE connections SET status = 'error', last_tested_at = ?, last_error = ? WHERE id = ?").run(now(), e.message.slice(0, 500), row.id);
    res.status(200).json({ ok: false, error: e.message });
  }
}));

r.post('/:id/oauth/start', wrap(async (req, res) => {
  if (req.apiKey) throw new HttpError(403, 'OAuth authorization must be done in the browser');
  const row = load(req, req.params.id, 'editor', 'connections:write');
  const c = getConnector(row.connector);
  if (!c.auth?.oauth2) throw new HttpError(400, 'Not an OAuth connector');
  const cred = decryptJson(row.data_enc);
  if (!cred.clientId) throw new HttpError(400, 'Save the OAuth client ID (and secret) first');
  const state = randomToken(24); const { verifier, challenge } = pkcePair();
  getDb().prepare('INSERT INTO oauth_states (state, connection_id, user_id, verifier, created_at) VALUES (?,?,?,?,?)').run(state, row.id, req.user.id, verifier, now());
  res.json({ url: buildAuthorizeUrl(c.auth.oauth2, cred, state, challenge), redirectUri: callbackUrl() });
}));

export default r;
