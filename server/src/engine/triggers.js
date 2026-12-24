// Trigger lifecycle: webhook registration, schedules (cron/interval), and polling triggers.
import { Cron } from 'croner';
import { getDb, now, j } from '../db.js';
import { log } from '../logger.js';
import { getNodeType, getConnector } from '../connectors/registry.js';
import { decryptJson, encryptJson } from '../crypto.js';
import { request, requestOk } from '../lib/http.js';
import { refreshOAuthIfNeeded } from '../lib/oauth2.js';
import { Scope, resolveValue } from './expression.js';
import { enqueue } from './queue.js';
import { loadVars } from './executor.js';

const jobs = new Map(); // workflowId -> [{ stop() }]
const pollRunning = new Set();

export function cronFor(p) {
  if (p.mode === 'cron') return String(p.cron || '').trim();
  const n = Math.max(1, Math.floor(Number(p.every) || 1));
  if (p.unit === 'hours') return n >= 24 ? '0 0 * * *' : `0 */${n} * * *`;
  if (p.unit === 'days') return `0 0 */${Math.min(n, 31)} * *`;
  return n >= 60 ? `0 */${Math.min(Math.floor(n / 60), 23)} * * *` : `*/${n} * * * *`;
}

export function stopWorkflowTriggers(workflowId) {
  for (const jb of jobs.get(workflowId) || []) { try { jb.stop(); } catch { /* ignore */ } }
  jobs.delete(workflowId);
}

export function syncWorkflowTriggers(wf) {
  const db = getDb();
  stopWorkflowTriggers(wf.id);
  const def = typeof wf.definition === 'string' ? j(wf.definition, { nodes: [] }) : wf.definition;
  db.prepare('DELETE FROM webhooks WHERE workflow_id = ?').run(wf.id);
  const list = [];
  for (const n of def.nodes || []) {
    const nt = getNodeType(n.type);
    if (!nt || nt.def.kind !== 'trigger') continue;
    if (nt.def.triggerKind === 'webhook' && n.params?.token) {
      db.prepare('INSERT OR REPLACE INTO webhooks (token, workflow_id, node_id, workspace_id, created_at) VALUES (?,?,?,?,?)').run(n.params.token, wf.id, n.id, wf.workspace_id, now());
    }
    if (!wf.active || n.disabled) continue;
    if (nt.def.triggerKind === 'schedule') {
      const expr = cronFor(n.params || {});
      try {
        const job = new Cron(expr, { timezone: n.params?.timezone || 'UTC', protect: true, catch: (e) => log.error('schedule tick failed', { error: e.message }) }, () => fire(wf.id, n.id, [{ firedAt: new Date().toISOString(), schedule: expr }], 'schedule'));
        list.push(job);
      } catch (e) { log.error('invalid schedule', { workflowId: wf.id, expr, error: e.message }); }
    }
    if (nt.def.triggerKind === 'poll') {
      const minutes = Math.max(1, Number(n.params?.intervalMinutes) || 5);
      const t = setInterval(() => runPoll(wf.id, n.id).catch(() => {}), minutes * 60000); t.unref();
      const first = setTimeout(() => runPoll(wf.id, n.id).catch(() => {}), 2000); first.unref();
      list.push({ stop: () => { clearInterval(t); clearTimeout(first); } });
    }
  }
  if (list.length) jobs.set(wf.id, list);
}

function fire(workflowId, nodeId, items, mode) {
  const wf = getDb().prepare('SELECT * FROM workflows WHERE id = ?').get(workflowId);
  if (!wf || !wf.active) return stopWorkflowTriggers(workflowId);
  enqueue({ workflow: wf, triggerNodeId: nodeId, items, mode });
}

export async function loadNodeCredential(node, workspaceId, nt) {
  if (!node.credentialId) return null;
  const db = getDb();
  const row = db.prepare('SELECT * FROM connections WHERE id = ? AND workspace_id = ?').get(node.credentialId, workspaceId);
  if (!row) throw new Error('Connection not found');
  const allowed = nt.def.authConnectors || nt.connector.authConnectors || [nt.connector.authConnector || nt.connector.id];
  if (!allowed.includes(row.connector)) throw new Error(`Wrong connection type ${row.connector}`);
  let cred = decryptJson(row.data_enc);
  const authDef = getConnector(row.connector);
  if (authDef?.auth?.type === 'oauth2' && cred.refreshToken) {
    const upd = await refreshOAuthIfNeeded(authDef, row, cred);
    if (upd) { cred = upd; db.prepare('UPDATE connections SET data_enc = ?, updated_at = ? WHERE id = ?').run(encryptJson(upd), now(), row.id); }
  }
  return cred;
}

/** Run one poll cycle. Returns { items, error }. Exported for "Test trigger" in the editor. */
export async function runPoll(workflowId, nodeId, { dryRun = false } = {}) {
  const key = `${workflowId}:${nodeId}`;
  if (pollRunning.has(key)) return { items: [], skipped: true };
  pollRunning.add(key);
  const db = getDb();
  try {
    const wf = db.prepare('SELECT * FROM workflows WHERE id = ?').get(workflowId);
    if (!wf || (!wf.active && !dryRun)) { stopWorkflowTriggers(workflowId); return { items: [] }; }
    const node = j(wf.definition).nodes.find((n) => n.id === nodeId);
    const nt = node && getNodeType(node.type);
    if (!nt?.def.poll) return { items: [] };
    const vars = loadVars(wf.workspace_id);
    const params = resolveValue(node.params || {}, new Scope({ json: {}, vars, workflow: { id: wf.id, name: wf.name } }));
    const credential = await loadNodeCredential(node, wf.workspace_id, nt);
    const prev = db.prepare('SELECT state FROM poll_state WHERE workflow_id = ? AND node_id = ?').get(workflowId, nodeId);
    const prevState = dryRun ? null : j(prev?.state, null);
    const cleanPrev = prevState && prevState._error !== undefined ? (({ _error, _errorAt, ...rest }) => rest)(prevState) : prevState;
    const { items, state } = await nt.def.poll({ params, credential, state: dryRun ? null : (cleanPrev && Object.keys(cleanPrev).length ? cleanPrev : null), http: { request, requestOk } });
    if (dryRun) return { items: [], state, sample: true };
    db.prepare(`INSERT INTO poll_state (workflow_id, node_id, state, updated_at) VALUES (?,?,?,?)
      ON CONFLICT(workflow_id, node_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`).run(workflowId, nodeId, JSON.stringify(state || {}), now());
    if (items?.length) { enqueue({ workflow: wf, triggerNodeId: nodeId, items: items.slice(0, 500), mode: 'poll' }); log.info('poll trigger fired', { workflowId, nodeId, count: items.length }); }
    return { items: items || [] };
  } catch (e) {
    log.warn('poll failed', { workflowId, nodeId, error: e.message });
    const prev = db.prepare('SELECT state FROM poll_state WHERE workflow_id = ? AND node_id = ?').get(workflowId, nodeId);
    db.prepare(`INSERT INTO poll_state (workflow_id, node_id, state, updated_at) VALUES (?,?,?,?)
      ON CONFLICT(workflow_id, node_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`).run(workflowId, nodeId, JSON.stringify({ ...j(prev?.state, {}), _error: e.message, _errorAt: now() }), now());
    return { items: [], error: e.message };
  } finally { pollRunning.delete(key); }
}

export function bootTriggers() {
  const rows = getDb().prepare('SELECT * FROM workflows').all();
  for (const wf of rows) syncWorkflowTriggers(wf);
  log.info('triggers started', { workflows: rows.length, active: rows.filter((r) => r.active).length });
}

export function stopAllTriggers() { for (const id of [...jobs.keys()]) stopWorkflowTriggers(id); }
