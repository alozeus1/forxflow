import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startServer, client, apiKeyClient, setupAdmin, N, E, sleep } from './helpers.js';

let srv, admin, team, personal;
before(async () => { srv = await startServer(); admin = client(srv.base); ({ team, personal } = await setupAdmin(admin)); });
after(async () => { await srv.stop(); });

test('setup is one-time; status and login/logout work; weak passwords rejected', async () => {
  assert.equal((await admin.post('/api/v1/auth/setup', { name: 'x', email: 'x@y.io', password: 'Another-Pass-123' })).status, 409);
  const anon = client(srv.base);
  assert.equal((await anon.get('/api/v1/auth/status')).data.setupRequired, false);
  assert.equal((await anon.get('/api/v1/workflows?workspaceId=' + team.id)).status, 401);
  assert.equal((await anon.post('/api/v1/auth/login', { email: 'godwill@webforxtech.com', password: 'wrong' })).status, 401);
  const ok = await anon.post('/api/v1/auth/login', { email: 'GODWILL@webforxtech.com', password: 'Sup3r-Secret-Pass!' });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('set-cookie'), /HttpOnly/i);
  assert.match(ok.headers.get('set-cookie'), /SameSite=Lax/i);
  assert.equal((await anon.post('/api/v1/auth/logout')).status, 200);
  assert.equal((await anon.get('/api/v1/auth/me')).status, 401);
  const inv = await admin.post('/api/v1/auth/invites', { email: 'weak@webforxtech.com', workspaceId: team.id, role: 'viewer' });
  const tok = inv.data.inviteUrl.split('/').pop();
  assert.equal((await client(srv.base).post('/api/v1/auth/accept-invite', { token: tok, name: 'W', password: 'short' })).status, 400);
});

test('CSRF header is required for cookie-authenticated writes', async () => {
  const r = await fetch(`${srv.base}/api/v1/workflows`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: admin.cookie }, body: JSON.stringify({ workspaceId: team.id, name: 'x' }) });
  assert.equal(r.status, 403);
});

let editor, viewer, editorUser;
test('invites, roles and workspace isolation', async () => {
  const inv = await admin.post('/api/v1/auth/invites', { email: 'amaka@webforxtech.com', workspaceId: team.id, role: 'editor' });
  assert.equal(inv.status, 201);
  editor = client(srv.base);
  const info = await editor.get(`/api/v1/auth/invite/${inv.data.inviteUrl.split('/').pop()}`);
  assert.equal(info.data.email, 'amaka@webforxtech.com');
  const acc = await editor.post('/api/v1/auth/accept-invite', { token: inv.data.inviteUrl.split('/').pop(), name: 'Amaka Eze', password: 'Amaka-Strong-Pass1' });
  assert.equal(acc.status, 201);
  editorUser = acc.data.user;
  assert.equal(acc.data.workspaces.length, 2); // personal + team
  // invite reuse fails
  assert.equal((await client(srv.base).post('/api/v1/auth/accept-invite', { token: inv.data.inviteUrl.split('/').pop(), name: 'X', password: 'Amaka-Strong-Pass1' })).status, 404);
  // editor cannot see admin's personal workspace
  assert.equal((await editor.get(`/api/v1/workflows?workspaceId=${personal.id}`)).status, 404);
  // viewer
  const inv2 = await admin.post('/api/v1/auth/invites', { email: 'viewer@webforxtech.com', workspaceId: team.id, role: 'viewer' });
  viewer = client(srv.base);
  await viewer.post('/api/v1/auth/accept-invite', { token: inv2.data.inviteUrl.split('/').pop(), name: 'Vic Viewer', password: 'Viewer-Strong-Pass1' });
  assert.equal((await viewer.get(`/api/v1/workflows?workspaceId=${team.id}`)).status, 200);
  assert.equal((await viewer.post('/api/v1/workflows', { workspaceId: team.id, name: 'nope' })).status, 403);
  // editor cannot manage members, admin can change roles
  assert.equal((await editor.post(`/api/v1/workspaces/${team.id}/members`, { email: 'viewer@webforxtech.com', role: 'admin' })).status, 403);
  const mem = await admin.get(`/api/v1/workspaces/${team.id}/members`);
  assert.equal(mem.data.members.length, 3);
  // personal workspaces cannot be shared
  assert.equal((await admin.post(`/api/v1/workspaces/${personal.id}/members`, { email: 'amaka@webforxtech.com', role: 'editor' })).status, 400);
  // shared space creation
  const ws2 = await editor.post('/api/v1/workspaces', { name: 'Intern sandbox', color: '#22c55e' });
  assert.equal(ws2.status, 201);
  assert.equal(ws2.data.workspace.role, 'owner');
});

let wfId;
test('workflow CRUD, versions, optimistic concurrency, export/import, duplicate across workspaces', async () => {
  const c = await editor.post('/api/v1/workflows', { workspaceId: team.id, name: 'Demo', definition: { nodes: [N('t', 'core.manual'), N('s', 'core.set', { fields: [{ name: 'v', value: '1' }] })], edges: [E('t', 's')] } });
  assert.equal(c.status, 201); wfId = c.data.workflow.id;
  const u = await editor.put(`/api/v1/workflows/${wfId}`, { name: 'Demo v2', expectedVersion: 1 });
  assert.equal(u.status, 200); assert.equal(u.data.workflow.version, 2);
  assert.equal((await editor.put(`/api/v1/workflows/${wfId}`, { name: 'stale', expectedVersion: 1 })).status, 409);
  const vs = await editor.get(`/api/v1/workflows/${wfId}/versions`);
  assert.deepEqual(vs.data.versions.map((v) => v.version), [2, 1]);
  const rs = await editor.post(`/api/v1/workflows/${wfId}/versions/1/restore`);
  assert.equal(rs.data.workflow.name, 'Demo'); assert.equal(rs.data.workflow.version, 3);
  const ex = await editor.get(`/api/v1/workflows/${wfId}/export`);
  assert.equal(ex.data.format, 'forxflow/v1');
  const im = await editor.post('/api/v1/workflows/import', { workspaceId: team.id, data: ex.data });
  assert.equal(im.status, 201);
  const ws = (await editor.get('/api/v1/workspaces')).data.workspaces.find((w) => w.kind === 'personal');
  const dup = await editor.post(`/api/v1/workflows/${wfId}/duplicate`, { workspaceId: ws.id });
  assert.equal(dup.status, 201); assert.equal(dup.data.workflow.workspaceId, ws.id);
  assert.equal((await viewer.post(`/api/v1/workflows/${wfId}/duplicate`, { workspaceId: team.id })).status, 403);
});

test('activation is blocked until required settings are complete', async () => {
  const c = await editor.post('/api/v1/workflows', { workspaceId: team.id, name: 'Needs conn', definition: { nodes: [N('t', 'core.manual'), N('m', 'mattermost.postMessage', { message: 'hi' })], edges: [E('t', 'm')] } });
  const r = await editor.post(`/api/v1/workflows/${c.data.workflow.id}/activate`, { active: true });
  assert.equal(r.status, 400); assert.ok(r.data.details.some((d) => /no connection/.test(d.message)));
});

test('API keys: scoped, workspace-bound, cannot exceed role, revocable', async () => {
  assert.equal((await viewer.post('/api/v1/api-keys', { workspaceId: team.id, name: 'too much', scopes: ['workflows:write'] })).status, 403);
  const k = await editor.post('/api/v1/api-keys', { workspaceId: team.id, name: 'ci', scopes: ['workflows:read', 'workflows:run', 'executions:read'] });
  assert.equal(k.status, 201); assert.match(k.data.token, /^ffk_/);
  const kc = apiKeyClient(srv.base, k.data.token);
  assert.equal((await kc.get('/api/v1/workflows')).status, 200); // defaults to key's workspace
  assert.equal((await kc.post('/api/v1/workflows', { name: 'x' })).status, 403); // lacks scope
  const run = await kc.post(`/api/v1/workflows/${wfId}/run`, { input: { a: 1 } });
  assert.equal(run.status, 200); assert.equal(run.data.status, 'success');
  assert.equal((await kc.get(`/api/v1/workflows?workspaceId=${personal.id}`)).status, 403);
  assert.equal((await kc.get('/api/v1/api-keys')).status, 403);
  assert.equal((await apiKeyClient(srv.base, 'ffk_bogus_' + 'x'.repeat(30)).get('/api/v1/workflows')).status, 401);
  await editor.del(`/api/v1/api-keys/${k.data.id}`);
  assert.equal((await kc.get('/api/v1/workflows')).status, 401);
});

async function hookWorkflow(trigger, extraNodes = [], extraEdges = []) {
  const c = await admin.post('/api/v1/workflows', { workspaceId: team.id, name: 'hook ' + trigger.type, definition: { nodes: [trigger, ...extraNodes], edges: extraEdges } });
  assert.equal(c.status, 201, JSON.stringify(c.data));
  const g = await admin.get(`/api/v1/workflows/${c.data.workflow.id}`);
  const act = await admin.post(`/api/v1/workflows/${c.data.workflow.id}/activate`, { active: true });
  assert.equal(act.status, 200, JSON.stringify(act.data));
  return { id: c.data.workflow.id, url: g.data.webhooks[0].production, test: g.data.webhooks[0].test };
}

test('webhooks: signature verification (GitHub, Forgejo, Taiga, Mattermost, header), variables for secrets, idempotency', async () => {
  await admin.post('/api/v1/variables', { workspaceId: team.id, key: 'HOOK_SECRET', value: 's3cr3t', isSecret: true });
  const vars = await admin.get(`/api/v1/variables?workspaceId=${team.id}`);
  assert.equal(vars.data.variables.find((v) => v.key === 'HOOK_SECRET').value, null, 'secret values must not be returned');
  const body = JSON.stringify({ ref: 'refs/heads/main' });
  const sig = crypto.createHmac('sha256', 's3cr3t').update(body).digest('hex');

  const gh = await hookWorkflow(N('t', 'core.webhook', { authMode: 'github', secret: '{{ $vars.HOOK_SECRET }}' }));
  assert.equal((await fetch(gh.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=bad' }, body })).status, 401);
  const okRes = await fetch(gh.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${sig}`, 'x-github-delivery': 'd-1' }, body });
  assert.equal(okRes.status, 202);
  const dup = await (await fetch(gh.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${sig}`, 'x-github-delivery': 'd-1' }, body })).json();
  assert.equal(dup.duplicate, true);

  const fj = await hookWorkflow(N('t', 'forgejo.event', { secret: '{{ $vars.HOOK_SECRET }}', events: 'push' }));
  assert.equal((await fetch(fj.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forgejo-signature': sig, 'x-forgejo-event': 'push' }, body })).status, 202);
  assert.equal((await (await fetch(fj.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forgejo-signature': sig, 'x-forgejo-event': 'issues' }, body })).json()).ignored, true);
  assert.equal((await fetch(fj.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forgejo-signature': 'nope' }, body })).status, 401);

  const tg = await hookWorkflow(N('t', 'taiga.webhook', { secret: 's3cr3t' }));
  const tsig = crypto.createHmac('sha1', 's3cr3t').update(body).digest('hex');
  assert.equal((await fetch(tg.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-taiga-webhook-signature': tsig }, body })).status, 202);

  const mm = await hookWorkflow(N('t', 'mattermost.event', { secret: 'mm-tok', responseMode: 'lastNode' }), [N('r', 'core.set', { fields: [{ name: 'text', value: 'You said {{ $json.body.text }}' }], keepOthers: false })], [E('t', 'r')]);
  const mres = await fetch(mm.url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'token=mm-tok&text=hello&user_name=godwill' });
  assert.equal(mres.status, 200); assert.deepEqual(await mres.json(), { text: 'You said hello' });
  assert.equal((await fetch(mm.url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'token=wrong&text=x' })).status, 401);

  const hd = await hookWorkflow(N('t', 'core.webhook', { method: 'GET', authMode: 'header', headerName: 'X-Key', secret: 'k', responseMode: 'respondNode' }),
    [N('r', 'core.respondWebhook', { status: 201, body: { hello: '{{ $json.query.name }}' }, headers: [{ key: 'X-Custom', value: 'yes' }] })], [E('t', 'r')]);
  const g1 = await fetch(hd.url + '?name=Ada', { headers: { 'x-key': 'k' } });
  assert.equal(g1.status, 201); assert.equal(g1.headers.get('x-custom'), 'yes'); assert.deepEqual(await g1.json(), { hello: 'Ada' });
  assert.equal((await fetch(hd.url, { method: 'POST', headers: { 'x-key': 'k' } })).status, 405);
  assert.equal((await fetch(`${srv.base}/webhook/doesnotexist`, { method: 'POST' })).status, 404);
});

test('webhook test URL only works while the editor is listening', async () => {
  const c = await admin.post('/api/v1/workflows', { workspaceId: team.id, name: 'listen', definition: { nodes: [N('t', 'core.webhook', {})], edges: [] } });
  const g = await admin.get(`/api/v1/workflows/${c.data.workflow.id}`);
  const testUrl = g.data.webhooks[0].test;
  assert.equal((await fetch(testUrl, { method: 'POST' })).status, 404);
  const listening = admin.post(`/api/v1/workflows/${c.data.workflow.id}/test-trigger`, { nodeId: 't', timeoutMs: 5000 });
  await sleep(200);
  assert.equal((await fetch(testUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"sample":true}' })).status, 202);
  const r = await listening;
  assert.equal(r.data.ok, true); assert.equal(r.data.sample.body.sample, true);
  assert.equal((await fetch(g.data.webhooks[0].production, { method: 'POST' })).status, 404, 'inactive workflow rejects production hooks');
});

test('connections: secrets encrypted at rest and masked in API; deletion protected when in use', async () => {
  const c = await admin.post('/api/v1/connections', { workspaceId: team.id, connector: 'slack', name: 'Slack bot', data: { botToken: 'xoxb-very-secret' } });
  assert.equal(c.status, 201); assert.equal(c.data.connection.data.botToken, '••••••••');
  const { getDb } = await import('../server/src/db.js');
  const row = getDb().prepare('SELECT data_enc FROM connections WHERE id = ?').get(c.data.connection.id);
  assert.ok(!row.data_enc.includes('xoxb'), 'must be encrypted');
  assert.equal((await viewer.get(`/api/v1/connections/${c.data.connection.id}`)).data.connection.data.botToken, '••••••••');
  // masked value on PATCH keeps the old secret
  await admin.patch(`/api/v1/connections/${c.data.connection.id}`, { name: 'Slack', data: { botToken: '••••••••' } });
  const { decryptJson } = await import('../server/src/crypto.js');
  assert.equal(decryptJson(getDb().prepare('SELECT data_enc FROM connections WHERE id = ?').get(c.data.connection.id).data_enc).botToken, 'xoxb-very-secret');
  const wf = await admin.post('/api/v1/workflows', { workspaceId: team.id, name: 'uses slack', definition: { nodes: [N('t', 'core.manual'), N('s', 'slack.postMessage', { channel: '#x', text: 'y' }, { credentialId: c.data.connection.id })], edges: [E('t', 's')] } });
  assert.equal(wf.status, 201);
  assert.equal((await admin.del(`/api/v1/connections/${c.data.connection.id}`)).status, 409);
  // connection from another workspace is stripped on save
  const other = await admin.post('/api/v1/connections', { workspaceId: personal.id, connector: 'slack', name: 'mine', data: { botToken: 'xoxb-2' } });
  const put = await admin.put(`/api/v1/workflows/${wf.data.workflow.id}`, { definition: { nodes: [N('t', 'core.manual'), N('s', 'slack.postMessage', { channel: '#x', text: 'y' }, { credentialId: other.data.connection.id })], edges: [E('t', 's')] } });
  assert.equal(put.data.workflow.definition.nodes[1].credentialId, null);
});

test('templates install valid workflows; catalog, meta, openapi, stats, audit', async () => {
  const t = await admin.get('/api/v1/templates');
  assert.ok(t.data.templates.length >= 12);
  for (const tpl of t.data.templates) {
    const r = await admin.post(`/api/v1/templates/${tpl.id}/install`, { workspaceId: team.id });
    assert.equal(r.status, 201, tpl.id);
    const v = await admin.post('/api/v1/workflows/validate', { definition: r.data.workflow.definition });
    assert.equal(v.data.errors.length, 0, `${tpl.id}: ${JSON.stringify(v.data.errors)}`);
  }
  const hello = (await admin.get(`/api/v1/workflows?workspaceId=${team.id}&q=hello`)).data.workflows[0];
  const run = await admin.post(`/api/v1/workflows/${hello.id}/run`, {});
  assert.equal(run.data.status, 'success'); assert.equal(run.data.result[0].tier, 'VIP');
  assert.ok((await admin.get('/api/v1/connectors')).data.connectors.length >= 28);
  assert.equal((await admin.get('/api/v1/openapi.json')).data.openapi, '3.1.0');
  assert.ok((await admin.get(`/api/v1/workspaces/${team.id}/stats`)).data.executions7d > 0);
  const audit = await admin.get(`/api/v1/audit?workspaceId=${team.id}`);
  assert.ok(audit.data.events.some((e) => e.action === 'workflow.created'));
  assert.equal((await editor.get(`/api/v1/audit?workspaceId=${team.id}`)).status, 403);
  assert.equal((await fetch(`${srv.base}/healthz`)).status, 200);
  assert.equal((await fetch(`${srv.base}/metrics`)).status, 200);
});

test('admin can disable users (sessions revoked); users cannot self-demote', async () => {
  assert.equal((await admin.patch(`/api/v1/auth/users/${editorUser.id}`, { disabled: true })).status, 200);
  assert.equal((await editor.get('/api/v1/auth/me')).status, 401);
  const me = (await admin.get('/api/v1/auth/me')).data.user;
  assert.equal((await admin.patch(`/api/v1/auth/users/${me.id}`, { isAdmin: false })).status, 400);
  assert.equal((await viewer.get('/api/v1/auth/users')).status, 403);
});
