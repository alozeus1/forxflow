#!/usr/bin/env node
// stdio ⇄ HTTP bridge for MCP clients that only support stdio servers.
// Usage (in any MCP client config):
//   command: node   args: ["/path/to/forxflow/bin/forxflow-mcp-stdio.js"]
//   env: FORXFLOW_URL=https://flow.webforxtech.com  FORXFLOW_API_KEY=ffk_...
import readline from 'node:readline';

const url = `${(process.env.FORXFLOW_URL || 'http://localhost:5680').replace(/\/$/, '')}/mcp`;
const key = process.env.FORXFLOW_API_KEY;
if (!key) { process.stderr.write('FORXFLOW_API_KEY is required\n'); process.exit(1); }
let session = null;

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${key}`, ...(session ? { 'mcp-session-id': session } : {}) }, body: JSON.stringify(msg) });
    session = res.headers.get('mcp-session-id') || session;
    if (res.status === 202) return;
    const text = await res.text();
    if (text) process.stdout.write(text.trim() + '\n');
  } catch (e) {
    if (msg.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `ForxFlow unreachable: ${e.message}` } }) + '\n');
  }
});
