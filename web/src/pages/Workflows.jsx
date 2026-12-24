import React, { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Search, Upload } from 'lucide-react';
import { api, useApp, useLoad, Toggle, StatusBadge, ago, AppIcon, useToast } from '../lib.jsx';
import { newWorkflow } from './Home.jsx';

export default function Workflows() {
  const { ws, connectorById } = useApp();
  const [q, setQ] = useState('');
  const nav = useNavigate(); const toast = useToast(); const file = useRef();
  const { data, reload } = useLoad(() => api.get(`/workflows?workspaceId=${ws.id}`), [ws.id]);
  const canEdit = ['owner', 'admin', 'editor'].includes(ws.role);
  const list = (data?.workflows || []).filter((w) => !q || `${w.name} ${w.description} ${w.tags.join(' ')}`.toLowerCase().includes(q.toLowerCase()));
  const toggle = async (w, on) => {
    try { await api.post(`/workflows/${w.id}/activate`, { active: on }); toast(on ? `${w.name} is active` : `${w.name} turned off`); reload(); }
    catch (e) { toast(`${e.message}${e.details ? ': ' + e.details.map((d) => d.message).join('; ') : ''}`, 'error'); }
  };
  const importFile = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { const r = await api.post('/workflows/import', { workspaceId: ws.id, data: JSON.parse(await f.text()) }); toast('Imported'); nav(`/app/workflows/${r.workflow.id}`); } catch (x) { toast(`Import failed: ${x.message}`, 'error'); }
    e.target.value = '';
  };
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Workflows</h1><p>Active workflows listen for their triggers. Turn one off to pause it without losing anything.</p></div>
        {canEdit && <div className="row">
          <input ref={file} type="file" accept=".json,application/json" hidden onChange={importFile} />
          <button className="btn" onClick={() => file.current.click()}><Upload size={15} /> Import</button>
          <button className="btn primary" onClick={() => newWorkflow(ws.id, nav, toast)}><Plus size={16} /> New workflow</button>
        </div>}
      </div>
      <div className="row" style={{ marginBottom: 14, maxWidth: 380, position: 'relative' }}>
        <Search size={15} style={{ position: 'absolute', left: 10, color: 'var(--muted)' }} />
        <input placeholder="Search by name, description or tag" value={q} onChange={(e) => setQ(e.target.value)} style={{ paddingLeft: 32 }} aria-label="Search workflows" />
      </div>
      <div className="panel">
        {data && !list.length ? (
          <div className="empty"><h3>{q ? 'No workflows match' : 'No workflows in this workspace yet'}</h3><p>{q ? 'Try a different search.' : 'Create one from scratch or start from a template.'}</p>{!q && canEdit && <button className="btn primary" onClick={() => nav('/app/templates')}>Browse templates</button>}</div>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <thead><tr><th style={{ width: 70 }}>Active</th><th>Name</th><th>Apps</th><th>Last run</th><th>Updated</th></tr></thead>
              <tbody>{list.map((w) => (
                <tr key={w.id} className="click" onClick={() => nav(`/app/workflows/${w.id}`)}>
                  <td onClick={(e) => e.stopPropagation()}><Toggle on={w.active} onChange={(v) => toggle(w, v)} label={`Toggle ${w.name}`} disabled={!canEdit} /></td>
                  <td><b>{w.name}</b>{w.description && <div className="small muted" style={{ maxWidth: 480, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{w.description}</div>}
                    {w.tags.length > 0 && <div className="row" style={{ gap: 4, marginTop: 4 }}>{w.tags.slice(0, 3).map((t) => <span key={t} className="badge plain" style={{ fontSize: 11 }}>{t}</span>)}</div>}</td>
                  <td><span className="app-stack">{w.nodeTypes.slice(0, 5).map((t) => <AppIcon key={t} connector={connectorById[t]} size={22} />)}</span></td>
                  <td>{w.lastStatus ? <><StatusBadge s={w.lastStatus} /> <span className="small muted">{ago(w.lastRunAt)}</span></> : <span className="small muted">Never</span>}</td>
                  <td className="small muted">{ago(w.updatedAt)} · v{w.version}</td>
                </tr>))}</tbody>
            </table>
          </div>)}
      </div>
    </div>
  );
}
