// AI: OpenAI (and any OpenAI-compatible endpoint: Azure gateways, vLLM, OpenRouter, Groq), Anthropic, Ollama (local),
// plus provider-agnostic AI nodes: Chat, Extract (structured JSON), Classify, and a tool-calling Agent whose tools are
// your own ForxFlow workflows.
import { F } from './registry.js';
import { providerUrl } from '../lib/oauth2.js';
import { mcpClient } from '../lib/mcpClient.js';

const trim = (u) => String(u || '').replace(/\/+$/, '');
const MODEL_HELP = 'Model ID exactly as your provider lists it (check the provider\'s current model list).';

export const openai = {
  id: 'openai', name: 'OpenAI / compatible', category: 'AI', icon: 'sparkles', color: '#10a37f', description: 'OpenAI API or any OpenAI-compatible endpoint.',
  auth: { type: 'custom', fields: [F.pw('apiKey', 'API key', { required: true }), F.str('baseUrl', 'Base URL', { default: 'https://api.openai.com/v1', help: 'Change for OpenRouter, Groq, vLLM, LiteLLM, etc.' }), F.str('organization', 'Organization ID (optional)'), F.str('defaultModel', 'Default model', { help: MODEL_HELP })],
    test: async (c, { http }) => { const r = await http.requestOk({ url: providerUrl(`${trim(c.baseUrl || 'https://api.openai.com/v1')}/models`), headers: { authorization: `Bearer ${c.apiKey}` } }, 'OpenAI'); return { account: `${(r.data || []).length} models available` }; } },
  actions: [
    { id: 'embeddings', name: 'Create embeddings', mode: 'perItem', fields: [F.str('model', 'Model', { required: true, placeholder: 'text-embedding-3-small' }), F.text('input', 'Text', { required: true })],
      run: async ({ params: p, credential: c, http }) => { const r = await http.requestOk({ url: providerUrl(`${trim(c.baseUrl || 'https://api.openai.com/v1')}/embeddings`), method: 'POST', headers: { authorization: `Bearer ${c.apiKey}` }, json: { model: p.model, input: p.input } }, 'OpenAI embeddings'); return { embedding: r.data?.[0]?.embedding, model: r.model, usage: r.usage }; } },
    { id: 'image', name: 'Generate image', mode: 'perItem', fields: [F.str('model', 'Model', { required: true, help: MODEL_HELP }), F.text('prompt', 'Prompt', { required: true }), F.str('size', 'Size', { default: '1024x1024' })],
      run: async ({ params: p, credential: c, http }) => { const r = await http.requestOk({ url: providerUrl(`${trim(c.baseUrl || 'https://api.openai.com/v1')}/images/generations`), method: 'POST', headers: { authorization: `Bearer ${c.apiKey}` }, json: { model: p.model, prompt: p.prompt, size: p.size, n: 1 } }, 'OpenAI image'); const d = r.data?.[0] || {}; return d.b64_json ? { json: { revisedPrompt: d.revised_prompt }, binary: { data: { data: d.b64_json, mimeType: 'image/png', fileName: 'image.png' } } } : { url: d.url, revisedPrompt: d.revised_prompt }; } },
  ],
};
export const anthropic = {
  id: 'anthropic', name: 'Anthropic (Claude)', category: 'AI', icon: 'bot', color: '#d97757', description: 'Claude models via the Anthropic API.',
  auth: { type: 'custom', fields: [F.pw('apiKey', 'API key', { required: true }), F.str('baseUrl', 'Base URL', { default: 'https://api.anthropic.com' }), F.str('defaultModel', 'Default model', { placeholder: 'claude-sonnet-5-5', help: MODEL_HELP })],
    test: async (c, { http }) => { const r = await http.requestOk({ url: providerUrl(`${trim(c.baseUrl || 'https://api.anthropic.com')}/v1/models`), headers: { 'x-api-key': c.apiKey, 'anthropic-version': '2023-06-01' } }, 'Anthropic'); return { account: `${(r.data || []).length} models available` }; } },
  actions: [],
};
export const ollama = {
  id: 'ollama', name: 'Ollama (local models)', category: 'AI', icon: 'cpu', color: '#111827', description: 'Run open models on your own hardware — data never leaves your network.',
  auth: { type: 'custom', fields: [F.str('baseUrl', 'Ollama URL', { required: true, default: 'http://ollama:11434', help: 'Add the host to FORXFLOW_EGRESS_ALLOW_HOSTS (it is a private address).' }), F.str('defaultModel', 'Default model', { placeholder: 'llama3.1' })],
    test: async (c, { http }) => { const r = await http.requestOk({ url: `${trim(c.baseUrl)}/api/tags` }, 'Ollama'); return { account: `${(r.models || []).length} local models` }; } },
  actions: [],
};

// ---------- provider-agnostic LLM call ----------
export async function callLLM({ provider, cred, http, model, system, messages, tools, temperature, maxTokens = 1024, json }) {
  model = model || cred.defaultModel;
  if (!model) throw Object.assign(new Error('No model set — choose a model on the node or a default model on the connection'), { noRetry: true });
  if (provider === 'anthropic') {
    const body = { model, max_tokens: Number(maxTokens) || 1024, system: system || undefined, temperature: temperature === '' || temperature === undefined ? undefined : Number(temperature),
      messages: messages.map((m) => {
        if (m.role === 'tool') return { role: 'user', content: m.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content })) };
        if (m.role === 'assistant' && m.toolCalls?.length) return { role: 'assistant', content: [...(m.content ? [{ type: 'text', text: m.content }] : []), ...m.toolCalls.map((t) => ({ type: 'tool_use', id: t.id, name: t.name, input: t.args }))] };
        return { role: m.role, content: m.content };
      }),
      tools: tools?.length ? tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) : undefined };
    if (json) body.system = `${system || ''}\nRespond with a single valid JSON value and nothing else.`.trim();
    const r = await http.requestOk({ url: providerUrl(`${trim(cred.baseUrl || 'https://api.anthropic.com')}/v1/messages`), method: 'POST', headers: { 'x-api-key': cred.apiKey, 'anthropic-version': '2023-06-01' }, json: body, timeoutMs: 120000 }, 'Anthropic');
    const text = (r.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    const toolCalls = (r.content || []).filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: b.input || {} }));
    return { text, toolCalls, usage: r.usage, model: r.model, stop: r.stop_reason };
  }
  // OpenAI-compatible (OpenAI, Ollama /v1, OpenRouter, …)
  const base = provider === 'ollama' ? `${trim(cred.baseUrl)}/v1` : trim(cred.baseUrl || 'https://api.openai.com/v1');
  const official = /api\.openai\.com/.test(base);
  const body = { model, temperature: temperature === '' || temperature === undefined ? undefined : Number(temperature),
    messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages.flatMap((m) => {
      if (m.role === 'tool') return m.results.map((r) => ({ role: 'tool', tool_call_id: r.id, content: r.content }));
      if (m.role === 'assistant' && m.toolCalls?.length) return [{ role: 'assistant', content: m.content || null, tool_calls: m.toolCalls.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args) } })) }];
      return [{ role: m.role, content: m.content }];
    })],
    tools: tools?.length ? tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) : undefined,
    response_format: json && !tools?.length ? { type: 'json_object' } : undefined };
  body[official ? 'max_completion_tokens' : 'max_tokens'] = Number(maxTokens) || 1024;
  const headers = cred.apiKey ? { authorization: `Bearer ${cred.apiKey}` } : {};
  if (cred.organization) headers['openai-organization'] = cred.organization;
  const r = await http.requestOk({ url: provider === 'ollama' ? `${base}/chat/completions` : providerUrl(`${base}/chat/completions`), method: 'POST', headers, json: body, timeoutMs: 120000 }, provider === 'ollama' ? 'Ollama' : 'OpenAI');
  const msg = r.choices?.[0]?.message || {};
  const toolCalls = (msg.tool_calls || []).map((t) => { let args = {}; try { args = typeof t.function.arguments === 'string' ? JSON.parse(t.function.arguments || '{}') : t.function.arguments || {}; } catch { args = { _raw: t.function.arguments }; } return { id: t.id, name: t.function.name, args }; });
  return { text: msg.content || '', toolCalls, usage: r.usage, model: r.model, stop: r.choices?.[0]?.finish_reason };
}

const parseJsonLoose = (s) => { const t = String(s).trim().replace(/^```(?:json)?\s*|\s*```$/g, ''); try { return JSON.parse(t); } catch { const m = /[[{][\s\S]*[\]}]/.exec(t); if (m) return JSON.parse(m[0]); throw new Error(`Model did not return valid JSON: ${t.slice(0, 200)}`); } };
const providerOf = (connection) => connection?.connector;
const AI_CONNS = ['openai', 'anthropic', 'ollama'];
const common = [F.str('model', 'Model (blank = connection default)', { help: MODEL_HELP }), F.num('temperature', 'Temperature', { placeholder: 'provider default' }), F.num('maxTokens', 'Max output tokens', { default: 1024 })];

export const ai = {
  id: 'ai', name: 'AI', category: 'AI', icon: 'brain', color: '#8b5cf6',
  description: 'Provider-agnostic AI steps: chat, structured extraction, classification and tool-using agents. Pick an OpenAI, Anthropic or Ollama connection.',
  authConnectors: AI_CONNS,
  actions: [
    { id: 'chat', name: 'Ask AI (prompt)', mode: 'perItem', authConnectors: AI_CONNS, fields: [F.text('system', 'System instructions'), F.text('prompt', 'Prompt', { required: true, placeholder: 'Summarise this ticket in 2 sentences: {{ $json.description }}' }), ...common, F.bool('json', 'Return JSON', { default: false })],
      async run({ params: p, credential: c, connection, http }) {
        const r = await callLLM({ provider: providerOf(connection), cred: c, http, model: p.model, system: p.system, messages: [{ role: 'user', content: String(p.prompt) }], temperature: p.temperature, maxTokens: p.maxTokens, json: p.json });
        return { text: r.text, ...(p.json ? { data: parseJsonLoose(r.text) } : {}), model: r.model, usage: r.usage };
      } },
    { id: 'extract', name: 'Extract structured data', mode: 'perItem', authConnectors: AI_CONNS, description: 'Turn free text (emails, tickets, chats) into fields.',
      fields: [F.text('text', 'Text to analyse', { required: true, default: '{{ $json.text }}' }), F.list('fields', 'Fields to extract', [F.str('name', 'Name', { required: true }), F.sel('type', 'Type', ['string', 'number', 'boolean', 'array', 'date'], { default: 'string' }), F.str('description', 'Description')], { default: [{ name: 'customerName', type: 'string', description: 'Full name of the customer' }] }), ...common],
      async run({ params: p, credential: c, connection, http }) {
        const spec = (p.fields || []).map((f) => `- ${f.name} (${f.type || 'string'}): ${f.description || ''}`).join('\n');
        const r = await callLLM({ provider: providerOf(connection), cred: c, http, model: p.model, json: true, temperature: p.temperature ?? 0, maxTokens: p.maxTokens,
          system: 'You extract data. Output only a JSON object with exactly the requested keys. Use null when a value is not present. Never invent values.',
          messages: [{ role: 'user', content: `Fields:\n${spec}\n\nText:\n"""\n${p.text}\n"""` }] });
        return parseJsonLoose(r.text);
      } },
    { id: 'classify', name: 'Classify', mode: 'perItem', authConnectors: AI_CONNS, description: 'Route items into categories (one output per category).',
      outputs: (p) => [...(p.categories || []).map((_, i) => `case_${i}`), 'fallback'],
      fields: [F.text('text', 'Text', { required: true, default: '{{ $json.text }}' }), F.list('categories', 'Categories', [F.str('label', 'Label', { required: true }), F.str('description', 'When to choose it')], { default: [{ label: 'bug', description: 'Something is broken' }, { label: 'feature', description: 'A request for something new' }] }), ...common],
      async run({ params: p, credential: c, connection, http, item }) {
        const cats = p.categories || [];
        const r = await callLLM({ provider: providerOf(connection), cred: c, http, model: p.model, json: true, temperature: p.temperature ?? 0, maxTokens: 200,
          system: 'You are a strict classifier. Reply with JSON {"label": "<one of the labels or none>", "confidence": 0..1}.',
          messages: [{ role: 'user', content: `Labels:\n${cats.map((x) => `- ${x.label}: ${x.description || ''}`).join('\n')}\n\nText:\n"""\n${p.text}\n"""` }] });
        const out = parseJsonLoose(r.text);
        const idx = cats.findIndex((x) => String(x.label).toLowerCase() === String(out.label).toLowerCase());
        return { __routes: { [idx >= 0 ? `case_${idx}` : 'fallback']: [{ ...item.json, classification: out.label, confidence: out.confidence }] } };
      } },
    { id: 'agent', name: 'AI Agent (uses tools)', mode: 'perItem', authConnectors: AI_CONNS,
      description: 'An LLM that can call your workflows as tools (create Taiga issue, post to Mattermost, look up a sheet…) until the task is done.',
      fields: [F.text('system', 'Instructions', { default: 'You are the Web Forx operations assistant. Use tools when needed. Be concise.' }), F.text('prompt', 'Task / user message', { required: true, default: '{{ $json.text }}' }),
        F.list('tools', 'Tools (workflows)', [F.str('workflowId', 'Workflow', { required: true, widget: 'workflowPicker' }), F.str('name', 'Tool name (snake_case)', { required: true }), F.text('description', 'What it does + expected input', { required: true })], { addLabel: 'Add workflow tool' }),
        F.list('mcpServers', 'MCP servers (their tools become agent tools)', [F.str('connectionId', 'MCP server connection', { required: true, widget: 'connectionPicker', connector: 'mcp' }), F.str('allow', 'Only these tools (comma-separated, optional)', { placeholder: 'aws___search_documentation, aws___read_documentation' })], { addLabel: 'Add MCP server' }),
        F.bool('httpTool', 'Allow web fetch tool (GET only, egress policy applies)', { default: false }),
        F.str('memoryKey', 'Conversation memory key (optional)', { placeholder: '{{ $json.channel_id }}', help: 'Keeps the last 20 messages per key in the data store.' }),
        F.num('maxIterations', 'Max tool rounds', { default: 6 }), ...common],
      async run({ params: p, credential: c, connection, http, runSubworkflow, store, log, loadConnection }) {
        const mcpTools = [];
        for (const [i, srv] of (p.mcpServers || []).filter((s) => s && s.connectionId).entries()) {
          const { credential: mc, connection: mconn } = await loadConnection(srv.connectionId, ['mcp']);
          const client = mcpClient(mc, http);
          const allow = String(srv.allow || '').split(',').map((x) => x.trim()).filter(Boolean);
          for (const t of await client.listTools()) {
            if (allow.length && !allow.includes(t.name)) continue;
            mcpTools.push({ name: `m${i}_${t.name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64), description: `[${mconn.name}] ${t.description || t.name}`.slice(0, 1000),
              parameters: t.inputSchema && t.inputSchema.type === 'object' ? t.inputSchema : { type: 'object', properties: {} }, mcp: { client, tool: t.name } });
          }
        }
        const tools = (p.tools || []).filter((t) => t.workflowId && t.name).map((t) => ({ name: String(t.name).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64), description: t.description || t.name, workflowId: t.workflowId,
          parameters: { type: 'object', properties: { input: { type: 'object', description: 'Input object passed to the workflow' } }, required: ['input'] } }));
        tools.push(...mcpTools);
        if (p.httpTool) tools.push({ name: 'web_fetch', description: 'HTTP GET a URL and return the first 6000 characters of the response body.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } });
        const history = p.memoryKey ? (store.get('agent_memory', p.memoryKey)?.messages || []) : [];
        const messages = [...history, { role: 'user', content: String(p.prompt) }];
        const steps = [];
        const max = Math.min(Number(p.maxIterations) || 6, 20);
        const llmTools = tools.map(({ mcp: _m, workflowId: _w, ...t }) => t);
        let final = null; let usage = [];
        for (let i = 0; i < max; i++) {
          const r = await callLLM({ provider: providerOf(connection), cred: c, http, model: p.model, system: p.system, messages, tools: llmTools, temperature: p.temperature, maxTokens: p.maxTokens || 2048 });
          usage.push(r.usage);
          if (!r.toolCalls.length) { final = r.text; messages.push({ role: 'assistant', content: r.text }); break; }
          messages.push({ role: 'assistant', content: r.text, toolCalls: r.toolCalls });
          const results = [];
          for (const tc of r.toolCalls) {
            let content;
            try {
              const mt = tools.find((x) => x.name === tc.name && x.mcp);
              if (mt) {
                const r = await mt.mcp.client.callTool(mt.mcp.tool, tc.args || {});
                content = (r.isError ? 'TOOL ERROR: ' : '') + (r.text || JSON.stringify(r.structured ?? r.content)).slice(0, 12000);
              } else if (tc.name === 'web_fetch' && p.httpTool) {
                const res = await http.request({ url: tc.args.url, responseType: 'text' });
                content = String(res.body).slice(0, 6000);
              } else {
                const t = tools.find((x) => x.name === tc.name);
                if (!t) throw new Error(`Unknown tool ${tc.name}`);
                const input = tc.args?.input && typeof tc.args.input === 'object' ? tc.args.input : tc.args || {};
                const out = await runSubworkflow(t.workflowId, [{ json: input }], true);
                content = JSON.stringify(out.map((o) => o.json)).slice(0, 8000);
              }
            } catch (e) { content = `ERROR: ${e.message}`; }
            log(`tool ${tc.name} → ${content.slice(0, 200)}`);
            steps.push({ tool: tc.name, args: tc.args, result: content.slice(0, 1000) });
            results.push({ id: tc.id, content });
          }
          messages.push({ role: 'tool', results });
        }
        if (final === null) final = 'Stopped: reached the maximum number of tool rounds.';
        if (p.memoryKey) {
          const plain = messages.filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.toolCalls).slice(-20);
          store.set('agent_memory', p.memoryKey, { messages: plain }, false);
        }
        return { output: final, steps, usage };
      } },
  ],
};
