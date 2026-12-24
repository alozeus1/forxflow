import { Router } from 'express';
import { getDb, j } from '../db.js';
import { requireUser, wsAccess, HttpError } from '../auth.js';
import { audit } from '../audit.js';
import { wrap, serializeExecution, paginate } from './util.js';
import { enqueue, waitForExecution } from '../engine/queue.js';
import { requestCancel } from '../engine/executor.js';

const r = Router();
r.use(requireUser);

function loadExec(req, id, minRole = 'viewer', scope = 'executions:read') {
  const e = getDb().prepare('SELECT * FROM executions WHERE id = ?').get(id);
  if (!e) throw new HttpError(404, 'Execution not found');
  wsAccess(req, e.workspace_id, minRole, scope);
  return e;
}

r.get('/', wrap(async (req, res) => {
  const ws = req.query.workspaceId || req.apiKey?.workspace_id;
  wsAccess(req, ws, 'viewer', 'executions:read');
  const { limit, offset } = paginate(req);
  const where = ['e.workspace_id = ?']; const args = [ws];
  if (req.query.workflowId) { where.push('e.workflow_id = ?'); args.push(req.query.workflowId); }
  if (req.query.status) { where.push('e.status = ?'); args.push(String(req.query.status)); }
  if (req.query.mode) { where.push('e.mode = ?'); args.push(String(req.query.mode)); }
  const rows = getDb().prepare(`SELECT e.id, e.workflow_id, e.workspace_id, e.status, e.mode, e.created_at, e.started_at, e.finished_at, e.duration_ms, e.error, e.retry_of,
      e.parent_execution_id, e.workflow_version, e.resume_at, w.name AS workflow_name
    FROM executions e LEFT JOIN workflows w ON w.id = e.workflow_id WHERE ${where.join(' AND ')} ORDER BY e.created_at DESC LIMIT ? OFFSET ?`).all(...args, limit + 1, offset);
  res.json({ executions: rows.slice(0, limit).map((x) => serializeExecution(x)), hasMore: rows.length > limit });
}));

r.get('/:id', wrap(async (req, res) => {
  const e = loadExec(req, req.params.id);
  res.json({ execution: serializeExecution({ ...e, workflow_name: j(e.workflow_snapshot, {}).name }, { full: true }) });
}));

// Retry. Default: resume from the failed node, re-using the saved output of every node that already succeeded
// (no duplicate side effects). fromStart=true re-runs everything with the same trigger input.
r.post('/:id/retry', wrap(async (req, res) => {
  const e = loadExec(req, req.params.id, 'operator', 'executions:write');
  if (!['error', 'canceled'].includes(e.status) && !req.body.fromStart) throw new HttpError(400, 'Only failed or canceled executions can be resumed');
  const db = getDb();
  const wfRow = db.prepare('SELECT * FROM workflows WHERE id = ?').get(e.workflow_id);
  const useLatest = req.body.useLatestVersion === true && wfRow;
  const snapshot = j(e.workflow_snapshot);
  const workflow = useLatest ? wfRow : { id: snapshot.id, name: snapshot.name, workspace_id: e.workspace_id, definition: snapshot.definition, settings: snapshot.settings, version: snapshot.version };
  let state = null;
  if (!req.body.fromStart) {
    const prev = j(e.state, { nodes: {} });
    if (Object.values(prev.nodes || {}).some((n) => n.status === 'success' && n.truncated)) throw new HttpError(400, 'Some step outputs were too large to store — retry from the start instead');
    // Keep only successful nodes; failed/skipped nodes will run again.
    const nodes = Object.fromEntries(Object.entries(prev.nodes || {}).filter(([, n]) => n.status === 'success' || n.status === 'error-continued'));
    state = { nodes, logs: [{ ts: Date.now(), nodeId: null, msg: `Resumed from execution ${e.id}` }] };
  }
  const id = enqueue({ workflow, triggerNodeId: e.trigger_node, items: j(e.input, []), mode: 'retry', userId: req.user.id, retryOf: e.id, state });
  audit(req, 'execution.retried', { workspaceId: e.workspace_id, targetType: 'execution', targetId: e.id, meta: { newExecutionId: id, fromStart: !!req.body.fromStart } });
  if (req.body.wait) { const out = await waitForExecution(id, 60000); return res.json({ executionId: id, status: out.status, error: out.error }); }
  res.status(202).json({ executionId: id, status: 'queued' });
}));

r.post('/:id/cancel', wrap(async (req, res) => {
  const e = loadExec(req, req.params.id, 'operator', 'executions:write');
  const db = getDb();
  if (['queued', 'waiting'].includes(e.status)) db.prepare("UPDATE executions SET status = 'canceled', finished_at = ? WHERE id = ?").run(Date.now(), e.id);
  else if (e.status === 'running') requestCancel(e.id);
  else throw new HttpError(400, `Execution is already ${e.status}`);
  audit(req, 'execution.canceled', { workspaceId: e.workspace_id, targetType: 'execution', targetId: e.id });
  res.json({ ok: true });
}));

r.delete('/:id', wrap(async (req, res) => {
  const e = loadExec(req, req.params.id, 'editor', 'executions:write');
  if (['running', 'queued'].includes(e.status)) throw new HttpError(400, 'Cancel the execution first');
  getDb().prepare('DELETE FROM executions WHERE id = ?').run(e.id);
  res.json({ ok: true });
}));

export default r;
