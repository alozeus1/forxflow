// Minimal MCP client (Streamable HTTP transport): initialize → tools/list → tools/call.
// Handles JSON and SSE responses, Mcp-Session-Id, and auth: none | bearer | header | AWS SigV4 (AWS MCP Server).
import { signV4, credsOf } from '../connectors/aws.js';

const PROTOCOL = '2025-06-18';
const sessions = new Map(); // cacheKey -> { sessionId, protocol, exp }

function parseSse(text, id) {
  let found = null;
  for (const block of String(text).split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
    if (!data) continue;
    try {
      const msg = JSON.parse(data);
      for (const m of Array.isArray(msg) ? msg : [msg]) if (m && m.id === id && (m.result !== undefined || m.error)) found = m;
    } catch { /* ignore keep-alives */ }
  }
  return found;
}

function regionFromUrl(u) { const m = /\.([a-z]{2}-[a-z]+-\d)\./.exec(new URL(u).host); return m ? m[1] : null; }

export function mcpClient(cred, http) {
  const url = String(cred.url || '').trim();
  if (!/^https?:\/\//.test(url)) throw Object.assign(new Error('MCP server URL must start with http(s)://'), { noRetry: true });
  const key = `${url}|${cred.authType}|${cred.token || cred.accessKeyId || cred.awsAuthMethod || ''}`;
  let nextId = 1;

  async function post(body, { sessionId, protocol } = {}) {
    const json = JSON.stringify(body);
    let headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (sessionId) headers['mcp-session-id'] = sessionId;
    if (protocol) headers['mcp-protocol-version'] = protocol;
    if (cred.authType === 'bearer' && cred.token) headers.authorization = `Bearer ${cred.token}`;
    if (cred.authType === 'header' && cred.headerName) headers[cred.headerName.toLowerCase()] = cred.headerValue;
    if (cred.authType === 'awsSigv4') {
      const region = cred.region || regionFromUrl(url) || 'us-east-1';
      headers = signV4({ method: 'POST', url, headers, body: json, service: cred.service || 'aws-mcp', region, creds: await credsOf({ authMethod: cred.awsAuthMethod || 'role', accessKeyId: cred.accessKeyId, secretAccessKey: cred.secretAccessKey, sessionToken: cred.sessionToken }) });
    }
    const r = await http.request({ url, method: 'POST', headers, body: json, responseType: 'text', timeoutMs: Number(cred.timeoutMs) || 120000 });
    if (r.status === 202 && body.id === undefined) return { notification: true };
    if (!r.ok) {
      const e = new Error(`MCP server ${new URL(url).host} returned HTTP ${r.status}: ${String(r.body).slice(0, 300)}`);
      e.status = r.status; if (r.status === 404) e.sessionExpired = true; throw e;
    }
    const ct = r.headers['content-type'] || '';
    const msg = /event-stream/.test(ct) ? parseSse(r.body, body.id) : (() => { const p = JSON.parse(r.body || 'null'); return Array.isArray(p) ? p.find((m) => m.id === body.id) : p; })();
    if (!msg) throw new Error('MCP server sent no response for the request');
    if (msg.error) throw Object.assign(new Error(`MCP error ${msg.error.code}: ${msg.error.message}`), { noRetry: msg.error.code === -32601 || msg.error.code === -32602 });
    return { result: msg.result, sessionId: r.headers['mcp-session-id'] };
  }

  async function session(force = false) {
    const s = sessions.get(key);
    if (s && !force && s.exp > Date.now()) return s;
    const init = await post({ jsonrpc: '2.0', id: nextId++, method: 'initialize', params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'forxflow', version: '1.0.0' } } });
    const ns = { sessionId: init.sessionId || null, protocol: init.result?.protocolVersion || PROTOCOL, serverInfo: init.result?.serverInfo, instructions: init.result?.instructions, exp: Date.now() + 10 * 60000 };
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, ns).catch(() => {});
    sessions.set(key, ns);
    return ns;
  }

  async function rpc(method, params) {
    let s = await session();
    try { return (await post({ jsonrpc: '2.0', id: nextId++, method, params }, s)).result; } catch (e) {
      if (!e.sessionExpired && e.status !== 400) throw e;
      s = await session(true); // session expired on the server — re-initialize once
      return (await post({ jsonrpc: '2.0', id: nextId++, method, params }, s)).result;
    }
  }

  const meta = () => {
    const m = {};
    if (cred.authType === 'awsSigv4' && cred.awsOperationRegion) m.AWS_REGION = cred.awsOperationRegion;
    for (const line of String(cred.metadata || '').split(/[\n,]/)) { const i = line.indexOf('='); if (i > 0) m[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
    return Object.keys(m).length ? m : undefined;
  };

  return {
    async info() { const s = await session(); return { serverInfo: s.serverInfo, protocol: s.protocol, instructions: s.instructions }; },
    async listTools() {
      const out = []; let cursor;
      do { const r = await rpc('tools/list', cursor ? { cursor } : {}); out.push(...(r?.tools || [])); cursor = r?.nextCursor; } while (cursor && out.length < 1000);
      return out;
    },
    async callTool(name, args) {
      const m = meta();
      const r = await rpc('tools/call', { name, arguments: args || {}, ...(m ? { _meta: m } : {}) });
      const text = (r?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      return { isError: !!r?.isError, text, structured: r?.structuredContent ?? null, content: r?.content || [] };
    },
  };
}
