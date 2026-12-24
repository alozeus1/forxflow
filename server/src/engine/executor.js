// Workflow executor: items-based dataflow over a DAG.
//  - Nodes run in topological order; a node runs when all of its (reachable) upstream nodes are resolved.
//  - A node that receives zero items is "skipped" (branch not taken) and skips propagate downstream.
//  - Per-node retries with exponential backoff, timeouts, and onError = stop | continue | errorOutput.
//  - State (every node's output) is persisted, enabling resume after Wait, and "retry from failed node".
import { getDb, now, j } from '../db.js';
import { config } from '../config.js';
import { log } from '../logger.js';
import { decryptJson, encryptJson, decrypt } from '../crypto.js';
import { getNodeType, outputsFor, getConnector, assertVisible } from '../connectors/registry.js';
import { Scope, resolveValue, ExpressionError } from './expression.js';
import { request, requestOk } from '../lib/http.js';
import { refreshOAuthIfNeeded } from '../lib/oauth2.js';
import { datastoreApi } from './datastore.js';
import { bus, metrics } from './events.js';

const STORE_LIMIT = 512 * 1024; // bytes of output persisted per node
const canceled = new Set();
export const requestCancel = (id) => canceled.add(id);

function isItem(x) {
  return x && typeof x === 'object' && !Array.isArray(x) && x.json && typeof x.json === 'object' && Object.keys(x).every((k) => ['json', 'binary', 'pairedItem'].includes(k));
}
function toItems(v) {
  if (v === undefined || v === null) return [];
  const arr = Array.isArray(v) ? v : [v];
  return arr.filter((x) => x !== undefined && x !== null).map((x) => (isItem(x) ? x : { json: x && typeof x === 'object' && !Array.isArray(x) ? x : { value: x } }));
}

export function loadVars(workspaceId) {
  const out = {};
  for (const r of getDb().prepare('SELECT key, value_enc FROM variables WHERE workspace_id = ?').all(workspaceId)) {
    try { out[r.key] = decrypt(r.value_enc); } catch { /* key rotated/unavailable */ }
  }
  return out;
}

export function topoOrder(nodes, edges) {
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  const out = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) { if (!indeg.has(e.target) || !out.has(e.source)) continue; indeg.set(e.target, indeg.get(e.target) + 1); out.get(e.source).push(e.target); }
  const q = nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  const order = [];
  while (q.length) { const id = q.shift(); order.push(id); for (const t of out.get(id)) { indeg.set(t, indeg.get(t) - 1); if (indeg.get(t) === 0) q.push(t); } }
  if (order.length !== nodes.length) throw new Error('Workflow contains a cycle — loops must use "Split out list" / per-item processing instead of back-edges');
  return order;
}

function persistableState(state) {
  const nodes = {};
  for (const [id, s] of Object.entries(state.nodes)) {
    const copy = { ...s };
    if (s.outputs) {
      const str = JSON.stringify(s.outputs);
      if (str.length > STORE_LIMIT) {
        copy.outputs = Object.fromEntries(Object.entries(s.outputs).map(([h, items]) => [h, items.slice(0, 20)]));
        copy.truncated = true;
        copy.outputCounts = Object.fromEntries(Object.entries(s.outputs).map(([h, items]) => [h, items.length]));
      }
    }
    nodes[id] = copy;
  }
  return JSON.stringify({ ...state, nodes });
}

function saveState(execId, state) {
  getDb().prepare('UPDATE executions SET state = ? WHERE id = ?').run(persistableState(state), execId);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function withTimeout(p, ms, label) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${label} timed out after ${ms}ms`)), ms); })]).finally(() => clearTimeout(t));
}

/**
 * Execute an execution row that is already marked "running".
 * Returns { status, result, error }.
 */
export async function executeExecution(execId, { depth = 0 } = {}) {
  const db = getDb();
  const exec = db.prepare('SELECT * FROM executions WHERE id = ?').get(execId);
  if (!exec) throw new Error(`Execution ${execId} not found`);
  const wf = j(exec.workflow_snapshot);
  const def = wf.definition || { nodes: [], edges: [] };
  const settings = wf.settings || {};
  const t0 = now();
  const deadline = t0 + (Number(settings.timeoutSec) || config.executionTimeoutSec) * 1000;
  const state = j(exec.state, null) || { nodes: {} };
  state.nodes ||= {};
  state.logs ||= [];
  const vars = loadVars(exec.workspace_id);
  const triggerItems = toItems(j(exec.input, []));
  const execMeta = { id: execId, mode: exec.mode, startedAt: new Date(exec.started_at || t0).toISOString(), resumeUrl: null };
  const wfMeta = { id: wf.id, name: wf.name, workspaceId: exec.workspace_id };
  const nodesById = new Map(def.nodes.map((n) => [n.id, n]));
  const nameToId = new Map(def.nodes.map((n) => [n.name, n.id]));
  const nodeOutputs = (name) => { const id = nameToId.get(name); const s = id && state.nodes[id]; return s?.outputs?.main || (s?.outputs ? Object.values(s.outputs).flat() : null); };
  const connCache = new Map();
  let finalStatus = 'success'; let finalError = null; let lastNodeId = null;

  const addLog = (nodeId, msg) => { if (state.logs.length < 500) state.logs.push({ ts: now(), nodeId, msg: String(msg).slice(0, 2000) }); };

  try {
    const order = topoOrder(def.nodes, def.edges);
    const outgoing = new Map(def.nodes.map((n) => [n.id, []]));
    const incoming = new Map(def.nodes.map((n) => [n.id, []]));
    for (const e of def.edges) { outgoing.get(e.source)?.push(e); incoming.get(e.target)?.push(e); }
    const trigger = exec.trigger_node;
    if (!nodesById.has(trigger)) throw new Error('Trigger node not found in workflow');
    // Reachable set from the firing trigger.
    const reach = new Set([trigger]); const stack = [trigger];
    while (stack.length) { const id = stack.pop(); for (const e of outgoing.get(id) || []) if (!reach.has(e.target)) { reach.add(e.target); stack.push(e.target); } }
    // Resuming a Wait: mark waiting node success.
    for (const s of Object.values(state.nodes)) if (s.status === 'waiting') { s.status = 'success'; s.finishedAt = now(); }

    const resolved = (id) => ['success', 'skipped', 'error-continued'].includes(state.nodes[id]?.status);

    for (const id of order) {
      if (!reach.has(id) || resolved(id)) continue;
      if (canceled.has(execId)) { finalStatus = 'canceled'; break; }
      if (now() > deadline) throw new Error(`Execution exceeded its time limit (${Math.round((deadline - t0) / 1000)}s)`);
      const node = nodesById.get(id);
      const inc = (incoming.get(id) || []).filter((e) => reach.has(e.source));
      // Inputs grouped per target handle.
      const inputs = {}; let all = [];
      for (const e of inc) {
        const src = state.nodes[e.source];
        const items = src?.outputs?.[e.sourceHandle || 'main'] || [];
        const k = e.targetHandle || 'in0';
        (inputs[k] ||= []).push(...items); all = all.concat(items);
      }
      const ns = (state.nodes[id] = { status: 'running', startedAt: now(), attempts: 0, inputCount: all.length, name: node.name, type: node.type });

      if (id === trigger) {
        ns.status = 'success'; ns.outputs = { main: triggerItems.length ? triggerItems : [{ json: {} }] }; ns.finishedAt = now(); ns.durationMs = 0; lastNodeId = id;
        saveState(execId, state); continue;
      }
      if (all.length === 0) { ns.status = 'skipped'; ns.finishedAt = now(); continue; }
      if (node.disabled) { ns.status = 'success'; ns.outputs = { main: all }; ns.finishedAt = now(); ns.durationMs = 0; ns.disabled = true; continue; }

      const nt = getNodeType(node.type);
      if (!nt) throw Object.assign(new Error(`Unknown node type ${node.type}`), { nodeId: id });
      try { assertVisible(nt.connector, exec.workspace_id); } catch (e) { e.nodeId = id; throw e; }
      if (nt.def.kind === 'trigger') { ns.status = 'success'; ns.outputs = { main: all }; ns.finishedAt = now(); continue; }

      const s = node.settings || {};
      const retries = Math.min(Number(s.retries ?? 0), 10);
      const retryDelay = Number(s.retryDelayMs ?? 2000);
      const timeoutMs = Number(s.timeoutMs ?? 300000);
      const onError = s.onError || 'stop';

      // Credentials
      const authIds = nt.def.authConnectors || nt.connector.authConnectors || [nt.connector.authConnector || nt.connector.id];
      const primaryAuth = getConnector(authIds[0])?.auth;
      const needsAuth = nt.def.requiresAuth !== false && (nt.def.authConnectors || nt.connector.authConnectors || (primaryAuth && !primaryAuth.optional));
      let credential = null; let connection = null;
      const loadCred = async () => {
        if (!node.credentialId) return;
        if (!connCache.has(node.credentialId)) {
          const row = db.prepare('SELECT * FROM connections WHERE id = ? AND workspace_id = ?').get(node.credentialId, exec.workspace_id);
          if (!row) throw Object.assign(new Error(`Connection for node "${node.name}" not found in this workspace`), { noRetry: true });
          if (!authIds.includes(row.connector)) throw Object.assign(new Error(`Node "${node.name}" cannot use a ${row.connector} connection (needs ${authIds.join(' or ')})`), { noRetry: true });
          connCache.set(node.credentialId, row);
        }
        connection = connCache.get(node.credentialId);
        credential = decryptJson(connection.data_enc);
        const authDef = getConnector(connection.connector);
        if (authDef?.auth?.type === 'oauth2' && credential.refreshToken) {
          const updated = await refreshOAuthIfNeeded(authDef, connection, credential);
          if (updated) { credential = updated; db.prepare('UPDATE connections SET data_enc = ?, updated_at = ? WHERE id = ?').run(encryptJson(updated), now(), connection.id); }
        }
      };
      if (needsAuth && !node.credentialId) {
        throw Object.assign(new Error(`Node "${node.name}" needs a ${getConnector(authIds[0])?.name || authIds[0]} connection — select one in the node settings`), { nodeId: id, nodeName: node.name });
      }

      let routed = null; let waitUntil = null;
      const runOnce = async () => {
        await loadCred();
        const out = {};
        const push = (handle, items) => { (out[handle] ||= []).push(...items); };
        const base = {
          node: { id, name: node.name, type: node.type }, workflow: wfMeta, execution: execMeta, vars, credential, connection: connection ? { id: connection.id, name: connection.name, connector: connection.connector, meta: j(connection.meta, {}) } : null,
          http: { request, requestOk }, inputs, items: all,
          log: (m) => addLog(id, m),
          wait: (ts) => ({ __wait: ts }),
          respond: (resp) => { state.response = resp; bus.emit(`respond:${execId}`, resp); },
          runSubworkflow: (wfId, items, wait) => runSubworkflow({ parent: exec, workflowId: wfId, items, wait, depth }),
          store: datastoreApi(exec.workspace_id),
          getAccessToken: () => credential?.accessToken,
          // Load another connection from this workspace (e.g. MCP servers used as agent tools).
          loadConnection: async (cid, allowed) => {
            const row = db.prepare('SELECT * FROM connections WHERE id = ? AND workspace_id = ?').get(cid, exec.workspace_id);
            if (!row) throw Object.assign(new Error(`Connection ${cid} not found in this workspace`), { noRetry: true });
            if (allowed && !allowed.includes(row.connector)) throw Object.assign(new Error(`Connection "${row.name}" is a ${row.connector} connection, expected ${allowed.join('/')}`), { noRetry: true });
            let cred = decryptJson(row.data_enc);
            const authDef = getConnector(row.connector);
            if (authDef?.auth?.type === 'oauth2' && cred.refreshToken) { const upd = await refreshOAuthIfNeeded(authDef, row, cred); if (upd) { cred = upd; db.prepare('UPDATE connections SET data_enc = ? WHERE id = ?').run(encryptJson(upd), row.id); } }
            return { credential: cred, connection: { id: row.id, name: row.name, connector: row.connector } };
          },
        };
        const scopeData = (item, index) => ({ json: item?.json || {}, item, items: all, trigger: triggerItems[0]?.json || {}, vars, execution: execMeta, workflow: wfMeta, nodeOutputs, runIndex: index });
        if (nt.def.mode === 'batch') {
          // One call for all items, but each item gets its own resolved parameters (used by sandboxed pieces).
          const paramsList = all.map((it, i) => resolveValue(node.params || {}, new Scope(scopeData(it, i))));
          const r = await nt.def.run({ ...base, params: paramsList[0], paramsList, item: all[0] });
          push('main', toItems(r));
        } else if ((nt.def.mode || 'perItem') === 'all') {
          const params = resolveValue(node.params || {}, new Scope(scopeData(all[0], 0)));
          const r = await nt.def.run({ ...base, params, item: all[0] });
          if (r && r.__wait) { waitUntil = r.__wait; return { main: all }; }
          if (r && r.__routes) for (const [h, it] of Object.entries(r.__routes)) push(h, toItems(it)); else push('main', toItems(r));
        } else {
          for (let i = 0; i < all.length; i++) {
            const params = resolveValue(node.params || {}, new Scope(scopeData(all[i], i)));
            const r = await nt.def.run({ ...base, params, item: all[i], index: i });
            if (r && r.__routes) for (const [h, it] of Object.entries(r.__routes)) push(h, toItems(it)); else push('main', toItems(r));
          }
        }
        return out;
      };

      let attempt = 0;
      for (;;) {
        attempt++; ns.attempts = attempt;
        try {
          routed = await withTimeout(runOnce(), timeoutMs, `Node "${node.name}"`);
          break;
        } catch (e) {
          const fatal = e instanceof ExpressionError || e.noRetry || e.code === 'EGRESS_BLOCKED' || (e.status >= 400 && e.status < 500 && ![408, 429].includes(e.status));
          if (attempt <= retries && !fatal) {
            addLog(id, `Attempt ${attempt} failed: ${e.message} — retrying`);
            await sleep(Math.min(retryDelay * 2 ** (attempt - 1), 60000));
            continue;
          }
          ns.error = { message: e.message, status: e.status, code: e.code };
          if (onError === 'continue') { routed = { main: all.map((it) => ({ json: { ...it.json, error: e.message } })) }; ns.status = 'error-continued'; break; }
          if (onError === 'errorOutput') { routed = { error: all.map((it) => ({ json: { ...it.json, error: { message: e.message, status: e.status } } })) }; ns.status = 'error-continued'; break; }
          ns.status = 'error'; ns.finishedAt = now(); ns.durationMs = ns.finishedAt - ns.startedAt;
          saveState(execId, state);
          throw Object.assign(e, { nodeId: id, nodeName: node.name });
        }
      }
      ns.outputs = routed || {};
      if (ns.status === 'running') ns.status = 'success';
      ns.finishedAt = now(); ns.durationMs = ns.finishedAt - ns.startedAt; lastNodeId = id;
      // Ensure every declared output handle exists (enables proper skip propagation).
      for (const h of outputsFor(nt.def, node.params || {})) ns.outputs[h] ||= [];
      metrics.observe('forxflow_node_duration_seconds', ns.durationMs / 1000, { type: node.type });
      if (waitUntil) {
        ns.status = 'waiting';
        saveState(execId, state);
        db.prepare('UPDATE executions SET status = ?, resume_at = ? WHERE id = ?').run('waiting', waitUntil, execId);
        bus.emit(`waiting:${execId}`);
        return { status: 'waiting' };
      }
      saveState(execId, state);
    }
  } catch (e) {
    finalStatus = 'error';
    finalError = { message: e.message, nodeId: e.nodeId || null, nodeName: e.nodeName || null, status: e.status };
    log.warn('execution failed', { execId, workflowId: wf.id, error: e.message, node: e.nodeName });
  }

  // Result = main output of the last successfully executed node.
  const result = lastNodeId ? (state.nodes[lastNodeId]?.outputs?.main || Object.values(state.nodes[lastNodeId]?.outputs || {}).flat()) : [];
  state.result = result.slice(0, 1000);
  const fin = now();
  const startedAt = exec.started_at || t0;
  if (canceled.has(execId)) { finalStatus = 'canceled'; canceled.delete(execId); }
  const saveData = settings.saveData || 'all';
  const stateStr = finalStatus === 'success' && saveData === 'errors' ? JSON.stringify({ nodes: Object.fromEntries(Object.entries(state.nodes).map(([k, v]) => [k, { ...v, outputs: undefined }])), result: [], logs: [] }) : persistableState(state);
  db.prepare('UPDATE executions SET status = ?, state = ?, error = ?, finished_at = ?, duration_ms = ?, resume_at = NULL WHERE id = ?')
    .run(finalStatus, stateStr, finalError ? JSON.stringify(finalError) : null, fin, fin - startedAt, execId);
  metrics.inc('forxflow_executions_total', { status: finalStatus, mode: exec.mode });
  metrics.observe('forxflow_execution_duration_seconds', (fin - startedAt) / 1000);
  const payload = { status: finalStatus, result, error: finalError, response: state.response };
  bus.emit(`done:${execId}`, payload);

  if (finalStatus === 'error' && settings.errorWorkflowId && exec.mode !== 'error') {
    try {
      const { enqueueErrorWorkflow } = await import('./queue.js');
      enqueueErrorWorkflow(settings.errorWorkflowId, exec, wf, finalError);
    } catch (e) { log.error('failed to start error workflow', { error: e.message }); }
  }
  return payload;
}

async function runSubworkflow({ parent, workflowId, items, wait, depth }) {
  if (depth >= 5) throw Object.assign(new Error('Sub-workflow nesting limit (5) reached — check for recursive calls'), { noRetry: true });
  const { createExecution } = await import('./queue.js');
  const row = getDb().prepare('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?').get(workflowId, parent.workspace_id);
  if (!row) throw Object.assign(new Error(`Sub-workflow ${workflowId} not found in this workspace`), { noRetry: true });
  const def = j(row.definition);
  const trig = def.nodes.find((n) => n.type === 'core.subworkflow') || def.nodes.find((n) => n.type === 'core.manual');
  if (!trig) throw Object.assign(new Error(`Workflow "${row.name}" has no "Called by another workflow" or Manual trigger`), { noRetry: true });
  const id = createExecution({ workflow: row, triggerNodeId: trig.id, items: items.map((i) => i.json), mode: 'subworkflow', parentExecutionId: parent.id, status: wait ? 'running' : 'queued' });
  if (!wait) { (await import('./queue.js')).pump(); return items; }
  const r = await executeExecution(id, { depth: depth + 1 });
  if (r.status === 'error') throw new Error(`Sub-workflow "${row.name}" failed: ${r.error?.message}`);
  return r.result || [];
}
