// Workflow definition normalisation + validation.
import { getNodeType, outputsFor, visibleTo } from '../connectors/registry.js';
import { randomToken, uid } from '../crypto.js';
import { topoOrder } from './executor.js';

export function normalizeDefinition(def) {
  const d = def && typeof def === 'object' ? structuredClone(def) : {};
  d.nodes = Array.isArray(d.nodes) ? d.nodes : [];
  d.edges = Array.isArray(d.edges) ? d.edges : [];
  const names = new Set();
  for (const n of d.nodes) {
    n.id = n.id ? String(n.id) : uid('n_');
    n.name = String(n.name || n.type || 'Node').slice(0, 120);
    // Names must be unique ($node["Name"] references depend on it).
    let base = n.name; let i = 2; while (names.has(n.name)) n.name = `${base} ${i++}`; names.add(n.name);
    n.params = n.params && typeof n.params === 'object' ? n.params : {};
    n.position = n.position && typeof n.position === 'object' ? { x: Number(n.position.x) || 0, y: Number(n.position.y) || 0 } : { x: 0, y: 0 };
    n.settings = n.settings && typeof n.settings === 'object' ? n.settings : {};
    const nt = getNodeType(n.type);
    if (nt?.def.triggerKind === 'webhook' && !n.params.token) n.params.token = randomToken(18);
  }
  const ids = new Set(d.nodes.map((n) => n.id));
  d.edges = d.edges.filter((e) => e && ids.has(e.source) && ids.has(e.target)).map((e) => ({
    id: e.id || `e_${e.source}_${e.sourceHandle || 'main'}_${e.target}_${e.targetHandle || 'in0'}`,
    source: e.source, sourceHandle: e.sourceHandle || 'main', target: e.target, targetHandle: e.targetHandle || 'in0',
  }));
  // De-duplicate edges.
  const seen = new Set(); d.edges = d.edges.filter((e) => (seen.has(e.id) ? false : seen.add(e.id)));
  return d;
}

const isEmpty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

export function validateDefinition(def, workspaceId) {
  const errors = []; const warnings = [];
  const triggers = [];
  for (const n of def.nodes) {
    const nt = getNodeType(n.type);
    if (!nt) { errors.push({ nodeId: n.id, message: `Unknown node type "${n.type}" — if it came from a custom app, that app may have been removed or re-imported without this operation` }); continue; }
    if (workspaceId !== undefined && !visibleTo(nt.connector, workspaceId)) { errors.push({ nodeId: n.id, message: `"${n.name}" uses ${nt.connector.name}, which is not available in this workspace` }); continue; }
    if (nt.def.kind === 'trigger') triggers.push(n);
    for (const f of nt.def.fields || []) {
      if (!f.required || f.readonly) continue;
      if (f.showIf && !Object.entries(f.showIf).every(([k, v]) => (Array.isArray(v) ? v.includes(n.params[k] ?? (nt.def.fields.find((x) => x.key === k)?.default)) : (n.params[k] ?? nt.def.fields.find((x) => x.key === k)?.default) === v))) continue;
      if (isEmpty(n.params[f.key]) && isEmpty(f.default)) warnings.push({ nodeId: n.id, message: `"${n.name}": ${f.label} is required` });
    }
    const needsConn = nt.def.requiresAuth !== false && (nt.def.authConnectors || nt.connector.authConnectors || nt.connector.authConnector || (nt.connector.auth && !nt.connector.auth.optional));
    if (needsConn && nt.def.kind === 'action' && !n.credentialId) warnings.push({ nodeId: n.id, message: `"${n.name}" has no connection selected` });
    if (nt.def.kind === 'trigger' && nt.def.triggerKind === 'poll' && needsConn && !n.credentialId) warnings.push({ nodeId: n.id, message: `"${n.name}" has no connection selected` });
    const outs = outputsFor(nt.def, n.params);
    for (const e of def.edges.filter((x) => x.source === n.id)) {
      if (e.sourceHandle !== 'error' && !outs.includes(e.sourceHandle)) errors.push({ nodeId: n.id, message: `"${n.name}" has no output "${e.sourceHandle}"` });
    }
  }
  for (const e of def.edges) {
    const t = def.nodes.find((n) => n.id === e.target);
    const nt = t && getNodeType(t.type);
    if (nt?.def.kind === 'trigger') errors.push({ nodeId: t.id, message: `Triggers cannot have incoming connections ("${t.name}")` });
  }
  if (!triggers.length && def.nodes.length) errors.push({ message: 'Add a trigger (Manual, Webhook, Schedule, app event…) to start the workflow' });
  try { topoOrder(def.nodes, def.edges); } catch (e) { errors.push({ message: e.message }); }
  const connected = new Set(def.edges.flatMap((e) => [e.source, e.target]));
  for (const n of def.nodes) if (def.nodes.length > 1 && !connected.has(n.id)) warnings.push({ nodeId: n.id, message: `"${n.name}" is not connected` });
  return { errors, warnings, valid: errors.length === 0 };
}
