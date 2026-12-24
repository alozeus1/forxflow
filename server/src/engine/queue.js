// Persistent execution queue (SQLite-backed) with an in-process worker pool.
import { getDb, now, j } from '../db.js';
import { config } from '../config.js';
import { uid } from '../crypto.js';
import { log } from '../logger.js';
import { executeExecution } from './executor.js';
import { bus, metrics } from './events.js';

let running = 0;
let timer = null;
let stopping = false;

export function createExecution({ workflow, triggerNodeId, items = [], mode, userId = null, parentExecutionId = null, retryOf = null, state = null, startNode = null, status = 'queued' }) {
  const id = uid('exe_');
  const snapshot = { id: workflow.id, name: workflow.name, definition: typeof workflow.definition === 'string' ? j(workflow.definition) : workflow.definition, settings: typeof workflow.settings === 'string' ? j(workflow.settings, {}) : (workflow.settings || {}), version: workflow.version };
  getDb().prepare(`INSERT INTO executions (id, workflow_id, workspace_id, status, mode, trigger_node, input, state, workflow_version, workflow_snapshot,
      parent_execution_id, retry_of, start_node, created_at, started_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, workflow.id, workflow.workspace_id, status, mode, triggerNodeId, JSON.stringify(items), state ? JSON.stringify(state) : null,
      workflow.version, JSON.stringify(snapshot), parentExecutionId, retryOf, startNode, now(), status === 'running' ? now() : null, userId);
  metrics.inc('forxflow_executions_created_total', { mode });
  return id;
}

export function enqueue(opts) {
  const id = createExecution(opts);
  setImmediate(pump);
  return id;
}

function claimNext() {
  return getDb().prepare(`UPDATE executions SET status = 'running', started_at = COALESCE(started_at, ?)
    WHERE id = (SELECT id FROM executions WHERE status = 'queued' ORDER BY created_at LIMIT 1) AND status = 'queued' RETURNING id`).get(now())?.id;
}

export function pump() {
  if (stopping) return;
  while (running < config.workerConcurrency) {
    const id = claimNext();
    if (!id) break;
    running++;
    metrics.gauge('forxflow_executions_running', running);
    executeExecution(id)
      .catch((e) => {
        log.error('executor crashed', { execId: id, error: e.message });
        getDb().prepare('UPDATE executions SET status = ?, error = ?, finished_at = ? WHERE id = ?').run('error', JSON.stringify({ message: e.message }), now(), id);
        bus.emit(`done:${id}`, { status: 'error', error: { message: e.message }, result: [] });
      })
      .finally(() => { running--; metrics.gauge('forxflow_executions_running', running); setImmediate(pump); });
  }
}

/** Wait for an execution to finish (or for a Respond-to-webhook node to fire). */
export function waitForExecution(id, timeoutMs = 30000, { respondEarly = false } = {}) {
  return new Promise((resolve) => {
    const row = getDb().prepare('SELECT status, state, error FROM executions WHERE id = ?').get(id);
    if (row && ['success', 'error', 'canceled'].includes(row.status)) {
      const st = j(row.state, {});
      return resolve({ status: row.status, result: st.result || [], error: j(row.error), response: st.response });
    }
    let t;
    const cleanup = () => { clearTimeout(t); bus.off(`done:${id}`, onDone); bus.off(`respond:${id}`, onRespond); bus.off(`waiting:${id}`, onWaiting); };
    const onDone = (p) => { cleanup(); resolve(p); };
    const onRespond = (r) => { if (respondEarly) { cleanup(); resolve({ status: 'running', response: r }); } };
    const onWaiting = () => { cleanup(); resolve({ status: 'waiting', result: [] }); };
    bus.on(`done:${id}`, onDone); bus.on(`respond:${id}`, onRespond); bus.on(`waiting:${id}`, onWaiting);
    t = setTimeout(() => { cleanup(); resolve({ status: 'timeout', executionId: id }); }, timeoutMs);
  });
}

export function enqueueErrorWorkflow(errorWorkflowId, exec, wf, error) {
  const row = getDb().prepare('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?').get(errorWorkflowId, exec.workspace_id);
  if (!row) return log.warn('error workflow not found', { errorWorkflowId });
  const def = j(row.definition);
  const trig = def.nodes.find((n) => n.type === 'core.error');
  if (!trig) return log.warn('error workflow has no Error trigger', { errorWorkflowId });
  enqueue({ workflow: row, triggerNodeId: trig.id, mode: 'error', items: [{
    workflow: { id: wf.id, name: wf.name },
    execution: { id: exec.id, mode: exec.mode, url: `${config.publicUrl}/app/executions/${exec.id}`, error },
  }] });
}

function tick() {
  // Resume executions whose Wait has elapsed.
  const due = getDb().prepare("UPDATE executions SET status = 'queued' WHERE status = 'waiting' AND resume_at <= ? RETURNING id").all(now());
  if (due.length) log.info('resuming waiting executions', { count: due.length });
  pump();
}

let pruneTimer = null;
export function pruneExecutions() {
  const cutoff = now() - config.executionRetentionDays * 86400000;
  const r = getDb().prepare("DELETE FROM executions WHERE created_at < ? AND status IN ('success','error','canceled')").run(cutoff);
  getDb().prepare('DELETE FROM idempotency WHERE created_at < ?').run(now() - 86400000);
  getDb().prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
  getDb().prepare('DELETE FROM oauth_states WHERE created_at < ?').run(now() - 3600000);
  if (r.changes) log.info('pruned executions', { count: r.changes });
}

export function startQueue() {
  stopping = false;
  // Executions that were mid-flight when the process died cannot be safely re-run automatically
  // (side effects may have happened). Mark them failed so an operator can "Retry from failed node".
  const r = getDb().prepare("UPDATE executions SET status = 'error', error = ?, finished_at = ? WHERE status = 'running'")
    .run(JSON.stringify({ message: 'Interrupted by a server restart — use "Retry" to resume from the last completed step' }), now());
  if (r.changes) log.warn('marked interrupted executions as failed', { count: r.changes });
  timer = setInterval(tick, 1000);
  timer.unref();
  pruneTimer = setInterval(pruneExecutions, 3600000); pruneTimer.unref();
  pruneExecutions();
  pump();
}

export async function stopQueue(graceMs = 25000) {
  stopping = true;
  clearInterval(timer); clearInterval(pruneTimer);
  const until = Date.now() + graceMs;
  while (running > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
  return running;
}

export const queueStats = () => ({ running, concurrency: config.workerConcurrency,
  queued: getDb().prepare("SELECT COUNT(*) c FROM executions WHERE status = 'queued'").get().c,
  waiting: getDb().prepare("SELECT COUNT(*) c FROM executions WHERE status = 'waiting'").get().c });
