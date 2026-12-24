import React, { useMemo, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { Plus, LayoutTemplate, Megaphone, CalendarClock, Check } from 'lucide-react';
import { api, useApp, useLoad, StatusBadge, MODE_LABEL, humanizeError, ago, dur, AppIcon, useToast } from '../lib.jsx';
import { SendingProblems } from './Campaigns.jsx';

export async function newWorkflow(wsId, nav, toast, name = 'Untitled workflow') {
  try { const r = await api.post('/workflows', { workspaceId: wsId, name }); nav(`/app/workflows/${r.workflow.id}`); } catch (e) { toast(e.message, 'error'); }
}

const DAY_SHORT = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

function buildLast7Days(daily = []) {
  const byDate = Object.fromEntries(daily.map((d) => [d.d, d]));
  const todayUtc = new Date().toISOString().slice(0, 10);
  const latestKey = daily.reduce((acc, item) => (item.d > acc ? item.d : acc), todayUtc);
  const [y, m, day] = latestKey.split('-').map(Number);
  const end = new Date(Date.UTC(y, m - 1, day));
  const out = [];
  for (let i = 6; i >= 0; i--) {
    const dt = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - i));
    const key = dt.toISOString().slice(0, 10);
    const hit = byDate[key] || { d: key, ok: 0, err: 0 };
    out.push({ ...hit, label: DAY_SHORT[dt.getUTCDay()] });
  }
  return out;
}

export default function Home() {
  const { ws, user, connectorById } = useApp();
  const nav = useNavigate(); const toast = useToast();
  const [track, setTrack] = useState('marketing');
  const { data } = useLoad(async () => {
    const [stats, wfs, ex, conns, keys, cmp, social] = await Promise.all([
      api.get(`/workspaces/${ws.id}/stats`),
      api.get(`/workflows?workspaceId=${ws.id}`),
      api.get(`/executions?workspaceId=${ws.id}&limit=8`),
      api.get(`/connections?workspaceId=${ws.id}`),
      api.get('/api-keys'),
      api.get(`/campaigns/overview?workspaceId=${ws.id}`).catch(() => null),
      api.get(`/social/channels?workspaceId=${ws.id}`).catch(() => null),
    ]);
    return {
      stats,
      wfs: wfs.workflows,
      ex: ex.executions,
      conns: conns.connections,
      keys: keys.keys,
      products: cmp?.products || [],
      activeSequences: cmp?.totals?.activeSequences || 0,
      socialChannels: social?.channels || [],
    };
  }, [ws.id]);
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const s = data?.stats;
  const days = useMemo(() => buildLast7Days(s?.daily || []), [s?.daily]);
  const max = Math.max(1, ...days.map((d) => d.ok + d.err));

  const marketingChecks = data ? [
    { done: data.products.length > 0, label: 'Add your first product', hint: 'Set up sender details and audience for email campaigns', to: '/app/campaigns' },
    { done: data.socialChannels.length > 0, label: 'Connect a social channel', hint: 'LinkedIn, X, Facebook, Instagram, Slack or Telegram', to: '/app/social' },
    { done: data.activeSequences > 0, label: 'Launch an email sequence', hint: 'Automated welcome or follow-up emails with built-in opt-out', to: '/app/campaigns?tab=sequences' },
    { done: data.wfs.length > 0, label: 'Start from a workflow template', hint: 'Connect forms, Google Sheets, email and AI', to: '/app/templates' },
  ] : [];

  const automationChecks = data ? [
    { done: data.wfs.length > 0, label: 'Create a workflow', hint: 'Blank, or from a template', to: '/app/templates' },
    { done: data.ex.length > 0, label: 'Run it once', hint: 'Use "Run" in the editor and inspect each step', to: '/app/workflows' },
    { done: data.conns.length > 0, label: 'Connect an app', hint: 'Google, Email, Slack, social channels or an AI model', to: '/app/connections' },
    { done: data.wfs.some((w) => w.active), label: 'Activate a workflow', hint: 'Turn on automatic schedules or form triggers', to: '/app/workflows' },
    { done: data.keys.length > 0, label: 'Connect an agent or script (optional)', hint: 'API key + MCP for developer automation', to: '/app/developer' },
  ] : [];

  const checks = track === 'marketing' ? marketingChecks : automationChecks;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{greet}, {user.name.split(' ')[0]}</h1>
          <p>You're in <b>{ws.name}</b> — {ws.kind === 'personal' ? 'your private workspace.' : `a shared workspace where you're ${ws.role === 'owner' ? 'the owner' : `an ${ws.role}`}.`}</p>
        </div>
      </div>

      <SendingProblems />
      <div className="quick">
        <button onClick={() => nav('/app/campaigns')}>
          <span className="q-ico"><Megaphone size={18} /></span>
          <span><b>Email campaigns</b><span>{data ? `${data.products.length} product${data.products.length === 1 ? '' : 's'} · contacts & sequences` : 'Contacts, consent & sequences'}</span></span>
        </button>
        <button onClick={() => nav('/app/social')}>
          <span className="q-ico"><CalendarClock size={18} /></span>
          <span><b>Social planner</b><span>{data ? `${data.socialChannels.length} channel${data.socialChannels.length === 1 ? '' : 's'} connected` : 'Write once & schedule ahead'}</span></span>
        </button>
        {['owner', 'admin', 'editor'].includes(ws.role) && (
          <button data-tour="quick-new" onClick={() => newWorkflow(ws.id, nav, toast)}>
            <span className="q-ico"><Plus size={18} /></span>
            <span><b>New workflow</b><span>Build an automation step by step</span></span>
          </button>
        )}
        <button onClick={() => nav('/app/templates')}>
          <span className="q-ico"><LayoutTemplate size={18} /></span>
          <span><b>Use a template</b><span>Email, social posts, Sheets, AI &amp; more</span></span>
        </button>
      </div>

      <div className="stat-strip" aria-label="Last 7 days">
        <div>
          <b>{s?.executions7d ?? '—'}</b>
          <span>Runs, last 7 days</span>
          <div className="spark" role="img" aria-label="Daily runs over the last 7 days">
            {days.map((d) => {
              const total = d.ok + d.err;
              return (
                <div className="spark-col" key={d.d} title={`${d.d}: ${d.ok} succeeded, ${d.err} failed`}>
                  <div className="spark-track">
                    <i className={`spark-bar ${total === 0 ? 'zero' : d.err > d.ok ? 'bad' : ''}`} style={{ height: total === 0 ? '3px' : `${Math.max(22, Math.round((total / max) * 100))}%` }} />
                  </div>
                  <span className="spark-lbl">{d.label}</span>
                </div>
              );
            })}
          </div>
        </div>
        <div><b>{s?.successRate == null ? '—' : `${s.successRate}%`}</b><span>Success rate</span></div>
        <div><b>{s ? `${s.activeWorkflows} / ${s.workflows}` : '—'}</b><span>Active workflows</span></div>
        <div><b>{s?.avgDurationMs ? dur(Math.round(s.avgDurationMs)) : '—'}</b><span>Average run time</span></div>
      </div>

      <div className="home-grid">
        <div className="stack">
          <section className="panel">
            <div className="panel-h"><h3>Recent runs</h3><Link to="/app/executions" className="small">All executions</Link></div>
            {data?.ex.length ? (
              <div className="table-wrap">
                <table className="t"><tbody>{data.ex.map((e) => {
                  const err = e.error ? humanizeError(e.error.message) : null;
                  return (
                    <tr key={e.id} className="click" onClick={() => nav(`/app/executions/${e.id}`)}>
                      <td><StatusBadge s={e.status} /></td>
                      <td className="grow">
                        <b>{e.workflowName || 'Deleted workflow'}</b>
                        {err && <div className="small err-text" title={err.raw} style={{ maxWidth: 290, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{err.summary}</div>}
                      </td>
                      <td className="small muted" style={{ whiteSpace: 'nowrap' }}>{MODE_LABEL[e.mode] || e.mode}</td>
                      <td className="small muted" style={{ whiteSpace: 'nowrap' }}>{dur(e.durationMs)}</td>
                      <td className="small muted" style={{ whiteSpace: 'nowrap' }}>{ago(e.createdAt)}</td>
                    </tr>
                  );
                })}</tbody></table>
              </div>
            ) : <div className="empty"><h3>No runs yet</h3><p>Open a workflow and press Run to see its data here.</p></div>}
          </section>

          <section className="panel">
            <div className="panel-h"><h3>Workflows</h3><Link to="/app/workflows" className="small">Manage</Link></div>
            {data?.wfs.length ? (
              <div className="table-wrap">
                <table className="t"><tbody>{data.wfs.slice(0, 6).map((w) => (
                  <tr key={w.id} className="click" onClick={() => nav(`/app/workflows/${w.id}`)}>
                    <td><span className="app-stack">{w.nodeTypes.filter((t) => t !== 'core').slice(0, 4).map((t) => <AppIcon key={t} connector={connectorById[t]} size={22} />)}{w.nodeTypes.every((t) => t === 'core') && <AppIcon connector={connectorById.core} size={22} />}</span></td>
                    <td className="grow"><b>{w.name}</b></td>
                    <td>{w.active ? <span className="badge ok">Active</span> : <span className="badge plain">Off</span>}</td>
                    <td className="small muted">{ago(w.updatedAt)}</td>
                  </tr>
                ))}</tbody></table>
              </div>
            ) : <div className="empty"><h3>Nothing here yet</h3><p>Templates are the quickest way to see ForxFlow working.</p><button className="btn primary" onClick={() => nav('/app/templates')}>Browse templates</button></div>}
          </section>
        </div>

        <section className="panel" style={{ alignSelf: 'start' }}>
          <div className="panel-h">
            <h3>Getting started</h3>
            <span className="small muted">{checks.filter((c) => c.done).length} of {checks.length}</span>
          </div>
          <div className="panel-b" style={{ paddingTop: 12 }}>
            <div className="seg" role="tablist" aria-label="Checklist track" style={{ marginBottom: 10 }}>
              <button type="button" role="tab" aria-selected={track === 'marketing'} className={track === 'marketing' ? 'on' : ''} onClick={() => setTrack('marketing')}>Marketing</button>
              <button type="button" role="tab" aria-selected={track === 'automation'} className={track === 'automation' ? 'on' : ''} onClick={() => setTrack('automation')}>Automation</button>
            </div>
            <ul className="checklist">{checks.map((c) => (
              <li key={c.label}>
                <span className={`check ${c.done ? 'done' : ''}`}>{c.done && <Check size={12} strokeWidth={3} />}</span>
                <span className="grow">
                  <Link to={c.to} style={{ color: 'var(--ink)', fontWeight: 500, textDecoration: c.done ? 'line-through' : 'none' }}>{c.label}</Link>
                  <div className="small muted">{c.hint}</div>
                </span>
              </li>
            ))}</ul>
            <p className="small muted" style={{ marginTop: 12 }}>New here? Try the hands-on <Link to="/app/academy">Academy</Link> or browse the <Link to="/app/guide">Guide</Link>.</p>
          </div>
        </section>
      </div>
    </div>
  );
}
