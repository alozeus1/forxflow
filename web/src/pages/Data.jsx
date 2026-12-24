import React, { useState } from 'react';
import { Trash2, Lock } from 'lucide-react';
import { api, useApp, useLoad, useToast, Json, ago } from '../lib.jsx';

export default function DataPage() {
  const { ws } = useApp();
  const [tab, setTab] = useState('vars');
  return (
    <div className="page">
      <div className="page-head"><div><h1>Variables & data</h1><p>Variables hold settings and secrets your workflows reference as <code>{'{{ $vars.NAME }}'}</code>. The data store keeps state between runs — dedupe keys, counters, lookups.</p></div></div>
      <div className="tabs" role="tablist"><button role="tab" aria-selected={tab === 'vars'} className={tab === 'vars' ? 'on' : ''} onClick={() => setTab('vars')}>Variables</button><button role="tab" aria-selected={tab === 'store'} className={tab === 'store' ? 'on' : ''} onClick={() => setTab('store')}>Data store</button></div>
      {tab === 'vars' ? <Vars ws={ws} /> : <Store ws={ws} />}
    </div>
  );
}

function Vars({ ws }) {
  const toast = useToast();
  const { data, reload } = useLoad(() => api.get(`/variables?workspaceId=${ws.id}`), [ws.id]);
  const [f, setF] = useState({ key: '', value: '', isSecret: true });
  const canEdit = ['owner', 'admin', 'editor'].includes(ws.role);
  const save = async (e) => { e.preventDefault(); try { await api.post('/variables', { workspaceId: ws.id, ...f }); toast(`Saved ${f.key.toUpperCase()}`); setF({ key: '', value: '', isSecret: true }); reload(); } catch (x) { toast(x.message, 'error'); } };
  return (
    <div className="stack">
      {canEdit && <form className="panel" onSubmit={save}><div className="panel-b">
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <label className="field grow" style={{ marginBottom: 0 }}><span className="lbl">Name</span><input className="code" value={f.key} onChange={(e) => setF({ ...f, key: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })} placeholder="MATTERMOST_SLASH_TOKEN" required /></label>
          <label className="field grow" style={{ marginBottom: 0 }}><span className="lbl">Value</span><input type={f.isSecret ? 'password' : 'text'} value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} autoComplete="off" required /></label>
          <label className="row" style={{ marginBottom: 8 }}><input type="checkbox" checked={f.isSecret} onChange={(e) => setF({ ...f, isSecret: e.target.checked })} /> Secret</label>
          <button className="btn primary">Save variable</button>
        </div>
        <p className="hint" style={{ marginTop: 8 }}>Secret values are write-only after saving. Saving an existing name replaces its value.</p>
      </div></form>}
      <div className="panel">{data && !data.variables.length ? <div className="empty"><h3>No variables yet</h3><p>Webhook secrets, project slugs and channel names are good candidates.</p></div> : (
        <table className="t"><thead><tr><th>Name</th><th>Value</th><th>Updated</th><th /></tr></thead><tbody>{(data?.variables || []).map((v) => (
          <tr key={v.id}><td><code>{v.key}</code></td><td>{v.isSecret ? <span className="muted row" style={{ gap: 6 }}><Lock size={13} /> hidden</span> : <code>{v.value}</code>}</td><td className="small muted">{ago(v.updatedAt)}</td>
            <td>{canEdit && <button className="btn ghost sm icon danger" aria-label={`Delete ${v.key}`} onClick={async () => { if (window.confirm(`Delete ${v.key}? Workflows using it will fail.`)) { await api.del(`/variables/${v.id}`); reload(); } }}><Trash2 size={14} /></button>}</td></tr>))}</tbody></table>)}</div>
    </div>
  );
}

function Store({ ws }) {
  const { data } = useLoad(() => api.get(`/datastore/tables?workspaceId=${ws.id}`), [ws.id]);
  const [table, setTable] = useState(null);
  const rows = useLoad(() => (table ? api.get(`/datastore/${encodeURIComponent(table)}/rows?workspaceId=${ws.id}&limit=200`) : Promise.resolve(null)), [table, ws.id]);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 18 }}>
      <div className="panel" style={{ alignSelf: 'start' }}><div className="panel-h"><h3>Tables</h3></div>
        {data && !data.tables.length ? <div className="empty small">Tables are created automatically the first time a workflow writes to one.</div> : (data?.tables || []).map((t) => (
          <button key={t.id} className={`tl-btn ${table === t.name ? 'on' : ''}`} onClick={() => setTable(t.name)}><b>{t.name}</b><div className="small muted">{t.rows} rows</div></button>))}</div>
      <div className="panel">{table ? (<><div className="panel-h"><h3>{table}</h3></div><div className="panel-b">{rows.data?.rows.length ? <Json value={rows.data.rows} /> : <p className="muted">Empty table.</p>}</div></>) : <div className="empty">Select a table to browse its rows.</div>}</div>
    </div>
  );
}
