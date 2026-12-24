// Custom apps: OpenAPI imports (any editor, per workspace or shared by an admin) and Activepieces pieces (instance admins).
import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { getDb, now, j } from '../db.js';
import { config } from '../config.js';
import { uid, decryptJson } from '../crypto.js';
import { requireUser, wsAccess, HttpError } from '../auth.js';
import { audit } from '../audit.js';
import { wrap } from './util.js';
import { request } from '../lib/http.js';
import { getConnector, catalog } from '../connectors/registry.js';
import { registerRow, unregisterCustom } from '../connectors/custom/index.js';
import { parseSpec, analyze, finalizeDefinition } from '../connectors/custom/openapi.js';
import * as pieces from '../connectors/custom/pieces.js';

const r = Router();
r.use(requireUser);

const db = () => getDb();
const adminOnly = (req) => { if (!req.user?.is_admin || req.apiKey) throw new HttpError(403, 'Only instance admins (signed in, not via API key) can manage shared apps and Activepieces pieces'); };
const slugify = (s) => String(s || 'api').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'api';

function serializeRow(row) {
  const def = j(row.definition, {});
  const loaded = getConnector(row.id);
  return {
    id: row.id, kind: row.kind, name: row.name, slug: row.slug, source: row.source, version: row.version, shared: !row.workspace_id, workspaceId: row.workspace_id,
    enabled: !!row.enabled, createdAt: row.created_at, updatedAt: row.updated_at, loaded: !!loaded,
    actions: row.kind === 'openapi' ? def.operations?.length : def.meta?.actions?.length,
    triggers: row.kind === 'activepieces' ? def.meta?.triggers?.length || 0 : 0,
    auth: row.kind === 'openapi' ? def.auth?.type : (def.meta?.auth || []).map((a) => a.type),
    baseUrl: def.baseUrl, warnings: def.warnings || [], description: row.kind === 'openapi' ? def.description : def.meta?.description,
  };
}

// Workflows (optionally in one workspace) that use any action of a custom connector.
function usage(connectorId, workspaceId) {
  const rows = workspaceId ? db().prepare('SELECT id, name, workspace_id, definition FROM workflows WHERE workspace_id = ?').all(workspaceId) : db().prepare('SELECT id, name, workspace_id, definition FROM workflows').all();
  return rows.filter((w) => j(w.definition, { nodes: [] }).nodes.some((n) => String(n.type).startsWith(`${connectorId}.`))).map((w) => ({ id: w.id, name: w.name, workspaceId: w.workspace_id }));
}

function loadRow(req, id, role) {
  const row = db().prepare('SELECT * FROM custom_connectors WHERE id = ?').get(id);
  if (!row) throw new HttpError(404, 'Custom app not found');
  if (row.workspace_id) wsAccess(req, row.workspace_id, role, role === 'viewer' ? 'connections:read' : 'connections:write');
  else if (role !== 'viewer') adminOnly(req);
  return row;
}

async function loadSpec(body) {
  if (body.url) {
    let u;
    try { u = new URL(String(body.url)); } catch { throw new HttpError(400, 'Enter a valid URL for the OpenAPI document'); }
    if (!['http:', 'https:'].includes(u.protocol)) throw new HttpError(400, 'The OpenAPI URL must be http(s)');
    let res;
    try { res = await request({ url: u.toString(), responseType: 'text', headers: { accept: 'application/json, application/yaml, text/yaml, */*' }, timeoutMs: 20000 }); }
    catch (e) { throw new HttpError(e.code === 'EGRESS_BLOCKED' ? 403 : 502, `Could not download the document: ${e.message}`); }
    if (!res.ok) throw new HttpError(502, `Downloading the document returned HTTP ${res.status}`);
    return { doc: parseSpec(res.body), source: u.toString() };
  }
  if (body.spec) return { doc: parseSpec(typeof body.spec === 'string' ? body.spec : JSON.stringify(body.spec)), source: body.fileName ? `file: ${String(body.fileName).slice(0, 120)}` : 'pasted document' };
  throw new HttpError(400, 'Provide the OpenAPI document as a URL, an uploaded file or pasted text');
}
const asHttp = (e) => (e instanceof HttpError ? e : new HttpError(e.status || 400, e.message));

// ---- list ----
r.get('/', wrap(async (req, res) => {
  const ws = req.query.workspaceId || req.apiKey?.workspace_id;
  wsAccess(req, ws, 'viewer', 'connections:read');
  const rows = db().prepare('SELECT * FROM custom_connectors WHERE workspace_id = ? OR workspace_id IS NULL ORDER BY name').all(ws);
  res.json({ apps: rows.map((row) => ({ ...serializeRow(row), usedBy: usage(row.id, ws).length })), canManageShared: !!req.user?.is_admin && !req.apiKey, piecesInstall: config.piecesInstall !== 'disabled' });
}));

// ---- OpenAPI ----
r.post('/openapi/preview', wrap(async (req, res) => {
  wsAccess(req, req.body.workspaceId, 'editor', 'connections:write');
  try {
    const { doc, source } = await loadSpec(req.body);
    const a = analyze(doc, { sourceUrl: req.body.url });
    res.json({ source, title: a.title, apiVersion: a.apiVersion, description: a.description, specVersion: a.specVersion, servers: a.servers, baseUrl: a.baseUrl,
      auth: a.auth, authOptions: a.authOptions, testOperation: a.testOperation, warnings: a.warnings,
      operations: a.operations.map((o) => ({ id: o.id, method: o.method, path: o.path, summary: o.summary, tag: o.tag, deprecated: o.deprecated, inputs: o.params.length + (o.body?.fields?.length || (o.body ? 1 : 0)) })) });
  } catch (e) { throw asHttp(e); }
}));

function saveOpenApi(req, { row, workspaceId, shared }) {
  return (async () => {
    let def; let source;
    try {
      const loaded = await loadSpec(req.body);
      source = loaded.source;
      def = finalizeDefinition(analyze(loaded.doc, { sourceUrl: req.body.url }), { include: req.body.include, baseUrl: req.body.baseUrl, auth: req.body.auth, name: req.body.name });
    } catch (e) { throw asHttp(e); }
    if (def.baseUrl && !/^https?:\/\//.test(def.baseUrl)) throw new HttpError(400, 'Base URL must start with http:// or https://');
    const t = now();
    if (row) {
      db().prepare('UPDATE custom_connectors SET name = ?, source = ?, version = ?, definition = ?, updated_at = ? WHERE id = ?').run(def.title, source, def.apiVersion, JSON.stringify(def), t, row.id);
      return db().prepare('SELECT * FROM custom_connectors WHERE id = ?').get(row.id);
    }
    const scopeWs = shared ? null : workspaceId;
    let slug = slugify(def.title);
    for (let i = 2; db().prepare("SELECT 1 FROM custom_connectors WHERE IFNULL(workspace_id, '') = ? AND kind = 'openapi' AND slug = ?").get(scopeWs || '', slug); i++) slug = `${slugify(def.title)}-${i}`;
    const id = uid('oa_').toLowerCase();
    db().prepare('INSERT INTO custom_connectors (id, workspace_id, kind, slug, name, source, version, definition, enabled, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,1,?,?,?)')
      .run(id, scopeWs, 'openapi', slug, def.title, source, def.apiVersion, JSON.stringify(def), req.user.id, t, t);
    return db().prepare('SELECT * FROM custom_connectors WHERE id = ?').get(id);
  })();
}

r.post('/openapi', wrap(async (req, res) => {
  const ws = req.body.workspaceId;
  wsAccess(req, ws, 'editor', 'connections:write');
  const shared = !!req.body.shared;
  if (shared) adminOnly(req);
  const row = await saveOpenApi(req, { workspaceId: ws, shared });
  if (!registerRow(row)) throw new HttpError(500, 'The app was saved but could not be loaded — check the server log');
  audit(req, 'custom_app.imported', { workspaceId: ws, targetType: 'custom_connector', targetId: row.id, meta: { name: row.name, shared, operations: j(row.definition).operations.length } });
  res.status(201).json({ app: serializeRow(row), connector: catalog(ws).find((c) => c.id === row.id) });
}));

r.put('/:id/openapi', wrap(async (req, res) => {
  const row = loadRow(req, req.params.id, 'editor');
  if (row.kind !== 'openapi') throw new HttpError(400, 'Only OpenAPI apps can be re-imported');
  const before = new Set(j(row.definition).operations.map((o) => o.id));
  const updated = await saveOpenApi(req, { row });
  registerRow(updated);
  const after = new Set(j(updated.definition).operations.map((o) => o.id));
  const removed = [...before].filter((x) => !after.has(x));
  const broken = removed.length ? usage(row.id).filter((w) => j(db().prepare('SELECT definition FROM workflows WHERE id = ?').get(w.id).definition).nodes.some((n) => removed.includes(String(n.type).split('.')[1]))) : [];
  audit(req, 'custom_app.reimported', { workspaceId: row.workspace_id, targetType: 'custom_connector', targetId: row.id, meta: { removed } });
  res.json({ app: serializeRow(updated), removedOperations: removed, affectedWorkflows: broken });
}));

r.patch('/:id', wrap(async (req, res) => {
  const row = loadRow(req, req.params.id, 'editor');
  const enabled = req.body.enabled === undefined ? row.enabled : (req.body.enabled ? 1 : 0);
  const name = req.body.name ? String(req.body.name).slice(0, 80) : row.name;
  let def = j(row.definition);
  if (row.kind === 'openapi' && req.body.name) def = { ...def, title: name };
  db().prepare('UPDATE custom_connectors SET enabled = ?, name = ?, definition = ?, updated_at = ? WHERE id = ?').run(enabled, name, JSON.stringify(def), now(), row.id);
  const updated = db().prepare('SELECT * FROM custom_connectors WHERE id = ?').get(row.id);
  registerRow(updated);
  audit(req, 'custom_app.updated', { workspaceId: row.workspace_id, targetType: 'custom_connector', targetId: row.id, meta: { enabled: !!enabled, name } });
  res.json({ app: serializeRow(updated) });
}));

r.delete('/:id', wrap(async (req, res) => {
  const row = loadRow(req, req.params.id, 'editor');
  const used = usage(row.id, row.workspace_id || undefined);
  if (used.length && req.query.force !== 'true') throw new HttpError(409, `${used.length} workflow(s) use this app: ${used.slice(0, 5).map((w) => w.name).join(', ')}. Remove those steps first, or delete anyway with force.`, used);
  db().prepare('DELETE FROM custom_connectors WHERE id = ?').run(row.id);
  unregisterCustom(row.id);
  if (row.kind === 'activepieces') {
    const dir = j(row.definition).dir;
    if (dir && path.resolve(dir).startsWith(path.resolve(config.piecesDir) + path.sep)) fs.rmSync(dir, { recursive: true, force: true });
  }
  audit(req, 'custom_app.deleted', { workspaceId: row.workspace_id, targetType: 'custom_connector', targetId: row.id, meta: { name: row.name, kind: row.kind } });
  res.json({ ok: true });
}));

// ---- Activepieces ----
r.get('/pieces', wrap(async (req, res) => {
  adminOnly(req);
  const rows = db().prepare("SELECT * FROM custom_connectors WHERE kind = 'activepieces' ORDER BY name").all();
  const enabled = new Set(rows.map((x) => x.source));
  res.json({ installed: rows.map((row) => ({ ...serializeRow(row), usedBy: usage(row.id).length })), onDisk: pieces.listOnDisk().filter((p) => !enabled.has(`${p.pkg}@${p.version}`)),
    installEnabled: config.piecesInstall !== 'disabled', allow: config.piecesAllow, registry: config.npmRegistry || 'https://registry.npmjs.org (npm default)' });
}));

r.post('/pieces', wrap(async (req, res) => {
  adminOnly(req);
  const pkg = String(req.body.package || '').trim(); const version = String(req.body.version || '').trim();
  try { pieces.validatePackage(pkg, version); } catch (e) { throw asHttp(e); }
  let dir = pieces.findInstalled(pkg, version);
  if (!dir) { try { dir = await pieces.npmInstall(pkg, version); } catch (e) { throw new HttpError(e.status || 502, e.message); } }
  let meta;
  try { meta = await pieces.describePackage(pkg, version, dir); } catch (e) { throw new HttpError(422, `${pkg}@${version} could not be loaded as an Activepieces piece: ${e.message}`); }
  if (!meta.actions?.length) throw new HttpError(422, `${pkg} has no actions ForxFlow can run (it may only contain triggers)`);
  const id = pieces.connectorIdOf(pkg);
  const def = { pkg, version, dir, meta };
  const t = now();
  const existing = db().prepare('SELECT * FROM custom_connectors WHERE id = ?').get(id);
  if (existing) db().prepare('UPDATE custom_connectors SET name = ?, source = ?, version = ?, definition = ?, enabled = 1, updated_at = ? WHERE id = ?').run(meta.displayName, `${pkg}@${version}`, version, JSON.stringify(def), t, id);
  else db().prepare('INSERT INTO custom_connectors (id, workspace_id, kind, slug, name, source, version, definition, enabled, created_by, created_at, updated_at) VALUES (?,NULL,?,?,?,?,?,?,1,?,?,?)')
    .run(id, 'activepieces', pieces.slugOf(pkg), meta.displayName, `${pkg}@${version}`, version, JSON.stringify(def), req.user.id, t, t);
  const row = db().prepare('SELECT * FROM custom_connectors WHERE id = ?').get(id);
  if (!registerRow(row)) throw new HttpError(500, 'The piece was installed but could not be loaded — check the server log');
  audit(req, existing ? 'piece.upgraded' : 'piece.installed', { targetType: 'custom_connector', targetId: id, meta: { package: pkg, version, previous: existing?.version } });
  res.status(existing ? 200 : 201).json({ app: serializeRow(row), upgradedFrom: existing?.version || null });
}));

r.post('/:id/options', wrap(async (req, res) => {
  const ws = req.body.workspaceId;
  wsAccess(req, ws, 'editor', 'workflows:write');
  const row = db().prepare('SELECT * FROM custom_connectors WHERE id = ?').get(req.params.id);
  if (!row || (row.workspace_id && row.workspace_id !== ws) || row.kind !== 'activepieces') throw new HttpError(404, 'Piece not found');
  let credential = null;
  if (req.body.connectionId) {
    const con = db().prepare('SELECT * FROM connections WHERE id = ? AND workspace_id = ?').get(req.body.connectionId, ws);
    if (!con || con.connector !== row.id) throw new HttpError(400, 'Choose a connection for this app first');
    credential = decryptJson(con.data_enc);
  }
  try {
    const out = await pieces.pieceOptions(row, { action: String(req.body.action), prop: String(req.body.prop), credential, params: req.body.params || {}, search: req.body.search, workspaceId: ws });
    res.json(out);
  } catch (e) { throw new HttpError(422, `Could not load options: ${e.message}`); }
}));

export default r;
