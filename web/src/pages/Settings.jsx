import React, { useState } from 'react';
import { api, useApp, useLoad, useToast, CopyRow, ago } from '../lib.jsx';

const ROLES = [['viewer', 'Viewer — see workflows and runs'], ['operator', 'Operator — also run and retry'], ['editor', 'Editor — also build workflows and connections'], ['admin', 'Admin — also manage members']];

export default function SettingsPage() {
  const { ws, user, workspaces, setWsId } = useApp();
  const team = workspaces.find((w) => w.kind === 'team');
  const isAdmin = ['owner', 'admin'].includes(ws.role);
  const [tab, setTab] = useState(isAdmin && ws.kind === 'team' ? 'members' : 'account');
  const tabs = [...(ws.kind === 'team' ? [['members', 'Members']] : []), ...(isAdmin ? [['workspace', 'Workspace'], ['audit', 'Audit log']] : []), ['account', 'Your account'], ...(user.isAdmin ? [['users', 'All users']] : [])];
  return (
    <div className="page">
      <div className="page-head"><div><h1>Settings</h1><p>{ws.name} · your role: {ws.role}</p></div></div>
      {ws.kind === 'personal' && <div className="panel" style={{ marginBottom: 18, background: 'var(--signal-wash)', borderColor: '#b5ddd7' }}><div className="panel-b spread">
        <p>This is your private workspace, so it has no members. To invite people, use a shared workspace.</p>
        {team ? <button className="btn" onClick={() => setWsId(team.id)}>Switch to {team.name}</button> : null}</div></div>}
      <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'members' && <Members ws={ws} isAdmin={isAdmin} />}
      {tab === 'workspace' && <WorkspaceForm ws={ws} />}
      {tab === 'audit' && <Audit ws={ws} />}
      {tab === 'account' && <Account />}
      {tab === 'users' && <Users />}
    </div>
  );
}

function Members({ ws, isAdmin }) {
  const toast = useToast(); const { user } = useApp();
  const { data, reload } = useLoad(() => api.get(`/workspaces/${ws.id}/members`), [ws.id]);
  const [email, setEmail] = useState(''); const [role, setRole] = useState('editor'); const [invite, setInvite] = useState(null);
  const add = async (e) => {
    e.preventDefault();
    try { await api.post(`/workspaces/${ws.id}/members`, { email, role }); toast(`Added ${email}`); setEmail(''); reload(); }
    catch (x) {
      if (x.status === 404) { try { const r = await api.post('/auth/invites', { email, workspaceId: ws.id, role }); setInvite(r.inviteUrl); setEmail(''); } catch (y) { toast(y.message, 'error'); } }
      else toast(x.message, 'error');
    }
  };
  return (<div className="stack">
    {isAdmin && <form className="panel" onSubmit={add}><div className="panel-b"><div className="row" style={{ alignItems: 'flex-end' }}>
      <label className="field grow" style={{ marginBottom: 0 }}><span className="lbl">Add someone by email</span><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@webforxtech.com" required /></label>
      <label className="field" style={{ marginBottom: 0 }}><span className="lbl">Role</span><select value={role} onChange={(e) => setRole(e.target.value)}>{ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <button className="btn primary">Add member</button></div>
      <p className="hint" style={{ marginTop: 8 }}>If they don't have an account yet you'll get an invite link to send them (valid 7 days).</p>
      {invite && <div style={{ marginTop: 10 }}><b className="small">Invite link — send it privately:</b><CopyRow value={invite} label="invite link" /></div>}</div></form>}
    <div className="panel"><div className="table-wrap"><table className="t"><thead><tr><th>Name</th><th>Role</th><th>Joined</th><th /></tr></thead><tbody>{(data?.members || []).map((m) => (
      <tr key={m.userId}><td><b>{m.name}</b><div className="small muted">{m.email}</div></td>
        <td>{isAdmin && m.role !== 'owner' && m.userId !== user.id ? <select value={m.role} style={{ width: 'auto' }} onChange={async (e) => { try { await api.patch(`/workspaces/${ws.id}/members/${m.userId}`, { role: e.target.value }); reload(); toast('Role updated'); } catch (x) { toast(x.message, 'error'); } }}>{ROLES.map(([v]) => <option key={v} value={v}>{v}</option>)}</select> : <span className="badge plain">{m.role}</span>}</td>
        <td className="small muted">{ago(m.joinedAt)}</td>
        <td>{m.role !== 'owner' && (isAdmin || m.userId === user.id) && <button className="btn sm danger" onClick={async () => { if (window.confirm(m.userId === user.id ? 'Leave this workspace?' : `Remove ${m.name}?`)) { await api.del(`/workspaces/${ws.id}/members/${m.userId}`); if (m.userId === user.id) window.location.href = '/app'; else reload(); } }}>{m.userId === user.id ? 'Leave' : 'Remove'}</button>}</td></tr>))}</tbody></table></div></div>
  </div>);
}

function WorkspaceForm({ ws }) {
  const { refreshWorkspaces } = useApp(); const toast = useToast();
  const [name, setName] = useState(ws.name); const [description, setDesc] = useState(ws.description || '');
  return (<div className="panel" style={{ maxWidth: 620 }}><div className="panel-b">
    <label className="field"><span className="lbl">Name</span><input value={name} onChange={(e) => setName(e.target.value)} /></label>
    <label className="field"><span className="lbl">Description</span><input value={description} onChange={(e) => setDesc(e.target.value)} /></label>
    <div className="row"><button className="btn primary" onClick={async () => { await api.patch(`/workspaces/${ws.id}`, { name, description }); await refreshWorkspaces(); toast('Workspace saved'); }}>Save changes</button>
      {ws.kind === 'team' && ws.role === 'owner' && <button className="btn danger" onClick={async () => { if (window.prompt(`This deletes every workflow, connection and run in "${ws.name}". Type the workspace name to confirm.`) === ws.name) { await api.del(`/workspaces/${ws.id}`); window.location.href = '/app'; } }}>Delete workspace</button>}</div>
  </div></div>);
}

const TARGET_LABELS = {
  workflow: 'Workflow',
  connection: 'Connection',
  workspace: 'Workspace',
  user: 'User',
  api_key: 'API key',
  variable: 'Variable',
  social_post: 'Social post',
  cmp_product: 'Campaign product',
  cmp_sequence: 'Email sequence',
  cmp_contact: 'Contact',
  custom_connector: 'Custom app',
};

function formatAuditAction(action) {
  if (!action) return '';
  return action
    .replace(/^cmp_/, 'campaign ')
    .replace(/[._]+/g, ' ')
    .replace(/\b\w/, (c) => c.toUpperCase());
}

function Audit({ ws }) {
  const { data } = useLoad(() => api.get(`/audit?workspaceId=${ws.id}&limit=300`), [ws.id]);
  return (
    <div className="panel">
      <div className="table-wrap">
        <table className="t">
          <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Item</th><th>Source</th></tr></thead>
          <tbody>{(data?.events || []).map((e) => (
            <tr key={e.id}>
              <td className="small muted" title={new Date(e.ts).toISOString()}>{ago(e.ts)}</td>
              <td className="small">{e.user || 'System'}</td>
              <td>
                <div className="small" style={{ fontWeight: 500 }}>{formatAuditAction(e.action)}</div>
                <code className="audit-code">{e.action}</code>
              </td>
              <td className="small muted" title={e.targetId || ''}>
                {e.targetType ? `${TARGET_LABELS[e.targetType] || e.targetType}` : '—'}
                {e.targetId && <div className="audit-code mono">{e.targetId}</div>}
              </td>
              <td className="small muted">{e.via === 'session' ? 'Web app' : e.via}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}

function Account() {
  const { user, reloadMe } = useApp(); const toast = useToast();
  const [name, setName] = useState(user.name); const [pw, setPw] = useState({ current: '', next: '' });
  return (<div className="stack" style={{ maxWidth: 620 }}>
    <div className="panel"><div className="panel-b"><label className="field"><span className="lbl">Name</span><input value={name} onChange={(e) => setName(e.target.value)} /></label><p className="small muted" style={{ marginBottom: 12 }}>{user.email}</p>
      <div className="row"><button className="btn primary" onClick={async () => { await api.patch('/auth/me', { name }); toast('Saved'); reloadMe(); }}>Save</button><button className="btn" onClick={async () => { await api.patch('/auth/me', { onboarded: false }); reloadMe(); }}>Replay onboarding</button></div></div></div>
    <form className="panel" onSubmit={async (e) => { e.preventDefault(); try { await api.post('/auth/password', pw); toast('Password changed — other sessions were signed out'); setPw({ current: '', next: '' }); } catch (x) { toast(x.message, 'error'); } }}><div className="panel-b">
      <h3 style={{ marginBottom: 12 }}>Change password</h3>
      <label className="field"><span className="lbl">Current password</span><input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} required /></label>
      <label className="field"><span className="lbl">New password</span><input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} required /><span className="hint">12+ characters, 3 of: lowercase, uppercase, numbers, symbols.</span></label>
      <button className="btn primary">Change password</button></div></form>
  </div>);
}

function Users() {
  const toast = useToast(); const { user } = useApp();
  const { data, reload } = useLoad(() => api.get('/auth/users'), []);
  const [email, setEmail] = useState(''); const [invite, setInvite] = useState(null);
  return (<div className="stack">
    <form className="panel" onSubmit={async (e) => { e.preventDefault(); try { setInvite((await api.post('/auth/invites', { email })).inviteUrl); setEmail(''); } catch (x) { toast(x.message, 'error'); } }}><div className="panel-b">
      <div className="row" style={{ alignItems: 'flex-end' }}><label className="field grow" style={{ marginBottom: 0 }}><span className="lbl">Invite a user to the instance (no workspace)</span><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label><button className="btn primary">Create invite</button></div>
      {invite && <div style={{ marginTop: 10 }}><CopyRow value={invite} label="invite link" /></div>}</div></form>
    <div className="panel"><div className="table-wrap"><table className="t"><thead><tr><th>User</th><th>Role</th><th>Last sign-in</th><th /></tr></thead><tbody>{(data?.users || []).map((u) => (
      <tr key={u.id} style={{ opacity: u.disabled ? 0.55 : 1 }}><td><b>{u.name}</b><div className="small muted">{u.email}</div></td><td>{u.isAdmin ? <span className="badge team plain">Admin</span> : <span className="badge plain">Member</span>}{u.disabled && <span className="badge error" style={{ marginLeft: 6 }}>Disabled</span>}</td><td className="small muted">{ago(u.lastLoginAt)}</td>
        <td>{u.id !== user.id && <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn sm" onClick={async () => { await api.patch(`/auth/users/${u.id}`, { isAdmin: !u.isAdmin }); reload(); }}>{u.isAdmin ? 'Remove admin' : 'Make admin'}</button>
          <button className="btn sm danger" onClick={async () => { await api.patch(`/auth/users/${u.id}`, { disabled: !u.disabled }); reload(); toast(u.disabled ? 'User enabled' : 'User disabled and signed out'); }}>{u.disabled ? 'Enable' : 'Disable'}</button></div>}</td></tr>))}</tbody></table></div></div>
  </div>);
}
