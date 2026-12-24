import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { startServer, startMock, client, setupAdmin, N, E } from './helpers.js';

let srv, mock, c, ws, token, readOnlyToken;
before(async () => {
  mock = await startMock();
  srv = await startServer({ FORXFLOW_EGRESS_ALLOW_PRIVATE: 'false' });
  c = client(srv.base); ({ team: ws } = await setupAdmin(c));
  token = (await c.post('/api/v1/api-keys', { workspaceId: ws.id, name: 'claude-code', scopes: ['mcp', 'workflows:read', 'workflows:write', 'workflows:run', 'executions:read', 'executions:write', 'connections:read', 'datastore:read', 'datastore:write'] })).data.token;
  readOnlyToken = (await c.post('/api/v1/api-keys', { workspaceId: ws.id, name: 'ro', scopes: ['mcp', 'workflows:read'] })).data.token;
});
after(async () => { await srv.stop(); await mock.close(); });

let rpcId = 0;
const rpc = async (method, params, tok = token) => {
  const r = await fetch(`${srv.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tok}` }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
  return { status: r.status, body: r.status === 202 ? null : await r.json() };
};
const call = async (name, args, tok) => { const r = await rpc('tools/call', { name, arguments: args }, tok); const res = r.body.result; return { ...res, data: res.structuredContent ?? JSON.parse(res.content[0].text.replace(/^Error: .*/s, '{}')) }; };

test('MCP: auth required, initialize handshake, tools list filtered by scope', async () => {
  assert.equal((await fetch(`${srv.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.body.result.protocolVersion, '2025-06-18');
  assert.equal(init.body.result.serverInfo.name, 'forxflow');
  assert.equal((await fetch(`${srv.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })).status, 202);
  const tools = (await rpc('tools/list', {})).body.result.tools.map((t) => t.name);
  assert.ok(tools.includes('create_workflow') && tools.includes('run_workflow'));
  const ro = (await rpc('tools/list', {}, readOnlyToken)).body.result.tools.map((t) => t.name);
  assert.ok(ro.includes('list_workflows') && !ro.includes('create_workflow') && !ro.includes('run_workflow'));
  const denied = await rpc('tools/call', { name: 'create_workflow', arguments: { name: 'x', definition: { nodes: [], edges: [] } } }, readOnlyToken);
  assert.equal(denied.body.result.isError, true);
});

test('MCP: an agent can discover node types, build, run, debug and activate a workflow', async () => {
  const types = await call('list_node_types', { app: 'core' });
  assert.ok(types.data.items[0].actions.some((a) => a.type === 'core.set'));
  const desc = await call('describe_node_type', { type: 'core.if' });
  assert.ok(desc.data.fields.some((f) => f.key === 'conditions'));
  const def = { nodes: [N('t', 'core.manual', { inputSchema: '{ "name": string }' }), N('s', 'core.set', { fields: [{ name: 'greeting', value: 'Hello {{ $json.name }} from ForxFlow' }] })], edges: [E('t', 's')] };
  assert.equal((await call('validate_workflow', { definition: def })).data.valid, true);
  const created = await call('create_workflow', { name: 'Greeter', description: 'Greets people', definition: def });
  const wfId = created.data.workflowId; assert.ok(wfId);
  const run = await call('run_workflow', { workflowId: wfId, input: { name: 'Claude' } });
  assert.equal(run.data.status, 'success'); assert.equal(run.data.result[0].greeting, 'Hello Claude from ForxFlow');
  const ex = await call('get_execution', { executionId: run.data.executionId, includeStepOutputs: true });
  assert.equal(ex.data.steps.length, 2);
  // Break it, see the failure, fix it, retry.
  await call('update_workflow', { workflowId: wfId, definition: { ...def, nodes: [def.nodes[0], N('s', 'core.set', { fields: [{ name: 'x', value: '{{ $json.missing.deep }}' }] })] } });
  const bad = await call('run_workflow', { workflowId: wfId, input: {} });
  assert.equal(bad.isError, true); assert.match(bad.data.error.message, /Expression error/);
  await call('update_workflow', { workflowId: wfId, definition: def });
  const act = await call('set_workflow_active', { workflowId: wfId, active: true });
  assert.equal(act.data.active, true);
  // Active manual workflows show up as their own tools.
  const tools = (await rpc('tools/list', {})).body.result.tools;
  const dyn = tools.find((t) => t.name.startsWith('wf_greeter_'));
  assert.ok(dyn, 'dynamic workflow tool exposed');
  const r = await call(dyn.name, { input: { name: 'Codex' } });
  assert.equal(r.data.result[0].greeting, 'Hello Codex from ForxFlow');
  const tpl = await call('install_template', { templateId: 'hello-world' });
  assert.ok(tpl.data.workflowId);
  await call('datastore_set', { table: 'agent', key: 'k', data: { v: 1 } });
  assert.equal((await call('datastore_get', { table: 'agent', key: 'k' })).data.v, 1);
});

test('MCP stdio bridge works for stdio-only clients', async () => {
  const child = spawn(process.execPath, [path.resolve('bin/forxflow-mcp-stdio.js')], { env: { ...process.env, FORXFLOW_URL: srv.base, FORXFLOW_API_KEY: token } });
  const lines = [];
  child.stdout.on('data', (d) => lines.push(...d.toString().trim().split('\n')));
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'hermes', version: '1' } } }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  for (let i = 0; i < 50 && lines.length < 2; i++) await new Promise((r) => setTimeout(r, 100));
  child.kill();
  const msgs = lines.map((l) => JSON.parse(l));
  assert.equal(msgs.find((m) => m.id === 1).result.protocolVersion, '2025-03-26');
  assert.ok(msgs.find((m) => m.id === 2).result.tools.length > 10);
});

test('SSRF: private, loopback, metadata and redirect-to-private targets are blocked by default', async () => {
  const wf = (await c.post('/api/v1/workflows', { workspaceId: ws.id, name: 'ssrf', definition: { nodes: [N('t', 'core.manual'), N('h', 'http.request', { url: '{{ $json.url }}' })], edges: [E('t', 'h')] } })).data.workflow;
  for (const url of ['http://127.0.0.1:1/', 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.5/', 'http://[::1]/', `${mock.base}/echo`, 'http://localhost/']) {
    const r = (await c.post(`/api/v1/workflows/${wf.id}/run`, { input: { url } })).data;
    assert.equal(r.status, 'error', url); assert.match(r.error.message, /Blocked request to private address|private/i, url);
  }
  const { request, reloadEgressPolicy } = await import('../server/src/lib/http.js');
  await assert.rejects(request({ url: 'file:///etc/passwd' }), /Unsupported protocol/);
  // Allow-listing an internal host works, and redirects are re-checked at every hop.
  const { config } = await import('../server/src/config.js');
  config.egressAllowHosts = ['127.0.0.1']; reloadEgressPolicy();
  assert.equal((await request({ url: `${mock.base}/echo` })).status, 200);
  await assert.rejects(request({ url: `${mock.base}/redirect-private` }), /169\.254\.169\.254/);
  config.egressAllowHosts = []; reloadEgressPolicy();
});

test('Code node is sandboxed (no process/require, memory + time limits)', async () => {
  const mk = async (code) => {
    const w = (await c.post('/api/v1/workflows', { workspaceId: ws.id, name: 'code', definition: { nodes: [N('t', 'core.manual'), N('c', 'core.code', { code })], edges: [E('t', 'c')] } })).data.workflow;
    return (await c.post(`/api/v1/workflows/${w.id}/run`, { input: { x: 2 } })).data;
  };
  assert.deepEqual((await mk('return [{ t: typeof process, r: typeof require, x: items[0].json.x }]')).result[0], { t: 'undefined', r: 'undefined', x: 2 });
  assert.equal((await mk('return this.constructor.constructor("return process")()')).status, 'error');
  const mem = await mk('const a=[]; while(true) a.push({ s: Math.random() + "xxxxxxxxxxxxxxxxxxxx" });');
  assert.equal(mem.status, 'error'); assert.match(mem.error.message, /memory|timed out/);
});

test('Security headers present; unknown API routes 404; oversized payloads rejected', async () => {
  const r = await fetch(`${srv.base}/api/v1/auth/status`);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(r.headers.get('x-powered-by'), null);
  assert.equal((await c.get('/api/v1/nope')).status, 404);
  const big = await fetch(`${srv.base}/api/v1/workflows`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forxflow-csrf': '1', cookie: c.cookie }, body: JSON.stringify({ x: 'a'.repeat(17 * 1024 * 1024) }) });
  assert.equal(big.status, 413);
});
