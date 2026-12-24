// Test harness: boots a real ForxFlow server on a random port with a throwaway data dir,
// plus a mock "provider" server that imitates Mattermost, Taiga, Forgejo, Google, OpenAI, Anthropic, Slack.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const PET_SPEC = `openapi: 3.0.3
info:
  title: Pet API
  version: 1.2.0
  description: Test API for the OpenAPI importer.
servers:
  - url: /petapi/v1
security:
  - ApiKeyAuth: []
components:
  securitySchemes:
    ApiKeyAuth: { type: apiKey, in: header, name: X-API-Key }
  parameters:
    PetId: { name: petId, in: path, required: true, schema: { type: string } }
  schemas:
    NewPet:
      type: object
      required: [name]
      properties:
        name: { type: string, description: Pet name }
        tag: { type: string, enum: [dog, cat, bird] }
        age: { type: integer }
        vaccinated: { type: boolean }
        owner: { $ref: '#/components/schemas/Owner' }
    Owner: { type: object, properties: { email: { type: string } } }
paths:
  /me:
    get: { operationId: whoAmI, summary: Who am I, tags: [Account], responses: { '200': { description: ok } } }
  /pets:
    get:
      operationId: listPets
      summary: List pets
      tags: [Pets]
      parameters:
        - { name: limit, in: query, schema: { type: integer } }
        - { name: tag, in: query, schema: { type: string } }
      responses: { '200': { description: A list of pets } }
    post:
      operationId: createPet
      summary: Create a pet
      tags: [Pets]
      parameters:
        - { name: X-Tenant, in: header, schema: { type: string } }
      requestBody:
        required: true
        content: { application/json: { schema: { $ref: '#/components/schemas/NewPet' } } }
      responses: { '201': { description: Created } }
  /pets/{petId}:
    parameters: [ { $ref: '#/components/parameters/PetId' } ]
    get: { operationId: getPet, summary: Get a pet, tags: [Pets], responses: { '200': { description: ok } } }
    delete: { operationId: deletePet, summary: Delete a pet, tags: [Pets], responses: { '204': { description: gone } } }
`;

export async function startMock() {
  const calls = [];
  let toolRound = 0;
  const state = { sheet: [['Name', 'Email', 'Score'], ['Ada', 'ada@x.io', '90']], issues: 0, failNext: 0 };
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    let json = null; try { json = body ? JSON.parse(body) : null; } catch { /* form */ }
    const u = new URL(req.url, 'http://x');
    calls.push({ method: req.method, path: u.pathname, query: Object.fromEntries(u.searchParams), headers: req.headers, body: json ?? body });
    const send = (code, obj, headers = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(obj)); };
    const p = u.pathname;
    if (state.failNext > 0 && p.startsWith('/flaky')) { state.failNext--; return send(503, { error: 'unavailable' }); }
    if (p.startsWith('/flaky')) return send(200, { ok: true, attempt: 'final' });
    if (p === '/redirect-private') { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }); return res.end(); }
    // Mattermost
    if (p === '/mm/api/v4/users/me') return req.headers.authorization === 'Bearer mm-token' ? send(200, { id: 'bot1', username: 'forxbot' }) : send(401, { message: 'bad token' });
    if (p.startsWith('/mm/api/v4/teams/name/webforx/channels/name/')) return send(200, { id: 'chan-' + p.split('/').pop() });
    if (p === '/mm/api/v4/posts' && state.mmDown) return send(503, { message: 'down' });
    if (p === '/mm/api/v4/posts') return req.headers.authorization !== 'Bearer mm-token' ? send(401, { message: 'invalid token' }) : send(201, { id: 'post1', channel_id: json.channel_id, message: json.message, create_at: 1 });
    if (p.startsWith('/mm/api/v4/users/username/')) return send(200, { id: 'user-' + p.split('/').pop() });
    if (p === '/mm/api/v4/channels/direct') return send(201, { id: 'dm1' });
    // Taiga
    if (p === '/taiga/api/v1/auth') return json?.password === 'taiga-pw' ? send(200, { auth_token: 'tg-token' }) : send(400, { _error_message: 'bad creds' });
    if (p === '/taiga/api/v1/projects/by_slug') return send(200, { id: 42, slug: u.searchParams.get('slug') });
    if (p === '/taiga/api/v1/issues' && req.method === 'POST') { state.issues++; return send(201, { id: 900 + state.issues, ref: 10 + state.issues, subject: json.subject, project: json.project }); }
    if (p === '/taiga/api/v1/issues' && req.method === 'GET') return send(200, Array.from({ length: state.issues }, (_, i) => ({ id: 901 + i, ref: 11 + i, subject: `Issue ${i + 1}` })));
    if (p === '/taiga/api/v1/users/me') return send(200, { username: 'svc-forxflow' });
    // Forgejo
    if (p === '/git/api/v1/user') return send(200, { login: 'forx' });
    if (/^\/git\/api\/v1\/repos\/[^/]+\/[^/]+\/issues$/.test(p)) return send(201, { number: 7, id: 77, html_url: 'https://git/x/7', title: json.title });
    // Google
    if (p === '/google/token') return send(200, { access_token: 'g-token', expires_in: 3600 });
    if (p.startsWith('/sheets/') && p.endsWith(':append')) { state.sheet.push(json.values[0]); return send(200, { updates: { updatedRange: 'Sheet1!A3:C3', updatedRows: 1 } }); }
    if (p.startsWith('/sheets/')) {
      const range = decodeURIComponent(p.split('/values/')[1] || '');
      if (range.endsWith('!1:1')) return send(200, { values: [state.sheet[0]] });
      return send(200, { values: state.sheet });
    }
    if (p === '/gmail/profile') return state.gmailDown ? send(state.gmailDown, { error: { message: 'Invalid Credentials' } }) : send(200, { emailAddress: 'hello@wftconnect.com' });
    if (p === '/gmail/messages' && req.method === 'GET') { // newest first, paged, honours after:, like Gmail
      if (state.gmailDown) return send(state.gmailDown, { error: { message: 'Invalid Credentials' } });
      const after = Number(/after:(\d+)/.exec(u.searchParams.get('q') || '')?.[1] || 0) * 1000; const size = Math.min(state.gmailPage || 500, Number(u.searchParams.get('maxResults') || 100)); const from = Number(u.searchParams.get('pageToken') || 0);
      const all = (state.mailbox || []).filter((m) => m.at >= after).sort((a, b) => b.at - a.at);
      return send(200, { messages: all.slice(from, from + size).map((m) => ({ id: m.id })), nextPageToken: from + size < all.length ? String(from + size) : undefined });
    }
    if (p.startsWith('/gmail/messages/') && req.method === 'GET') {
      const m = (state.mailbox || []).find((x) => x.id === decodeURIComponent(p.split('/').pop())); if (!m || m.deleted) return send(404, { error: { message: 'Not Found' } });
      const want = u.searchParams.getAll('metadataHeaders').map((x) => x.toLowerCase());
      return send(200, { id: m.id, internalDate: String(m.at), payload: { headers: Object.entries(m.headers).filter(([k]) => want.includes(k.toLowerCase())).map(([name, value]) => ({ name, value })) } });
    }
    if (p === '/gmail/messages/send') return send(200, { id: 'm1', threadId: 't1' });
    // OpenAI-compatible: first call asks for a tool, second answers.
    if (p === '/openai/v1/chat/completions') {
      if (json.tools?.length && toolRound === 0) { toolRound++; return send(200, { model: json.model, choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: json.tools[0].function.name, arguments: JSON.stringify({ input: { subject: 'Printer on fire' } }) } }] } }], usage: { total_tokens: 10 } }); }
      toolRound = 0;
      const last = json.messages[json.messages.length - 1];
      if (json.response_format?.type === 'json_object') return send(200, { model: json.model, choices: [{ message: { content: JSON.stringify(/Labels/.test(last.content) ? { label: 'bug', confidence: 0.9 } : { customerName: 'Ada Lovelace', amount: 42 }) } }] });
      return send(200, { model: json.model, choices: [{ finish_reason: 'stop', message: { content: last.role === 'tool' ? `Done: ${last.content}` : `echo: ${last.content}` } }], usage: { total_tokens: 5 } });
    }
    if (p === '/anthropic/v1/messages') return req.headers['x-api-key'] === 'ak' && req.headers['anthropic-version'] ? send(200, { model: json.model, content: [{ type: 'text', text: `claude says hi to ${json.messages[0].content}` }], stop_reason: 'end_turn', usage: {} }) : send(401, {});
    if (p === '/slack/api/chat.postMessage') return send(200, { ok: true, channel: json.channel, ts: '1.2' });
    // MCP server imitating the AWS MCP Server (SigV4) — answers over SSE like Streamable HTTP servers may.
    if (p === '/awsmcp' || p === '/plainmcp') {
      if (p === '/awsmcp' && !/^AWS4-HMAC-SHA256 Credential=AKIATEST\/\d{8}\/us-east-1\/aws-mcp\/aws4_request, SignedHeaders=.*host.*x-amz-date.*, Signature=[0-9a-f]{64}$/.test(req.headers.authorization || '')) return send(403, { message: 'bad sigv4' });
      if (!json.id && json.id !== 0) { res.writeHead(202); return res.end(); }
      const reply = (result) => { if (p === '/awsmcp') { res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' }); res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: json.id, result })}\n\n`); } else send(200, { jsonrpc: '2.0', id: json.id, result }); };
      if (json.method === 'initialize') return reply({ protocolVersion: json.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'aws-mcp-mock', version: '1' } });
      if (json.method === 'tools/list') return reply({ tools: [{ name: 'aws___search_documentation', description: 'Search AWS docs', inputSchema: { type: 'object', properties: { search_phrase: { type: 'string' } }, required: ['search_phrase'] } }] });
      if (json.method === 'tools/call') { state.lastMcpMeta = json.params._meta; return reply({ content: [{ type: 'text', text: JSON.stringify({ results: [{ title: `Docs for ${json.params.arguments.search_phrase || json.params.arguments.input?.subject}` }] }) }] }); }
      return send(200, { jsonrpc: '2.0', id: json.id, error: { code: -32601, message: 'nope' } });
    }
    // OpenAPI-described "Pet API" (spec served at /petapi/openapi.yaml)
    if (p === '/petapi/openapi.yaml') { res.writeHead(200, { 'content-type': 'application/yaml' }); return res.end(PET_SPEC); }
    if (p.startsWith('/petapi/v1/')) {
      if (req.headers['x-api-key'] !== 'pet-key') return send(401, { error: 'missing or bad X-API-Key' });
      if (p === '/petapi/v1/me') return send(200, { user: 'svc-forxflow' });
      if (p === '/petapi/v1/pets' && req.method === 'GET') return send(200, [{ id: 1, name: 'Rex', tag: u.searchParams.get('tag') }, { id: 2, name: 'Tom', tag: u.searchParams.get('tag') }].slice(0, Number(u.searchParams.get('limit') || 10)));
      if (p === '/petapi/v1/pets' && req.method === 'POST') return json?.name ? send(201, { id: 3, ...json, tenant: req.headers['x-tenant'] || null }) : send(422, { error: 'name is required' });
      const m = /^\/petapi\/v1\/pets\/([^/]+)$/.exec(p);
      if (m && req.method === 'GET') return m[1] === '404' ? send(404, { error: 'no such pet' }) : send(200, { id: decodeURIComponent(m[1]), name: 'Rex' });
      if (m && req.method === 'DELETE') return send(204, {});
    }
    // Apprise API
    if (p.startsWith('/apprise/')) {
      if (state.appriseAuth && req.headers.authorization !== `Basic ${Buffer.from('ap:ap-pw').toString('base64')}`) return send(401, { error: 'auth' });
      if (p === '/apprise/status') return send(200, { config_lock: false, status: { persistent_storage: true } });
      if (p === '/apprise/json/urls/team') return send(200, { tags: ['devops', 'oncall'], urls: [{ url: 'msteams://****', tags: ['devops'] }, { url: 'ntfys://****', tags: ['oncall'] }] });
      if (p.startsWith('/apprise/json/urls/')) { res.writeHead(204); return res.end(); }
      if (p === '/apprise/notify/team') return json?.tag === 'nomatch' ? send(424, { error: 'no requested tag matched' }) : send(200, { ok: true });
      if (p.startsWith('/apprise/notify/') && p !== '/apprise/notify/') return send(404, { error: 'no configuration' });
      if (p === '/apprise/notify/') return json?.urls ? send(200, { ok: true }) : send(400, { error: 'no valid URLs' });
    }
    // Email providers for Campaigns
    if (p === '/resend/emails') { if (state.resendDown) return send(state.resendDown, { message: 'service unavailable' }); if (state.resendReject?.includes(json.to[0])) return send(422, { message: 'invalid recipient' }); (state.resend ||= []).push({ ...json, auth: req.headers.authorization }); return send(200, { id: `re_${state.resend.length}` }); }
    if (p === '/ses/v2/email/outbound-emails') {
      if (!/^AWS4-HMAC-SHA256 Credential=AKIASES\/\d{8}\/us-east-1\/ses\/aws4_request, SignedHeaders=.*, Signature=[0-9a-f]{64}$/.test(req.headers.authorization || '')) return send(403, { message: 'bad signature' });
      (state.ses ||= []).push({ ...json, raw: Buffer.from(json.Content.Raw.Data, 'base64').toString('utf8') }); return send(200, { MessageId: `ses-${state.ses.length}` });
    }
    if (p === '/sns/cert.pem') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(state.snsPem || ''); }
    if (p === '/sns/confirm') { state.snsConfirmed = (state.snsConfirmed || 0) + 1; return send(200, { ok: true }); }
    // Demo Activepieces-style API used by tests/fixtures piece
    if (p.startsWith('/demo/')) {
      if (req.headers.authorization !== 'Bearer demo-token') return send(401, { error: 'bad token' });
      if (p === '/demo/me') return send(200, { name: 'demo-user' });
      if (p === '/demo/channels') return send(200, { channels: [{ id: 'C1', name: 'general' }, { id: 'C2', name: 'devops' }] });
      if (p === '/demo/messages') return send(200, { ok: true, received: json });
    }
    if (p === '/echo') return send(200, { method: req.method, query: Object.fromEntries(u.searchParams), body: json ?? body, auth: req.headers.authorization || null });
    if (p === '/list') return send(200, { data: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    send(404, { error: 'mock: no route ' + p });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, calls, state, close: () => new Promise((r) => server.close(r)), reset: () => { calls.length = 0; } };
}

export async function startServer(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forxflow-test-'));
  Object.assign(process.env, {
    FORXFLOW_DATA_DIR: dir, FORXFLOW_ENV: 'test', FORXFLOW_LOG_LEVEL: 'error', FORXFLOW_EGRESS_ALLOW_PRIVATE: 'true',
    FORXFLOW_ENCRYPTION_KEYS: `k1:${crypto.randomBytes(32).toString('base64')}`, FORXFLOW_PORT: '0', FORXFLOW_PUBLIC_URL: 'http://127.0.0.1:0',
    FORXFLOW_PIECES_DIRS: path.resolve(path.dirname(new URL(import.meta.url).pathname), 'fixtures/pieces'), FORXFLOW_PIECES_ALLOW: '@activepieces/piece-,@forxflow/piece-', ...extraEnv,
  });
  const { start } = await import('../server/src/index.js');
  const inst = await start({ port: 0 });
  const base = `http://127.0.0.1:${inst.server.address().port}`;
  const { config } = await import('../server/src/config.js');
  config.publicUrl = base;
  return { ...inst, base, dir };
}

export function client(base) {
  let cookie = '';
  const call = async (method, p, body, headers = {}) => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-forxflow-csrf': '1', ...(cookie ? { cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  return { get: (p, h) => call('GET', p, undefined, h), post: (p, b, h) => call('POST', p, b ?? {}, h), put: (p, b, h) => call('PUT', p, b, h), patch: (p, b, h) => call('PATCH', p, b, h), del: (p, h) => call('DELETE', p, undefined, h), raw: call, get cookie() { return cookie; }, set cookie(v) { cookie = v; } };
}

export function apiKeyClient(base, token) {
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b), del: (p) => call('DELETE', p) };
}

export async function setupAdmin(c) {
  const r = await c.post('/api/v1/auth/setup', { name: 'Godwill Ocheme', email: 'godwill@webforxtech.com', password: 'Sup3r-Secret-Pass!' });
  if (r.status !== 201) throw new Error('setup failed ' + JSON.stringify(r.data));
  return { user: r.data.user, team: r.data.workspaces.find((w) => w.kind === 'team'), personal: r.data.workspaces.find((w) => w.kind === 'personal') };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitExec(c, id, timeout = 15000) {
  const t = Date.now();
  for (;;) {
    const r = await c.get(`/api/v1/executions/${id}`);
    if (['success', 'error', 'canceled', 'waiting'].includes(r.data.execution?.status)) return r.data.execution;
    if (Date.now() - t > timeout) throw new Error(`execution ${id} still ${r.data.execution?.status}`);
    await sleep(100);
  }
}

export const N = (id, type, params = {}, extra = {}) => ({ id, type, name: extra.name || id, position: { x: 0, y: 0 }, params, ...extra });
export const E = (source, target, sourceHandle = 'main', targetHandle = 'in0') => ({ source, target, sourceHandle, targetHandle });
