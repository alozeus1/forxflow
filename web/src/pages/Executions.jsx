import React, { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams, Link } from 'react-router-dom';
import { RotateCcw, Square, ChevronLeft, RefreshCw } from 'lucide-react';
import { api, useApp, useLoad, StatusBadge, MODE_LABEL, humanizeError, ago, dur, Json, useToast, AppIcon } from '../lib.jsx';

const STATUS_FILTER_LABEL = { '': 'All', success: 'Succeeded', error: 'Failed', running: 'Running', waiting: 'Waiting', queued: 'Queued', canceled: 'Canceled' };

export function Executions() {
  const { ws } = useApp();
  const [sp, setSp] = useSearchParams();
  const status = sp.get('status') || ''; const workflowId = sp.get('workflowId') || '';
  const [offset, setOffset] = useState(0);
  const nav = useNavigate();
  const { data, reload } = useLoad(() => api.get(`/executions?workspaceId=${ws.id}&limit=50&offset=${offset}${status ? `&status=${status}` : ''}${workflowId ? `&workflowId=${workflowId}` : ''}`), [ws.id, status, workflowId, offset]);
  useEffect(() => { const t = setInterval(reload, 5000); return () => clearInterval(t); }, [reload]);
  const setF = (k, v) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n); setOffset(0); };
  return (
    <div className="page">
      <div className="page-head"><div><h1>Executions</h1><p>Every run in {ws.name}. Open one to see each step's input and output, or retry it.</p></div><button className="btn" onClick={reload}><RefreshCw size={15} /> Refresh</button></div>
      <div className="row wrap" style={{ marginBottom: 14 }}>
        {['', 'success', 'error', 'running', 'waiting', 'queued', 'canceled'].map((s) => <button key={s} className={`chip ${status === s ? 'on' : ''}`} aria-pressed={status === s} onClick={() => setF('status', s)}>{STATUS_FILTER_LABEL[s]}</button>)}
        {workflowId && <button className="chip on" onClick={() => setF('workflowId', '')}>One workflow ×</button>}
      </div>
      <div className="panel">
        {data && !data.executions.length ? <div className="empty"><h3>No executions{status ? ` with status "${STATUS_FILTER_LABEL[status] || status}"` : ''}</h3><p>Runs appear here as soon as a workflow is triggered.</p></div> : (
          <div className="table-wrap">
            <table className="t"><thead><tr><th>Status</th><th>Workflow</th><th>Started by</th><th>Duration</th><th>When</th></tr></thead>
              <tbody>{(data?.executions || []).map((e) => {
                const err = e.error ? humanizeError(e.error.message) : null;
                return (
                  <tr key={e.id} className="click" onClick={() => nav(`/app/executions/${e.id}`)}>
                    <td><StatusBadge s={e.status} /></td>
                    <td><b>{e.workflowName || 'Deleted workflow'}</b>{err && <div className="small err-text" title={err.raw} style={{ maxWidth: 520, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.error.nodeName ? `${e.error.nodeName}: ` : ''}{err.summary}</div>}</td>
                    <td className="small">{MODE_LABEL[e.mode] || e.mode}</td>
                    <td className="small muted">{dur(e.durationMs)}</td><td className="small muted" title={new Date(e.createdAt).toLocaleString()}>{ago(e.createdAt)}</td>
                  </tr>
                );
              })}</tbody></table>
          </div>)}
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn sm" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 50))}>Newer</button>
        <button className="btn sm" disabled={!data?.hasMore} onClick={() => setOffset(offset + 50)}>Older</button>
      </div>
    </div>
  );
}

export function ExecutionDetail() {
  const { id } = useParams();
  const { connectorById, ws } = useApp();
  const nav = useNavigate(); const toast = useToast();
  const { data, reload, error } = useLoad(() => api.get(`/executions/${id}`), [id]);
  const ex = data?.execution;
  const [sel, setSel] = useState(null);
  useEffect(() => { if (ex && ['running', 'queued', 'waiting'].includes(ex.status)) { const t = setTimeout(reload, 1500); return () => clearTimeout(t); } }, [ex, reload]);
  useEffect(() => { if (ex && !sel) { const failed = Object.entries(ex.state?.nodes || {}).find(([, n]) => n.status === 'error'); setSel(failed?.[0] || Object.keys(ex.state?.nodes || {}).pop()); } }, [ex, sel]);
  if (error) return <div className="page"><div className="empty"><h3>Execution not found</h3><p>It may have been removed by the retention policy.</p></div></div>;
  if (!ex) return <div className="empty">Loading…</div>;
  const order = (ex.workflow?.definition?.nodes || []).map((n) => ({ ...n, st: ex.state?.nodes?.[n.id] })).filter((n) => n.st).sort((a, b) => (a.st.startedAt || 0) - (b.st.startedAt || 0));
  const node = order.find((n) => n.id === sel);
  const canOperate = ['owner', 'admin', 'editor', 'operator'].includes(ws.role);
  const retry = async (fromStart) => {
    try { const r = await api.post(`/executions/${id}/retry`, { fromStart, wait: true }); toast(r.status === 'success' ? 'Retry succeeded' : `Retry ${r.status}${r.error ? ': ' + r.error.message : ''}`, r.status === 'success' ? 'info' : 'error'); nav(`/app/executions/${r.executionId}`); }
    catch (e) { toast(e.message, 'error'); }
  };
  return (
    <div className="page" style={{ maxWidth: 1320 }}>
      <div className="page-head">
        <div>
          <Link to="/app/executions" className="small row" style={{ gap: 4, marginBottom: 6 }}><ChevronLeft size={14} /> Executions</Link>
          <h1 className="row" style={{ gap: 12 }}>{ex.workflowName || 'Workflow'} <StatusBadge s={ex.status} /></h1>
          <p>Started {new Date(ex.createdAt).toLocaleString()} · {dur(ex.durationMs)} · {MODE_LABEL[ex.mode] || ex.mode}{ex.workflowVersion ? ` · workflow v${ex.workflowVersion}` : ''}{ex.retryOf && <> · retry of <Link to={`/app/executions/${ex.retryOf}`}>earlier run</Link></>}</p>
        </div>
        <div className="row wrap">
          <Link className="btn" to={`/app/workflows/${ex.workflowId}`}>Open workflow</Link>
          {canOperate && ['running', 'queued', 'waiting'].includes(ex.status) && <button className="btn danger" onClick={async () => { await api.post(`/executions/${id}/cancel`); reload(); }}><Square size={14} /> Cancel</button>}
          {canOperate && ['error', 'canceled'].includes(ex.status) && <button className="btn primary" onClick={() => retry(false)} title="Re-uses the saved output of steps that already succeeded"><RotateCcw size={15} /> Retry from failed step</button>}
          {canOperate && ['error', 'canceled', 'success'].includes(ex.status) && <button className="btn" onClick={() => retry(true)}>Run again from start</button>}
        </div>
      </div>
      {ex.error && (() => {
        const he = humanizeError(ex.error.message);
        return (
          <div className="panel" style={{ borderColor: '#f3b8b0', background: 'var(--bad-wash)', marginBottom: 18 }}>
            <div className="panel-b">
              <b className="err-text">{ex.error.nodeName ? `Step "${ex.error.nodeName}" failed` : 'Run failed'}</b>
              <p style={{ marginTop: 4, wordBreak: 'break-word' }}>{he.summary}</p>
              {he.raw !== he.summary && <details className="small muted" style={{ marginTop: 6 }}><summary style={{ cursor: 'pointer' }}>Technical details</summary><code style={{ display: 'block', marginTop: 4 }}>{he.raw}</code></details>}
            </div>
          </div>
        );
      })()}
      <div style={{ display: 'grid', gridTemplateColumns: '320px 1fr', gap: 18 }}>
        <section className="panel" style={{ alignSelf: 'start' }}>
          <div className="panel-h"><h3>Steps</h3><span className="small muted">{order.length}</span></div>
          <div className="panel-b"><div className="timeline">{order.map((n) => {
            const c = connectorById[n.type.split('.')[0]];
            return (<div key={n.id} className={`tl-item ${n.st.status.startsWith('error') ? 'error' : n.st.status}`}>
              <button className={`tl-btn ${sel === n.id ? 'on' : ''}`} onClick={() => setSel(n.id)}>
                <div className="row"><AppIcon connector={c} type={n.type} size={20} /><b className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{n.name}</b></div>
                <div className="small muted" style={{ marginTop: 2 }}>{n.st.status} · {dur(n.st.durationMs)}{n.st.attempts > 1 ? ` · ${n.st.attempts} attempts` : ''}</div>
              </button></div>);
          })}</div></div>
        </section>
        <section className="panel" style={{ minWidth: 0 }}>
          {node ? (<>
            <div className="panel-h"><h3>{node.name}</h3><span className="small muted"><code>{node.type}</code></span></div>
            <div className="panel-b stack">
              <div className="row wrap"><StatusBadge s={node.st.status} /><span className="small muted">{node.st.inputCount ?? 0} item(s) in · {dur(node.st.durationMs)}</span></div>
              {node.st.error && <div style={{ background: 'var(--bad-wash)', padding: 12, borderRadius: 8, wordBreak: 'break-word' }}>{node.st.error.message}</div>}
              {Object.entries(node.st.outputs || {}).map(([h, items]) => (<div key={h}><div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>{h === 'main' ? 'Output' : `Output "${h}"`} · {node.st.outputCounts?.[h] ?? items.length} item(s)</div>{items.length ? <Json value={items.map((i) => i.json)} /> : <p className="hint">Empty</p>}</div>))}
              {node.st.status === 'skipped' && <p className="muted">Skipped — no items reached this step (a branch that wasn't taken).</p>}
            </div>
          </>) : <div className="empty">Select a step.</div>}
          {ex.state?.logs?.length > 0 && <div className="panel-b" style={{ borderTop: '1px solid var(--line-2)' }}><h3 style={{ marginBottom: 8 }}>Log</h3><pre className="json light" style={{ maxHeight: 220 }}>{ex.state.logs.map((l) => `${new Date(l.ts).toISOString().slice(11, 19)}  ${l.msg}`).join('\n')}</pre></div>}
          <div className="panel-b" style={{ borderTop: '1px solid var(--line-2)' }}><details><summary className="small" style={{ cursor: 'pointer' }}>Trigger input</summary><div style={{ marginTop: 8 }}><Json value={ex.input} /></div></details></div>
        </section>
      </div>
    </div>
  );
}
