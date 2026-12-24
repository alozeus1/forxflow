import React, { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { api, useApp, AppIcon, useToast } from '../lib.jsx';
import { Mark } from '../App.jsx';

const GOALS = [
  { id: 'engineering', label: 'Engineering notifications', apps: ['forgejo', 'mattermost', 'github'], tpl: 'forgejo-to-mattermost' },
  { id: 'pm', label: 'Tickets & project tracking', apps: ['taiga', 'mattermost', 'googleSheets'], tpl: 'mattermost-slash-taiga' },
  { id: 'ai', label: 'AI assistants & agents', apps: ['ai', 'openai', 'anthropic'], tpl: 'daily-standup-digest' },
  { id: 'sheets', label: 'Forms, sheets & email', apps: ['googleSheets', 'gmail', 'smtp'], tpl: 'form-to-sheets-email' },
  { id: 'social', label: 'Social media publishing', apps: ['linkedin', 'x', 'facebook'], tpl: 'social-cross-post' },
  { id: 'ops', label: 'Ops alerts & reminders', apps: ['mattermost', 'aws', 'rss'], tpl: 'error-alerts' },
];

export default function Onboarding({ onDone }) {
  const { user, workspaces, connectorById, setWsId } = useApp();
  const [step, setStep] = useState(0);
  const [goals, setGoals] = useState(['engineering']);
  const [templates, setTemplates] = useState([]);
  const [pick, setPick] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { api.get('/templates').then((d) => setTemplates(d.templates)); }, []);
  const team = workspaces.find((w) => w.kind === 'team');
  const personal = workspaces.find((w) => w.kind === 'personal');
  const suggested = templates.filter((t) => t.id === 'hello-world' || GOALS.filter((g) => goals.includes(g.id)).some((g) => g.tpl === t.id || g.apps.some((a) => t.apps.includes(a))));

  const finish = async (withTemplate) => {
    setBusy(true);
    try {
      await api.patch('/auth/me', { prefs: { goals } });
      if (withTemplate && pick) {
        const target = personal || team;
        setWsId(target.id);
        // The welcome workflow is pre-installed in every personal workspace — open it instead of duplicating.
        if (pick === 'hello-world') {
          const existing = (await api.get(`/workflows?workspaceId=${target.id}&q=hello`)).workflows[0];
          if (existing) return onDone(`/app/workflows/${existing.id}`);
        }
        const r = await api.post(`/templates/${pick}/install`, { workspaceId: target.id });
        toast('Template added to your personal workspace');
        return onDone(`/app/workflows/${r.workflow.id}`);
      }
      onDone('/app');
    } catch (e) { toast(e.message, 'error'); setBusy(false); }
  };

  return (
    <div className="onb">
      <div className="brand" style={{ marginBottom: 26 }}><Mark /> ForxFlow</div>
      <div className="onb-steps" aria-label={`Step ${step + 1} of 3`}>{[0, 1, 2].map((i) => <i key={i} className={i <= step ? 'on' : ''} />)}</div>
      {step === 0 && (<>
        <h1>Welcome, {user.name.split(' ')[0]}.</h1>
        <p className="muted" style={{ margin: '8px 0 24px', maxWidth: '62ch' }}>ForxFlow runs automations between your apps, AI models and agents. A workflow starts with a <b>trigger</b> (a webhook, a schedule, a new row, a chat command) and runs <b>steps</b> that move data between apps. You'll build them by dragging blocks or adding steps one by one.</p>
        <div className="panel"><div className="panel-b">
          <h3 style={{ marginBottom: 12 }}>You have two kinds of workspace</h3>
          <div className="row" style={{ alignItems: 'flex-start', gap: 18 }}>
            <div className="grow"><span className="badge personal plain">Personal</span><p className="small" style={{ marginTop: 8 }}>{personal?.name} — a private sandbox. Nothing here is visible to anyone else. Great for experiments.</p></div>
            <div className="grow"><span className="badge team plain">Shared</span><p className="small" style={{ marginTop: 8 }}>{team?.name || 'Team workspaces'} — workflows, connections and variables shared with teammates, with roles (viewer → owner).</p></div>
          </div>
        </div></div>
        <div className="row" style={{ marginTop: 24 }}><button className="btn primary" onClick={() => setStep(1)}>Continue</button><button className="btn ghost" onClick={() => finish(false)}>Skip setup</button></div>
      </>)}
      {step === 1 && (<>
        <h1>What do you want to automate first?</h1>
        <p className="muted" style={{ margin: '8px 0 22px' }}>Pick any that apply — we'll suggest starter workflows.</p>
        <div className="row wrap">{GOALS.map((g) => (
          <button key={g.id} className={`chip ${goals.includes(g.id) ? 'on' : ''}`} aria-pressed={goals.includes(g.id)} onClick={() => setGoals(goals.includes(g.id) ? goals.filter((x) => x !== g.id) : [...goals, g.id])}>
            <span className="app-stack">{g.apps.slice(0, 3).map((a) => <AppIcon key={a} connector={connectorById[a]} size={20} />)}</span>{g.label}
          </button>))}</div>
        <div className="row" style={{ marginTop: 28 }}><button className="btn" onClick={() => setStep(0)}>Back</button><button className="btn primary" onClick={() => { setPick(null); setStep(2); }}>Continue</button></div>
      </>)}
      {step === 2 && (<>
        <h1>Start from a template</h1>
        <p className="muted" style={{ margin: '8px 0 22px' }}>It goes into your personal workspace so you can explore safely. Connections can be added from inside the editor.</p>
        <div className="stack">{suggested.map((t) => (
          <button key={t.id} onClick={() => setPick(t.id)} className="panel" style={{ textAlign: 'left', width: '100%', padding: 14, cursor: 'pointer', borderColor: pick === t.id ? 'var(--signal)' : undefined, boxShadow: pick === t.id ? 'var(--focus)' : undefined, font: 'inherit', color: 'inherit', display: 'flex', gap: 12, alignItems: 'center' }}>
            <span className="app-stack">{t.apps.slice(0, 3).map((a) => <AppIcon key={a} connector={connectorById[a]} size={26} />)}</span>
            <span className="grow"><b>{t.name}</b><div className="small muted">{t.description}</div></span>
            {pick === t.id && <Check size={18} color="var(--signal)" />}
          </button>))}</div>
        <div className="row" style={{ marginTop: 24 }}><button className="btn" onClick={() => setStep(1)}>Back</button>
          <button className="btn primary" disabled={!pick || busy} onClick={() => finish(true)}>Open in editor</button>
          <button className="btn ghost" disabled={busy} onClick={() => finish(false)}>Go to home instead</button></div>
      </>)}
    </div>
  );
}
