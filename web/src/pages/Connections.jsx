import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Search, ExternalLink } from 'lucide-react';
import { api, useApp, useLoad, AppIcon, StatusBadge, Modal, Fields, useToast, ago, CopyRow, humanizeError, sortConnectorsForUsers } from '../lib.jsx';
import CustomApps from './CustomApps.jsx';

export default function Connections() {
  const { ws, connectorById } = useApp();
  const [sp, setSp] = useSearchParams();
  const [modal, setModal] = useState(null);
  const toast = useToast();
  const { data, reload } = useLoad(() => api.get(`/connections?workspaceId=${ws.id}`), [ws.id]);
  const canEdit = ['owner', 'admin', 'editor'].includes(ws.role);
  useEffect(() => {
    if (sp.get('oauth') === 'success') { toast('Account authorized'); setSp({}); reload(); }
    if (sp.get('oauth') === 'error') { toast(`Authorization failed: ${sp.get('message')}`, 'error'); setSp({}); }
  }, [sp]); // eslint-disable-line react-hooks/exhaustive-deps
  const test = async (c) => { const r = await api.post(`/connections/${c.id}/test`); toast(r.ok ? `Working${r.account ? ` — ${r.account}` : ''}` : `Failed: ${r.error}`, r.ok ? 'info' : 'error'); reload(); };
  const remove = async (c) => {
    if (!window.confirm(`Delete connection "${c.name}"?`)) return;
    try { await api.del(`/connections/${c.id}`); reload(); toast('Connection deleted'); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <div className="page">
      <div className="page-head"><div><h1>Connections</h1><p>Accounts and API keys your workflows use in {ws.name}. Secrets are encrypted at rest and never shown again — you can replace them, not read them.</p></div>
        {canEdit && <button className="btn primary" onClick={() => setModal({})}><Plus size={16} /> Add connection</button>}</div>
      <div className="panel">
        {data && !data.connections.length ? <div className="empty"><h3>No connections yet</h3><p>Connect Google, Email, LinkedIn, X, Slack, an AI model or any REST API.</p>{canEdit && <button className="btn primary" onClick={() => setModal({})}>Add connection</button>}</div> : (
          <div className="table-wrap">
            <table className="t"><thead><tr><th>App</th><th>Name</th><th>Status</th><th>Account</th><th /></tr></thead>
              <tbody>{(data?.connections || []).map((c) => {
                const err = c.lastError ? humanizeError(c.lastError) : null;
                return (
                  <tr key={c.id}>
                    <td><div className="row"><AppIcon connector={connectorById[c.connector]} size={26} />{c.connectorName}</div></td>
                    <td><b>{c.name}</b>{c.inUse && <span className="small muted"> · in use</span>}</td>
                    <td><StatusBadge s={c.status} />{err && <div className="small err-text" title={err.raw} style={{ maxWidth: 320 }}>{err.summary}</div>}</td>
                    <td className="small muted">{c.meta?.account || '—'}{c.lastTestedAt && <div>tested {ago(c.lastTestedAt)}</div>}</td>
                    <td><div className="row" style={{ justifyContent: 'flex-end' }}>{canEdit && <><button className="btn sm" onClick={() => test(c)}>Test</button><button className="btn sm" onClick={() => setModal({ edit: c.id })}>Edit</button><button className="btn sm danger" onClick={() => remove(c)}>Delete</button></>}</div></td>
                  </tr>
                );
              })}</tbody></table>
          </div>)}
      </div>
      <CustomApps onConnect={(id) => setModal({ connector: id })} />
      {modal && <ConnectionModal workspaceId={ws.id} apps={modal.connector ? [modal.connector] : undefined} editId={modal.edit} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
    </div>
  );
}

export function ConnectionModal({ workspaceId, apps, editId, onClose, onSaved }) {
  const { connectors, connectorById } = useApp();
  const toast = useToast();
  const authable = sortConnectorsForUsers(connectors.filter((c) => c.auth && (!apps || apps.includes(c.id))));
  const [app, setApp] = useState(apps?.length === 1 ? connectorById[apps[0]] : null);
  const [name, setName] = useState(''); const [data, setData] = useState({}); const [busy, setBusy] = useState(false); const [q, setQ] = useState('');
  const [cat, setCat] = useState('All');
  const [saved, setSaved] = useState(null); const [meta, setMeta] = useState(null);
  useEffect(() => { api.get('/meta').then(setMeta).catch(() => {}); }, []);
  useEffect(() => { if (editId) api.get(`/connections/${editId}`).then((r) => { setApp(connectorById[r.connection.connector]); setName(r.connection.name); setData(r.connection.data); setSaved(r.connection); }); }, [editId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (app && !editId && !name) setName(`${app.name}${app.id === 'mattermost' ? ' — Web Forx' : ''}`); }, [app]); // eslint-disable-line react-hooks/exhaustive-deps
  const isOAuth = app?.auth?.type === 'oauth2' && data.authMethod !== 'serviceAccount';
  const save = async () => {
    setBusy(true);
    try {
      const r = saved ? await api.patch(`/connections/${saved.id}`, { name, data }) : await api.post('/connections', { workspaceId, connector: app.id, name, data });
      setSaved(r.connection);
      if (isOAuth) { const o = await api.post(`/connections/${r.connection.id}/oauth/start`); window.location.href = o.url; return; }
      if (app.auth.testable) { const t = await api.post(`/connections/${r.connection.id}/test`); if (!t.ok) { toast(`Saved, but the test failed: ${t.error}`, 'error'); setBusy(false); return; } toast(`Connected${t.account ? ` as ${t.account}` : ''}`); }
      else toast('Connection saved');
      onSaved(r.connection);
    } catch (e) { toast(e.message, 'error'); }
    setBusy(false);
  };
  const catOrder = ['Email', 'Social media', 'Productivity', 'AI', 'Communication', 'Project management', 'Cloud', 'Developer'];
  const cats = ['All', ...catOrder.filter((c) => authable.some((a) => a.category === c)), ...[...new Set(authable.map((a) => a.category))].filter((c) => c && !catOrder.includes(c))];
  const filtered = authable.filter((c) => (q || cat === 'All' || c.category === cat) && (!q || `${c.name} ${c.category} ${c.id}`.toLowerCase().includes(q.toLowerCase())));
  return (
    <Modal title={app ? `${saved ? 'Edit' : 'Connect'} ${app.name}` : 'Add a connection'} onClose={onClose} wide={!app}
      footer={app && <><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !name} onClick={save}>{busy ? 'Saving…' : isOAuth ? `Save and sign in with ${app.name}` : app.auth.testable ? 'Save and test' : 'Save'}</button></>}>
      {!app ? (<>
        <div style={{ position: 'relative', marginBottom: 12 }}><Search size={15} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--muted)' }} /><input autoFocus placeholder="Search apps" value={q} onChange={(e) => setQ(e.target.value)} style={{ paddingLeft: 32 }} aria-label="Search apps" /></div>
        {!apps && cats.length > 2 && (
          <div className="row wrap" style={{ marginBottom: 14, gap: 6 }}>
            {cats.map((c) => <button key={c} type="button" className={`chip ${cat === c && !q ? 'on' : ''}`} aria-pressed={cat === c && !q} onClick={() => { setCat(c); setQ(''); }}>{c}</button>)}
          </div>
        )}
        <div className="app-grid">{filtered.map((c) => <button key={c.id} onClick={() => setApp(c)}><AppIcon connector={c} size={28} /><span><b>{c.name}</b><div className="small muted">{c.category}</div></span></button>)}</div>
      </>) : (<>
        <div className="row" style={{ marginBottom: 16, alignItems: 'flex-start' }}><AppIcon connector={app} size={36} /><div className="grow"><p className="small">{app.description}</p>
          {app.status === 'verify-on-setup' && <p className="small" style={{ color: 'var(--live)', marginTop: 4 }}>This platform requires your own developer app and its review process; check its current API docs when you set it up.</p>}
          {app.docsUrl && <a className="small" href={app.docsUrl} target="_blank" rel="noreferrer">API documentation <ExternalLink size={11} /></a>}</div></div>
        {app.auth.help && <p className="small" style={{ background: 'var(--signal-wash)', padding: '10px 12px', borderRadius: 8, marginBottom: 16 }}>{app.auth.help}</p>}
        {app.auth.oauth2 && data.authMethod !== 'serviceAccount' && <div style={{ background: '#f6f8fa', padding: 12, borderRadius: 8, marginBottom: 16 }}>
          <p className="small" style={{ marginBottom: 8 }}>{app.auth.oauth2.note?.replace('<PUBLIC_URL>/oauth/callback', 'the redirect URL below')}</p>
          {meta && <CopyRow value={meta.oauthCallbackUrl} label="OAuth redirect URL" />}
          {saved && <p className="small" style={{ marginTop: 8 }}>{saved.authorized ? 'Authorized. Save again to re-authorize.' : 'Not authorized yet.'}</p>}</div>}
        <label className="field"><span className="lbl">Connection name</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Mattermost bot (production)" /><span className="hint">Use the environment in the name if you have several (dev, prod).</span></label>
        <Fields fields={app.auth.fields} values={data} onChange={setData} />
        {saved && <p className="hint">Leave masked fields (••••) unchanged to keep the stored secret.</p>}
      </>)}
    </Modal>
  );
}
