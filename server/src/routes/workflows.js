import { Router } from 'express';
import { getDb, now, j } from '../db.js';
import { uid } from '../crypto.js';
import { requireUser, wsAccess, HttpError } from '../auth.js';
import { audit } from '../audit.js';
import { wrap, str, loadWorkflow, serializeWorkflow, webhookUrls } from './util.js';
import { normalizeDefinition, validateDefinition } from '../engine/validate.js';
import { syncWorkflowTriggers, stopWorkflowTriggers, runPoll } from '../engine/triggers.js';
import { enqueue, waitForExecution } from '../engine/queue.js';
import { getNodeType } from '../connectors/registry.js';
import { listenForTest } from './hooks.js';

const r = Router();
r.use(requireUser);

const cleanSettings = (s = {}) => ({
  timeoutSec: s.timeoutSec ? Math.min(Number(s.timeoutSec), 86400) : undefined,
  errorWorkflowId: s.errorWorkflowId || undefined,
  saveData: ['all', 'errors'].includes(s.saveData) ? s.saveData : 'all',
  timezone: s.timezone || undefined,
  mcpEnabled: s.mcpEnabled !== false,
  mcpDescription: s.mcpDescription ? String(s.mcpDescription).slice(0, 1000) : undefined,
});

function saveVersion(wf, userId, note = '') {
  getDb().prepare('INSERT OR IGNORE INTO workflow_versions (id, workflow_id, version, name, definition, settings, note, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(uid('ver_'), wf.id, wf.version, wf.name, wf.definition, wf.settings, note, userId, now());
}

export function createWorkflow({ workspaceId, name, description = '', definition, settings = {}, tags = [], userId }) {
  const db = getDb();
  const def = normalizeDefinition(definition || { nodes: [{ id: 'trigger', type: 'core.manual', name: 'Start', position: { x: 80, y: 200 }, params: { sampleInput: { hello: 'world' } } }], edges: [] });
  const id = uid('wf_');
  db.prepare('INSERT INTO workflows (id, workspace_id, name, description, active, definition, settings, tags, version, created_by, updated_by, created_at, updated_at) VALUES (?,?,?,?,0,?,?,?,1,?,?,?,?)')
    .run(id, workspaceId, name, description, JSON.stringify(def), JSON.stringify(cleanSettings(settings)), JSON.stringify(tags), userId, userId, now(), now());
  const wf = db.prepare('SELECT * FROM workflows WHERE id = ?').get(id);
  saveVersion(wf, userId, 'Created');
  syncWorkflowTriggers(wf);
  return wf;
}

r.get('/', wrap(async (req, res) => {
  const ws = req.query.workspaceId || req.apiKey?.workspace_id;
  wsAccess(req, ws, 'viewer', 'workflows:read');
  const q = `%${String(req.query.q || '').toLowerCase()}%`;
  const rows = getDb().prepare(`SELECT w.*, (SELECT status FROM executions e WHERE e.workflow_id = w.id ORDER BY created_at DESC LIMIT 1) AS last_status,
      (SELECT created_at FROM executions e WHERE e.workflow_id = w.id ORDER BY created_at DESC LIMIT 1) AS last_run
    FROM workflows w WHERE workspace_id = ? AND (lower(name) LIKE ? OR lower(description) LIKE ? OR lower(tags) LIKE ?) ORDER BY updated_at DESC`).all(ws, q, q, q);
  res.json({ workflows: rows.map((w) => ({ ...serializeWorkflow(w, { full: false }), lastStatus: w.last_status, lastRunAt: w.last_run })) });
}));

r.post('/validate', wrap(async (req, res) => res.json(validateDefinition(normalizeDefinition(req.body.definition), req.body.workspaceId || req.apiKey?.workspace_id || undefined))));

r.post('/', wrap(async (req, res) => {
  const ws = req.body.workspaceId || req.apiKey?.workspace_id;
  wsAccess(req, ws, 'editor', 'workflows:write');
  const name = str(req.body.name, 'name', { max: 120 });
  const def = normalizeDefinition(req.body.definition);
  const v = validateDefinition(def, ws);
  if (def.nodes.length && v.errors.some((e) => /Unknown node type|cycle|not available in this workspace/.test(e.message))) throw new HttpError(400, 'Invalid workflow', v.errors);
  const wf = createWorkflow({ workspaceId: ws, name, description: String(req.body.description || '').slice(0, 1000), definition: req.body.definition, settings: req.body.settings, tags: Array.isArray(req.body.tags) ? req.body.tags.slice(0, 20).map(String) : [], userId: req.user.id });
  audit(req, 'workflow.created', { workspaceId: ws, targetType: 'workflow', targetId: wf.id, meta: { name } });
  res.status(201).json({ workflow: serializeWorkflow(wf), validation: v });
}));

r.post('/import', wrap(async (req, res) => {
  const ws = req.body.workspaceId || req.apiKey?.workspace_id;
  wsAccess(req, ws, 'editor', 'workflows:write');
  const data = typeof req.body.data === 'string' ? JSON.parse(req.body.data) : req.body.data;
  if (!data?.definition) throw new HttpError(400, 'Expected an exported ForxFlow workflow ({ name, definition })');
  // Imported workflows never carry credentials or webhook tokens from elsewhere.
  for (const n of data.definition.nodes || []) { delete n.credentialId; if (n.params) delete n.params.token; }
  const wf = createWorkflow({ workspaceId: ws, name: String(data.name || 'Imported workflow').slice(0, 120), description: data.description || '', definition: data.definition, settings: data.settings, tags: data.tags || [], userId: req.user.id });
  audit(req, 'workflow.imported', { workspaceId: ws, targetType: 'workflow', targetId: wf.id });
  res.status(201).json({ workflow: serializeWorkflow(wf) });
}));

r.get('/:id', wrap(async (req, res) => {
  const { wf, role } = loadWorkflow(req, req.params.id);
  res.json({ workflow: serializeWorkflow(wf), role, webhooks: webhookUrls(j(wf.definition)), validation: validateDefinition(j(wf.definition), wf.workspace_id) });
}));

r.put('/:id', wrap(async (req, res) => {
  const { wf } = loadWorkflow(req, req.params.id, 'editor', 'workflows:write');
  const db = getDb();
  if (req.body.expectedVersion && Number(req.body.expectedVersion) !== wf.version) throw new HttpError(409, `Workflow was changed by someone else (now v${wf.version}). Reload to get the latest version.`);
  const def = req.body.definition ? normalizeDefinition(req.body.definition) : j(wf.definition);
  const v = validateDefinition(def, wf.workspace_id);
  if (v.errors.some((e) => /Unknown node type|cycle|not available in this workspace/.test(e.message))) throw new HttpError(400, 'Invalid workflow', v.errors);
  // Connections must belong to this workspace.
  for (const n of def.nodes) if (n.credentialId && !db.prepare('SELECT 1 FROM connections WHERE id = ? AND workspace_id = ?').get(n.credentialId, wf.workspace_id)) n.credentialId = null;
  if (wf.active && !v.valid) throw new HttpError(400, 'Active workflows must stay valid — fix errors or deactivate first', v.errors);
  const name = req.body.name !== undefined ? str(req.body.name, 'name', { max: 120 }) : wf.name;
  const settings = req.body.settings ? cleanSettings(req.body.settings) : j(wf.settings, {});
  if (settings.errorWorkflowId === wf.id) throw new HttpError(400, 'A workflow cannot be its own error workflow');
  db.prepare('UPDATE workflows SET name = ?, description = ?, definition = ?, settings = ?, tags = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?')
    .run(name, req.body.description !== undefined ? String(req.body.description).slice(0, 1000) : wf.description, JSON.stringify(def), JSON.stringify(settings),
      Array.isArray(req.body.tags) ? JSON.stringify(req.body.tags.slice(0, 20).map(String)) : wf.tags, req.user.id, now(), wf.id);
  const updated = db.prepare('SELECT * FROM workflows WHERE id = ?').get(wf.id);
  saveVersion(updated, req.user.id, String(req.body.note || '').slice(0, 200));
  // Keep the version history bounded.
  db.prepare('DELETE FROM workflow_versions WHERE workflow_id = ? AND version < ?').run(wf.id, updated.version - 100);
  syncWorkflowTriggers(updated);
  audit(req, 'workflow.updated', { workspaceId: wf.workspace_id, targetType: 'workflow', targetId: wf.id, meta: { version: updated.version } });
  res.json({ workflow: serializeWorkflow(updated), webhooks: webhookUrls(def), validation: v });
}));

r.delete('/:id', wrap(async (req, res) => {
  const { wf } = loadWorkflow(req, req.params.id, 'editor', 'workflows:write');
  stopWorkflowTriggers(wf.id);
  getDb().prepare('DELETE FROM workflows WHERE id = ?').run(wf.id);
  getDb().prepare('DELETE FROM poll_state WHERE workflow_id = ?').run(wf.id);
  audit(req, 'workflow.deleted', { workspaceId: wf.workspace_id, targetType: 'workflow', targetId: wf.id, meta: { name: wf.name } });
  res.json({ ok: true });
}));

r.post('/:id/activate', wrap(async (req, res) => {
  const { wf } = loadWorkflow(req, req.params.id, 'editor', 'workflows:write');
  const active = req.body.active !== false;
  if (active) {
    const v = validateDefinition(j(wf.definition), wf.workspace_id);
    if (!v.valid) throw new HttpError(400, 'Fix these problems before activating', v.errors);
    const blocking = v.warnings.filter((w) => /is required|no connection selected/.test(w.message));
    if (blocking.length) throw new HttpError(400, 'Complete the required settings before activating', blocking);
  }
  getDb().prepare('UPDATE workflows SET active = ?, updated_at = ? WHERE id = ?').run(active ? 1 : 0, now(), wf.id);
  const updated = getDb().prepare('SELECT * FROM workflows WHERE id = ?').get(wf.id);
  syncWorkflowTriggers(updated);
  audit(req, active ? 'workflow.activated' : 'workflow.deactivated', { workspaceId: wf.workspace_id, targetType: 'workflow', targetId: wf.id });
  res.json({ workflow: serializeWorkflow(updated, { full: false }) });
}));

// Run a workflow now (editor test run, REST API, MCP). Uses a manual/subworkflow trigger unless nodeId is given.
export async function runWorkflowNow({ wf, input, nodeId, wait = true, timeoutMs = 60000, mode = 'manual', userId }) {
  const def = j(wf.definition);
  const v = validateDefinition(def, wf.workspace_id);
  if (!v.valid) throw new HttpError(400, 'Workflow has errors', v.errors);
  let trig = nodeId ? def.nodes.find((n) => n.id === nodeId) : def.nodes.find((n) => n.type === 'core.manual') || def.nodes.find((n) => n.type === 'core.subworkflow') || def.nodes.find((n) => getNodeType(n.type)?.def.kind === 'trigger');
  if (!trig) throw new HttpError(400, 'No trigger to start from');
  let items = input;
  if (items === undefined || items === null) items = trig.type === 'core.manual' && trig.params?.sampleInput ? (typeof trig.params.sampleInput === 'string' ? JSON.parse(trig.params.sampleInput || '{}') : trig.params.sampleInput) : {};
  if (!Array.isArray(items)) items = [items];
  const execId = enqueue({ workflow: wf, triggerNodeId: trig.id, items, mode, userId });
  if (!wait) return { executionId: execId, status: 'queued' };
  const out = await waitForExecution(execId, Math.min(Number(timeoutMs) || 60000, 300000));
  return { executionId: execId, status: out.status, result: (out.result || []).map((i) => i.json), error: out.error || null };
}

r.post('/:id/run', wrap(async (req, res) => {
  const { wf } = loadWorkflow(req, req.params.id, 'operator', 'workflows:run');
  const out = await runWorkflowNow({ wf, input: req.body.input, nodeId: req.body.nodeId, wait: req.body.wait !== false, timeoutMs: req.body.timeoutMs, mode: req.apiKey ? 'api' : 'manual', userId: req.user.id });
  audit(req, 'workflow.run', { workspaceId: wf.workspace_id, targetType: 'workflow', targetId: wf.id, meta: { executionId: out.executionId } });
  res.status(out.status === 'queued' ? 202 : 200).json(out);
}));

r.post('/:id/test-trigger', wrap(async (req, res) => {
  const { wf } = loadWorkflow(req, req.params.id, 'editor', 'workflows:write');
  const node = j(wf.definition).nodes.find((n) => n.id === req.body.nodeId);
  if (!node) throw new HttpError(404, 'Node not found — save the workflow first');
  const nt = getNodeType(node.type);
  if (nt?.def.triggerKind === 'webhook') {
    const r2 = await listenForTest(node.params.token, Math.min(Number(req.body.timeoutMs) || 60000, 120000));
    return res.json(r2);
  }
  if (nt?.def.triggerKind === 'poll') {
    const out = await runPoll(wf.id, node.id, { dryRun: true });
    if (out.error) throw new HttpError(400, out.error);
    return res.json({ ok: true, message: 'Connection works. New items will start the workflow once it is active.', state: out.state });
  }
  throw new HttpError(400, 'This trigger type has nothing to test — use "Run"');
}));

r.post('/:id/duplicate', wrap(async (req, res) => {
  const { wf } = loadWorkflow(req, req.params.id, 'viewer', 'workflows:read');
  const target = req.body.workspaceId || wf.workspace_id;
  wsAccess(req, target, 'editor', 'workflows:write');
  const def = j(wf.definition);
  for (const n of def.nodes) { if (n.params?.token) delete n.params.token; if (target !== wf.workspace_id) delete n.credentialId; }
  const copy = createWorkflow({ workspaceId: target, name: String(req.body.name || `${wf.name} (copy)`).slice(0, 120), description: wf.description, definition: def, settings: { ...j(wf.settings, {}), errorWorkflowId: target === wf.workspace_id ? j(wf.settings, {}).errorWorkflowId : undefined }, tags: j(wf.tags, []), userId: req.user.id });
  audit(req, 'workflow.duplicated', { workspaceId: target, targetType: 'workflow', targetId: copy.id, meta: { from: wf.id } });
  res.status(201).json({ workflow: serializeWorkflow(copy) });
}));

r.get('/:id/export', wrap(async (req, res) => {
  const { wf } = loadWorkflow(req, req.params.id);
  const def = j(wf.definition);
  for (const n of def.nodes) { delete n.credentialId; if (n.params) delete n.params.token; }
  res.setHeader('content-disposition', `attachment; filename="${wf.name.replace(/[^\w.-]+/g, '_')}.forxflow.json"`);
  res.json({ format: 'forxflow/v1', name: wf.name, description: wf.description, tags: j(wf.tags, []), settings: { ...j(wf.settings, {}), errorWorkflowId: undefined }, definition: def, exportedAt: new Date().toISOString() });
}));

r.get('/:id/versions', wrap(async (req, res) => {
  const { wf } = loadWorkflow(req, req.params.id);
  const rows = getDb().prepare('SELECT v.version, v.name, v.note, v.created_at, u.name AS author FROM workflow_versions v LEFT JOIN users u ON u.id = v.created_by WHERE workflow_id = ? ORDER BY version DESC LIMIT 100').all(wf.id);
  res.json({ versions: rows.map((x) => ({ version: x.version, name: x.name, note: x.note, createdAt: x.created_at, author: x.author })), current: wf.version });
}));

r.get('/:id/versions/:v', wrap(async (req, res) => {
  const { wf } = loadWorkflow(req, req.params.id);
  const v = getDb().prepare('SELECT * FROM workflow_versions WHERE workflow_id = ? AND version = ?').get(wf.id, Number(req.params.v));
  if (!v) throw new HttpError(404, 'Version not found');
  res.json({ version: v.version, name: v.name, definition: j(v.definition), settings: j(v.settings, {}), createdAt: v.created_at });
}));

r.post('/:id/versions/:v/restore', wrap(async (req, res) => {
  const { wf } = loadWorkflow(req, req.params.id, 'editor', 'workflows:write');
  const db = getDb();
  const v = db.prepare('SELECT * FROM workflow_versions WHERE workflow_id = ? AND version = ?').get(wf.id, Number(req.params.v));
  if (!v) throw new HttpError(404, 'Version not found');
  if (wf.active && !validateDefinition(j(v.definition), wf.workspace_id).valid) throw new HttpError(400, 'That version is not valid — deactivate the workflow before restoring it');
  db.prepare('UPDATE workflows SET name = ?, definition = ?, settings = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?').run(v.name, v.definition, v.settings, req.user.id, now(), wf.id);
  const updated = db.prepare('SELECT * FROM workflows WHERE id = ?').get(wf.id);
  saveVersion(updated, req.user.id, `Restored v${v.version}`);
  syncWorkflowTriggers(updated);
  audit(req, 'workflow.restored', { workspaceId: wf.workspace_id, targetType: 'workflow', targetId: wf.id, meta: { from: v.version } });
  res.json({ workflow: serializeWorkflow(updated) });
}));

export default r;
