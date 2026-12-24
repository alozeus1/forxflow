import React, { useEffect, useMemo, useState } from 'react';
import { Plus, KeyRound } from 'lucide-react';
import { api, useApp, useLoad, useToast, Modal, CopyRow, ago } from '../lib.jsx';

const PRESETS = {
  agent: { label: 'AI agent (MCP) — build & run', scopes: ['mcp', 'workflows:read', 'workflows:write', 'workflows:run', 'executions:read', 'executions:write', 'connections:read', 'datastore:read', 'datastore:write'] },
  runner: { label: 'Run workflows only (CI, scripts, agents)', scopes: ['mcp', 'workflows:read', 'workflows:run', 'executions:read'] },
  readonly: { label: 'Read-only monitoring', scopes: ['workflows:read', 'executions:read'] },
};

export default function Developer() {
  const { ws } = useApp();
  const [tab, setTab] = useState('keys');
  const { data: meta } = useLoad(() => api.get('/meta'), []);
  return (
    <div className="page">
      <div className="page-head"><div><h1>Developer & API</h1><p>Drive ForxFlow from code, CI pipelines and AI agents. Keys belong to you, are bound to one workspace, and can never do more than your role allows.</p></div></div>
      <div className="tabs" role="tablist">{[['keys', 'API keys'], ['mcp', 'Connect AI agents (MCP)'], ['rest', 'REST quickstart'], ['ref', 'API reference'], ['hooks', 'Webhooks in this workspace']].map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'keys' && <Keys ws={ws} meta={meta} />}
      {tab === 'mcp' && meta && <Mcp meta={meta} />}
      {tab === 'rest' && meta && <Rest meta={meta} ws={ws} />}
      {tab === 'ref' && <Reference />}
      {tab === 'hooks' && <Hooks ws={ws} />}
    </div>
  );
}

function Keys({ ws, meta }) {
  const { workspaces } = useApp(); const toast = useToast();
  const { data, reload } = useLoad(() => api.get('/api-keys'), []);
  const [modal, setModal] = useState(false); const [created, setCreated] = useState(null);
  const [f, setF] = useState({ name: '', workspaceId: ws.id, preset: 'agent', scopes: PRESETS.agent.scopes, expiresInDays: 90 });
  const create = async () => { try { const r = await api.post('/api-keys', { name: f.name, workspaceId: f.workspaceId, scopes: f.scopes, expiresInDays: f.expiresInDays || undefined }); setCreated(r.token); setModal(false); reload(); } catch (e) { toast(e.message, 'error'); } };
  return (<>
    <div className="spread" style={{ marginBottom: 12 }}><p className="muted small">Send as <code>Authorization: Bearer ffk_…</code>. Rotate keys regularly; revoke any you don't recognise.</p><button className="btn primary" onClick={() => setModal(true)}><Plus size={15} /> Create API key</button></div>
    {created && <div className="panel" style={{ borderColor: 'var(--signal)', marginBottom: 14 }}><div className="panel-b"><b>Copy your new key now — it won't be shown again.</b><div style={{ marginTop: 8 }}><CopyRow value={created} label="API key" /></div><button className="btn sm" style={{ marginTop: 8 }} onClick={() => setCreated(null)}>I've stored it safely</button></div></div>}
    <div className="panel">{data && !data.keys.length ? <div className="empty"><KeyRound size={28} color="var(--muted)" /><h3>No API keys</h3><p>Create one for an AI agent, a CI pipeline, or a script.</p></div> : (
      <table className="t"><thead><tr><th>Name</th><th>Workspace</th><th>Scopes</th><th>Last used</th><th>Expires</th><th /></tr></thead><tbody>{(data?.keys || []).map((k) => (
        <tr key={k.id} style={{ opacity: k.revoked ? 0.5 : 1 }}><td><b>{k.name}</b><div className="small muted"><code>{k.prefix}</code></div></td><td className="small">{k.workspaceName}</td>
          <td className="small" style={{ maxWidth: 320 }}>{k.scopes.join(', ')}</td><td className="small muted">{k.lastUsedAt ? `${ago(k.lastUsedAt)} (${k.useCount})` : 'Never'}</td><td className="small muted">{k.revoked ? 'Revoked' : k.expiresAt ? new Date(k.expiresAt).toLocaleDateString() : 'Never'}</td>
          <td>{!k.revoked && <button className="btn sm danger" onClick={async () => { if (window.confirm(`Revoke "${k.name}"? Anything using it stops working immediately.`)) { await api.del(`/api-keys/${k.id}`); reload(); } }}>Revoke</button>}</td></tr>))}</tbody></table>)}</div>
    {modal && <Modal title="Create API key" onClose={() => setModal(false)} footer={<><button className="btn" onClick={() => setModal(false)}>Cancel</button><button className="btn primary" disabled={!f.name || !f.scopes.length} onClick={create}>Create key</button></>}>
      <label className="field"><span className="lbl">Name</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Claude Code on Godwill's laptop" autoFocus /></label>
      <label className="field"><span className="lbl">Workspace</span><select value={f.workspaceId} onChange={(e) => setF({ ...f, workspaceId: e.target.value })}>{workspaces.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.role})</option>)}</select></label>
      <label className="field"><span className="lbl">Purpose</span><select value={f.preset} onChange={(e) => setF({ ...f, preset: e.target.value, scopes: PRESETS[e.target.value]?.scopes || f.scopes })}>{Object.entries(PRESETS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}<option value="custom">Custom scopes</option></select></label>
      <fieldset style={{ border: '1px solid var(--line)', borderRadius: 8, padding: '10px 12px', marginBottom: 14 }}><legend className="small">Scopes</legend><div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
        {(meta?.scopes || []).map((s) => <label key={s} className="row small"><input type="checkbox" checked={f.scopes.includes(s)} onChange={(e) => setF({ ...f, preset: 'custom', scopes: e.target.checked ? [...f.scopes, s] : f.scopes.filter((x) => x !== s) })} /><code>{s}</code></label>)}</div></fieldset>
      <label className="field"><span className="lbl">Expires after (days)</span><input type="number" value={f.expiresInDays} onChange={(e) => setF({ ...f, expiresInDays: Number(e.target.value) })} /><span className="hint">0 = never (not recommended).</span></label>
    </Modal>}
  </>);
}

function Mcp({ meta }) {
  const url = meta.mcpUrl;
  const blocks = [
    ['Claude Code', `claude mcp add --transport http forxflow ${url} \\\n  --header "Authorization: Bearer $FORXFLOW_API_KEY"`],
    ['Claude Desktop / any client with remote HTTP servers (JSON config)', JSON.stringify({ mcpServers: { forxflow: { type: 'http', url, headers: { Authorization: 'Bearer ffk_YOUR_KEY' } } } }, null, 2)],
    ['OpenAI Codex CLI (~/.codex/config.toml) — via the stdio bridge', `[mcp_servers.forxflow]\ncommand = "node"\nargs = ["/opt/forxflow/bin/forxflow-mcp-stdio.js"]\nenv = { FORXFLOW_URL = "${meta.publicUrl}", FORXFLOW_API_KEY = "ffk_YOUR_KEY" }`],
    ['Hermes, Muse and other stdio-only agents', `command: node /opt/forxflow/bin/forxflow-mcp-stdio.js\nenv:\n  FORXFLOW_URL: ${meta.publicUrl}\n  FORXFLOW_API_KEY: ffk_YOUR_KEY`],
  ];
  return (
    <div className="doc" style={{ maxWidth: 900 }}>
      <p>ForxFlow is an MCP server. Agents can list and run your workflows, read executions to debug failures, retry runs, and build new workflows from the node catalog. Every active workflow with a Manual or "Called by another workflow" trigger also appears as its own tool (<code>wf_…</code>).</p>
      <h3>1. Create a key</h3><p>Use the "AI agent (MCP)" purpose on the API keys tab. Give each agent its own key so you can revoke it independently.</p>
      <h3>2. Point your agent at</h3><CopyRow value={url} label="MCP URL" />
      <h3>3. Configure the client</h3>
      {blocks.map(([t, c]) => <div key={t} style={{ marginBottom: 14 }}><div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>{t}</div><pre className="json">{c}</pre></div>)}
      <p className="small muted">Client configuration formats change between versions — if a snippet doesn't work, check the client's own MCP documentation; the URL and the Authorization header are what matter. The stdio bridge ships in <code>bin/</code> of the ForxFlow repository.</p>
      <h3>Tools agents get</h3>
      <p className="small"><code>list_workflows</code>, <code>get_workflow</code>, <code>run_workflow</code>, <code>get_execution</code>, <code>list_executions</code>, <code>retry_execution</code>, <code>list_node_types</code>, <code>describe_node_type</code>, <code>list_connections</code>, <code>validate_workflow</code>, <code>create_workflow</code>, <code>update_workflow</code>, <code>set_workflow_active</code>, <code>list_templates</code>, <code>install_template</code>, <code>datastore_get</code>, <code>datastore_set</code> — filtered by the key's scopes.</p>
    </div>
  );
}

function Rest({ meta, ws }) {
  const base = `${meta.publicUrl}/api/v1`;
  const ex = [
    ['List workflows', `curl -s ${base}/workflows \\\n  -H "Authorization: Bearer $FORXFLOW_API_KEY"`],
    ['Run a workflow and wait for the result', `curl -s -X POST ${base}/workflows/WORKFLOW_ID/run \\\n  -H "Authorization: Bearer $FORXFLOW_API_KEY" -H "Content-Type: application/json" \\\n  -d '{"input": {"text": "Deploy finished for v1.4.2"}, "wait": true}'`],
    ['Fire-and-forget (returns 202 + executionId)', `curl -s -X POST ${base}/workflows/WORKFLOW_ID/run \\\n  -H "Authorization: Bearer $FORXFLOW_API_KEY" -H "Content-Type: application/json" \\\n  -d '{"input": {"ref": "main"}, "wait": false}'`],
    ['Check a run', `curl -s ${base}/executions/EXECUTION_ID -H "Authorization: Bearer $FORXFLOW_API_KEY"`],
    ['From a Forgejo/GitHub Actions job', `- name: Notify ForxFlow\n  run: |\n    curl -sf -X POST "${base}/workflows/\${{ vars.FORXFLOW_WORKFLOW_ID }}/run" \\\n      -H "Authorization: Bearer \${{ secrets.FORXFLOW_API_KEY }}" \\\n      -H "Content-Type: application/json" \\\n      -d '{"input": {"repo": "\${{ github.repository }}", "sha": "\${{ github.sha }}"}, "wait": false}'`],
    ['Node.js', `const res = await fetch('${base}/workflows/WORKFLOW_ID/run', {\n  method: 'POST',\n  headers: { Authorization: \`Bearer \${process.env.FORXFLOW_API_KEY}\`, 'Content-Type': 'application/json' },\n  body: JSON.stringify({ input: { email: 'ada@example.com' } }),\n});\nconst { status, result } = await res.json();`],
  ];
  return (
    <div className="doc" style={{ maxWidth: 900 }}>
      <p>Base URL <code>{base}</code>. Responses are JSON. Errors are <code>{'{ "error": "...", "details"?: [...] }'}</code> with a meaningful status code (400 validation, 401 bad key, 403 role/scope, 404, 409 version conflict, 429 rate limit).</p>
      <p className="small muted">Current workspace ID: <code>{ws.id}</code> (keys default to their own workspace, so you rarely need it).</p>
      {ex.map(([t, c]) => <div key={t} style={{ marginTop: 18 }}><div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>{t}</div><pre className="json">{c}</pre></div>)}
      <p style={{ marginTop: 18 }}>Full machine-readable spec: <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer">/api/v1/openapi.json</a> (import it into Postman or generate a client).</p>
    </div>
  );
}

function Reference() {
  const [spec, setSpec] = useState(null);
  useEffect(() => { api.get('/openapi.json').then(setSpec); }, []);
  const groups = useMemo(() => {
    if (!spec) return [];
    const g = {};
    for (const [p, ops] of Object.entries(spec.paths)) for (const [m, o] of Object.entries(ops)) (g[o.tags[0]] ||= []).push({ m, p, o });
    return Object.entries(g);
  }, [spec]);
  if (!spec) return 'Loading…';
  return (<div style={{ maxWidth: 980 }}>{groups.map(([tag, eps]) => (
    <section key={tag} className="panel" style={{ marginBottom: 14 }}><div className="panel-h"><h3>{tag}</h3></div><div className="panel-b" style={{ paddingTop: 6 }}>
      {eps.map(({ m, p, o }) => <div key={m + p} className="endpoint"><span className={`method ${m}`}>{m.toUpperCase()}</span><code className="grow">/api/v1{p}</code><span className="small muted" style={{ maxWidth: 380, textAlign: 'right' }}>{o.summary}{o.description && <><br /><span dangerouslySetInnerHTML={{ __html: o.description.replace(/`([^`]+)`/g, '<code>$1</code>') }} /></>}</span></div>)}
    </div></section>))}</div>);
}

function Hooks({ ws }) {
  const { data } = useLoad(async () => {
    const wfs = (await api.get(`/workflows?workspaceId=${ws.id}`)).workflows;
    const full = await Promise.all(wfs.filter((w) => w.triggerTypes.some((t) => /webhook|event/.test(t))).map((w) => api.get(`/workflows/${w.id}`)));
    return full.flatMap((f) => f.webhooks.map((h) => ({ ...h, wf: f.workflow })));
  }, [ws.id]);
  return (<div className="panel">{data && !data.length ? <div className="empty"><h3>No webhook triggers</h3><p>Add a Webhook, Forgejo, GitHub, GitLab, Taiga or Mattermost trigger to a workflow.</p></div> : (
    <table className="t"><thead><tr><th>Workflow</th><th>Trigger</th><th>Production URL</th></tr></thead><tbody>{(data || []).map((h) => (
      <tr key={h.production}><td><b>{h.wf.name}</b> {h.wf.active ? <span className="badge ok">Active</span> : <span className="badge plain">Off</span>}</td><td className="small">{h.nodeName} · {h.method}</td><td style={{ minWidth: 380 }}><CopyRow value={h.production} label="webhook URL" /></td></tr>))}</tbody></table>)}</div>);
}
