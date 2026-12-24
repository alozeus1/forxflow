// Custom apps: OpenAPI importer, Apprise connector, Activepieces piece adapter (sandbox + egress + scoping).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, startMock, client, apiKeyClient, setupAdmin, N, E, PET_SPEC } from './helpers.js';

let srv; let mock; let admin; let team; let personal; let config;
before(async () => {
  mock = await startMock();
  srv = await startServer();
  ({ config } = await import('../server/src/config.js'));
  admin = client(srv.base);
  ({ team, personal } = await setupAdmin(admin));
});
after(async () => { await srv.stop(); await mock.close(); });

const mkWf = async (ws, name, nodes, edges) => {
  const r = await admin.post('/api/v1/workflows', { workspaceId: ws, name, definition: { nodes, edges } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.workflow;
};
const run = async (wf, input) => (await admin.post(`/api/v1/workflows/${wf.id}/run`, { input })).data;
const conn = async (ws, connector, name, data) => {
  const r = await admin.post('/api/v1/connections', { workspaceId: ws, connector, name, data });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.connection.id;
};

let petId; let petConn;
test('OpenAPI: preview from URL resolves servers, $refs, auth and a test operation', async () => {
  const r = await admin.post('/api/v1/custom-connectors/openapi/preview', { workspaceId: team.id, url: `${mock.base}/petapi/openapi.yaml` });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.title, 'Pet API');
  assert.equal(r.data.baseUrl, `${mock.base}/petapi/v1`, 'relative server URL resolved against the document URL');
  assert.deepEqual(r.data.auth, { type: 'apiKey', in: 'header', name: 'X-API-Key', scheme: 'ApiKeyAuth' });
  assert.deepEqual(r.data.operations.map((o) => o.id).sort(), ['createPet', 'deletePet', 'getPet', 'listPets', 'whoAmI']);
  assert.equal(r.data.testOperation, 'whoAmI');
  const bad = await admin.post('/api/v1/custom-connectors/openapi/preview', { workspaceId: team.id, spec: 'hello: world' });
  assert.equal(bad.status, 400); assert.match(bad.data.error, /OpenAPI 3|Swagger 2/);
});

test('OpenAPI: import, connect, run every kind of input; scoped to its workspace', async () => {
  const imp = await admin.post('/api/v1/custom-connectors/openapi', { workspaceId: team.id, url: `${mock.base}/petapi/openapi.yaml` });
  assert.equal(imp.status, 201, JSON.stringify(imp.data));
  petId = imp.data.app.id;
  const cat = (await admin.get(`/api/v1/connectors?workspaceId=${team.id}`)).data.connectors.find((c) => c.id === petId);
  assert.ok(cat, 'visible in its workspace');
  assert.equal(cat.actions.length, 5);
  const create = cat.actions.find((a) => a.id === 'createPet');
  assert.ok(['header_X_Tenant', 'body_name', 'body_tag', 'body_age', 'body_vaccinated', 'body_owner', 'body_extra'].every((k) => create.fields.some((f) => f.key === k)), create.fields.map((f) => f.key).join());
  assert.equal(create.fields.find((f) => f.key === 'body_tag').type, 'select');
  assert.ok(!(await admin.get(`/api/v1/connectors?workspaceId=${personal.id}`)).data.connectors.some((c) => c.id === petId), 'hidden from other workspaces');

  petConn = await conn(team.id, petId, 'Pet API prod', { apiKey: 'pet-key' });
  const t = await admin.post(`/api/v1/connections/${petConn}/test`);
  assert.equal(t.data.ok, true, JSON.stringify(t.data)); assert.match(t.data.account || t.data.connection?.meta?.account || '', /GET \/me OK/);
  const badConn = await conn(team.id, petId, 'Pet API wrong key', { apiKey: 'nope' });
  assert.equal((await admin.post(`/api/v1/connections/${badConn}/test`)).data.ok, false);

  const wf = await mkWf(team.id, 'Pets', [
    N('t', 'core.manual'),
    N('list', `${petId}.listPets`, { query_limit: '1', query_tag: '{{ $json.tag }}' }, { credentialId: petConn }),
    N('mk', `${petId}.createPet`, { header_X_Tenant: 'webforx', body_name: 'Bolt', body_tag: 'dog', body_age: '4', body_vaccinated: 'true', body_owner: { email: 'a@b.c' }, body_extra: { color: 'brown' } }, { credentialId: petConn }),
    N('get', `${petId}.getPet`, { path_petId: 'a b/c' }, { credentialId: petConn }),
  ], [E('t', 'list'), E('list', 'mk'), E('mk', 'get')]);
  const out = await run(wf, { tag: 'dog' });
  assert.equal(out.status, 'success', JSON.stringify(out.error));
  const posted = mock.calls.filter((c) => c.path === '/petapi/v1/pets' && c.method === 'POST').pop();
  assert.deepEqual(posted.body, { name: 'Bolt', tag: 'dog', age: 4, vaccinated: true, owner: { email: 'a@b.c' }, color: 'brown' });
  assert.equal(posted.headers['x-tenant'], 'webforx');
  const listed = mock.calls.filter((c) => c.path === '/petapi/v1/pets' && c.method === 'GET').pop();
  assert.deepEqual(listed.query, { limit: '1', tag: 'dog' });
  assert.ok(mock.calls.some((c) => c.path === '/petapi/v1/pets/a%20b%2Fc'), 'path params are encoded');
  assert.deepEqual(out.result, [{ id: 'a b/c', name: 'Rex' }]);

  // HTTP errors fail the step (no retry on 4xx) unless "do not fail" is on.
  const wf2 = await mkWf(team.id, 'Missing pet', [N('t', 'core.manual'), N('g', `${petId}.getPet`, { path_petId: '404' }, { credentialId: petConn })], [E('t', 'g')]);
  const e2 = await run(wf2, {});
  assert.equal(e2.status, 'error'); assert.match(e2.error.message, /HTTP 404/);
  const wf3 = await mkWf(team.id, 'Missing pet ok', [N('t', 'core.manual'), N('g', `${petId}.getPet`, { path_petId: '404', _ignoreErrors: true, _fullResponse: true }, { credentialId: petConn })], [E('t', 'g')]);
  const e3 = await run(wf3, {});
  assert.equal(e3.status, 'success'); assert.equal(e3.result[0].status, 404);

  // Another workspace cannot use the app, even by crafting the node type.
  const other = await admin.post('/api/v1/workflows', { workspaceId: personal.id, name: 'sneaky', definition: { nodes: [N('t', 'core.manual'), N('g', `${petId}.listPets`)], edges: [E('t', 'g')] } });
  assert.equal(other.status, 400); assert.match(JSON.stringify(other.data), /not available in this workspace/);
});

test('OpenAPI: Swagger 2.0 JSON, basic auth, re-import reports removed operations, delete guards', async () => {
  const swagger = { swagger: '2.0', info: { title: 'Legacy', version: '1' }, host: '127.0.0.1', basePath: '/legacy', schemes: ['http'], securityDefinitions: { b: { type: 'basic' } },
    paths: { '/items': { post: { operationId: 'addItem', consumes: ['application/x-www-form-urlencoded'], parameters: [{ in: 'formData', name: 'title', type: 'string', required: true }], responses: { 200: { description: 'ok' } } } } } };
  const pv = await admin.post('/api/v1/custom-connectors/openapi/preview', { workspaceId: team.id, spec: JSON.stringify(swagger) });
  assert.equal(pv.status, 200, JSON.stringify(pv.data)); assert.equal(pv.data.auth.type, 'basic'); assert.equal(pv.data.baseUrl, 'http://127.0.0.1/legacy');

  // Re-import Pet API without getPet: the workflow that uses it is reported.
  const re = await admin.put(`/api/v1/custom-connectors/${petId}/openapi`, { spec: PET_SPEC, include: ['whoAmI', 'listPets', 'createPet', 'deletePet'], baseUrl: `${mock.base}/petapi/v1` });
  assert.equal(re.status, 200, JSON.stringify(re.data));
  assert.deepEqual(re.data.removedOperations, ['getPet']);
  assert.ok(re.data.affectedWorkflows.some((w) => w.name === 'Pets'));
  // Shared (all-workspace) imports need an instance admin session, not an API key.
  const key = await admin.post('/api/v1/api-keys', { workspaceId: team.id, name: 'importer', scopes: ['connections:read', 'connections:write'] });
  const kc = apiKeyClient(srv.base, key.data.token);
  assert.equal((await kc.post('/api/v1/custom-connectors/openapi', { workspaceId: team.id, spec: PET_SPEC, shared: true })).status, 403);
  const ws = await kc.post('/api/v1/custom-connectors/openapi', { workspaceId: team.id, spec: PET_SPEC, baseUrl: `${mock.base}/petapi/v1`, name: 'Pet API (sandbox)' });
  assert.equal(ws.status, 201, JSON.stringify(ws.data));
  // Delete is blocked while in use, then works with force.
  assert.equal((await admin.del(`/api/v1/custom-connectors/${petId}`)).status, 409);
  assert.equal((await admin.del(`/api/v1/custom-connectors/${petId}?force=true`)).status, 200);
  assert.ok(!(await admin.get(`/api/v1/connectors?workspaceId=${team.id}`)).data.connectors.some((c) => c.id === petId));
});

test('OpenAPI: URL import obeys the egress policy (no SSRF through the importer)', async () => {
  config.egressAllowPrivate = false;
  try {
    const r = await admin.post('/api/v1/custom-connectors/openapi/preview', { workspaceId: team.id, url: `${mock.base}/petapi/openapi.yaml` });
    assert.equal(r.status, 403); assert.match(r.data.error, /private address/);
  } finally { config.egressAllowPrivate = true; }
});

test('Apprise: stateful key with tags, stateless URLs, basic auth, clear errors', async () => {
  const key = await conn(team.id, 'apprise', 'Apprise team', { baseUrl: `${mock.base}/apprise`, mode: 'stateful', configKey: 'team' });
  const t = await admin.post(`/api/v1/connections/${key}/test`);
  assert.equal(t.data.ok, true, JSON.stringify(t.data)); assert.match(JSON.stringify(t.data), /2 destinations · tags: devops, oncall/);
  const missing = await conn(team.id, 'apprise', 'Apprise missing', { baseUrl: `${mock.base}/apprise`, mode: 'stateful', configKey: 'nope' });
  assert.match((await admin.post(`/api/v1/connections/${missing}/test`)).data.error, /No configuration saved under key "nope"/);
  const wf = await mkWf(team.id, 'Alert', [N('t', 'core.manual'), N('n', 'apprise.notify', { title: 'Deploy', body: 'Build {{ $json.build }} failed', type: 'failure', tag: '{{ $json.tag }}' }, { credentialId: key })], [E('t', 'n')]);
  const ok = await run(wf, { build: 42, tag: 'devops' });
  assert.equal(ok.status, 'success', JSON.stringify(ok.error));
  assert.deepEqual(mock.calls.filter((c) => c.path === '/apprise/notify/team').pop().body, { body: 'Build 42 failed', title: 'Deploy', type: 'failure', format: 'text', tag: 'devops' });
  const nomatch = await run(wf, { build: 43, tag: 'nomatch' });
  assert.equal(nomatch.status, 'error'); assert.match(nomatch.error.message, /no destination matched the tags/);
  const sl = await conn(team.id, 'apprise', 'Apprise stateless', { baseUrl: `${mock.base}/apprise`, mode: 'stateless', urls: 'ntfys://topic\nmailto://a:b@x.io' });
  const wf2 = await mkWf(team.id, 'Alert2', [N('t', 'core.manual'), N('n', 'apprise.notify', { body: 'hi' }, { credentialId: sl })], [E('t', 'n')]);
  assert.equal((await run(wf2, {})).status, 'success');
  assert.equal(mock.calls.filter((c) => c.path === '/apprise/notify/').pop().body.urls, 'ntfys://topic,mailto://a:b@x.io');
  mock.state.appriseAuth = true;
  try {
    assert.match(JSON.stringify((await admin.post(`/api/v1/connections/${key}/test`)).data), /rejected the credentials/);
    const authed = await conn(team.id, 'apprise', 'Apprise authed', { baseUrl: `${mock.base}/apprise`, configKey: 'team', username: 'ap', password: 'ap-pw' });
    assert.equal((await admin.post(`/api/v1/connections/${authed}/test`)).data.ok, true);
  } finally { mock.state.appriseAuth = false; }
});

let demoConn;
test('Pieces: enable a pre-installed piece, connect with its own validation, load dynamic options', async () => {
  const list = await admin.get('/api/v1/custom-connectors/pieces');
  assert.equal(list.status, 200);
  assert.ok(list.data.onDisk.some((p) => p.pkg === '@forxflow/piece-demo' && p.version === '1.0.0' && p.readOnly));
  const inst = await admin.post('/api/v1/custom-connectors/pieces', { package: '@forxflow/piece-demo', version: '1.0.0' });
  assert.equal(inst.status, 201, JSON.stringify(inst.data));
  assert.equal(inst.data.app.id, 'ap_forxflow_demo'); assert.equal(inst.data.app.actions, 9); assert.equal(inst.data.app.triggers, 1);
  for (const ws of [team.id, personal.id]) assert.ok((await admin.get(`/api/v1/connectors?workspaceId=${ws}`)).data.connectors.some((c) => c.id === 'ap_forxflow_demo'), 'pieces are shared');
  const c = (await admin.get(`/api/v1/connectors?workspaceId=${team.id}`)).data.connectors.find((x) => x.id === 'ap_forxflow_demo');
  assert.deepEqual(c.auth.fields.map((f) => f.key), ['p_baseUrl', 'p_token', '__method']);
  const send = c.actions.find((a) => a.id === 'send_message');
  assert.equal(send.fields.find((f) => f.key === 'channel').widget, 'pieceOptions');
  assert.deepEqual(send.fields.find((f) => f.key === 'priority').options.map((o) => o.value), ['', 'json:1', 'json:2']);

  demoConn = await conn(team.id, 'ap_forxflow_demo', 'Demo', { p_baseUrl: mock.base, p_token: 'demo-token' });
  const ok = await admin.post(`/api/v1/connections/${demoConn}/test`);
  assert.equal(ok.data.ok, true, JSON.stringify(ok.data));
  const bad = await conn(team.id, 'ap_forxflow_demo', 'Demo bad', { p_baseUrl: mock.base, p_token: 'wrong' });
  assert.match(JSON.stringify((await admin.post(`/api/v1/connections/${bad}/test`)).data), /Token rejected by Demo/);

  const opts = await admin.post('/api/v1/custom-connectors/ap_forxflow_demo/options', { workspaceId: team.id, action: 'send_message', prop: 'channel', connectionId: demoConn, params: {} });
  assert.equal(opts.status, 200, JSON.stringify(opts.data));
  assert.deepEqual(opts.data.options, [{ label: 'general', value: 'C1' }, { label: 'devops', value: 'C2' }]);
});

test('Pieces: run actions per item with typed inputs, store, files, and readable errors', async () => {
  const wf = await mkWf(team.id, 'Demo send', [N('t', 'core.manual'), N('s', 'ap_forxflow_demo.send_message', { channel: 'C2', text: 'Hello {{ $json.who }}', count: '3', urgent: true, meta: { k: 'v' }, priority: 'json:2' }, { credentialId: demoConn, name: 'Notify demo' })], [E('t', 's')]);
  const out = await run(wf, [{ who: 'Ada' }, { who: 'Bola' }]);
  assert.equal(out.status, 'success', JSON.stringify(out.error));
  assert.equal(out.result.length, 2);
  assert.deepEqual(out.result[1].received, { channel: 'C2', text: 'Hello Bola', count: 3, urgent: true, meta: { k: 'v' }, priority: 2, step: 'Notify demo' });

  const counter = await mkWf(team.id, 'Counter', [N('t', 'core.manual'), N('c', 'ap_forxflow_demo.counter', { name: 'hits' })], [E('t', 'c')]);
  assert.equal((await run(counter, {})).result[0].count, 1);
  assert.equal((await run(counter, {})).result[0].count, 2, 'piece store persists between runs');

  const file = await mkWf(team.id, 'File', [N('t', 'core.manual'), N('f', 'ap_forxflow_demo.write_file')], [E('t', 'f')]);
  assert.equal((await run(file, {})).result[0].url, `data:application/octet-stream;base64,${Buffer.from('hello').toString('base64')}`);

  const boom = await mkWf(team.id, 'Boom', [N('t', 'core.manual'), N('b', 'ap_forxflow_demo.boom')], [E('t', 'b')]);
  const b = await run(boom, {});
  assert.equal(b.status, 'error'); assert.match(b.error.message, /Request failed \(HTTP 422\) — \{"error":"nope"\}/);
});

test('Pieces: sandbox blocks files, processes, env and private networks; timeouts kill the child', async () => {
  const one = async (action, params = {}) => run(await mkWf(team.id, `probe ${action} ${Math.random()}`, [N('t', 'core.manual'), N('p', `ap_forxflow_demo.${action}`, params)], [E('t', 'p')]), {});
  const fsr = await one('fsprobe', { path: '/etc/passwd' });
  assert.equal(fsr.status, 'error'); assert.match(fsr.error.message, /ERR_ACCESS_DENIED|Access to this API has been restricted|permission/i);
  const sp = await one('spawn');
  assert.equal(sp.status, 'error'); assert.match(sp.error.message, /ERR_ACCESS_DENIED|restricted|permission/i);
  const env = await one('env');
  assert.equal(env.status, 'success'); assert.ok(!env.result[0].keys.some((k) => /FORXFLOW|KEY|SECRET|TOKEN|AWS/i.test(k)), env.result[0].keys.join());

  config.egressAllowPrivate = false;
  try {
    for (const via of ['fetch', 'http']) {
      for (const url of [`${mock.base}/echo`, 'http://169.254.169.254/latest/meta-data/', 'http://localhost:8080/']) {
        const r = await one('probe', { url, via });
        assert.equal(r.status, 'error', `${via} ${url}`); assert.match(r.error.message, /private address|Blocked|EGRESS/i, `${via} ${url}: ${r.error.message}`);
      }
    }
    config.egressAllowHosts = ['127.0.0.1'];
    const allowed = await one('probe', { url: `${mock.base}/echo`, via: 'http' });
    assert.equal(allowed.status, 'success', JSON.stringify(allowed.error)); assert.equal(allowed.result[0].status, 200);
  } finally { config.egressAllowPrivate = true; config.egressAllowHosts = []; }

  const prev = config.pieceTimeoutMs; config.pieceTimeoutMs = 1500;
  try { const s = await one('slow'); assert.equal(s.status, 'error'); assert.match(s.error.message, /timed out/); } finally { config.pieceTimeoutMs = prev; }
});

test('Pieces: admin-only management, exact versions, allow-list, disable and delete guards, MCP visibility', async () => {
  const key = await admin.post('/api/v1/api-keys', { workspaceId: team.id, name: 'k', scopes: ['connections:read', 'connections:write', 'mcp', 'workflows:read'] });
  const kc = apiKeyClient(srv.base, key.data.token);
  assert.equal((await kc.get('/api/v1/custom-connectors/pieces')).status, 403);
  assert.equal((await admin.post('/api/v1/custom-connectors/pieces', { package: 'lodash', version: '4.17.21' })).status, 400);
  assert.match((await admin.post('/api/v1/custom-connectors/pieces', { package: '@activepieces/piece-slack', version: '^0.23.0' })).data.error, /exact version/);
  config.piecesInstall = 'disabled';
  try { assert.equal((await admin.post('/api/v1/custom-connectors/pieces', { package: '@activepieces/piece-slack', version: '0.23.4' })).status, 403); } finally { config.piecesInstall = 'enabled'; }

  const tools = await kc.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_node_types', arguments: { app: 'ap_forxflow_demo' } } });
  assert.match(JSON.stringify(tools.data), /ap_forxflow_demo\.send_message/);

  assert.equal((await admin.patch('/api/v1/custom-connectors/ap_forxflow_demo', { enabled: false })).status, 200);
  assert.ok(!(await admin.get(`/api/v1/connectors?workspaceId=${team.id}`)).data.connectors.some((c) => c.id === 'ap_forxflow_demo'));
  const wfs = (await admin.get(`/api/v1/workflows?workspaceId=${team.id}`)).data.workflows;
  const counter = wfs.find((w) => w.name === 'Counter');
  const r = await run(counter, {});
  assert.ok(r.status === 'error' || r.error, 'disabled pieces cannot run'); assert.match(JSON.stringify(r), /not available in this workspace/);
  await admin.patch('/api/v1/custom-connectors/ap_forxflow_demo', { enabled: true });
  assert.equal((await admin.del('/api/v1/custom-connectors/ap_forxflow_demo')).status, 409, 'in use by workflows');
});
