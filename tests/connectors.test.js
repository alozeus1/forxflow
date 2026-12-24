import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startServer, startMock, client, setupAdmin, N, E, sleep } from './helpers.js';

let srv, mock, c, ws;
before(async () => {
  mock = await startMock();
  srv = await startServer({ FORXFLOW_PROVIDER_OVERRIDES: '' });
  const { config } = await import('../server/src/config.js');
  config.providerOverrides = {
    'https://oauth2.googleapis.com/token': `${mock.base}/google/token`,
    'https://sheets.googleapis.com/v4/spreadsheets': `${mock.base}/sheets`,
    'https://gmail.googleapis.com/gmail/v1/users/me': `${mock.base}/gmail`,
  };
  c = client(srv.base); ({ team: ws } = await setupAdmin(c));
});
after(async () => { await srv.stop(); await mock.close(); });

const conn = async (connector, data, name = connector) => {
  const r = await c.post('/api/v1/connections', { workspaceId: ws.id, connector, name, data });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.connection.id;
};
const runDef = async (definition, input = {}) => {
  const w = await c.post('/api/v1/workflows', { workspaceId: ws.id, name: 'conn-test', definition });
  assert.equal(w.status, 201, JSON.stringify(w.data));
  return (await c.post(`/api/v1/workflows/${w.data.workflow.id}/run`, { input })).data;
};

test('Mattermost: test connection, post by team/channel name, DM', async () => {
  const id = await conn('mattermost', { serverUrl: `${mock.base}/mm`, accessToken: 'mm-token' });
  const t = await c.post(`/api/v1/connections/${id}/test`);
  assert.equal(t.data.ok, true); assert.equal(t.data.account, '@forxbot');
  const bad = await conn('mattermost', { serverUrl: `${mock.base}/mm`, accessToken: 'wrong' }, 'bad');
  assert.equal((await c.post(`/api/v1/connections/${bad}/test`)).data.ok, false);
  const out = await runDef({ nodes: [N('t', 'core.manual'), N('p', 'mattermost.postMessage', { team: 'webforx', channel: 'engineering', message: 'Deploy {{ $json.v }} done' }, { credentialId: id }),
    N('dm', 'mattermost.directMessage', { username: '@godwill', message: 'fyi' }, { credentialId: id })], edges: [E('t', 'p'), E('p', 'dm')] }, { v: '1.2.3' });
  assert.equal(out.status, 'success', JSON.stringify(out.error));
  const post = mock.calls.find((x) => x.path === '/mm/api/v4/posts' && x.body.channel_id === 'chan-engineering');
  assert.equal(post.body.message, 'Deploy 1.2.3 done');
  assert.equal(post.headers.authorization, 'Bearer mm-token');
  assert.ok(mock.calls.find((x) => x.path === '/mm/api/v4/channels/direct'));
});

test('Taiga: login + project slug lookup + create issue; polling trigger detects new issues', async () => {
  const id = await conn('taiga', { baseUrl: `${mock.base}/taiga`, username: 'svc', password: 'taiga-pw' });
  assert.equal((await c.post(`/api/v1/connections/${id}/test`)).data.account, 'svc-forxflow');
  const out = await runDef({ nodes: [N('t', 'core.manual'), N('i', 'taiga.createIssue', { project: 'webforx-platform', subject: '{{ $json.title }}', tags: 'a, b' }, { credentialId: id })], edges: [E('t', 'i')] }, { title: 'Login broken' });
  assert.equal(out.status, 'success', JSON.stringify(out.error));
  assert.equal(out.result[0].projectId, 42);
  const create = mock.calls.find((x) => x.path === '/taiga/api/v1/issues' && x.method === 'POST');
  assert.deepEqual(create.body.tags, ['a', 'b']); assert.equal(create.headers.authorization, 'Bearer tg-token');
  // Polling: first poll initialises state silently; a new issue then fires the workflow.
  const wf = await c.post('/api/v1/workflows', { workspaceId: ws.id, name: 'taiga poll', definition: { nodes: [N('p', 'taiga.newItem', { project: 'webforx-platform', itemType: 'issues', intervalMinutes: 1 }, { credentialId: id }), N('s', 'datastore.set', { table: 'polled', key: '{{ $json.id }}', data: { subject: '{{ $json.subject }}' } })], edges: [E('p', 's')] } });
  const { runPoll } = await import('../server/src/engine/triggers.js');
  await c.post(`/api/v1/workflows/${wf.data.workflow.id}/activate`, { active: true });
  await sleep(2500); // initial poll (state init)
  mock.state.issues++; // a new issue appears in Taiga
  const r = await runPoll(wf.data.workflow.id, 'p');
  assert.equal(r.items.length, 1);
  await sleep(500);
  const rows = (await c.get(`/api/v1/datastore/polled/rows?workspaceId=${ws.id}`)).data.rows;
  assert.equal(rows.length, 1);
});

test('Forgejo: create issue with token auth', async () => {
  const id = await conn('forgejo', { baseUrl: `${mock.base}/git`, token: 'fj' });
  const out = await runDef({ nodes: [N('t', 'core.manual'), N('i', 'forgejo.createIssue', { owner: 'webforx', repo: 'platform', title: 'Bug: {{ $json.t }}', body: 'details' }, { credentialId: id })], edges: [E('t', 'i')] }, { t: 'X' });
  assert.equal(out.status, 'success', JSON.stringify(out.error));
  assert.equal(out.result[0].number, 7);
  assert.equal(mock.calls.find((x) => x.path === '/git/api/v1/repos/webforx/platform/issues').headers.authorization, 'token fj');
});

test('Google Sheets via service account (JWT) — append mapped by header, lookup; Gmail send builds MIME', async () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const sa = JSON.stringify({ client_email: 'forxflow@proj.iam.gserviceaccount.com', private_key: privateKey, token_uri: 'https://oauth2.googleapis.com/token' });
  const id = await conn('google', { authMethod: 'serviceAccount', serviceAccountJson: sa });
  const out = await runDef({ nodes: [N('t', 'core.manual'),
    N('a', 'googleSheets.appendRow', { spreadsheetId: 'SHEET', sheet: 'Sheet1', mapping: 'columns', columns: [{ header: 'Email', value: '{{ $json.email }}' }, { header: 'Name', value: '{{ $json.name }}' }] }, { credentialId: id }),
    N('l', 'googleSheets.lookupRows', { spreadsheetId: 'SHEET', sheet: 'Sheet1', column: 'Email', value: "{{ $node['t'].json.email }}" }, { credentialId: id }),
    N('m', 'gmail.send', { to: '{{ $json.Email }}', subject: 'Héllo', text: 'Welcome' }, { credentialId: id })],
  edges: [E('t', 'a'), E('a', 'l'), E('l', 'm')] }, { name: 'Grace', email: 'grace@x.io' });
  assert.equal(out.status, 'success', JSON.stringify(out.error));
  const tok = mock.calls.find((x) => x.path === '/google/token');
  assert.match(tok.body, /grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer/);
  const append = mock.calls.find((x) => x.path.endsWith(':append'));
  assert.deepEqual(append.body.values[0], ['Grace', 'grace@x.io', '']);
  assert.equal(append.headers.authorization, 'Bearer g-token');
  const mail = mock.calls.find((x) => x.path === '/gmail/messages/send');
  const mime = Buffer.from(mail.body.raw, 'base64url').toString();
  assert.match(mime, /To: grace@x.io/); assert.match(mime, /Subject: =\?UTF-8\?B\?/);
  // Unknown column → clear error, not retried
  const bad = await runDef({ nodes: [N('t', 'core.manual'), N('a', 'googleSheets.appendRow', { spreadsheetId: 'SHEET', columns: [{ header: 'Nope', value: 'x' }] }, { credentialId: id })], edges: [E('t', 'a')] });
  assert.equal(bad.status, 'error'); assert.match(bad.error.message, /Columns not found/);
});

test('AI: OpenAI-compatible agent calls a workflow tool; extract + classify routing; Anthropic chat', async () => {
  const oa = await conn('openai', { apiKey: 'sk-test', baseUrl: `${mock.base}/openai/v1`, defaultModel: 'test-model' });
  const tool = await c.post('/api/v1/workflows', { workspaceId: ws.id, name: 'create ticket tool', definition: { nodes: [N('t', 'core.subworkflow'), N('s', 'core.set', { fields: [{ name: 'ticket', value: 'T-{{ $json.subject.length }}' }] })], edges: [E('t', 's')] } });
  const out = await runDef({ nodes: [N('t', 'core.manual'), N('ag', 'ai.agent', { prompt: '{{ $json.text }}', tools: [{ workflowId: tool.data.workflow.id, name: 'create_ticket', description: 'Create a ticket' }] }, { credentialId: oa })], edges: [E('t', 'ag')] }, { text: 'The printer is on fire' });
  assert.equal(out.status, 'success', JSON.stringify(out.error));
  assert.match(out.result[0].output, /T-15/);
  assert.equal(out.result[0].steps[0].tool, 'create_ticket');
  const ex = await runDef({ nodes: [N('t', 'core.manual'), N('x', 'ai.extract', { text: 'Invoice from Ada Lovelace for $42', fields: [{ name: 'customerName' }, { name: 'amount', type: 'number' }] }, { credentialId: oa })], edges: [E('t', 'x')] });
  assert.deepEqual(ex.result[0], { customerName: 'Ada Lovelace', amount: 42 });
  const cl = await runDef({ nodes: [N('t', 'core.manual'), N('c', 'ai.classify', { text: 'app crashes', categories: [{ label: 'feature' }, { label: 'bug' }] }, { credentialId: oa }), N('bug', 'core.set', { fields: [{ name: 'route', value: 'bug' }] })], edges: [E('t', 'c'), E('c', 'bug', 'case_1')] });
  assert.equal(cl.result[0].route, 'bug'); assert.equal(cl.result[0].classification, 'bug');
  const an = await conn('anthropic', { apiKey: 'ak', baseUrl: `${mock.base}/anthropic` });
  const a = await runDef({ nodes: [N('t', 'core.manual'), N('ch', 'ai.chat', { prompt: 'Godwill', model: 'claude-sonnet-5-5' }, { credentialId: an })], edges: [E('t', 'ch')] });
  assert.equal(a.result[0].text, 'claude says hi to Godwill');
  // Wrong connection type is rejected
  const sl = await conn('slack', { botToken: 'x' });
  const w = await runDef({ nodes: [N('t', 'core.manual'), N('ch', 'ai.chat', { prompt: 'x' }, { credentialId: sl })], edges: [E('t', 'ch')] });
  assert.equal(w.status, 'error'); assert.match(w.error.message, /cannot use a slack connection/);
});

test('HTTP Request: saved bearer auth, base URL, query, JSON body, split array', async () => {
  const id = await conn('http', { authType: 'bearer', baseUrl: mock.base, token: 'tok123' });
  const out = await runDef({ nodes: [N('t', 'core.manual'), N('h', 'http.request', { method: 'POST', url: '/echo', query: [{ key: 'q', value: '{{ $json.q }}' }], bodyType: 'json', body: { a: '{{ $json.q }}' } }, { credentialId: id }),
    N('l', 'http.request', { url: `${mock.base}/list`, splitField: 'data' })], edges: [E('t', 'h'), E('h', 'l')] }, { q: 'forx' });
  assert.equal(out.status, 'success', JSON.stringify(out.error));
  assert.equal(out.result.length, 3);
  const echo = mock.calls.find((x) => x.path === '/echo' && x.query.q === 'forx');
  assert.equal(echo.headers.authorization, 'Bearer tok123'); assert.deepEqual(echo.body, { a: 'forx' });
});

test('missing connection gives an actionable error', async () => {
  const out = await runDef({ nodes: [N('t', 'core.manual'), N('m', 'mattermost.postMessage', { channelId: 'x', message: 'y' })], edges: [E('t', 'm')] });
  assert.equal(out.status, 'error'); assert.match(out.error.message, /needs a Mattermost connection/);
});
