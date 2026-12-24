import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Eye, ArrowRight } from 'lucide-react';
import { api, useApp, useLoad, AppIcon, Modal, useToast } from '../lib.jsx';

const CAT_ORDER = ['Getting started', 'Sales & marketing', 'Social media', 'AI', 'Files', 'Operations', 'Project management', 'Engineering', 'Developer'];

function friendlyDescription(desc) {
  if (!desc) return '';
  return desc.replace(/Run with\s*\{\s*"text":\s*"[^"]*"\s*\}/i, 'Send one message text to publish everywhere');
}

export default function Templates() {
  const { ws, connectorById } = useApp();
  const [cat, setCat] = useState('All');
  const [q, setQ] = useState('');
  const [preview, setPreview] = useState(null);
  const nav = useNavigate(); const toast = useToast();
  const { data } = useLoad(() => api.get('/templates'), []);

  const templates = useMemo(() => {
    const raw = data?.templates || [];
    const rank = (c) => {
      const i = CAT_ORDER.indexOf(c);
      return i === -1 ? 99 : i;
    };
    return [...raw].sort((a, b) => rank(a.category) - rank(b.category));
  }, [data]);

  const cats = useMemo(() => {
    const unique = [...new Set(templates.map((t) => t.category))];
    return ['All', ...unique];
  }, [templates]);

  const ql = q.trim().toLowerCase();
  const list = templates.filter((t) => (cat === 'All' || t.category === cat) && (!ql || `${t.name} ${t.description} ${t.category} ${t.apps.join(' ')}`.toLowerCase().includes(ql)));
  const canEdit = ['owner', 'admin', 'editor'].includes(ws.role);
  const install = async (t) => {
    try { const r = await api.post(`/templates/${t.id}/install`, { workspaceId: ws.id }); toast(`Added "${t.name}" to ${ws.name}`); nav(`/app/workflows/${r.workflow.id}`); } catch (e) { toast(e.message, 'error'); }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Templates</h1>
          <p>Ready-made starting points for marketing, social, AI and operations. Preview any template or open it in the editor to connect your accounts before activating.</p>
        </div>
      </div>

      <div className="row wrap" style={{ marginBottom: 14, justifyContent: 'space-between' }}>
        <div style={{ position: 'relative', flex: '1 1 260px', maxWidth: 380 }}>
          <Search size={15} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--muted)' }} />
          <input placeholder="Search templates by goal, app or name" value={q} onChange={(e) => setQ(e.target.value)} style={{ paddingLeft: 32 }} aria-label="Search templates" />
        </div>
        <span className="small muted">{list.length} template{list.length === 1 ? '' : 's'}</span>
      </div>

      <div className="row wrap" style={{ marginBottom: 18, gap: 6 }}>
        {cats.map((c) => <button key={c} className={`chip ${cat === c ? 'on' : ''}`} aria-pressed={cat === c} onClick={() => setCat(c)}>{c}</button>)}
      </div>

      {data && !list.length ? (
        <div className="panel empty"><h3>No templates match</h3><p>Try clearing your search or switching back to All categories.</p><button className="btn" onClick={() => { setQ(''); setCat('All'); }}>Reset filters</button></div>
      ) : (
        <div className="tpl-grid">{list.map((t) => (
          <article className="tpl" key={t.id}>
            <div className="spread">
              <span className="app-stack">{t.apps.map((a) => <AppIcon key={a} connector={connectorById[a]} size={28} />)}</span>
              <span className="badge plain">{t.difficulty}</span>
            </div>
            <h3>{t.name}</h3>
            <p>{friendlyDescription(t.description)}</p>
            <div className="spread">
              <span className="small muted">{t.category}</span>
              <div className="row" style={{ gap: 6 }}>
                <button type="button" className="btn sm" onClick={() => setPreview(t)}><Eye size={13} /> Preview</button>
                <button type="button" className="btn primary sm" disabled={!canEdit} onClick={() => install(t)} title={canEdit ? '' : 'You need editor access in this workspace'}>Use template</button>
              </div>
            </div>
          </article>
        ))}</div>
      )}

      {preview && (
        <Modal
          title={preview.name}
          onClose={() => setPreview(null)}
          footer={<><button className="btn" onClick={() => setPreview(null)}>Close</button><button className="btn primary" disabled={!canEdit} onClick={() => { const t = preview; setPreview(null); install(t); }}>Use template <ArrowRight size={14} /></button></>}
        >
          <div className="row wrap" style={{ marginBottom: 12 }}>
            <span className="badge plain">{preview.category}</span>
            <span className="badge plain">{preview.difficulty}</span>
          </div>
          <p style={{ marginBottom: 16, color: 'var(--ink-2)' }}>{friendlyDescription(preview.description)}</p>
          <h3 style={{ marginBottom: 8 }}>Apps used</h3>
          <div className="row wrap" style={{ marginBottom: 16 }}>
            {preview.apps.map((a) => (
              <span key={a} className="chip" style={{ cursor: 'default' }}>
                <AppIcon connector={connectorById[a]} size={20} />
                {connectorById[a]?.name || a}
              </span>
            ))}
          </div>
          <p className="hint">Clicking "Use template" creates an inactive copy in <b>{ws.name}</b> so you can connect your accounts and test safely before turning it on.</p>
        </Modal>
      )}
    </div>
  );
}
