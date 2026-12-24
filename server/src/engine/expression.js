// Expression engine: resolves {{ ... }} templates in node parameters.
//
// Isolation model: expressions run in a separate V8 context (node:vm). All data is injected as a JSON *string*
// and parsed inside the context, so every object an expression can touch belongs to the sandbox realm (blocks the
// classic `this.constructor.constructor('return process')()` escape). Results are serialised inside the sandbox
// under the timeout. node:vm is NOT a hard security boundary — expressions are authored by workspace editors,
// who are trusted users. Untrusted multi-tenant code belongs in the Code node, which runs in a worker thread.
import vm from 'node:vm';

const BOOT = `
'use strict';
const __u = undefined;
const pad = (n, l = 2) => String(n).padStart(l, '0');
function formatDate(d, fmt = 'YYYY-MM-DD HH:mm:ss', utc = true) {
  const x = d instanceof Date ? d : new Date(d);
  if (isNaN(x)) return '';
  const g = (k) => utc ? x['getUTC' + k]() : x['get' + k]();
  return fmt.replace(/YYYY|MM|DD|HH|mm|ss|SSS/g, (t) => ({ YYYY: g('FullYear'), MM: pad(g('Month') + 1), DD: pad(g('Date')),
    HH: pad(g('Hours')), mm: pad(g('Minutes')), ss: pad(g('Seconds')), SSS: pad(g('Milliseconds'), 3) })[t]);
}
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function utf8(s) { return unescape(encodeURIComponent(s)); }
function base64Encode(str) { const s = utf8(String(str)); let o = ''; for (let i = 0; i < s.length; i += 3) { const a = s.charCodeAt(i), b = s.charCodeAt(i + 1), c = s.charCodeAt(i + 2); o += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4 || 0)] + (isNaN(b) ? '=' : B64[((b & 15) << 2) | (c >> 6 || 0)]) + (isNaN(c) ? '=' : B64[c & 63]); } return o; }
function base64Decode(str) { const s = String(str).replace(/[^A-Za-z0-9+/]/g, ''); let o = ''; for (let i = 0; i < s.length; i += 4) { const n = [0,1,2,3].map((k) => B64.indexOf(s[i + k])); o += String.fromCharCode((n[0] << 2) | (n[1] >> 4)); if (n[2] >= 0) o += String.fromCharCode(((n[1] & 15) << 4) | (n[2] >> 2)); if (n[3] >= 0) o += String.fromCharCode(((n[2] & 3) << 6) | n[3]); } try { return decodeURIComponent(escape(o)); } catch { return o; } }
function get(obj, path, def) { const v = String(path).replace(/\\[(\\w+)\\]/g, '.$1').split('.').filter(Boolean).reduce((a, k) => (a == null ? a : a[k]), obj); return v === undefined ? def : v; }
const $fn = Object.freeze({
  formatDate, base64Encode, base64Decode, get,
  addDays: (d, n) => new Date(new Date(d).getTime() + n * 86400000).toISOString(),
  addHours: (d, n) => new Date(new Date(d).getTime() + n * 3600000).toISOString(),
  slugify: (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
  pick: (o, keys) => Object.fromEntries(keys.filter((k) => o && k in o).map((k) => [k, o[k]])),
  omit: (o, keys) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => !keys.includes(k))),
  jsonParse: (s, d = null) => { try { return JSON.parse(s); } catch { return d; } },
  truncate: (s, n = 100) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s)),
  uuid: () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = (Math.random() * 16) | 0; return (c === 'x' ? r : (r & 3) | 8).toString(16); }),
  sum: (a) => (a || []).reduce((x, y) => x + Number(y || 0), 0),
  unique: (a) => [...new Set(a || [])],
  chunk: (a, n) => { const o = []; for (let i = 0; i < (a || []).length; i += n) o.push(a.slice(i, i + n)); return o; },
  isEmpty: (v) => v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Object.keys(v).length),
});
let $json, $item, $items, $trigger, $vars, $execution, $workflow, $node, $input, $env, $runIndex, $prevNode;
function $(name) { const n = $node[name]; if (!n) throw new Error('Node "' + name + '" has no output (not executed yet or misspelled)'); return n; }
globalThis.__load = function (raw) {
  const d = JSON.parse(raw);
  $json = d.json; $item = d.item; $items = d.items; $trigger = d.trigger; $vars = d.vars; $execution = d.execution;
  $workflow = d.workflow; $runIndex = d.runIndex; $prevNode = d.prevNode;
  $node = {}; for (const [k, v] of Object.entries(d.node || {})) $node[k] = { json: (v[0] && v[0].json) || {}, items: v, all: () => v, first: () => v[0], item: v[0] };
  $input = { all: () => $items, first: () => $items[0], item: $item, json: $json };
};
globalThis.__out = function (v) {
  if (v === undefined) return '\\u0000undefined';
  if (typeof v === 'function') return JSON.stringify('[function]');
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  return JSON.stringify(v);
};
// Harden the realm: contexts are reused across runs of a workspace, so expressions must not be able to
// tamper with built-ins or leave globals behind.
for (const C of [Object, Array, String, Number, Boolean, Date, RegExp, Function, Promise, Map, Set, WeakMap, WeakSet, Error, TypeError, RangeError, SyntaxError, ReferenceError, Symbol, BigInt]) { Object.freeze(C); Object.freeze(C.prototype); }
for (const o of [JSON, Math, Reflect]) Object.freeze(o);
try { Object.preventExtensions(globalThis); } catch { /* contextified globals can't always be sealed; contexts are per-workspace anyway */ }
`;

const scriptCache = new Map();
function compile(code) {
  let s = scriptCache.get(code);
  if (!s) {
    s = new vm.Script(`__out((function(){ const $now = new Date().toISOString(); const $today = $now.slice(0,10); return (${code}\n); })())`, { filename: 'expression' });
    if (scriptCache.size > 2000) scriptCache.clear();
    scriptCache.set(code, s);
  }
  return s;
}

export class ExpressionError extends Error { constructor(msg, expr) { super(msg); this.expression = expr; this.code = 'EXPRESSION_ERROR'; } }

const NODE_REF = /\$node\[\s*(['"])(.+?)\1\s*\]|\$\(\s*(['"])(.+?)\3\s*\)|\$node\.([A-Za-z_][\w]*)/g;
export function referencedNodes(text) {
  const out = new Set(); let m;
  NODE_REF.lastIndex = 0;
  while ((m = NODE_REF.exec(text))) out.add(m[2] || m[4] || m[5]);
  return out;
}

// Contexts are expensive to create (~1 ms), so each workspace reuses one hardened context (LRU).
const CTX_CACHE = new Map();
const CTX_MAX = 64;
function contextFor(key) {
  let c = CTX_CACHE.get(key);
  if (c) { CTX_CACHE.delete(key); CTX_CACHE.set(key, c); return c; }
  const ctx = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  new vm.Script(BOOT).runInContext(ctx);
  c = { ctx, load: vm.runInContext('__load', ctx), owner: null };
  CTX_CACHE.set(key, c);
  if (CTX_CACHE.size > CTX_MAX) CTX_CACHE.delete(CTX_CACHE.keys().next().value);
  return c;
}

/** An evaluation scope bound to one item. `data` = { json, item, items, trigger, vars, execution, workflow, nodeOutputs(name)->items, runIndex } */
export class Scope {
  constructor(data) { this.data = data; this.c = null; this.loadedNodes = null; }
  _ensure(text) {
    const want = referencedNodes(text);
    const have = this.loadedNodes;
    this.c ||= contextFor(this.data.workflow?.workspaceId || '_');
    if (this.c.owner === this && [...want].every((n) => have.has(n))) return;
    const node = {};
    const names = new Set([...(have || []), ...want]);
    for (const n of names) { const items = this.data.nodeOutputs?.(n); if (items) node[n] = items; }
    const payload = { json: this.data.json ?? {}, item: this.data.item ?? { json: this.data.json ?? {} }, items: this.data.items ?? [],
      trigger: this.data.trigger ?? {}, vars: this.data.vars ?? {}, execution: this.data.execution ?? {}, workflow: this.data.workflow ?? {},
      runIndex: this.data.runIndex ?? 0, prevNode: this.data.prevNode ?? null, node };
    this.c.load(JSON.stringify(payload));
    this.c.owner = this;
    this.loadedNodes = names;
  }
  evalCode(code) {
    this._ensure(code);
    try {
      const out = compile(code).runInContext(this.c.ctx, { timeout: 250 });
      return out === '\u0000undefined' ? undefined : JSON.parse(out);
    } catch (e) {
      const msg = e?.message || String(e);
      throw new ExpressionError(`Expression error in {{ ${code.trim().slice(0, 120)} }}: ${msg}`, code);
    }
  }
}

const TPL = /\{\{([\s\S]+?)\}\}/g;
export const hasExpression = (v) => typeof v === 'string' && v.includes('{{');

export function resolveString(str, scope) {
  const trimmed = str.trim();
  const whole = /^\{\{([\s\S]+?)\}\}$/.exec(trimmed);
  if (whole && !whole[1].includes('}}')) return scope.evalCode(whole[1]);
  return str.replace(TPL, (_, code) => {
    const v = scope.evalCode(code);
    if (v === undefined || v === null) return '';
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}

export function resolveValue(v, scope) {
  if (typeof v === 'string') return hasExpression(v) ? resolveString(v, scope) : v;
  if (Array.isArray(v)) return v.map((x) => resolveValue(x, scope));
  if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = resolveValue(x, scope); return o; }
  return v;
}
