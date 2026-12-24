import { HttpError, wsAccess } from '../auth.js';
import { getDb, j } from '../db.js';
import { config } from '../config.js';

export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function str(v, name, { required = true, max = 500, min = 0 } = {}) {
  if (v === undefined || v === null || v === '') { if (required) throw new HttpError(400, `${name} is required`); return undefined; }
  if (typeof v !== 'string') throw new HttpError(400, `${name} must be a string`);
  const s = v.trim();
  if (s.length < min) throw new HttpError(400, `${name} must be at least ${min} characters`);
  if (s.length > max) throw new HttpError(400, `${name} must be at most ${max} characters`);
  return s;
}
export const isEmail = (s) => typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) && s.length <= 254;

export function loadWorkflow(req, id, minRole = 'viewer', scope = 'workflows:read') {
  const wf = getDb().prepare('SELECT * FROM workflows WHERE id = ?').get(id);
  if (!wf) throw new HttpError(404, 'Workflow not found');
  const role = wsAccess(req, wf.workspace_id, minRole, scope);
  return { wf, role };
}

export function serializeWorkflow(wf, { full = true } = {}) {
  const def = j(wf.definition, { nodes: [], edges: [] });
  const out = { id: wf.id, workspaceId: wf.workspace_id, name: wf.name, description: wf.description, active: !!wf.active, version: wf.version,
    tags: j(wf.tags, []), settings: j(wf.settings, {}), createdAt: wf.created_at, updatedAt: wf.updated_at, createdBy: wf.created_by,
    triggerTypes: [...new Set(def.nodes.filter((n) => /\.(manual|webhook|schedule|error|subworkflow|event|newRow|newFile|newEmail|newItem)$/.test(n.type) || n.type.endsWith('.webhook')).map((n) => n.type))],
    nodeCount: def.nodes.length, nodeTypes: [...new Set(def.nodes.map((n) => n.type.split('.')[0]))] };
  if (full) out.definition = def;
  return out;
}

export function webhookUrls(def) {
  return def.nodes.filter((n) => n.params?.token && (n.type === 'core.webhook' || /\.(event|webhook)$/.test(n.type))).map((n) => ({
    nodeId: n.id, nodeName: n.name, production: `${config.publicUrl}/webhook/${n.params.token}`, test: `${config.publicUrl}/webhook-test/${n.params.token}`, method: n.params.method || 'POST',
  }));
}

export function serializeExecution(e, { full = false } = {}) {
  const out = { id: e.id, workflowId: e.workflow_id, workspaceId: e.workspace_id, status: e.status, mode: e.mode, createdAt: e.created_at, startedAt: e.started_at,
    finishedAt: e.finished_at, durationMs: e.duration_ms, error: j(e.error), retryOf: e.retry_of, parentExecutionId: e.parent_execution_id, workflowVersion: e.workflow_version, resumeAt: e.resume_at };
  if (e.workflow_name !== undefined) out.workflowName = e.workflow_name;
  if (full) { out.input = j(e.input, []); out.state = j(e.state, {}); out.workflow = j(e.workflow_snapshot, {}); out.triggerNode = e.trigger_node; }
  return out;
}

export function paginate(req) {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  return { limit, offset };
}
