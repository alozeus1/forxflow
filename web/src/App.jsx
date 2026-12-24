import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Routes, Route, Navigate, NavLink, useNavigate, useLocation, useParams } from 'react-router-dom';
import { House, Workflow, Activity, Plug, LayoutTemplate, Database, Terminal, Settings, BookOpen, CalendarClock, GraduationCap, Megaphone, ChevronDown, Plus, LogOut, Menu, Check, Lock, Users } from 'lucide-react';
import { api, AppCtx, useToast, Modal } from './lib.jsx';
import Campaigns, { ProductPage } from './pages/Campaigns.jsx';
import SequenceEditor from './pages/SequenceEditor.jsx';
import { Login, Setup, AcceptInvite } from './pages/Auth.jsx';
import Onboarding from './pages/Onboarding.jsx';
import Home from './pages/Home.jsx';
import Workflows from './pages/Workflows.jsx';
import Editor from './pages/Editor.jsx';
import { Executions, ExecutionDetail } from './pages/Executions.jsx';
import Connections from './pages/Connections.jsx';
import Templates from './pages/Templates.jsx';
import DataPage from './pages/Data.jsx';
import Developer from './pages/Developer.jsx';
import SettingsPage from './pages/Settings.jsx';
import Guide from './pages/Guide.jsx';
import Social from './pages/Social.jsx';
import Academy from './pages/Academy.jsx';
import Tour from './components/Tour.jsx';

export const Mark = () => (
  <svg className="mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#1b2330" /><path d="M8 9h9M8 16h6M8 9v14" stroke="#5eead4" strokeWidth="3" strokeLinecap="round" /><circle cx="22" cy="16" r="3.5" fill="#f59e0b" /><path d="M14 16h4.5" stroke="#5eead4" strokeWidth="3" strokeLinecap="round" /></svg>
);

export default function App() {
  const [boot, setBoot] = useState({ loading: true });
  const loc = useLocation();
  const load = useCallback(async () => {
    try {
      const st = await api.get('/auth/status');
      if (st.setupRequired) return setBoot({ setup: true });
      try { const me = await api.get('/auth/me'); setBoot({ me }); } catch { setBoot({ anon: true }); }
    } catch (e) { setBoot({ error: e.message }); }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (loc.pathname.startsWith('/invite/')) return <AcceptInvite token={loc.pathname.split('/').pop()} onDone={load} />;
  if (boot.loading) return <div className="empty">Loading ForxFlow…</div>;
  if (boot.error) return <div className="empty"><h3>Can't reach the server</h3><p>{boot.error}</p></div>;
  if (boot.setup) return <Setup onDone={load} />;
  if (boot.anon) return <Login onDone={load} />;
  return <Authed me={boot.me} reloadMe={load} />;
}

function Authed({ me, reloadMe }) {
  const [workspaces, setWorkspaces] = useState(me.workspaces);
  const [wsId, setWsId] = useState(() => { const saved = localStorage.getItem('ff_ws'); return me.workspaces.find((w) => w.id === saved)?.id || me.workspaces.find((w) => w.kind === 'team')?.id || me.workspaces[0]?.id; });
  const [connectors, setConnectors] = useState([]);
  const [tour, setTour] = useState(false);
  const user = me.user;
  const nav = useNavigate();
  useEffect(() => { try { localStorage.setItem('ff_ws', wsId); } catch { /* storage unavailable */ } }, [wsId]);
  // The catalog depends on the workspace: custom apps (OpenAPI imports) can be private to one workspace.
  const reloadConnectors = useCallback(() => (wsId ? api.get(`/connectors?workspaceId=${wsId}`).then((d) => setConnectors(d.connectors)).catch(() => {}) : Promise.resolve()), [wsId]);
  useEffect(() => { reloadConnectors(); }, [reloadConnectors]);
  const refreshWorkspaces = useCallback(async () => { const d = await api.get('/workspaces'); setWorkspaces(d.workspaces); return d.workspaces; }, []);
  const ws = workspaces.find((w) => w.id === wsId) || workspaces[0];
  const connectorById = useMemo(() => Object.fromEntries(connectors.map((c) => [c.id, c])), [connectors]);
  const ctx = { user, ws, workspaces, setWsId, refreshWorkspaces, connectors, connectorById, reloadConnectors, reloadMe, startTour: () => { nav('/app'); setTimeout(() => setTour(true), 300); } };

  if (!user.onboarded) return <AppCtx.Provider value={ctx}><Onboarding onDone={async (go) => { await api.patch('/auth/me', { onboarded: true }); nav(go || '/app', { replace: true }); await reloadMe(); setTimeout(() => setTour(true), 600); }} /></AppCtx.Provider>;

  return (
    <AppCtx.Provider value={ctx}>
      <Shell>
        <Routes>
          <Route path="/" element={<Navigate to="/app" replace />} />
          <Route path="/app" element={<Home />} />
          <Route path="/app/workflows" element={<Workflows />} />
          <Route path="/app/workflows/:id" element={<EditorRoute />} />
          <Route path="/app/executions" element={<Executions />} />
          <Route path="/app/executions/:id" element={<ExecutionDetail />} />
          <Route path="/app/connections" element={<Connections />} />
          <Route path="/app/templates" element={<Templates />} />
          <Route path="/app/data" element={<DataPage />} />
          <Route path="/app/developer" element={<Developer />} />
          <Route path="/app/settings" element={<SettingsPage />} />
          <Route path="/app/guide" element={<Guide />} />
          <Route path="/app/social" element={<Social />} />
          <Route path="/app/campaigns" element={<Campaigns />} />
          <Route path="/app/campaigns/products/:id" element={<ProductPage />} />
          <Route path="/app/campaigns/sequences/:id" element={<SequenceEditor />} />
          <Route path="/app/academy" element={<Academy />} />
          <Route path="*" element={<Navigate to="/app" replace />} />
        </Routes>
      </Shell>
      {tour && <Tour onClose={() => setTour(false)} />}
    </AppCtx.Provider>
  );
}

function EditorRoute() { const { id } = useParams(); return <Editor key={id} id={id} />; }

function Shell({ children }) {
  const { user, ws, workspaces, setWsId, refreshWorkspaces } = React.useContext(AppCtx);
  const [open, setOpen] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [creating, setCreating] = useState(false);
  const wsSwitchRef = useRef(null);
  const loc = useLocation();
  const toast = useToast();
  const nav = useNavigate();
  const inEditor = /^\/app\/workflows\/.+/.test(loc.pathname);
  useEffect(() => { setMobile(false); setOpen(false); }, [loc.pathname]);
  useEffect(() => {
    if (!open && !mobile) return;
    const onKey = (e) => { if (e.key === 'Escape') { setOpen(false); setMobile(false); } };
    const onDown = (e) => { if (open && wsSwitchRef.current && !wsSwitchRef.current.contains(e.target)) setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); };
  }, [open, mobile]);
  const logout = async () => { await api.post('/auth/logout'); window.location.href = '/'; };
  const navGroups = [
    {
      label: 'Marketing',
      items: [
        ['/app', House, 'Home', 'home'],
        ['/app/campaigns', Megaphone, 'Campaigns', 'campaigns'],
        ['/app/social', CalendarClock, 'Social planner', 'social'],
      ],
    },
    {
      label: 'Automation',
      items: [
        ['/app/workflows', Workflow, 'Workflows', 'workflows'],
        ['/app/templates', LayoutTemplate, 'Templates', 'templates'],
        ['/app/connections', Plug, 'Connections', 'connections'],
        ['/app/executions', Activity, 'Executions', 'executions'],
      ],
    },
    {
      label: 'Learn',
      items: [
        ['/app/academy', GraduationCap, 'Academy', 'academy'],
        ['/app/guide', BookOpen, 'Guide', 'guide'],
      ],
    },
    {
      label: 'Advanced',
      items: [
        ['/app/data', Database, 'Variables & data', 'data'],
        ['/app/developer', Terminal, 'Developer & API', 'developer'],
        ['/app/settings', Settings, 'Settings', 'settings'],
      ],
    },
  ];
  return (
    <div className="shell" style={inEditor ? { '--sidebar': '64px' } : undefined}>
      {mobile && <div className="mobile-backdrop" onClick={() => setMobile(false)} aria-hidden="true" />}
      <aside className={`sidebar ${mobile ? 'open' : ''}`} aria-label="Main navigation">
        <div className="brand"><Mark />{!inEditor && 'ForxFlow'}</div>
        {!inEditor && (
          <div className="ws-switch" data-tour="workspace" ref={wsSwitchRef}>
            <button className="ws-btn" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} title={ws?.name}>
              <span className="ws-dot" style={{ background: ws?.color }} />
              <span className="grow"><div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ws?.name}</div>
                <div style={{ fontSize: 11.5, color: '#9fb0c3' }}>{ws?.kind === 'personal' ? 'Private to you' : `Shared · ${ws?.members} member${ws?.members === 1 ? '' : 's'}`}</div></span>
              <ChevronDown size={16} />
            </button>
            {open && (
              <div className="ws-menu" role="menu">
                {workspaces.map((w) => (
                  <button key={w.id} role="menuitem" className={w.id === ws?.id ? 'on' : ''} onClick={() => { setWsId(w.id); setOpen(false); if (/\/app\/(workflows|executions)\/.+/.test(loc.pathname)) nav('/app'); }}>
                    <span className="ws-dot" style={{ background: w.color }} />
                    <span className="grow"><div>{w.name}</div><div className="sub">{w.kind === 'personal' ? <><Lock size={10} /> Personal · isolated</> : <><Users size={10} /> Shared · {w.role}</>}</div></span>
                    {w.id === ws?.id && <Check size={15} />}
                  </button>))}
                <div style={{ height: 1, background: 'var(--line)', margin: '6px 0' }} />
                <button role="menuitem" onClick={() => { setCreating(true); setOpen(false); }}><Plus size={15} /> New shared workspace</button>
              </div>)}
          </div>)}
        <nav className="nav">
          {navGroups.map((g, gi) => (
            <React.Fragment key={g.label}>
              {!inEditor ? <div className="nav-label">{g.label}</div> : gi > 0 && <div className="sep" />}
              {g.items.map(([to, Ico, label, tour]) => (
                <NavLink key={to} to={to} end={to === '/app'} data-tour={tour ? `nav-${tour}` : undefined} title={label}>
                  <Ico size={18} />{!inEditor && label}
                </NavLink>
              ))}
            </React.Fragment>
          ))}
        </nav>
        <div className="side-foot">
          <span className="avatar" title={user.email}>{user.name.split(' ').map((p) => p[0]).slice(0, 2).join('')}</span>
          {!inEditor && <div className="grow" style={{ minWidth: 0 }}><div style={{ color: '#fff', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{user.name}</div><div style={{ fontSize: 11.5 }}>{user.isAdmin ? 'Instance admin' : 'Member'}</div></div>}
          {!inEditor && <button className="btn ghost icon" style={{ color: '#c4cfdc' }} onClick={logout} aria-label="Sign out" title="Sign out"><LogOut size={16} /></button>}
        </div>
      </aside>
      <main className="main">
        <div className="mobile-top"><button className="btn ghost icon" style={{ color: '#fff' }} onClick={() => setMobile(true)} aria-label="Open menu"><Menu size={18} /></button><b>ForxFlow</b></div>
        {children}
      </main>
      {creating && <NewWorkspace onClose={() => setCreating(false)} onCreated={async (w) => { await refreshWorkspaces(); setWsId(w.id); setCreating(false); toast(`Created ${w.name}`); nav('/app/settings'); }} />}
    </div>
  );
}

function NewWorkspace({ onClose, onCreated }) {
  const [name, setName] = useState(''); const [description, setDesc] = useState(''); const [color, setColor] = useState('#0ea5e9'); const [err, setErr] = useState(null);
  const save = async (e) => { e.preventDefault(); try { const r = await api.post('/workspaces', { name, description, color }); onCreated(r.workspace); } catch (x) { setErr(x.message); } };
  return (
    <Modal title="New shared workspace" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" form="nw" type="submit">Create workspace</button></>}>
      <form id="nw" onSubmit={save}>
        <p className="muted" style={{ marginBottom: 16 }}>Shared workspaces hold workflows, connections and variables for a team or project. You control who joins and their role. Your personal workspace stays private.</p>
        <label className="field"><span className="lbl">Name</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. DevOps Easy Learning cohort" required autoFocus /></label>
        <label className="field"><span className="lbl">What is it for?</span><input value={description} onChange={(e) => setDesc(e.target.value)} placeholder="Optional" /></label>
        <label className="field"><span className="lbl">Colour</span><div className="row">{['#0ea5e9', '#6366f1', '#22c55e', '#f59e0b', '#ef4444', '#14b8a6', '#a855f7'].map((c) => <button type="button" key={c} aria-label={c} onClick={() => setColor(c)} style={{ width: 26, height: 26, borderRadius: 7, background: c, border: color === c ? '3px solid var(--ink)' : '1px solid var(--line)', cursor: 'pointer' }} />)}</div></label>
        {err && <p className="err-text">{err}</p>}
      </form>
    </Modal>
  );
}
