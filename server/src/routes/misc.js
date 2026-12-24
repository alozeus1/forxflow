// Connectors catalog, templates, variables, data store, API keys, audit log, OAuth callback, meta.
import { Router } from 'express';
import { getDb, now, j } from '../db.js';
import { config } from '../config.js';
import { uid, encrypt, decrypt, decryptJson, encryptJson } from '../crypto.js';
import { requireUser, wsAccess, HttpError, createApiKey, validateScopes, SCOPES, membership } from '../auth.js';
import { audit } from '../audit.js';
import { wrap, str, serializeWorkflow } from './util.js';
import { catalog, getConnector } from '../connectors/registry.js';
import { TEMPLATES, installTemplate } from '../templates.js';
import { exchangeCode } from '../lib/oauth2.js';
import { datastoreApi } from '../engine/datastore.js';
import { queueStats } from '../engine/queue.js';

export const api = Router();
api.use(requireUser);

api.get('/connectors', wrap(async (req, res) => {
  const ws = req.query.workspaceId || req.apiKey?.workspace_id;
  if (ws) wsAccess(req, ws, 'viewer');
  res.json({ connectors: catalog(ws || undefined) });
}));
api.get('/meta', (req, res) => res.json({
  version: process.env.npm_package_version || '1.0.0', publicUrl: config.publicUrl, webhookBase: `${config.publicUrl}/webhook/`, mcpUrl: `${config.publicUrl}/mcp`,
  oauthCallbackUrl: `${config.publicUrl}/oauth/callback`, scopes: SCOPES, codeNode: config.codeNode, egress: { allowPrivate: config.egressAllowPrivate, allowHosts: config.egressAllowHosts },
  companyName: getDb().prepare("SELECT value FROM settings WHERE key = 'company_name'").get()?.value || 'Web Forx Technology Limited', queue: queueStats(),
}));

// ---- templates ----
api.get('/templates', (req, res) => res.json({ templates: TEMPLATES.map(({ build, ...t }) => t) }));
api.post('/templates/:id/install', wrap(async (req, res) => {
  wsAccess(req, req.body.workspaceId, 'editor', 'workflows:write');
  const wf = installTemplate(req.params.id, req.body.workspaceId, req.user.id);
  if (!wf) throw new HttpError(404, 'Template not found');
  audit(req, 'template.installed', { workspaceId: req.body.workspaceId, targetType: 'workflow', targetId: wf.id, meta: { template: req.params.id } });
  res.status(201).json({ workflow: serializeWorkflow(wf) });
}));

// ---- variables ----
const KEY_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
api.get('/variables', wrap(async (req, res) => {
  const ws = req.query.workspaceId || req.apiKey?.workspace_id; wsAccess(req, ws, 'viewer', 'variables:read');
  res.json({ variables: getDb().prepare('SELECT * FROM variables WHERE workspace_id = ? ORDER BY key').all(ws).map((v) => ({ id: v.id, key: v.key, isSecret: !!v.is_secret, value: v.is_secret ? null : decrypt(v.value_enc), updatedAt: v.updated_at })) });
}));
api.post('/variables', wrap(async (req, res) => {
  const ws = req.body.workspaceId || req.apiKey?.workspace_id; wsAccess(req, ws, 'editor', 'variables:write');
  const key = String(req.body.key || '').trim().toUpperCase();
  if (!KEY_RE.test(key)) throw new HttpError(400, 'Key must be UPPER_SNAKE_CASE (A-Z, 0-9, _), max 64 chars');
  const value = String(req.body.value ?? ''); if (value.length > 20000) throw new HttpError(400, 'Value too long');
  getDb().prepare(`INSERT INTO variables (id, workspace_id, key, value_enc, is_secret, created_at, updated_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(workspace_id, key) DO UPDATE SET value_enc = excluded.value_enc, is_secret = excluded.is_secret, updated_at = excluded.updated_at`).run(uid('var_'), ws, key, encrypt(value), req.body.isSecret ? 1 : 0, now(), now());
  audit(req, 'variable.set', { workspaceId: ws, targetType: 'variable', targetId: key, meta: { secret: !!req.body.isSecret } });
  res.status(201).json({ ok: true, key });
}));
api.delete('/variables/:id', wrap(async (req, res) => {
  const v = getDb().prepare('SELECT * FROM variables WHERE id = ?').get(req.params.id); if (!v) throw new HttpError(404, 'Not found');
  wsAccess(req, v.workspace_id, 'editor', 'variables:write');
  getDb().prepare('DELETE FROM variables WHERE id = ?').run(v.id);
  audit(req, 'variable.deleted', { workspaceId: v.workspace_id, targetType: 'variable', targetId: v.key });
  res.json({ ok: true });
}));

// ---- data store ----
api.get('/datastore/tables', wrap(async (req, res) => {
  const ws = req.query.workspaceId || req.apiKey?.workspace_id; wsAccess(req, ws, 'viewer', 'datastore:read');
  res.json({ tables: getDb().prepare('SELECT t.*, (SELECT COUNT(*) FROM datastore_rows r WHERE r.table_id = t.id) AS rows FROM datastore_tables t WHERE workspace_id = ? ORDER BY name').all(ws).map((t) => ({ id: t.id, name: t.name, rows: t.rows, createdAt: t.created_at })) });
}));
api.get('/datastore/:table/rows', wrap(async (req, res) => {
  const ws = req.query.workspaceId || req.apiKey?.workspace_id; wsAccess(req, ws, 'viewer', 'datastore:read');
  res.json({ rows: datastoreApi(ws).list(req.params.table, Math.min(Number(req.query.limit) || 100, 1000), Number(req.query.offset) || 0) });
}));
api.put('/datastore/:table/rows/:key', wrap(async (req, res) => {
  const ws = req.body.workspaceId || req.apiKey?.workspace_id; wsAccess(req, ws, 'editor', 'datastore:write');
  if (!req.body.data || typeof req.body.data !== 'object') throw new HttpError(400, 'data object required');
  res.json({ row: datastoreApi(ws).set(req.params.table, req.params.key, req.body.data, req.body.merge !== false) });
}));
api.delete('/datastore/:table/rows/:key', wrap(async (req, res) => {
  const ws = req.query.workspaceId || req.apiKey?.workspace_id; wsAccess(req, ws, 'editor', 'datastore:write');
  res.json({ deleted: datastoreApi(ws).delete(req.params.table, req.params.key) });
}));

// ---- API keys ----
api.get('/api-keys', wrap(async (req, res) => {
  if (req.apiKey) throw new HttpError(403, 'Manage API keys from the dashboard');
  const rows = getDb().prepare('SELECT k.*, w.name AS ws_name FROM api_keys k JOIN workspaces w ON w.id = k.workspace_id WHERE k.user_id = ? ORDER BY k.created_at DESC').all(req.user.id);
  res.json({ keys: rows.map((k) => ({ id: k.id, name: k.name, prefix: `ffk_${k.prefix}_…`, workspaceId: k.workspace_id, workspaceName: k.ws_name, scopes: j(k.scopes, []), createdAt: k.created_at, lastUsedAt: k.last_used_at, useCount: k.use_count, expiresAt: k.expires_at, revoked: !!k.revoked_at })) });
}));
api.post('/api-keys', wrap(async (req, res) => {
  if (req.apiKey) throw new HttpError(403, 'API keys cannot create API keys');
  const ws = req.body.workspaceId; const role = wsAccess(req, ws, 'viewer');
  const scopes = req.body.scopes; validateScopes(scopes, role);
  const days = req.body.expiresInDays ? Math.min(Number(req.body.expiresInDays), 3650) : null;
  const k = createApiKey({ userId: req.user.id, workspaceId: ws, name: str(req.body.name, 'name', { max: 80 }), scopes, expiresInDays: days });
  audit(req, 'api_key.created', { workspaceId: ws, targetType: 'api_key', targetId: k.id, meta: { scopes } });
  res.status(201).json({ id: k.id, token: k.token, note: 'Copy this token now — it will not be shown again.' });
}));
api.delete('/api-keys/:id', wrap(async (req, res) => {
  if (req.apiKey) throw new HttpError(403, 'Manage API keys from the dashboard');
  const k = getDb().prepare('SELECT * FROM api_keys WHERE id = ?').get(req.params.id);
  if (!k || (k.user_id !== req.user.id && !req.user.is_admin)) throw new HttpError(404, 'Not found');
  getDb().prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?').run(now(), k.id);
  audit(req, 'api_key.revoked', { workspaceId: k.workspace_id, targetType: 'api_key', targetId: k.id });
  res.json({ ok: true });
}));

// ---- audit ----
api.get('/audit', wrap(async (req, res) => {
  const ws = req.query.workspaceId;
  if (ws) wsAccess(req, ws, 'admin'); else if (!req.user.is_admin || req.apiKey) throw new HttpError(403, 'Instance admin required');
  const rows = getDb().prepare(`SELECT a.*, u.name AS user_name, u.email AS user_email FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
    ${ws ? 'WHERE a.workspace_id = ?' : ''} ORDER BY a.id DESC LIMIT ?`).all(...(ws ? [ws] : []), Math.min(Number(req.query.limit) || 200, 1000));
  res.json({ events: rows.map((a) => ({ id: a.id, ts: a.ts, user: a.user_name ? `${a.user_name} <${a.user_email}>` : null, workspaceId: a.workspace_id, action: a.action, targetType: a.target_type, targetId: a.target_id, ip: a.ip, via: a.via, meta: j(a.meta) })) });
}));

// ---- OAuth callback (browser redirect from provider) ----
export const oauthCallback = wrap(async (req, res) => {
  const db = getDb();
  const st = db.prepare('SELECT * FROM oauth_states WHERE state = ?').get(String(req.query.state || ''));
  const back = (q) => res.redirect(`/app/connections?${new URLSearchParams(q).toString()}`);
  if (!st || st.created_at < now() - 15 * 60000) return back({ oauth: 'error', message: 'Authorization expired — try again' });
  db.prepare('DELETE FROM oauth_states WHERE state = ?').run(st.state);
  if (!req.user || req.user.id !== st.user_id) return back({ oauth: 'error', message: 'Sign in as the user who started the authorization' });
  if (req.query.error) return back({ oauth: 'error', message: String(req.query.error_description || req.query.error) });
  const row = db.prepare('SELECT * FROM connections WHERE id = ?').get(st.connection_id);
  if (!row || !membership(req.user.id, row.workspace_id)) return back({ oauth: 'error', message: 'Connection not found' });
  const c = getConnector(row.connector);
  try {
    const cred = await exchangeCode(c.auth.oauth2, decryptJson(row.data_enc), String(req.query.code || ''), st.verifier);
    db.prepare("UPDATE connections SET data_enc = ?, status = 'ok', last_error = NULL, updated_at = ? WHERE id = ?").run(encryptJson(cred), now(), row.id);
    audit(req, 'connection.authorized', { workspaceId: row.workspace_id, targetType: 'connection', targetId: row.id });
    back({ oauth: 'success', connectionId: row.id });
  } catch (e) {
    db.prepare("UPDATE connections SET status = 'error', last_error = ? WHERE id = ?").run(e.message.slice(0, 500), row.id);
    back({ oauth: 'error', message: e.message.slice(0, 200) });
  }
});
