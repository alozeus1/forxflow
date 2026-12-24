// Built-in triggers and logic nodes (no external auth).
import { F, kvToObject } from './registry.js';
import { runCode } from '../engine/sandbox.js';
import crypto from 'node:crypto';

const get = (o, path) => String(path || '').replace(/\[(\w+)\]/g, '.$1').split('.').filter(Boolean).reduce((a, k) => (a == null ? a : a[k]), o);
const set = (o, path, v) => {
  const ks = String(path).replace(/\[(\w+)\]/g, '.$1').split('.').filter(Boolean);
  let cur = o;
  ks.slice(0, -1).forEach((k) => { if (typeof cur[k] !== 'object' || cur[k] === null) cur[k] = {}; cur = cur[k]; });
  cur[ks[ks.length - 1]] = v;
};

const OPS = [
  { value: 'equals', label: 'is equal to' }, { value: 'notEquals', label: 'is not equal to' },
  { value: 'contains', label: 'contains' }, { value: 'notContains', label: 'does not contain' },
  { value: 'startsWith', label: 'starts with' }, { value: 'endsWith', label: 'ends with' },
  { value: 'gt', label: '>' }, { value: 'gte', label: '>=' }, { value: 'lt', label: '<' }, { value: 'lte', label: '<=' },
  { value: 'isEmpty', label: 'is empty' }, { value: 'isNotEmpty', label: 'is not empty' },
  { value: 'isTrue', label: 'is true' }, { value: 'isFalse', label: 'is false' }, { value: 'regex', label: 'matches regex' },
];
const empty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
export function evalCondition({ left, op, right }) {
  const ln = Number(left); const rn = Number(right);
  const ls = left === undefined || left === null ? '' : typeof left === 'object' ? JSON.stringify(left) : String(left);
  const rs = right === undefined || right === null ? '' : String(right);
  switch (op) {
    case 'equals': return ls === rs;
    case 'notEquals': return ls !== rs;
    case 'contains': return Array.isArray(left) ? left.map(String).includes(rs) : ls.includes(rs);
    case 'notContains': return Array.isArray(left) ? !left.map(String).includes(rs) : !ls.includes(rs);
    case 'startsWith': return ls.startsWith(rs);
    case 'endsWith': return ls.endsWith(rs);
    case 'gt': return ln > rn; case 'gte': return ln >= rn; case 'lt': return ln < rn; case 'lte': return ln <= rn;
    case 'isEmpty': return empty(left);
    case 'isNotEmpty': return !empty(left);
    case 'isTrue': return left === true || ls === 'true';
    case 'isFalse': return left === false || ls === 'false' || left === undefined || left === null || ls === '';
    case 'regex': { if (rs.length > 500) throw new Error('Regex too long'); return new RegExp(rs).test(ls); }
    default: throw new Error(`Unknown operator ${op}`);
  }
}
const conditionsField = F.list('conditions', 'Conditions', [
  F.str('left', 'Value', { placeholder: '{{ $json.status }}', required: true }),
  F.sel('op', 'Operator', OPS, { default: 'equals' }),
  F.str('right', 'Compare to', { placeholder: 'open' }),
], { default: [{ left: '', op: 'equals', right: '' }] });
const combineField = F.sel('combine', 'Match', [{ value: 'and', label: 'ALL conditions' }, { value: 'or', label: 'ANY condition' }], { default: 'and' });
const matches = (p) => {
  const cs = (p.conditions || []).filter((c) => c && c.op);
  if (!cs.length) return true;
  return p.combine === 'or' ? cs.some(evalCondition) : cs.every(evalCondition);
};

const UNIT_MS = { seconds: 1000, minutes: 60000, hours: 3600000, days: 86400000 };

export default {
  id: 'core', name: 'Core', category: 'Core', icon: 'workflow', color: '#6366f1',
  description: 'Triggers, logic, data transformation and flow control.',
  triggers: [
    { id: 'manual', name: 'Manual / API trigger', triggerKind: 'manual', description: 'Run from the editor, the REST API, or an AI agent over MCP. Input becomes the first item.',
      fields: [F.json('sampleInput', 'Sample input (used for test runs)', { default: { hello: 'world' } }),
        F.text('inputSchema', 'Input description for agents (optional)', { placeholder: 'e.g. { "email": string, "message": string } — shown to MCP clients' })] },
    { id: 'webhook', name: 'Webhook', triggerKind: 'webhook', description: 'Receive HTTP requests from any app (Forgejo, Mattermost, forms, Stripe…).',
      fields: [
        F.str('token', 'Webhook ID', { readonly: true, help: 'Generated automatically. The URL is shown in the editor.' }),
        F.sel('method', 'HTTP method', ['POST', 'GET', 'PUT', 'PATCH', 'DELETE', 'ANY'], { default: 'POST' }),
        F.sel('authMode', 'Verify requests with', [
          { value: 'none', label: 'Nothing (URL is the secret)' }, { value: 'header', label: 'Shared secret header' },
          { value: 'hmac', label: 'HMAC-SHA256 signature header' }, { value: 'github', label: 'GitHub signature (X-Hub-Signature-256)' },
          { value: 'forgejo', label: 'Forgejo / Gitea signature (X-Forgejo-Signature / X-Gitea-Signature)' },
          { value: 'gitlab', label: 'GitLab token (X-Gitlab-Token)' }, { value: 'mattermost', label: 'Mattermost outgoing-webhook / slash-command token' },
          { value: 'basic', label: 'HTTP Basic auth' }], { default: 'none' }),
        F.str('headerName', 'Header name', { default: 'X-Webhook-Secret', showIf: { authMode: ['header', 'hmac'] } }),
        F.str('secret', 'Secret', { placeholder: '{{ $vars.FORGEJO_WEBHOOK_SECRET }}', help: 'Use a secret workspace variable — never paste raw secrets into workflows.', showIf: { authMode: ['header', 'hmac', 'github', 'forgejo', 'gitlab', 'mattermost'] } }),
        F.str('basicUser', 'Username', { showIf: { authMode: 'basic' } }), F.str('basicPassword', 'Password', { placeholder: '{{ $vars.HOOK_PASSWORD }}', showIf: { authMode: 'basic' } }),
        F.sel('responseMode', 'Respond', [{ value: 'immediately', label: 'Immediately (202 + execution id)' }, { value: 'lastNode', label: 'When the workflow finishes (last node output)' }, { value: 'respondNode', label: 'Using a "Respond to webhook" node' }], { default: 'immediately' }),
        F.str('idempotencyHeader', 'Idempotency header (dedupe retries)', { placeholder: 'X-GitHub-Delivery', help: 'Requests repeating a value seen in the last 24h are acknowledged but not re-run.' }),
      ] },
    { id: 'schedule', name: 'Schedule', triggerKind: 'schedule', description: 'Run on an interval or cron expression.',
      fields: [
        F.sel('mode', 'Mode', [{ value: 'interval', label: 'Every…' }, { value: 'cron', label: 'Cron expression' }], { default: 'interval' }),
        F.num('every', 'Every', { default: 15, showIf: { mode: 'interval' } }),
        F.sel('unit', 'Unit', ['minutes', 'hours', 'days'], { default: 'minutes', showIf: { mode: 'interval' } }),
        F.str('cron', 'Cron expression', { placeholder: '0 9 * * 1-5', help: 'minute hour day month weekday', showIf: { mode: 'cron' } }),
        F.str('timezone', 'Timezone', { default: 'UTC', placeholder: 'America/Chicago' }),
      ] },
    { id: 'error', name: 'Error trigger', triggerKind: 'error', description: 'Starts when another workflow (that selects this one as its error workflow) fails.', fields: [] },
    { id: 'subworkflow', name: 'Called by another workflow', triggerKind: 'subworkflow', description: 'Lets this workflow be reused from "Execute workflow" nodes and AI agents.', fields: [F.text('inputSchema', 'Expected input (documentation)')] },
  ],
  actions: [
    { id: 'set', name: 'Edit fields', group: 'Data', mode: 'perItem', description: 'Add, rename or overwrite fields.',
      fields: [F.list('fields', 'Fields', [F.str('name', 'Field (dot.path ok)', { required: true }), F.str('value', 'Value', { placeholder: '{{ $json.email.toLowerCase() }}' })], { default: [{ name: '', value: '' }] }),
        F.bool('keepOthers', 'Keep other incoming fields', { default: true })],
      run: ({ params, item }) => {
        const out = params.keepOthers === false ? {} : structuredClone(item.json || {});
        for (const f of params.fields || []) if (f && f.name) set(out, f.name, f.value);
        return out;
      } },
    { id: 'if', name: 'If', group: 'Flow', mode: 'perItem', outputs: ['true', 'false'], description: 'Route items down a true or false branch.',
      fields: [conditionsField, combineField],
      run: ({ params, item }) => ({ __routes: { [matches(params) ? 'true' : 'false']: [item] } }) },
    { id: 'switch', name: 'Switch', group: 'Flow', mode: 'perItem', description: 'Route items to one of many branches.',
      outputs: (p) => [...(p.rules || []).map((_, i) => `case_${i}`), 'fallback'],
      fields: [F.str('value', 'Value to test', { placeholder: '{{ $json.priority }}', required: true }),
        F.list('rules', 'Rules (first match wins)', [F.sel('op', 'Operator', OPS, { default: 'equals' }), F.str('right', 'Compare to'), F.str('label', 'Branch label')], { default: [{ op: 'equals', right: 'high', label: 'High' }] })],
      run: ({ params, item }) => {
        const idx = (params.rules || []).findIndex((r) => evalCondition({ left: params.value, op: r.op, right: r.right }));
        return { __routes: { [idx >= 0 ? `case_${idx}` : 'fallback']: [item] } };
      } },
    { id: 'filter', name: 'Filter', group: 'Flow', mode: 'perItem', description: 'Keep only items that match.',
      fields: [conditionsField, combineField], run: ({ params, item }) => (matches(params) ? [item] : []) },
    { id: 'merge', name: 'Merge', group: 'Flow', mode: 'all', inputs: 2, description: 'Combine two branches.',
      fields: [F.sel('mode', 'Mode', [{ value: 'append', label: 'Append (input 1 then input 2)' }, { value: 'byKey', label: 'Join by matching field' }, { value: 'byPosition', label: 'Combine by position' }, { value: 'wait', label: 'Wait for both, pass input 1' }], { default: 'append' }),
        F.str('key1', 'Input 1 field', { showIf: { mode: 'byKey' } }), F.str('key2', 'Input 2 field', { showIf: { mode: 'byKey' } }),
        F.sel('join', 'Keep', [{ value: 'inner', label: 'Only matches' }, { value: 'left', label: 'All of input 1' }], { default: 'inner', showIf: { mode: 'byKey' } })],
      run: ({ params, inputs }) => {
        const a = inputs.in0 || []; const b = inputs.in1 || [];
        if (params.mode === 'wait') return a;
        if (params.mode === 'byPosition') return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => ({ ...(a[i]?.json || {}), ...(b[i]?.json || {}) }));
        if (params.mode === 'byKey') {
          const idx = new Map(b.map((x) => [String(get(x.json, params.key2)), x.json]));
          const out = [];
          for (const x of a) { const m = idx.get(String(get(x.json, params.key1))); if (m) out.push({ ...x.json, ...m }); else if (params.join === 'left') out.push(x.json); }
          return out;
        }
        return [...a, ...b];
      } },
    { id: 'splitOut', name: 'Split out list', group: 'Data', mode: 'perItem', description: 'Turn an array field into one item per element.',
      fields: [F.str('field', 'Array field', { placeholder: 'data.rows', required: true }), F.bool('includeParent', 'Include parent fields', { default: false })],
      run: ({ params, item }) => {
        const arr = get(item.json, params.field);
        if (!Array.isArray(arr)) throw new Error(`Field "${params.field}" is not an array`);
        return arr.map((v) => ({ ...(params.includeParent ? item.json : {}), ...(v && typeof v === 'object' && !Array.isArray(v) ? v : { value: v }) }));
      } },
    { id: 'aggregate', name: 'Aggregate', group: 'Data', mode: 'all', description: 'Collect all items into one item.',
      fields: [F.str('outputField', 'Output field', { default: 'items' }), F.str('field', 'Only this field (optional)', { placeholder: 'email' })],
      run: ({ params, items }) => [{ [params.outputField || 'items']: items.map((i) => (params.field ? get(i.json, params.field) : i.json)), count: items.length }] },
    { id: 'limit', name: 'Limit', group: 'Data', mode: 'all', fields: [F.num('max', 'Max items', { default: 10 }), F.sel('from', 'Keep', ['first', 'last'], { default: 'first' })],
      run: ({ params, items }) => (params.from === 'last' ? items.slice(-Number(params.max || 10)) : items.slice(0, Number(params.max || 10))) },
    { id: 'dedupe', name: 'Remove duplicates', group: 'Data', mode: 'all', fields: [F.str('field', 'Compare field (blank = whole item)')],
      run: ({ params, items }) => { const seen = new Set(); return items.filter((i) => { const k = JSON.stringify(params.field ? get(i.json, params.field) : i.json); if (seen.has(k)) return false; seen.add(k); return true; }); } },
    { id: 'sort', name: 'Sort', group: 'Data', mode: 'all', fields: [F.str('field', 'Field', { required: true }), F.sel('order', 'Order', ['asc', 'desc'], { default: 'asc' })],
      run: ({ params, items }) => [...items].sort((x, y) => { const a = get(x.json, params.field); const b = get(y.json, params.field); const r = a > b ? 1 : a < b ? -1 : 0; return params.order === 'desc' ? -r : r; }) },
    { id: 'wait', name: 'Wait', group: 'Flow', mode: 'all', description: 'Pause, then continue. Long waits survive restarts.',
      fields: [F.num('amount', 'Amount', { default: 5 }), F.sel('unit', 'Unit', ['seconds', 'minutes', 'hours', 'days'], { default: 'seconds' })],
      run: async ({ params, items, wait }) => {
        const ms = Number(params.amount || 0) * (UNIT_MS[params.unit] || 1000);
        if (ms <= 30000) { await new Promise((r) => setTimeout(r, ms)); return items; }
        return wait(Date.now() + ms);
      } },
    { id: 'code', name: 'Code (JavaScript)', group: 'Data', mode: 'all', description: 'Run custom JavaScript in a sandbox. Return an array of objects.',
      fields: [F.code('code', 'JavaScript', { default: '// `items` is the input array: [{ json: {...} }]\n// Return an array of objects (or { json } items).\nreturn items.map((item) => ({\n  ...item.json,\n  processedAt: new Date().toISOString(),\n}));\n', required: true })],
      run: async ({ params, items, vars, workflow, execution, log }) => {
        const { result, logs } = await runCode({ code: params.code, items: items.map((i) => ({ json: i.json })), vars, workflow, execution });
        for (const l of logs) log(`[code] ${l}`);
        if (result === null || result === undefined) return [];
        return Array.isArray(result) ? result : [result];
      } },
    { id: 'executeWorkflow', name: 'Execute workflow', group: 'Flow', mode: 'all', description: 'Call another workflow in this workspace and use its output.',
      fields: [F.str('workflowId', 'Workflow', { required: true, widget: 'workflowPicker' }), F.sel('mode', 'Run', [{ value: 'once', label: 'Once with all items' }, { value: 'each', label: 'Once per item' }], { default: 'once' }),
        F.bool('waitForResult', 'Wait for result', { default: true })],
      run: async ({ params, items, runSubworkflow }) => {
        if (params.mode === 'each') { const out = []; for (const i of items) out.push(...(await runSubworkflow(params.workflowId, [i], params.waitForResult !== false))); return out; }
        return runSubworkflow(params.workflowId, items, params.waitForResult !== false);
      } },
    { id: 'respondWebhook', name: 'Respond to webhook', group: 'Flow', mode: 'all', description: 'Send the HTTP response for a webhook trigger set to "Using a Respond node".',
      fields: [F.num('status', 'Status code', { default: 200 }), F.json('body', 'Body', { default: '{{ $json }}' }), F.kv('headers', 'Headers')],
      run: ({ params, items, respond }) => { respond({ status: Number(params.status || 200), body: params.body, headers: kvToObject(params.headers) }); return items; } },
    { id: 'stopError', name: 'Stop and error', group: 'Flow', mode: 'perItem', fields: [F.str('message', 'Error message', { required: true })],
      run: ({ params }) => { throw new Error(params.message || 'Stopped by workflow'); } },
    { id: 'noop', name: 'No operation', group: 'Flow', mode: 'all', fields: [], run: ({ items }) => items },
    { id: 'crypto', name: 'Crypto / hash', group: 'Data', mode: 'perItem', description: 'Hash, HMAC, or generate IDs.',
      fields: [F.sel('action', 'Action', ['hash', 'hmac', 'uuid', 'randomString'], { default: 'hash' }), F.str('value', 'Value', { showIf: { action: ['hash', 'hmac'] } }),
        F.sel('algorithm', 'Algorithm', ['sha256', 'sha512', 'sha1', 'md5'], { default: 'sha256', showIf: { action: ['hash', 'hmac'] } }), F.str('secret', 'Secret', { showIf: { action: 'hmac' } }),
        F.str('outputField', 'Output field', { default: 'result' })],
      run: ({ params, item }) => {
        let r;
        if (params.action === 'uuid') r = crypto.randomUUID();
        else if (params.action === 'randomString') r = crypto.randomBytes(24).toString('base64url');
        else if (params.action === 'hmac') r = crypto.createHmac(params.algorithm || 'sha256', String(params.secret || '')).update(String(params.value ?? '')).digest('hex');
        else r = crypto.createHash(params.algorithm || 'sha256').update(String(params.value ?? '')).digest('hex');
        return { ...item.json, [params.outputField || 'result']: r };
      } },
    { id: 'parseJson', name: 'Parse / stringify JSON', group: 'Data', mode: 'perItem', fields: [F.sel('action', 'Action', ['parse', 'stringify'], { default: 'parse' }), F.str('field', 'Field', { required: true }), F.str('outputField', 'Output field (blank = same)')],
      run: ({ params, item }) => {
        const v = get(item.json, params.field); const out = structuredClone(item.json);
        set(out, params.outputField || params.field, params.action === 'stringify' ? JSON.stringify(v) : (typeof v === 'string' ? JSON.parse(v) : v));
        return out;
      } },
  ],
};
