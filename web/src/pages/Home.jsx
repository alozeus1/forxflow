import React from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { Plus, LayoutTemplate, Plug, Check } from 'lucide-react';
import { api, useApp, useLoad, StatusBadge, ago, dur, AppIcon, useToast } from '../lib.jsx';

export async function newWorkflow(wsId, nav, toast, name = 'Untitled workflow') {
  try { const r = await api.post('/workflows', { workspaceId: wsId, name }); nav(`/app/workflows/${r.workflow.id}`); } catch (e) { toast(e.message, 'error'); }
}

export default function Home() {
  const { ws, user, connectorById } = useApp();
  const nav = useNavigate(); const toast = useToast();
  const { data } = useLoad(async () => {
    const [stats, wfs, ex, conns, keys] = await Promise.all([api.get(`/workspaces/${ws.id}/stats`), api.get(`/workflows?workspaceId=${ws.id}`), api.get(`/executions?workspaceId=${ws.id}&limit=8`), api.get(`/connections?workspaceId=${ws.id}`), api.get('/api-keys')]);
    return { stats, wfs: wfs.workflows, ex: ex.executions, conns: conns.connections, keys: keys.keys };
  }, [ws.id]);
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const s = data?.stats;
  const checks = data ? [
    { done: data.wfs.length > 0, label: 'Create a workflow', hint: 'Blank, or from a template', to: '/app/templates' },
    { done: data.ex.length > 0, label: 'Run it once', hint: 'Use "Run" in the editor and inspect each step', to: '/app/workflows' },
    { done: data.conns.length > 0, label: 'Connect an app', hint: 'Mattermost, Taiga, Google, an AI model…', to: '/app/connections' },
    { done: data.wfs.some((w) => w.active), label: 'Activate a workflow', hint: 'Turns on its webhook, schedule or polling', to: '/app/workflows' },
    { done: data.keys.length > 0, label: 'Connect an agent or script', hint: 'API key + MCP for Claude, Codex, Hermes', to: '/app/developer' },
  ] : [];
  const max = Math.max(1, ...(s?.daily || []).map((d) => d.ok + d.err));
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>{greet}, {user.name.split(' ')[0]}</h1><p>You're in <b>{ws.name}</b> — {ws.kind === 'personal' ? 'your private workspace.' : `a shared workspace where you're ${ws.role === 'owner' ? 'the owner' : `an ${ws.role}`}.`}</p></div>
      </div>
      <div className="quick">
        {['owner', 'admin', 'editor'].includes(ws.role) && <><button data-tour="quick-new" onClick={() => newWorkflow(ws.id, nav, toast)}><Plus size={20} color="var(--signal)" /><span><b>New workflow</b><span>Start from a blank canvas</span></span></button>
        <button onClick={() => nav('/app/templates')}><LayoutTemplate size={20} color="var(--signal)" /><span><b>Use a template</b><span>Forgejo, Mattermost, Taiga, AI and more</span></span></button></>}
        <button onClick={() => nav('/app/connections')}><Plug size={20} color="var(--signal)" /><span><b>Connect an app</b><span>{data ? `${data.conns.length} connected in this workspace` : '…'}</span></span></button>
      </div>
      <div className="stat-strip" aria-label="Last 7 days">
        <div><b>{s?.executions7d ?? '—'}</b><span>Runs, last 7 days</span><div className="spark" aria-hidden="true">{(s?.daily || []).map((d) => <i key={d.d} className={d.err > d.ok ? 'bad' : ''} style={{ height: `${((d.ok + d.err) / max) * 100}%` }} title={`${d.d}: ${d.ok} ok, ${d.err} failed`} />)}</div></div>
        <div><b>{s?.successRate == null ? '—' : `${s.successRate}%`}</b><span>Success rate</span></div>
        <div><b>{s ? `${s.activeWorkflows} / ${s.workflows}` : '—'}</b><span>Active workflows</span></div>
        <div><b>{s?.avgDurationMs ? dur(Math.round(s.avgDurationMs)) : '—'}</b><span>Average run time</span></div>
      </div>
      <div className="home-grid">
        <div className="stack">
          <section className="panel">
            <div className="panel-h"><h3>Recent runs</h3><Link to="/app/executions" className="small">All executions</Link></div>
            {data?.ex.length ? (
              <table className="t"><tbody>{data.ex.map((e) => (
                <tr key={e.id} className="click" onClick={() => nav(`/app/executions/${e.id}`)}>
                  <td><StatusBadge s={e.status} /></td><td className="grow"><b>{e.workflowName || 'Deleted workflow'}</b>{e.error && <div className="small err-text" style={{ maxWidth: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.error.message}</div>}</td>
                  <td className="small muted">{e.mode}</td><td className="small muted">{dur(e.durationMs)}</td><td className="small muted">{ago(e.createdAt)}</td>
                </tr>))}</tbody></table>
            ) : <div className="empty"><h3>No runs yet</h3><p>Open a workflow and press Run to see its data here.</p></div>}
          </section>
          <section className="panel">
            <div className="panel-h"><h3>Workflows</h3><Link to="/app/workflows" className="small">Manage</Link></div>
            {data?.wfs.length ? (
              <table className="t"><tbody>{data.wfs.slice(0, 6).map((w) => (
                <tr key={w.id} className="click" onClick={() => nav(`/app/workflows/${w.id}`)}>
                  <td><span className="app-stack">{w.nodeTypes.filter((t) => t !== 'core').slice(0, 4).map((t) => <AppIcon key={t} connector={connectorById[t]} size={22} />)}{w.nodeTypes.every((t) => t === 'core') && <AppIcon connector={connectorById.core} size={22} />}</span></td>
                  <td className="grow"><b>{w.name}</b></td><td>{w.active ? <span className="badge ok">Active</span> : <span className="badge plain">Off</span>}</td><td className="small muted">{ago(w.updatedAt)}</td>
                </tr>))}</tbody></table>
            ) : <div className="empty"><h3>Nothing here yet</h3><p>Templates are the quickest way to see ForxFlow working.</p><button className="btn primary" onClick={() => nav('/app/templates')}>Browse templates</button></div>}
          </section>
        </div>
        <section className="panel" style={{ alignSelf: 'start' }}>
          <div className="panel-h"><h3>Getting started</h3><span className="small muted">{checks.filter((c) => c.done).length} of {checks.length}</span></div>
          <div className="panel-b" style={{ paddingTop: 6 }}>
            <ul className="checklist">{checks.map((c) => (
              <li key={c.label}><span className={`check ${c.done ? 'done' : ''}`}>{c.done && <Check size={12} strokeWidth={3} />}</span>
                <span className="grow"><Link to={c.to} style={{ color: 'var(--ink)', fontWeight: 500, textDecoration: c.done ? 'line-through' : 'none' }}>{c.label}</Link><div className="small muted">{c.hint}</div></span></li>))}</ul>
            <p className="small muted" style={{ marginTop: 12 }}>New here? The <Link to="/app/guide">Guide</Link> walks through each concept with Web Forx examples.</p>
          </div>
        </section>
      </div>
    </div>
  );
}
