import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, startMock, client, setupAdmin, waitExec, N, E, sleep } from './helpers.js';

let srv, mock, c, ws;
before(async () => { mock = await startMock(); srv = await startServer(); c = client(srv.base); ({ team: ws } = await setupAdmin(c)); });
after(async () => { await srv.stop(); await mock.close(); });

async function mk(definition, settings = {}, name = 'wf') {
  const r = await c.post('/api/v1/workflows', { workspaceId: ws.id, name, definition, settings });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.workflow;
}
const run = async (wf, input) => (await c.post(`/api/v1/workflows/${wf.id}/run`, { input })).data;

test('set + if routes items and expressions resolve', async () => {
  const wf = await mk({ nodes: [N('t', 'core.manual'), N('s', 'core.set', { fields: [{ name: 'email', value: '{{ $json.email.toLowerCase() }}' }, { name: 'meta.n', value: '{{ $json.n * 2 }}' }] }),
    N('if', 'core.if', { conditions: [{ left: '{{ $json.meta.n }}', op: 'gt', right: '5' }] }), N('yes', 'core.set', { fields: [{ name: 'branch', value: 'yes' }] }), N('no', 'core.set', { fields: [{ name: 'branch', value: 'no' }] }),
    N('merge', 'core.merge', { mode: 'append' })],
  edges: [E('t', 's'), E('s', 'if'), E('if', 'yes', 'true'), E('if', 'no', 'false'), E('yes', 'merge', 'main', 'in0'), E('no', 'merge', 'main', 'in1')] });
  const out = await run(wf, [{ email: 'A@B.COM', n: 4 }, { email: 'X@Y.IO', n: 1 }]);
  assert.equal(out.status, 'success', JSON.stringify(out.error));
  assert.deepEqual(out.result.map((r) => [r.email, r.meta.n, r.branch]), [['a@b.com', 8, 'yes'], ['x@y.io', 2, 'no']]);
});

test('switch, splitOut, aggregate, sort, dedupe, limit, code node', async () => {
  const wf = await mk({ nodes: [N('t', 'core.manual'), N('split', 'core.splitOut', { field: 'rows' }), N('dd', 'core.dedupe', { field: 'id' }), N('sort', 'core.sort', { field: 'id', order: 'desc' }),
    N('lim', 'core.limit', { max: 3 }), N('code', 'core.code', { code: 'return items.map(i => ({ id: i.json.id, sq: i.json.id ** 2 }));' }), N('agg', 'core.aggregate', { outputField: 'all', field: 'sq' })],
  edges: [E('t', 'split'), E('split', 'dd'), E('dd', 'sort'), E('sort', 'lim'), E('lim', 'code'), E('code', 'agg')] });
  const out = await run(wf, { rows: [{ id: 1 }, { id: 5 }, { id: 3 }, { id: 5 }, { id: 2 }] });
  assert.equal(out.status, 'success', JSON.stringify(out.error));
  assert.deepEqual(out.result[0], { all: [25, 9, 4], count: 3 });
});

test('switch routes to cases and fallback; $node references work', async () => {
  const wf = await mk({ nodes: [N('t', 'core.manual', {}, { name: 'Start' }), N('sw', 'core.switch', { value: '{{ $json.p }}', rules: [{ op: 'equals', right: 'high' }, { op: 'equals', right: 'low' }] }),
    N('h', 'core.set', { fields: [{ name: 'r', value: "H-{{ $node['Start'].json.p }}" }] }), N('f', 'core.set', { fields: [{ name: 'r', value: 'F' }] })],
  edges: [E('t', 'sw'), E('sw', 'h', 'case_0'), E('sw', 'f', 'fallback')] });
  const a = await run(wf, { p: 'high' }); assert.equal(a.result[0].r, 'H-high');
  const b = await run(wf, { p: 'other' }); assert.equal(b.result[0].r, 'F');
});

test('retries with backoff succeed on flaky endpoint', async () => {
  mock.state.failNext = 2;
  const wf = await mk({ nodes: [N('t', 'core.manual'), N('h', 'http.request', { url: `${mock.base}/flaky` }, { settings: { retries: 3, retryDelayMs: 50 } })], edges: [E('t', 'h')] });
  const out = await run(wf, {});
  assert.equal(out.status, 'success', JSON.stringify(out.error));
  const ex = (await c.get(`/api/v1/executions/${out.executionId}`)).data.execution;
  assert.equal(ex.state.nodes.h.attempts, 3);
});

test('onError: errorOutput routes failures; continue passes through; stop fails execution', async () => {
  const wf = await mk({ nodes: [N('t', 'core.manual'), N('bad', 'http.request', { url: `${mock.base}/nope` }, { settings: { onError: 'errorOutput' } }), N('handled', 'core.set', { fields: [{ name: 'handled', value: 'yes' }] })],
    edges: [E('t', 'bad'), E('bad', 'handled', 'error')] });
  const o = await run(wf, {}); assert.equal(o.status, 'success'); assert.equal(o.result[0].handled, 'yes'); assert.match(o.result[0].error.message, /404/);
  const wf2 = await mk({ nodes: [N('t', 'core.manual'), N('bad', 'http.request', { url: `${mock.base}/nope` }, { settings: { onError: 'continue' } })], edges: [E('t', 'bad')] });
  const o2 = await run(wf2, { a: 1 }); assert.equal(o2.status, 'success'); assert.equal(o2.result[0].a, 1); assert.match(o2.result[0].error, /404/);
  const wf3 = await mk({ nodes: [N('t', 'core.manual'), N('bad', 'core.stopError', { message: 'boom {{ $json.a }}' })], edges: [E('t', 'bad')] });
  const o3 = await run(wf3, { a: 7 }); assert.equal(o3.status, 'error'); assert.equal(o3.error.message, 'boom 7'); assert.equal(o3.error.nodeName, 'bad');
});

test('retry from failed node reuses earlier outputs (no duplicate side effects)', async () => {
  mock.reset();
  const wf = await mk({ nodes: [N('t', 'core.manual'), N('side', 'http.request', { method: 'POST', url: `${mock.base}/echo`, bodyType: 'json', body: { x: 1 } }), N('gate', 'datastore.get', { table: 'flags', key: 'go' }),
    N('check', 'core.if', { conditions: [{ left: '{{ $json.ready }}', op: 'isTrue' }] }), N('ok', 'core.set', { fields: [{ name: 'done', value: true }] }), N('fail', 'core.stopError', { message: 'not ready' })],
  edges: [E('t', 'side'), E('side', 'gate'), E('gate', 'check'), E('check', 'ok', 'true'), E('check', 'fail', 'false')] });
  const first = await run(wf, {});
  assert.equal(first.status, 'error');
  assert.equal(mock.calls.filter((x) => x.path === '/echo').length, 1);
  await c.put(`/api/v1/datastore/flags/rows/go`, { workspaceId: ws.id, data: { ready: true } });
  // Resume from failed node: re-evaluates from the first node that didn't succeed... the gate already succeeded, so re-run from start for data change:
  const r2 = await c.post(`/api/v1/executions/${first.executionId}/retry`, { wait: true });
  assert.equal(r2.data.status, 'error'); // gate output was reused (ready undefined) — proves reuse
  assert.equal(mock.calls.filter((x) => x.path === '/echo').length, 1, 'side effect must not repeat on resume');
  const r3 = await c.post(`/api/v1/executions/${first.executionId}/retry`, { fromStart: true, wait: true });
  assert.equal(r3.data.status, 'success');
  assert.equal(mock.calls.filter((x) => x.path === '/echo').length, 2);
});

test('wait node: short waits inline; long waits persist and resume', async () => {
  const wf = await mk({ nodes: [N('t', 'core.manual'), N('w', 'core.wait', { amount: 1, unit: 'seconds' }), N('s', 'core.set', { fields: [{ name: 'after', value: 'yes' }] })], edges: [E('t', 'w'), E('w', 's')] });
  const out = await run(wf, {}); assert.equal(out.status, 'success'); assert.equal(out.result[0].after, 'yes');
  const wf2 = await mk({ nodes: [N('t', 'core.manual'), N('w', 'core.wait', { amount: 31, unit: 'seconds' }), N('s', 'core.set', { fields: [{ name: 'after', value: 'yes' }] })], edges: [E('t', 'w'), E('w', 's')] });
  const o2 = await run(wf2, {});
  assert.equal(o2.status, 'waiting');
  const { getDb } = await import('../server/src/db.js');
  getDb().prepare('UPDATE executions SET resume_at = ? WHERE id = ?').run(Date.now() - 1, o2.executionId); // fast-forward time
  const ex = await (async () => { for (let i = 0; i < 50; i++) { const e = (await c.get(`/api/v1/executions/${o2.executionId}`)).data.execution; if (e.status === 'success') return e; await sleep(100); } })();
  assert.equal(ex.status, 'success'); assert.equal(ex.state.result[0].json.after, 'yes');
});

test('sub-workflow call and error workflow', async () => {
  const child = await mk({ nodes: [N('t', 'core.subworkflow'), N('s', 'core.set', { fields: [{ name: 'child', value: '{{ $json.v + 1 }}' }] })], edges: [E('t', 's')] }, {}, 'child');
  const parent = await mk({ nodes: [N('t', 'core.manual'), N('call', 'core.executeWorkflow', { workflowId: child.id })], edges: [E('t', 'call')] });
  const out = await run(parent, { v: 41 }); assert.equal(out.status, 'success', JSON.stringify(out.error)); assert.equal(out.result[0].child, 42);
  const errWf = await mk({ nodes: [N('e', 'core.error'), N('store', 'datastore.set', { table: 'errors', key: '{{ $json.execution.id }}', data: { msg: '{{ $json.execution.error.message }}' } })], edges: [E('e', 'store')] }, {}, 'on-error');
  const failing = await mk({ nodes: [N('t', 'core.manual'), N('x', 'core.stopError', { message: 'kaput' })], edges: [E('t', 'x')] }, { errorWorkflowId: errWf.id });
  const f = await run(failing, {});
  await sleep(500);
  const rows = (await c.get(`/api/v1/datastore/errors/rows?workspaceId=${ws.id}`)).data.rows;
  assert.ok(rows.find((r) => r.key === f.executionId && r.msg === 'kaput'), JSON.stringify(rows));
});

test('cycles and unknown node types are rejected', async () => {
  const r = await c.post('/api/v1/workflows', { workspaceId: ws.id, name: 'cyc', definition: { nodes: [N('t', 'core.manual'), N('a', 'core.noop'), N('b', 'core.noop')], edges: [E('t', 'a'), E('a', 'b'), E('b', 'a')] } });
  assert.equal(r.status, 400);
  const r2 = await c.post('/api/v1/workflows', { workspaceId: ws.id, name: 'unk', definition: { nodes: [N('t', 'core.manual'), N('a', 'nope.nope')], edges: [E('t', 'a')] } });
  assert.equal(r2.status, 400);
});

test('expression errors fail clearly and are not retried', async () => {
  const wf = await mk({ nodes: [N('t', 'core.manual'), N('s', 'core.set', { fields: [{ name: 'x', value: '{{ $json.a.b.c }}' }] }, { settings: { retries: 3, retryDelayMs: 1000 } })], edges: [E('t', 's')] });
  const t0 = Date.now(); const out = await run(wf, {});
  assert.equal(out.status, 'error'); assert.match(out.error.message, /Expression error/); assert.ok(Date.now() - t0 < 2000);
});

test('disabled nodes pass data through; skipped branches do not run', async () => {
  const wf = await mk({ nodes: [N('t', 'core.manual'), N('d', 'core.stopError', { message: 'should not run' }, { disabled: true }), N('f', 'core.filter', { conditions: [{ left: '{{ $json.keep }}', op: 'isTrue' }] }), N('after', 'core.stopError', { message: 'skipped branch ran' })],
    edges: [E('t', 'd'), E('d', 'f'), E('f', 'after')] });
  const out = await run(wf, { keep: false });
  assert.equal(out.status, 'success', JSON.stringify(out.error));
  const ex = (await c.get(`/api/v1/executions/${out.executionId}`)).data.execution;
  assert.equal(ex.state.nodes.after.status, 'skipped');
});
