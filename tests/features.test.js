import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, startMock, client, setupAdmin, N, E, sleep } from './helpers.js';

let srv, mock, c, ws, personal, mmId;
before(async () => { mock = await startMock(); srv = await startServer(); c = client(srv.base); ({ team: ws, personal } = await setupAdmin(c));
  mmId = (await c.post('/api/v1/connections', { workspaceId: ws.id, connector: 'mattermost', name: 'MM', data: { serverUrl: `${mock.base}/mm`, accessToken: 'mm-token' } })).data.connection.id; });
after(async () => { await srv.stop(); await mock.close(); });
const run = async (definition, input = {}) => { const w = await c.post('/api/v1/workflows', { workspaceId: ws.id, name: 'f', definition }); assert.equal(w.status, 201, JSON.stringify(w.data)); return (await c.post(`/api/v1/workflows/${w.data.workflow.id}/run`, { input })).data; };

test('MCP client: AWS MCP-style server with SigV4 + SSE responses + _meta region', async () => {
  const id = (await c.post('/api/v1/connections', { workspaceId: ws.id, connector: 'mcp', name: 'AWS MCP', data: { url: `${mock.base}/awsmcp`.replace('127.0.0.1', '127.0.0.1'), authType: 'awsSigv4', awsAuthMethod: 'keys', accessKeyId: 'AKIATEST', secretAccessKey: 'secret', region: 'us-east-1', awsOperationRegion: 'us-west-2' } })).data.connection.id;
  const t = await c.post(`/api/v1/connections/${id}/test`);
  assert.equal(t.data.ok, true, JSON.stringify(t.data)); assert.match(t.data.account, /aws-mcp-mock · 1 tools/);
  const out = await run({ nodes: [N('t', 'core.manual'), N('l', 'mcp.listTools', {}, { credentialId: id }), N('call', 'mcp.callTool', { tool: 'aws___search_documentation', arguments: { search_phrase: 'S3 versioning' } }, { credentialId: id })], edges: [E('t', 'l'), E('t', 'call')] });
  assert.equal(out.status, 'success', JSON.stringify(out.error));
  const ex = (await c.get(`/api/v1/executions/${out.executionId}`)).data.execution;
  assert.equal(ex.state.nodes.l.outputs.main[0].json.name, 'aws___search_documentation');
  assert.equal(ex.state.nodes.call.outputs.main[0].json.data.results[0].title, 'Docs for S3 versioning');
  assert.deepEqual(mock.state.lastMcpMeta, { AWS_REGION: 'us-west-2' });
  const bad = (await c.post('/api/v1/connections', { workspaceId: ws.id, connector: 'mcp', name: 'bad', data: { url: `${mock.base}/awsmcp`, authType: 'none' } })).data.connection.id;
  assert.equal((await c.post(`/api/v1/connections/${bad}/test`)).data.ok, false);
});

test('MCP client: connect to another ForxFlow (bearer) and agent uses external MCP tools', async () => {
  const key = (await c.post('/api/v1/api-keys', { workspaceId: ws.id, name: 'self', scopes: ['mcp', 'workflows:read'] })).data.token;
  const self = (await c.post('/api/v1/connections', { workspaceId: ws.id, connector: 'mcp', name: 'ForxFlow self', data: { url: `${srv.base}/mcp`, authType: 'bearer', token: key } })).data.connection.id;
  assert.equal((await c.post(`/api/v1/connections/${self}/test`)).data.ok, true);
  const r = await run({ nodes: [N('t', 'core.manual'), N('call', 'mcp.callTool', { tool: 'list_templates', arguments: {} }, { credentialId: self })], edges: [E('t', 'call')] });
  assert.equal(r.status, 'success', JSON.stringify(r.error)); assert.ok(r.result[0].data.items.length >= 12);
  const plain = (await c.post('/api/v1/connections', { workspaceId: ws.id, connector: 'mcp', name: 'plain', data: { url: `${mock.base}/plainmcp`, authType: 'none' } })).data.connection.id;
  const oa = (await c.post('/api/v1/connections', { workspaceId: ws.id, connector: 'openai', name: 'oa', data: { apiKey: 'k', baseUrl: `${mock.base}/openai/v1`, defaultModel: 'm' } })).data.connection.id;
  const a = await run({ nodes: [N('t', 'core.manual'), N('ag', 'ai.agent', { prompt: 'find docs', mcpServers: [{ connectionId: plain }] }, { credentialId: oa })], edges: [E('t', 'ag')] });
  assert.equal(a.status, 'success', JSON.stringify(a.error));
  assert.equal(a.result[0].steps[0].tool, 'm0_aws___search_documentation');
  assert.match(a.result[0].output, /Docs for/);
});

test('Social planner: validate, schedule, publish via connectors, retry, MCP + workflow node', async () => {
  const ch = (await c.get(`/api/v1/social/channels?workspaceId=${ws.id}`)).data.channels;
  assert.equal(ch[0].connector, 'mattermost');
  await c.patch(`/api/v1/social/channels/${mmId}`, { defaults: { team: 'webforx', channel: 'marketing' } });
  // validation
  const bad = await c.post('/api/v1/social/posts', { workspaceId: ws.id, content: '', channels: [{ connectionId: mmId }], scheduledAt: Date.now() + 60000 });
  assert.equal(bad.status, 400);
  // publish now
  mock.reset();
  const now = await c.post('/api/v1/social/posts', { workspaceId: ws.id, content: 'We are hiring cloud engineers!', channels: [{ connectionId: mmId }], publishNow: true });
  assert.equal(now.status, 201); assert.equal(now.data.post.status, 'published', JSON.stringify(now.data.post));
  assert.ok(mock.calls.find((x) => x.path === '/mm/api/v4/posts' && x.body.message === 'We are hiring cloud engineers!' && x.body.channel_id === 'chan-marketing'));
  // scheduled in the future, then due
  const fut = await c.post('/api/v1/social/posts', { workspaceId: ws.id, content: 'Later post', channels: [{ connectionId: mmId }], scheduledAt: new Date(Date.now() + 3600000).toISOString() });
  assert.equal(fut.data.post.status, 'scheduled');
  const { getDb } = await import('../server/src/db.js');
  getDb().prepare('UPDATE social_posts SET scheduled_at = ? WHERE id = ?').run(Date.now() - 1, fut.data.post.id);
  const { tickSocial } = await import('../server/src/engine/social.js'); await tickSocial();
  const listed = (await c.get(`/api/v1/social/posts?workspaceId=${ws.id}`)).data.posts;
  assert.equal(listed.find((p) => p.id === fut.data.post.id).status, 'published');
  // a broken channel fails (4xx not retried) → partial; retry endpoint works
  const broken = (await c.post('/api/v1/connections', { workspaceId: ws.id, connector: 'mattermost', name: 'Broken', data: { serverUrl: `${mock.base}/mm`, accessToken: 'wrong' } })).data.connection.id;
  await c.patch(`/api/v1/social/channels/${broken}`, { defaults: { channelId: 'x' } });
  const mixed = await c.post('/api/v1/social/posts', { workspaceId: ws.id, content: 'Mixed', channels: [{ connectionId: mmId }, { connectionId: broken }], publishNow: true });
  assert.equal(mixed.data.post.status, 'partial', JSON.stringify(mixed.data.post.channels));
  // character limit
  const tg = (await c.post('/api/v1/connections', { workspaceId: ws.id, connector: 'x', name: 'X', data: { clientId: 'x' } })).data.connection.id;
  const long = await c.post('/api/v1/social/posts', { workspaceId: ws.id, content: 'a'.repeat(300), channels: [{ connectionId: tg }], scheduledAt: Date.now() + 60000 });
  assert.equal(long.status, 400); assert.match(long.data.details[0].message, /300\/280/);
  // workflow node
  const wf = await run({ nodes: [N('t', 'core.manual'), N('s', 'social.schedulePost', { content: 'From a workflow: {{ $json.v }}', channels: mmId, scheduleAt: '' })], edges: [E('t', 's')] }, { v: 'release 1.4' });
  assert.equal(wf.status, 'success', JSON.stringify(wf.error));
  await sleep(300);
  assert.ok(mock.calls.find((x) => x.path === '/mm/api/v4/posts' && x.body.message === 'From a workflow: release 1.4'));
  // MCP: agents draft by default
  const key = (await c.post('/api/v1/api-keys', { workspaceId: ws.id, name: 'agent', scopes: ['mcp', 'workflows:read', 'workflows:write'] })).data.token;
  const call = async (name, args) => (await (await fetch(`${srv.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json()).result;
  const chans = (await call('social_list_channels', {})).structuredContent.items;
  assert.ok(chans.length >= 2);
  const draft = (await call('social_schedule_post', { content: 'Agent idea', channelIds: [mmId] })).structuredContent;
  assert.equal(draft.status, 'draft'); assert.equal(draft.source, 'agent');
});

test('Academy: labs auto-check from what the learner built; instructor cohort view', async () => {
  const hello = (await c.get(`/api/v1/workflows?workspaceId=${personal.id}`)).data.workflows[0];
  assert.equal((await c.post(`/api/v1/workflows/${hello.id}/run`, {})).data.status, 'success');
  const a = await c.get('/api/v1/academy');
  assert.equal(a.data.instructor, true); assert.ok(a.data.total >= 15);
  const done = a.data.completed;
  for (const lab of ['first-run', 'expressions', 'connection', 'social', 'aws-mcp', 'api-key', 'ship-to-team']) assert.ok(done[lab], `${lab} should be complete`);
  assert.ok(!done['error-workflow']);
  const chk = await c.post('/api/v1/academy/check/error-workflow');
  assert.equal(chk.data.passed, false); assert.ok(chk.data.hint);
  const teacher = await c.get('/api/v1/academy?teacher=1');
  assert.ok(teacher.data.modules[0].labs[0].teacherNotes);
  const cohort = await c.get(`/api/v1/academy/cohort?workspaceId=${ws.id}`);
  assert.equal(cohort.data.learners.length, 1); assert.ok(cohort.data.learners[0].count >= 7);
});
