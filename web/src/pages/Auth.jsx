import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Webhook, SquareKanban, MessageSquare } from 'lucide-react';
import { api } from '../lib.jsx';
import { Mark } from '../App.jsx';

function Art() {
  return (
    <div className="auth-art" aria-hidden="true">
      <h2>When a push lands on Forgejo, the team hears about it in Mattermost and the ticket moves in Taiga.</h2>
      <p>ForxFlow connects your tools, AI models and agents in workflows you can draw, read and trust — self-hosted on your own infrastructure.</p>
      <div className="pipe-demo">
        <div className="pd-node"><Webhook size={16} color="#fb923c" /> Forgejo push</div><div className="pd-wire" />
        <div className="pd-node"><MessageSquare size={16} color="#93c5fd" /> Post to #engineering</div><div className="pd-wire" />
        <div className="pd-node"><SquareKanban size={16} color="#83c3a5" /> Move story</div>
      </div>
    </div>
  );
}

const Shell = ({ title, sub, children }) => (
  <div className="auth">
    <div className="auth-form">
      <div className="brand"><Mark /> ForxFlow</div>
      <h1>{title}</h1>
      <p className="muted" style={{ marginBottom: 26 }}>{sub}</p>
      {children}
      <p className="small muted" style={{ marginTop: 30 }}>Web Forx Technology Limited</p>
    </div>
    <Art />
  </div>
);

const PwHint = () => <span className="hint">At least 12 characters, mixing 3 of: lowercase, uppercase, numbers, symbols.</span>;

export function Login({ onDone }) {
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  const submit = async (e) => { e.preventDefault(); setBusy(true); setErr(null); try { await api.post('/auth/login', { email, password }); onDone(); } catch (x) { setErr(x.message); setBusy(false); } };
  return (
    <Shell title="Sign in" sub="Use the account your administrator created or invited you to.">
      <form onSubmit={submit}>
        <label className="field"><span className="lbl">Email</span><input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></label>
        <label className="field"><span className="lbl">Password</span><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        {err && <p className="err-text" role="alert" style={{ marginBottom: 12 }}>{err}</p>}
        <button className="btn primary" style={{ width: '100%', justifyContent: 'center', height: 40 }} disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="hint" style={{ marginTop: 14 }}>Forgot your password? Ask an administrator to run <code>forxflow reset-password</code>.</p>
      </form>
    </Shell>
  );
}

export function Setup({ onDone }) {
  const [f, setF] = useState({ name: '', email: '', password: '', companyName: 'Web Forx Technology Limited' }); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  const submit = async (e) => { e.preventDefault(); setBusy(true); setErr(null); try { await api.post('/auth/setup', f); onDone(); } catch (x) { setErr(x.message); setBusy(false); } };
  const bind = (k) => ({ value: f[k], onChange: (e) => setF({ ...f, [k]: e.target.value }) });
  return (
    <Shell title="Set up your ForxFlow instance" sub="You'll be the instance administrator. You can invite your team right after this.">
      <form onSubmit={submit}>
        <label className="field"><span className="lbl">Your name</span><input {...bind('name')} required autoFocus /></label>
        <label className="field"><span className="lbl">Work email</span><input type="email" autoComplete="username" {...bind('email')} required /></label>
        <label className="field"><span className="lbl">Password</span><input type="password" autoComplete="new-password" {...bind('password')} required /><PwHint /></label>
        <label className="field"><span className="lbl">Organisation (becomes your first shared workspace)</span><input {...bind('companyName')} required /></label>
        {err && <p className="err-text" role="alert" style={{ marginBottom: 12 }}>{err}</p>}
        <button className="btn primary" style={{ width: '100%', justifyContent: 'center', height: 40 }} disabled={busy}>{busy ? 'Creating…' : 'Create instance'}</button>
      </form>
    </Shell>
  );
}

export function AcceptInvite({ token, onDone }) {
  const nav = useNavigate();
  const [info, setInfo] = useState(null); const [err, setErr] = useState(null); const [name, setName] = useState(''); const [password, setPassword] = useState('');
  useEffect(() => { api.get(`/auth/invite/${token}`).then(setInfo).catch((e) => setErr(e.message)); }, [token]);
  const submit = async (e) => { e.preventDefault(); setErr(null); try { await api.post('/auth/accept-invite', { token, name, password }); nav('/app', { replace: true }); onDone(); } catch (x) { setErr(x.message); } };
  if (!info && !err) return <div className="empty">Checking invite…</div>;
  return (
    <Shell title="Join ForxFlow" sub={info ? `You're invited as ${info.email}${info.workspaceName ? ` to the ${info.workspaceName} workspace (${info.role})` : ''}.` : 'This invite link is not valid.'}>
      {info ? (
        <form onSubmit={submit}>
          <label className="field"><span className="lbl">Your name</span><input value={name} onChange={(e) => setName(e.target.value)} required autoFocus /></label>
          <label className="field"><span className="lbl">Choose a password</span><input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required /><PwHint /></label>
          {err && <p className="err-text" role="alert" style={{ marginBottom: 12 }}>{err}</p>}
          <button className="btn primary" style={{ width: '100%', justifyContent: 'center', height: 40 }}>Create account</button>
        </form>
      ) : <p className="err-text">{err}. Ask your administrator for a new invite.</p>}
    </Shell>
  );
}
