// Connector registry. A connector = { id, name, category, description, icon, color, docsUrl, auth, actions[], triggers[] }.
// Node types are "<connectorId>.<actionOrTriggerId>". Field schemas drive both the UI forms and server validation.
const connectors = new Map();

export function register(def, { replace = false } = {}) {
  if (connectors.has(def.id) && !replace) throw new Error(`Duplicate connector ${def.id}`);
  for (const a of def.actions || []) a.kind = 'action';
  for (const t of def.triggers || []) t.kind = 'trigger';
  connectors.set(def.id, def);
}

export function getConnector(id) { return connectors.get(id); }
export function unregister(id) { const c = connectors.get(id); if (c?.custom) connectors.delete(id); }

/** Custom connectors carry scope.workspaceId (null = every workspace). Built-ins are visible everywhere. */
export function visibleTo(c, workspaceId) {
  if (!c) return false;
  if (!c.custom) return true;
  if (c.enabled === false) return false;
  return !c.scope?.workspaceId || c.scope.workspaceId === workspaceId;
}
export function assertVisible(c, workspaceId, what = 'This app') {
  if (!visibleTo(c, workspaceId)) throw Object.assign(new Error(`${what} (${c?.name || c?.id || 'unknown'}) is not available in this workspace`), { status: 403, noRetry: true });
}

export function getNodeType(type) {
  const [cid, nid] = String(type).split('.');
  const c = connectors.get(cid);
  if (!c) return null;
  const def = (c.actions || []).find((a) => a.id === nid) || (c.triggers || []).find((t) => t.id === nid);
  return def ? { connector: c, def } : null;
}

export function outputsFor(def, params = {}) {
  if (typeof def.outputs === 'function') return def.outputs(params);
  return def.outputs || ['main'];
}

const strip = (fields = []) => fields.map(({ validate, ...f }) => ({ ...f, fields: f.fields ? strip(f.fields) : undefined }));

export function catalog(workspaceId) {
  return [...connectors.values()].filter((c) => visibleTo(c, workspaceId)).map((c) => ({
    id: c.id, name: c.name, category: c.category, description: c.description, icon: c.icon, color: c.color, docsUrl: c.docsUrl, logoUrl: c.logoUrl,
    status: c.status || 'stable', setupNotes: c.setupNotes, custom: c.custom ? { kind: c.custom.kind, shared: !c.scope?.workspaceId, source: c.custom.source } : undefined,
    auth: c.auth ? { type: c.auth.type, fields: strip(c.auth.fields), oauth2: c.auth.oauth2 ? { scopes: c.auth.oauth2.scopes, note: c.auth.oauth2.note } : undefined, help: c.auth.help, testable: !!c.auth.test } : null,
    actions: (c.actions || []).map((a) => ({ id: a.id, type: `${c.id}.${a.id}`, name: a.name, description: a.description, fields: strip(a.fields), outputs: typeof a.outputs === 'function' ? 'dynamic' : (a.outputs || ['main']), inputs: a.inputs || 1, requiresAuth: a.requiresAuth !== false && !!c.auth, group: a.group })),
    triggers: (c.triggers || []).map((t) => ({ id: t.id, type: `${c.id}.${t.id}`, name: t.name, description: t.description, fields: strip(t.fields), triggerKind: t.triggerKind, requiresAuth: t.requiresAuth !== false && !!c.auth && t.triggerKind === 'poll', outputs: ['main'] })),
  }));
}

export function allConnectors() { return [...connectors.values()]; }

// ----- shared field helpers -----
export const F = {
  str: (key, label, o = {}) => ({ key, label, type: 'string', ...o }),
  text: (key, label, o = {}) => ({ key, label, type: 'text', ...o }),
  num: (key, label, o = {}) => ({ key, label, type: 'number', ...o }),
  bool: (key, label, o = {}) => ({ key, label, type: 'boolean', ...o }),
  pw: (key, label, o = {}) => ({ key, label, type: 'password', ...o }),
  json: (key, label, o = {}) => ({ key, label, type: 'json', ...o }),
  sel: (key, label, options, o = {}) => ({ key, label, type: 'select', options: options.map((x) => (typeof x === 'string' ? { value: x, label: x } : x)), ...o }),
  kv: (key, label, o = {}) => ({ key, label, type: 'keyvalue', ...o }),
  list: (key, label, fields, o = {}) => ({ key, label, type: 'list', fields, ...o }),
  code: (key, label, o = {}) => ({ key, label, type: 'code', ...o }),
};

export const kvToObject = (kv) => {
  if (!kv) return {};
  if (Array.isArray(kv)) return Object.fromEntries(kv.filter((p) => p && p.key).map((p) => [p.key, p.value]));
  return typeof kv === 'object' ? kv : {};
};

export function requireParams(params, keys) {
  for (const k of keys) {
    if (params[k] === undefined || params[k] === null || params[k] === '') throw new Error(`Missing required field "${k}"`);
  }
}
