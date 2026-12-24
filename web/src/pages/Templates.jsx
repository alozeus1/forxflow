import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, useApp, useLoad, AppIcon, useToast } from '../lib.jsx';

export default function Templates() {
  const { ws, connectorById } = useApp();
  const [cat, setCat] = useState('All');
  const nav = useNavigate(); const toast = useToast();
  const { data } = useLoad(() => api.get('/templates'), []);
  const cats = ['All', ...new Set((data?.templates || []).map((t) => t.category))];
  const list = (data?.templates || []).filter((t) => cat === 'All' || t.category === cat);
  const canEdit = ['owner', 'admin', 'editor'].includes(ws.role);
  const use = async (t) => {
    try { const r = await api.post(`/templates/${t.id}/install`, { workspaceId: ws.id }); toast(`Added "${t.name}" to ${ws.name}`); nav(`/app/workflows/${r.workflow.id}`); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <div className="page">
      <div className="page-head"><div><h1>Templates</h1><p>Working starting points built around the Web Forx stack. Each one opens in the editor so you can connect your accounts and adjust before activating.</p></div></div>
      <div className="row wrap" style={{ marginBottom: 18 }}>{cats.map((c) => <button key={c} className={`chip ${cat === c ? 'on' : ''}`} aria-pressed={cat === c} onClick={() => setCat(c)}>{c}</button>)}</div>
      <div className="tpl-grid">{list.map((t) => (
        <article className="tpl" key={t.id}>
          <div className="spread"><span className="app-stack">{t.apps.map((a) => <AppIcon key={a} connector={connectorById[a]} size={28} />)}</span><span className="small muted">{t.difficulty}</span></div>
          <h3>{t.name}</h3>
          <p>{t.description}</p>
          <div className="spread"><span className="small muted">{t.category}</span><button className="btn primary sm" disabled={!canEdit} onClick={() => use(t)} title={canEdit ? '' : 'You need editor access in this workspace'}>Use template</button></div>
        </article>))}</div>
    </div>
  );
}
