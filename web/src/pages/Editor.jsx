import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { ReactFlow, ReactFlowProvider, Background, Controls, MiniMap, Handle, Position, useReactFlow } from '@xyflow/react';
import { ChevronLeft, Play, Save, Search, Trash2, Copy, Settings2, History, Download, MoreHorizontal, Plus, TriangleAlert, Radio, Rows3, Network, CircleHelp, Power } from 'lucide-react';
import { api, useApp, useToast, AppIcon, Toggle, Fields, Modal, Json, StatusBadge, CopyRow, dur, ago, humanizeError, sortConnectorsForUsers } from '../lib.jsx';
import { ConnectionModal } from './Connections.jsx';

const uid = () => 'n_' + Math.random().toString(36).slice(2, 9);

// ---------- catalog helpers ----------
function useCatalog() {
  const { connectors } = useApp();
  return useMemo(() => {
    const types = {};
    for (const c of connectors) {
      for (const t of c.triggers) types[t.type] = { ...t, kind: 'trigger', connector: c };
      for (const a of c.actions) types[a.type] = { ...a, kind: 'action', connector: c };
    }
    return { types, connectors };
  }, [connectors]);
}
export function outputsOf(nt, node) {
  if (!nt) return ['main'];
  let outs = nt.outputs === 'dynamic'
    ? node.type === 'core.switch' ? [...(node.params.rules || []).map((_, i) => `case_${i}`), 'fallback'] : [...(node.params.categories || []).map((_, i) => `case_${i}`), 'fallback']
    : nt.outputs || ['main'];
  if (nt.kind === 'trigger') outs = ['main'];
  if (node.settings?.onError === 'errorOutput') outs = [...outs, 'error'];
  return outs;
}
function outLabel(node, h) {
  if (h === 'main') return '';
  if (h === 'error') return 'on error';
  if (h === 'fallback') return 'otherwise';
  if (h.startsWith('case_')) { const i = Number(h.slice(5)); const r = (node.params.rules || node.params.categories || [])[i]; return r?.label || r?.right || `case ${i + 1}`; }
  return h;
}
const authApps = (nt) => (nt.connector.id === 'ai' ? ['openai', 'anthropic', 'ollama'] : [nt.connector.authConnector || nt.connector.id]);
const needsConnection = (nt, connectorById) => {
  if (!nt || nt.requiresAuth === false) return false;
  if (nt.connector.id === 'ai') return true;
  if (nt.kind === 'trigger') return nt.requiresAuth;
  const ac = connectorById[nt.connector.authConnector || nt.connector.id];
  return !!ac?.auth && !(nt.connector.id === 'http');
};

// ---------- canvas node ----------
function FFNode({ data, selected }) {
  const { node, nt, run } = data;
  const outs = outputsOf(nt, node);
  const inputs = nt?.inputs || 1;
  const isTrigger = nt?.kind === 'trigger';
  return (
    <div className={`ffn ${selected ? 'selected' : ''} ${isTrigger ? 'trigger' : ''} ${node.disabled ? 'disabled' : ''} ${data.warn ? 'warn' : ''} ${run?.status === 'error' ? 'ran-error' : ''}`} title={data.warn || ''}>
      {run && <span className={`st ${run.status === 'error-continued' ? 'error' : run.status}`}>{run.status === 'skipped' ? 'skipped' : run.status === 'error' ? 'failed' : `${Object.values(run.outputCounts || {}).reduce((a, b) => a + b, 0)} item${Object.values(run.outputCounts || {}).reduce((a, b) => a + b, 0) === 1 ? '' : 's'}`}</span>}
      <span className="rail" style={{ background: nt?.connector.color || '#94a3b8' }} />
      {!isTrigger && (inputs === 2
        ? <><Handle type="target" position={Position.Left} id="in0" style={{ top: '32%' }} /><Handle type="target" position={Position.Left} id="in1" style={{ top: '72%' }} /></>
        : <Handle type="target" position={Position.Left} id="in0" />)}
      <div className="body">
        <AppIcon connector={nt?.connector} type={node.type} size={28} />
        <div style={{ minWidth: 0 }}><div className="nm">{node.name}</div><div className="ty">{nt ? `${nt.connector.id === 'core' ? '' : nt.connector.name + ' · '}${nt.name}` : `Unknown: ${node.type}`}</div></div>
      </div>
      {outs.map((h, i) => {
        const top = `${((i + 1) / (outs.length + 1)) * 100}%`;
        return (<React.Fragment key={h}>
          <Handle type="source" position={Position.Right} id={h} className={h === 'error' ? 'err-h' : ''} style={{ top }} />
          {outs.length > 1 && <span className="port-label" style={{ top, right: -8, transform: 'translate(100%, -50%)' }}>{outLabel(node, h)}</span>}
        </React.Fragment>);
      })}
    </div>
  );
}
const nodeTypes = { ff: FFNode };

// ---------- palette ----------
function Palette({ onAdd, hasTrigger }) {
  const { types, connectors } = useCatalog();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState({ campaigns: true, social_planner: true, ai: true, core: true });
  const ql = q.toLowerCase();
  const ordered = useMemo(() => sortConnectorsForUsers(connectors), [connectors]);
  const groups = ordered.map((c) => ({ c, items: [...c.triggers, ...c.actions].filter((x) => !ql || `${c.name} ${x.name} ${x.description || ''}`.toLowerCase().includes(ql)) })).filter((g) => g.items.length && g.c.id !== 'google');
  return (
    <aside className="palette" aria-label="Add steps">
      <div className="search"><div style={{ position: 'relative' }}><Search size={14} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} /><input placeholder="Search apps and actions" value={q} onChange={(e) => setQ(e.target.value)} style={{ paddingLeft: 28 }} aria-label="Search apps and actions" /></div>
        <p className="hint" style={{ marginTop: 6 }}>{hasTrigger ? 'Drag onto the canvas, or click to add after the selected step.' : 'Start with a trigger: Manual, Webhook, Schedule or an app event.'}</p></div>
      <div className="list">{groups.map(({ c, items }) => {
        const isOpen = ql || open[c.id];
        return (<div className="pal-group" key={c.id}>
          <button className="gh" onClick={() => setOpen({ ...open, [c.id]: !open[c.id] })} aria-expanded={!!isOpen}><AppIcon connector={c} size={20} /><span className="grow" style={{ textAlign: 'left' }}>{c.name}</span><span className="small muted">{items.length}</span></button>
          {isOpen && items.map((x) => {
            const nt = types[x.type];
            return (
              <div key={x.type} className="pal-item" draggable onDragStart={(e) => { e.dataTransfer.setData('application/forxflow', x.type); e.dataTransfer.effectAllowed = 'move'; }}
                onClick={() => onAdd(x.type)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onAdd(x.type)} title={x.description || ''}>
                <AppIcon connector={c} type={x.type} size={22} />
                <div><div className="t">{x.name}</div><div className="s">{nt.kind === 'trigger' ? 'Trigger' : x.group || (c.id === 'core' ? 'Logic' : 'Action')}</div></div>
              </div>);
          })}
        </div>);
      })}</div>
    </aside>
  );
}

// ---------- main editor ----------
export default function Editor({ id }) { return <ReactFlowProvider><EditorInner id={id} /></ReactFlowProvider>; }

function EditorInner({ id }) {
  const { ws, connectorById } = useApp();
  const { types } = useCatalog();
  const nav = useNavigate(); const toast = useToast();
  const rf = useReactFlow();
  const [wf, setWf] = useState(null);
  const [def, setDef] = useState({ nodes: [], edges: [] });
  const [name, setName] = useState('');
  const [settings, setSettings] = useState({});
  const [dirty, setDirty] = useState(false);
  const [selected, setSelected] = useState(null);
  const [view, setView] = useState(() => localStorage.getItem('ff_view') || 'canvas');
  const [run, setRun] = useState(null); // execution detail
  const [running, setRunning] = useState(false);
  const [webhooks, setWebhooks] = useState([]);
  const [validation, setValidation] = useState({ errors: [], warnings: [] });
  const [connections, setConnections] = useState([]);
  const [workflows, setWorkflows] = useState([]);
  const [modal, setModal] = useState(null);
  const [menu, setMenu] = useState(false);
  const [role, setRole] = useState('viewer');
  const [sizes, setSizes] = useState({}); // measured node dimensions (required by React Flow in controlled mode)
  const canEdit = ['owner', 'admin', 'editor'].includes(role);
  const wrap = useRef();

  const loadConnections = useCallback(() => api.get(`/connections?workspaceId=${ws.id}`).then((d) => setConnections(d.connections)), [ws.id]);
  useEffect(() => {
    (async () => {
      try {
        const r = await api.get(`/workflows/${id}`);
        setWf(r.workflow); setDef(r.workflow.definition); setName(r.workflow.name); setSettings(r.workflow.settings || {}); setWebhooks(r.webhooks); setValidation(r.validation); setRole(r.role);
        api.get(`/connections?workspaceId=${r.workflow.workspaceId}`).then((d) => setConnections(d.connections));
        api.get(`/workflows?workspaceId=${r.workflow.workspaceId}`).then((d) => setWorkflows(d.workflows.filter((w) => w.id !== id)));
        const last = await api.get(`/executions?workspaceId=${r.workflow.workspaceId}&workflowId=${id}&limit=1`);
        if (last.executions[0]) setRun((await api.get(`/executions/${last.executions[0].id}`)).execution);
      } catch (e) { toast(e.message, 'error'); nav('/app/workflows'); }
    })();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { try { localStorage.setItem('ff_view', view); } catch { /* ignore */ } }, [view]);
  useEffect(() => { const h = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } }; window.addEventListener('beforeunload', h); return () => window.removeEventListener('beforeunload', h); }, [dirty]);

  const change = (fn) => { setDef((d) => { const n = fn(structuredClone(d)); return n; }); setDirty(true); };
  const updateNode = (nid, patch) => change((d) => { d.nodes = d.nodes.map((n) => (n.id === nid ? { ...n, ...patch } : n)); return d; });
  const hasTrigger = def.nodes.some((n) => types[n.type]?.kind === 'trigger');

  const addNode = useCallback((type, position, connectFrom) => {
    const nt = types[type]; if (!nt) return;
    const base = nt.name.replace(/\s*\(.*\)$/, '');
    let nm = base; let i = 2; while (def.nodes.some((n) => n.name === nm)) nm = `${base} ${i++}`;
    const params = Object.fromEntries(nt.fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default]));
    const sel = connectFrom !== undefined ? connectFrom : def.nodes.find((n) => n.id === selected);
    const pos = position || (sel ? { x: sel.position.x + 290, y: sel.position.y } : (() => { const b = wrap.current?.getBoundingClientRect(); return b ? rf.screenToFlowPosition({ x: b.left + b.width / 2 - 100, y: b.top + b.height / 2 - 30 }) : { x: 100, y: 100 }; })());
    const nid = uid();
    // Auto-pick the only matching connection.
    const matches = needsConnection(nt, connectorById) ? connections.filter((c) => authApps(nt).includes(c.connector)) : [];
    const node = { id: nid, type, name: nm, position: pos, params, settings: {}, ...(matches.length === 1 ? { credentialId: matches[0].id } : {}) };
    change((d) => {
      d.nodes.push(node);
      if (sel && nt.kind !== 'trigger' && !position) { const st = types[sel.type]; const h = outputsOf(st, sel)[0]; d.edges.push({ id: `e_${sel.id}_${nid}`, source: sel.id, sourceHandle: h, target: nid, targetHandle: 'in0' }); }
      return d;
    });
    setSelected(nid);
    // Keep the new step in view.
    setTimeout(() => {
      const b = wrap.current?.getBoundingClientRect(); if (!b) return;
      const p = rf.flowToScreenPosition(pos);
      if (p.x < b.left || p.x + 240 > b.right || p.y < b.top || p.y + 70 > b.bottom) rf.setCenter(pos.x + 120, pos.y + 30, { zoom: rf.getZoom(), duration: 300 });
    }, 30);
  }, [def.nodes, selected, types, rf, connections, connectorById]); // eslint-disable-line react-hooks/exhaustive-deps

  const runStates = run?.state?.nodes || {};
  const warnBy = useMemo(() => Object.fromEntries([...validation.errors, ...validation.warnings].filter((w) => w.nodeId).map((w) => [w.nodeId, w.message])), [validation]);
  const rfNodes = useMemo(() => def.nodes.map((n) => {
    const rs = runStates[n.id];
    const counts = rs?.outputCounts || (rs?.outputs ? Object.fromEntries(Object.entries(rs.outputs).map(([h, it]) => [h, it.length])) : null);
    return { id: n.id, type: 'ff', position: n.position, selected: n.id === selected, ...(sizes[n.id] ? { measured: sizes[n.id] } : {}), data: { node: n, nt: types[n.type], run: rs && run?.workflowVersion !== undefined ? { ...rs, outputCounts: counts } : null, warn: dirty ? null : warnBy[n.id] } };
  }), [def.nodes, selected, types, runStates, warnBy, dirty, run, sizes]);
  const rfEdges = useMemo(() => def.edges.map((e) => {
    const src = def.nodes.find((n) => n.id === e.source);
    const ran = runStates[e.source]?.status?.startsWith('success') && ['success', 'error', 'error-continued'].includes(runStates[e.target]?.status);
    const label = src ? outLabel(src, e.sourceHandle) : '';
    return { id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle, targetHandle: e.targetHandle, className: ran ? 'traced' : '', ariaLabel: label ? `${label} branch` : undefined, style: e.sourceHandle === 'error' ? { stroke: '#e0715e', strokeDasharray: '5 4' } : undefined };
  }), [def.edges, def.nodes, runStates]);

  const onNodesChange = (changes) => {
    const dims = changes.filter((c) => c.type === 'dimensions' && c.dimensions);
    if (dims.length) setSizes((m) => { const n = { ...m }; for (const c of dims) n[c.id] = c.dimensions; return n; });
    for (const c of changes) {
      if (c.type === 'position' && c.position && c.dragging !== undefined) change((d) => { const n = d.nodes.find((x) => x.id === c.id); if (n) n.position = c.position; return d; });
      if (c.type === 'select' && c.selected) setSelected(c.id);
      if (c.type === 'remove' && canEdit) { change((d) => { d.nodes = d.nodes.filter((n) => n.id !== c.id); d.edges = d.edges.filter((e) => e.source !== c.id && e.target !== c.id); return d; }); if (selected === c.id) setSelected(null); }
    }
  };
  const onEdgesChange = (changes) => { for (const c of changes) if (c.type === 'remove' && canEdit) change((d) => { d.edges = d.edges.filter((e) => e.id !== c.id); return d; }); };
  const onConnect = (p) => {
    const tgt = def.nodes.find((n) => n.id === p.target);
    if (types[tgt?.type]?.kind === 'trigger') return toast('Triggers start a workflow — they can\'t receive connections', 'error');
    if (p.source === p.target) return;
    change((d) => { const eid = `e_${p.source}_${p.sourceHandle || 'main'}_${p.target}_${p.targetHandle || 'in0'}`; if (!d.edges.some((e) => e.id === eid)) d.edges.push({ id: eid, source: p.source, sourceHandle: p.sourceHandle || 'main', target: p.target, targetHandle: p.targetHandle || 'in0' }); return d; });
  };
  const onDrop = (e) => { e.preventDefault(); const t = e.dataTransfer.getData('application/forxflow'); if (t) addNode(t, rf.screenToFlowPosition({ x: e.clientX - 100, y: e.clientY - 25 }), null); };

  const save = useCallback(async (quiet) => {
    try {
      const r = await api.put(`/workflows/${id}`, { name, definition: def, settings, expectedVersion: wf.version });
      setWf(r.workflow); setDef(r.workflow.definition); setWebhooks(r.webhooks); setValidation(r.validation); setDirty(false);
      if (!quiet) toast(`Saved — version ${r.workflow.version}`);
      return r.workflow;
    } catch (e) { toast(`${e.message}${e.details ? ': ' + e.details.map((d) => d.message).join('; ') : ''}`, 'error'); throw e; }
  }, [id, name, def, settings, wf]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const k = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); if (canEdit) save().catch(() => {}); } }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [save, canEdit]);

  const doRun = async (input) => {
    setRunning(true); setModal(null);
    try {
      if (dirty && canEdit) await save(true);
      const trig = def.nodes.find((n) => n.type === 'core.manual') || def.nodes.find((n) => n.type === 'core.subworkflow');
      const r = await api.post(`/workflows/${id}/run`, { input, nodeId: trig?.id, timeoutMs: 120000 });
      const ex = (await api.get(`/executions/${r.executionId}`)).execution;
      setRun(ex);
      if (r.status === 'success') toast(`Run succeeded in ${dur(ex.durationMs)} — ${r.result.length} item${r.result.length === 1 ? '' : 's'} out`);
      else if (r.status === 'waiting') toast('Run is paused at a Wait step and will resume automatically');
      else { toast(`Run failed at "${r.error?.nodeName || 'a step'}": ${r.error?.message}`, 'error'); if (r.error?.nodeId) setSelected(r.error.nodeId); }
    } catch (e) { if (!e.details) toast(e.message, 'error'); else toast(`Fix before running: ${e.details.map((d) => d.message).join('; ')}`, 'error'); }
    setRunning(false);
  };
  const startRun = () => {
    const trig = def.nodes.find((n) => n.type === 'core.manual' || n.type === 'core.subworkflow');
    if (!trig) { const t = def.nodes.find((n) => types[n.type]?.kind === 'trigger'); if (t) { setSelected(t.id); return toast('This workflow starts from an app event. Use "Listen for test event" on the trigger, or add a Manual trigger to run it by hand.', 'error'); } return toast('Add a trigger first', 'error'); }
    setModal({ kind: 'run', input: JSON.stringify(trig.params.sampleInput ?? {}, null, 2) });
  };
  const setActive = async (on) => {
    try { if (dirty) await save(true); const r = await api.post(`/workflows/${id}/activate`, { active: on }); setWf((w) => ({ ...w, active: r.workflow.active })); toast(on ? 'Workflow is active — its triggers are listening' : 'Workflow turned off'); }
    catch (e) { toast(`${e.message}${e.details ? ': ' + e.details.map((d) => d.message).join('; ') : ''}`, 'error'); }
  };

  if (!wf) return <div className="empty">Loading workflow…</div>;
  const selNode = def.nodes.find((n) => n.id === selected);
  const problems = [...validation.errors, ...validation.warnings];

  return (
    <div className="editor">
      <div className="ed-top">
        <Link to="/app/workflows" className="btn ghost icon" aria-label="Back to workflows"><ChevronLeft size={18} /></Link>
        <input className="name" value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} aria-label="Workflow name" readOnly={!canEdit} />
        <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{dirty ? 'Unsaved changes' : `v${wf.version} · saved`}</span>
        <div className="grow" />
        <div className="row" role="group" aria-label="View" style={{ gap: 0, border: '1px solid var(--line)', borderRadius: 7, padding: 2 }}>
          <button className={`btn sm ${view === 'canvas' ? '' : 'ghost'}`} style={{ border: 0 }} onClick={() => setView('canvas')} aria-pressed={view === 'canvas'}><Network size={14} /> Canvas</button>
          <button className={`btn sm ${view === 'steps' ? '' : 'ghost'}`} style={{ border: 0 }} onClick={() => setView('steps')} aria-pressed={view === 'steps'}><Rows3 size={14} /> Steps</button>
        </div>
        {problems.length > 0 && !dirty && <button className="btn sm" onClick={() => setModal({ kind: 'problems' })} title="Problems"><TriangleAlert size={14} color="var(--live)" /> {problems.length}</button>}
        <div className="row" style={{ gap: 6 }} title={wf.active ? 'Active: triggers are listening' : 'Off: only manual runs'}><Power size={15} color={wf.active ? 'var(--ok)' : 'var(--muted)'} /><Toggle on={wf.active} onChange={setActive} label="Active" disabled={!canEdit} /></div>
        <div style={{ position: 'relative' }}>
          <button className="btn icon" onClick={() => setMenu(!menu)} aria-label="More actions" aria-expanded={menu}><MoreHorizontal size={16} /></button>
          {menu && <div className="ws-menu" style={{ left: 'auto', right: 0, width: 220 }} onMouseLeave={() => setMenu(false)} role="menu">
            <button role="menuitem" onClick={() => { setModal({ kind: 'settings' }); setMenu(false); }}><Settings2 size={15} /> Workflow settings</button>
            <button role="menuitem" onClick={() => { setModal({ kind: 'versions' }); setMenu(false); }}><History size={15} /> Version history</button>
            <button role="menuitem" onClick={() => { window.location.href = `/api/v1/workflows/${id}/export`; setMenu(false); }}><Download size={15} /> Export JSON</button>
            <button role="menuitem" onClick={() => { setModal({ kind: 'duplicate' }); setMenu(false); }}><Copy size={15} /> Duplicate / copy to workspace</button>
            <button role="menuitem" onClick={() => { nav(`/app/executions?workflowId=${id}`); }}><History size={15} /> Executions</button>
            {canEdit && <button role="menuitem" style={{ color: 'var(--bad-strong)' }} onClick={async () => { if (window.confirm(`Delete "${name}"? This cannot be undone.`)) { await api.del(`/workflows/${id}`); toast('Workflow deleted'); nav('/app/workflows'); } }}><Trash2 size={15} /> Delete workflow</button>}
          </div>}
        </div>
        {canEdit && <button className="btn" onClick={() => save().catch(() => {})} disabled={!dirty} title="Save (Ctrl/⌘ + S)"><Save size={15} /> Save</button>}
        <button className="btn primary" onClick={startRun} disabled={running || !['owner', 'admin', 'editor', 'operator'].includes(role)}><Play size={15} /> {running ? 'Running…' : 'Run'}</button>
      </div>

      <div className={`ed-body ${selNode ? '' : 'no-inspector'}`} style={view === 'steps' ? { gridTemplateColumns: selNode ? '1fr 400px' : '1fr' } : undefined}>
        {view === 'canvas' && canEdit && <Palette onAdd={(t) => addNode(t)} hasTrigger={hasTrigger} />}
        {view === 'canvas' && !canEdit && <aside className="palette"><div className="search small muted">You have view-only access to this workspace.</div></aside>}
        {view === 'canvas' ? (
          <div className="canvas-wrap" ref={wrap} onDrop={onDrop} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}>
            <ReactFlow nodes={rfNodes} edges={rfEdges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect}
              onPaneClick={() => setSelected(null)} fitView fitViewOptions={{ maxZoom: 1, padding: 0.3 }} minZoom={0.2} deleteKeyCode={canEdit ? ['Delete', 'Backspace'] : null}
              nodesDraggable={canEdit} nodesConnectable={canEdit} proOptions={{ hideAttribution: true }} defaultEdgeOptions={{ type: 'smoothstep' }}>
              <Background gap={20} size={1.3} color="#c9d2dc" />
              <Controls showInteractive={false} />
              <MiniMap pannable zoomable nodeColor={(n) => n.data?.nt?.connector.color || '#94a3b8'} style={{ width: 160, height: 100 }} />
            </ReactFlow>
            {!def.nodes.length && <div className="canvas-hint"><h3 style={{ color: 'var(--ink)' }}>Start with a trigger</h3><p>Pick "Manual / API trigger", "Webhook" or "Schedule" from the left,<br />or an app event like a new Google Sheets row.</p></div>}
          </div>
        ) : <StepsView def={def} types={types} selected={selected} setSelected={setSelected} canEdit={canEdit} onAdd={(type, afterId) => {
          if (afterId === undefined) return addNode(type);
          const after = def.nodes.find((n) => n.id === afterId);
          const nextEdge = def.edges.find((e) => e.source === afterId);
          const nt = types[type]; const nid = uid();
          const params = Object.fromEntries(nt.fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default]));
          let nm = nt.name; let i = 2; while (def.nodes.some((n) => n.name === nm)) nm = `${nt.name} ${i++}`;
          change((d) => {
            d.nodes.push({ id: nid, type, name: nm, position: { x: after.position.x + 290, y: after.position.y + 40 }, params, settings: {} });
            if (nextEdge) { d.edges = d.edges.filter((e) => e.id !== nextEdge.id); d.edges.push({ id: `e_${nid}_${nextEdge.target}`, source: nid, sourceHandle: 'main', target: nextEdge.target, targetHandle: nextEdge.targetHandle }); }
            d.edges.push({ id: `e_${afterId}_${nid}`, source: afterId, sourceHandle: outputsOf(types[after.type], after)[0], target: nid, targetHandle: 'in0' });
            return d;
          });
          setSelected(nid);
        }} />}
        {selNode && <Inspector key={selNode.id} wsId={ws.id} node={selNode} nt={types[selNode.type]} canEdit={canEdit} run={runStates[selNode.id]} runMeta={run}
          webhook={webhooks.find((w) => w.nodeId === selNode.id)} wfId={id} connections={connections} workflows={workflows} dirty={dirty}
          onChange={(patch) => updateNode(selNode.id, patch)} onClose={() => setSelected(null)}
          onDelete={() => { change((d) => { d.nodes = d.nodes.filter((n) => n.id !== selNode.id); d.edges = d.edges.filter((e) => e.source !== selNode.id && e.target !== selNode.id); return d; }); setSelected(null); }}
          onDuplicate={() => { const copy = { ...structuredClone(selNode), id: uid(), name: `${selNode.name} copy`, position: { x: selNode.position.x + 40, y: selNode.position.y + 90 } }; if (copy.params?.token) delete copy.params.token; change((d) => { d.nodes.push(copy); return d; }); setSelected(copy.id); }}
          onNewConnection={(apps) => setModal({ kind: 'conn', apps })} onSave={() => save(true)} onRunFinished={async (exId) => setRun((await api.get(`/executions/${exId}`)).execution)} />}
      </div>

      {modal?.kind === 'run' && <Modal title="Run workflow" onClose={() => setModal(null)} footer={<><button className="btn" onClick={() => setModal(null)}>Cancel</button><button className="btn primary" onClick={() => { try { doRun(JSON.parse(modal.input || '{}')); } catch { toast('Input must be valid JSON', 'error'); } }}><Play size={15} /> Run now</button></>}>
        <p className="muted" style={{ marginBottom: 10 }}>This JSON becomes <code>$json</code> for the first step. Pass an array to run with several items. External actions (posting messages, creating tickets) really happen.</p>
        <textarea className="code" rows={10} value={modal.input} onChange={(e) => setModal({ ...modal, input: e.target.value })} aria-label="Run input JSON" autoFocus />
      </Modal>}
      {modal?.kind === 'problems' && <Modal title="Things to fix" onClose={() => setModal(null)}>
        {problems.map((p, i) => <div key={i} className="row" style={{ padding: '8px 0', borderBottom: '1px solid var(--line-2)' }}><TriangleAlert size={15} color={validation.errors.includes(p) ? 'var(--bad-strong)' : 'var(--live)'} /><span className="grow">{p.message}</span>{p.nodeId && <button className="btn sm" onClick={() => { setSelected(p.nodeId); setModal(null); }}>Show</button>}</div>)}
      </Modal>}
      {modal?.kind === 'settings' && <SettingsModal settings={settings} workflows={workflows} onClose={() => setModal(null)} onSave={(s) => { setSettings(s); setDirty(true); setModal(null); }} />}
      {modal?.kind === 'versions' && <VersionsModal id={id} canEdit={canEdit} onClose={() => setModal(null)} onRestored={(w) => { setWf(w); setDef(w.definition); setName(w.name); setDirty(false); setModal(null); toast(`Restored — now version ${w.version}`); }} />}
      {modal?.kind === 'duplicate' && <DuplicateModal id={id} name={name} onClose={() => setModal(null)} onDone={(w) => { setModal(null); toast('Copy created'); nav(`/app/workflows/${w.id}`); }} />}
      {modal?.kind === 'conn' && <ConnectionModal workspaceId={wf.workspaceId} apps={modal.apps} onClose={() => setModal(null)} onSaved={async (c) => { await loadConnections(); if (selNode) updateNode(selNode.id, { credentialId: c.id }); setModal(null); }} />}
    </div>
  );
}

// ---------- steps view (Zapier-style) ----------
function StepsView({ def, types, selected, setSelected, canEdit, onAdd }) {
  const [picker, setPicker] = useState(null);
  const order = useMemo(() => {
    const indeg = Object.fromEntries(def.nodes.map((n) => [n.id, 0])); def.edges.forEach((e) => { if (indeg[e.target] !== undefined) indeg[e.target]++; });
    const q = def.nodes.filter((n) => !indeg[n.id]).map((n) => n.id); const out = [];
    while (q.length) { const x = q.shift(); out.push(x); def.edges.filter((e) => e.source === x).forEach((e) => { if (--indeg[e.target] === 0) q.push(e.target); }); }
    return out.map((i) => def.nodes.find((n) => n.id === i)).filter(Boolean);
  }, [def]);
  const linear = def.edges.length === Math.max(0, def.nodes.length - 1) && def.nodes.every((n) => def.edges.filter((e) => e.source === n.id).length <= 1 && def.edges.filter((e) => e.target === n.id).length <= 1);
  return (
    <div style={{ overflow: 'auto', background: 'var(--paper)' }}>
      <div className="steps">
        {!linear && def.nodes.length > 0 && <p className="small" style={{ background: 'var(--live-wash)', padding: '10px 12px', borderRadius: 8, marginBottom: 16 }}>This workflow has branches. Steps are listed in run order; use the Canvas view to see or change how they connect.</p>}
        {!order.length && <div className="empty"><h3>Add a trigger to begin</h3><p>Choose what starts this workflow.</p>{canEdit && <button className="btn primary" onClick={() => setPicker({ triggers: true })}><Plus size={15} /> Choose trigger</button>}</div>}
        {order.map((n, i) => {
          const nt = types[n.type];
          const outgoing = def.edges.filter((e) => e.source === n.id);
          const hasBranchLabels = outgoing.length > 1 || outgoing.some((e) => e.sourceHandle && e.sourceHandle !== 'main');
          return (<React.Fragment key={n.id}>
            <div className={`step ${selected === n.id ? 'sel' : ''}`} onClick={() => setSelected(n.id)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setSelected(n.id)}>
              <span className="num">{i + 1}</span><AppIcon connector={nt?.connector} type={n.type} size={32} />
              <div className="grow">
                <div style={{ fontWeight: 600 }}>{n.name}</div>
                <div className="small muted">{nt?.kind === 'trigger' ? 'When this happens: ' : 'Then: '}{nt?.connector.name} · {nt?.name}</div>
                {hasBranchLabels && (
                  <div className="branch-pills">
                    {outgoing.map((e) => {
                      const targetNode = def.nodes.find((x) => x.id === e.target);
                      const lbl = outLabel(n, e.sourceHandle) || 'next';
                      return <span key={e.id} className={`branch-pill ${e.sourceHandle === 'false' || e.sourceHandle === 'fallback' ? 'alt' : ''}`}>{lbl} → {targetNode?.name || 'step'}</span>;
                    })}
                  </div>
                )}
              </div>
              {n.disabled && <span className="badge plain">Disabled</span>}
            </div>
            {canEdit && (linear || i === order.length - 1) && <div className="step-gap"><button aria-label={`Add a step after ${n.name}`} onClick={() => setPicker({ after: n.id })}><Plus size={15} /></button></div>}
          </React.Fragment>);
        })}
      </div>
      {picker && <StepPicker triggers={picker.triggers} onClose={() => setPicker(null)} onPick={(t) => { onAdd(t, picker.after); setPicker(null); }} />}
    </div>
  );
}

function StepPicker({ triggers, onPick, onClose }) {
  const { connectors } = useApp();
  const [app, setApp] = useState(null); const [q, setQ] = useState('');
  const apps = sortConnectorsForUsers(connectors.filter((c) => c.id !== 'google' && (triggers ? c.triggers.length : c.actions.length) && (!q || c.name.toLowerCase().includes(q.toLowerCase()))));
  return (
    <Modal title={app ? `${app.name}: choose ${triggers ? 'an event' : 'an action'}` : triggers ? 'What starts this workflow?' : 'Choose an app'} onClose={onClose} wide>
      {!app ? (<>
        <input placeholder="Search apps" value={q} onChange={(e) => setQ(e.target.value)} autoFocus style={{ marginBottom: 14 }} aria-label="Search apps" />
        <div className="app-grid">{apps.map((c) => <button key={c.id} onClick={() => setApp(c)}><AppIcon connector={c} size={28} /><span><b>{c.name}</b><div className="small muted">{(triggers ? c.triggers : c.actions).length} {triggers ? 'events' : 'actions'}</div></span></button>)}</div>
      </>) : (<>
        <button className="btn sm" onClick={() => setApp(null)} style={{ marginBottom: 12 }}><ChevronLeft size={14} /> All apps</button>
        {(triggers ? app.triggers : app.actions).map((a) => (
          <button key={a.type} className="tl-btn" onClick={() => onPick(a.type)} style={{ display: 'flex', gap: 12, alignItems: 'center' }}><AppIcon connector={app} type={a.type} size={26} /><span><b>{a.name}</b><div className="small muted">{a.description}</div></span></button>))}
      </>)}
    </Modal>
  );
}

// ---------- inspector ----------
function Inspector({ wsId, node, nt, canEdit, run, runMeta, webhook, wfId, connections, workflows, dirty, onChange, onClose, onDelete, onDuplicate, onNewConnection, onSave, onRunFinished }) {
  const { connectorById } = useApp();
  const toast = useToast();
  const [tab, setTab] = useState(run?.status === 'error' ? 'data' : 'params');
  const [listening, setListening] = useState(false);
  useEffect(() => { if (run?.status === 'error') setTab('data'); }, [run?.status, runMeta?.id]);
  if (!nt) return <aside className="inspector"><div className="ib">Unknown node type <code>{node.type}</code>. Delete it or install the connector.</div></aside>;
  const needConn = needsConnection(nt, connectorById);
  const apps = authApps(nt);
  const options = connections.filter((c) => apps.includes(c.connector));
  const s = node.settings || {};
  const isWebhook = nt.triggerKind === 'webhook';
  const listen = async () => {
    try { if (dirty) await onSave(); } catch { return; }
    setListening(true);
    try {
      const r = await api.post(`/workflows/${wfId}/test-trigger`, { nodeId: node.id, timeoutMs: 120000 });
      if (r.ok) { toast('Test event received — workflow ran with it'); setTimeout(() => onRunFinished(r.executionId), 800); setTab('data'); } else toast(r.message, 'error');
    } catch (e) { toast(e.message, 'error'); }
    setListening(false);
  };
  const testPoll = async () => { try { if (dirty) await onSave(); const r = await api.post(`/workflows/${wfId}/test-trigger`, { nodeId: node.id }); toast(r.message); } catch (e) { toast(e.message, 'error'); } };
  const availableFields = useMemo(() => {
    const out = [];
    const seen = new Set();
    const walk = (o, p) => {
      if (out.length >= 28 || !o || typeof o !== 'object') return;
      for (const [k, v] of Object.entries(o)) {
        const path = p ? `${p}.${k}` : k;
        if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, path);
        else if (!seen.has(path)) {
          seen.add(path);
          out.push({ label: path, expr: `{{ $json.${path} }}`, sample: Array.isArray(v) ? `[${v.length} items]` : v });
        }
      }
    };
    const first = runMeta?.state?.nodes && Object.values(runMeta.state.nodes).find((n) => n.outputs?.main?.[0]);
    if (first?.outputs?.main?.[0]?.json) walk(first.outputs.main[0].json, '');
    out.push({ label: 'Today (date)', expr: '{{ $today }}', sample: new Date().toISOString().slice(0, 10) });
    return out;
  }, [runMeta]);
  return (
    <aside className="inspector" aria-label="Step settings">
      <div className="ih">
        <AppIcon connector={nt.connector} type={node.type} size={30} />
        <input value={node.name} onChange={(e) => onChange({ name: e.target.value })} readOnly={!canEdit} aria-label="Step name" style={{ fontWeight: 600 }} />
        {canEdit && <button className="btn ghost sm icon" onClick={onDuplicate} title="Duplicate step" aria-label="Duplicate step"><Copy size={15} /></button>}
        {canEdit && <button className="btn ghost sm icon danger" onClick={onDelete} title="Delete step" aria-label="Delete step"><Trash2 size={15} /></button>}
        <button className="btn ghost sm icon" onClick={onClose} aria-label="Close panel">×</button>
      </div>
      <div className="tabs" role="tablist">
        {[['params', 'Setup'], ['settings', 'Reliability'], ['data', `Data${run ? '' : ''}`]].map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}{k === 'data' && run && <span className={`badge plain ${run.status === 'error-continued' ? 'error' : run.status}`} style={{ marginLeft: 6, padding: '0 6px' }}>{run.status === 'success' ? '✓' : run.status === 'error' ? '!' : '–'}</span>}</button>)}
      </div>
      <div className="ib">
        {tab === 'params' && (<fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
          <p className="small muted" style={{ marginBottom: 14 }}>{nt.description || `${nt.connector.name}: ${nt.name}`}</p>
          {needConn && (
            <label className="field"><span className="lbl">Connection<span className="err-text"> *</span></span>
              <div className="row"><select value={node.credentialId || ''} onChange={(e) => onChange({ credentialId: e.target.value || null })}><option value="">{options.length ? 'Choose a connection…' : 'No connections yet'}</option>{options.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.connectorName}){c.status === 'error' ? ' — failing' : ''}</option>)}</select>
                <button type="button" className="btn sm" onClick={() => onNewConnection(apps)}><Plus size={14} /> New</button></div>
              <span className="hint">Connections are shared by everyone in this workspace. Secrets stay encrypted.</span></label>)}
          {isWebhook && (webhook ? (
            <div className="list-item" style={{ marginBottom: 16 }}>
              <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>Production URL {node.params.method && node.params.method !== 'ANY' ? `(${node.params.method})` : ''}</div>
              <CopyRow value={webhook.production} label="production webhook URL" />
              <p className="hint" style={{ margin: '6px 0 10px' }}>Works only while the workflow is active.</p>
              <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>Test URL</div>
              <CopyRow value={webhook.test} label="test webhook URL" />
              <button type="button" className="btn sm" style={{ marginTop: 10 }} onClick={listen} disabled={listening}><Radio size={14} /> {listening ? 'Listening… send a request now' : 'Listen for test event'}</button>
            </div>) : <p className="hint" style={{ marginBottom: 14 }}>Save the workflow to generate this webhook's URL.</p>)}
          {nt.triggerKind === 'poll' && <button type="button" className="btn sm" style={{ marginBottom: 14 }} onClick={testPoll}>Test connection to this source</button>}
          {nt.triggerKind === 'schedule' && <p className="hint" style={{ marginBottom: 12 }}>Runs only while the workflow is active.</p>}
          <Fields fields={nt.fields.filter((f) => f.key !== 'token')} values={node.params} onChange={(params) => onChange({ params })} ctx={{ workflows, connections, workspaceId: wsId, credentialId: node.credentialId, params: node.params, availableFields }} />
          <ExpressionHelp run={runMeta} />
        </fieldset>)}
        {tab === 'settings' && (<fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
          {nt.kind === 'trigger' ? <p className="muted small">Triggers have no retry settings. Use the workflow settings to choose an error workflow.</p> : (<>
            <label className="field"><span className="lbl">If this step fails</span>
              <select value={s.onError || 'stop'} onChange={(e) => onChange({ settings: { ...s, onError: e.target.value } })}>
                <option value="stop">Stop the workflow (default)</option><option value="continue">Continue — pass items on with an "error" field</option><option value="errorOutput">Route to an "on error" branch</option></select></label>
            <label className="field"><span className="lbl">Automatic retries</span><input type="number" min="0" max="10" value={s.retries ?? 0} onChange={(e) => onChange({ settings: { ...s, retries: Number(e.target.value) } })} /><span className="hint">Automatically retries temporary network glitches and rate limits.</span></label>
          </>)}
          <label className="row" style={{ marginTop: 6 }}><input type="checkbox" checked={!!node.disabled} onChange={(e) => onChange({ disabled: e.target.checked })} /> Disable this step (data passes straight through)</label>
          <label className="field" style={{ marginTop: 14 }}><span className="lbl">Notes</span><textarea rows={3} value={node.notes || ''} onChange={(e) => onChange({ notes: e.target.value })} placeholder="Why this step exists — helps teammates" /></label>
          <details className="adv-box">
            <summary>Advanced timing &amp; technical ID</summary>
            {nt.kind !== 'trigger' && (
              <>
                <label className="field"><span className="lbl">First retry delay (ms)</span><input type="number" min="0" value={s.retryDelayMs ?? 2000} onChange={(e) => onChange({ settings: { ...s, retryDelayMs: Number(e.target.value) } })} /></label>
                <label className="field"><span className="lbl">Timeout (ms)</span><input type="number" min="1000" value={s.timeoutMs ?? 300000} onChange={(e) => onChange({ settings: { ...s, timeoutMs: Number(e.target.value) } })} /></label>
              </>
            )}
            <p className="hint">Step ID: <code>{node.id}</code></p>
          </details>
        </fieldset>)}
        {tab === 'data' && <NodeData run={run} runMeta={runMeta} />}
      </div>
    </aside>
  );
}

function flattenEntries(obj, prefix = '', out = []) {
  if (!obj || typeof obj !== 'object' || out.length >= 24) return out;
  for (const [k, v] of Object.entries(obj)) {
    if (out.length >= 24) break;
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flattenEntries(v, key, out);
    else out.push([key, Array.isArray(v) ? JSON.stringify(v) : String(v ?? '')]);
  }
  return out;
}

function NodeData({ run, runMeta }) {
  const [fmt, setFmt] = useState('both');
  if (!run) return <div className="empty" style={{ padding: 20 }}><h3>No data yet</h3><p>Run the workflow to see what this step received and produced.</p></div>;
  const outs = Object.entries(run.outputs || {});
  const err = run.error ? humanizeError(run.error.message) : null;
  return (
    <div className="stack">
      <div className="row wrap"><StatusBadge s={run.status} /><span className="small muted">{dur(run.durationMs)} · {run.inputCount ?? 0} in · attempt {run.attempts || 1}</span>{runMeta && <Link className="small" to={`/app/executions/${runMeta.id}`}>Open run ({ago(runMeta.createdAt)})</Link>}</div>
      {err && (
        <div style={{ background: 'var(--bad-wash)', padding: 12, borderRadius: 8 }}>
          <b className="err-text">Error</b>
          <p className="small" style={{ marginTop: 4, wordBreak: 'break-word' }}>{err.summary}</p>
          {err.raw !== err.summary && <details className="small muted" style={{ marginTop: 6 }}><summary style={{ cursor: 'pointer' }}>Technical details</summary><code style={{ display: 'block', marginTop: 4 }}>{err.raw}</code></details>}
        </div>
      )}
      {outs.some(([, items]) => items.length > 0) && (
        <div className="seg" role="tablist" aria-label="Data view format" style={{ marginBottom: 0 }}>
          {[['both', 'Summary + JSON'], ['table', 'Table'], ['json', 'Raw JSON']].map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={fmt === k} className={fmt === k ? 'on' : ''} onClick={() => setFmt(k)}>{l}</button>
          ))}
        </div>
      )}
      {run.truncated && <p className="hint">Output was large; showing the first 20 items of each branch.</p>}
      {outs.map(([h, items]) => {
        const rows = items[0]?.json && typeof items[0].json === 'object' ? flattenEntries(items[0].json) : [];
        return (
          <div key={h} className="stack">
            <div className="small" style={{ fontWeight: 600 }}>{h === 'main' ? 'Output' : `Output: ${h}`} — {run.outputCounts?.[h] ?? items.length} item(s)</div>
            {items.length ? (
              <>
                {fmt !== 'json' && rows.length > 0 && (
                  <div className="kv-summary">
                    <table>
                      <tbody>
                        {rows.map(([k, val]) => <tr key={k}><td>{k}</td><td>{val}</td></tr>)}
                      </tbody>
                    </table>
                  </div>
                )}
                {fmt !== 'table' && <Json value={items.slice(0, 20).map((i) => i.json)} />}
              </>
            ) : <p className="hint">No items on this branch.</p>}
          </div>
        );
      })}
    </div>
  );
}

function ExpressionHelp({ run }) {
  const [open, setOpen] = useState(false);
  const fields = useMemo(() => {
    const first = run?.state?.nodes && Object.values(run.state.nodes).find((n) => n.outputs?.main?.[0]);
    const out = []; const walk = (o, p) => { if (out.length > 40 || !o || typeof o !== 'object') return; for (const [k, v] of Object.entries(o)) { const path = p ? `${p}.${k}` : k; if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, path); else out.push(path); } };
    walk(first?.outputs?.main?.[0]?.json, ''); return out;
  }, [run]);
  return (
    <div style={{ marginTop: 6, borderTop: '1px solid var(--line-2)', paddingTop: 12 }}>
      <button type="button" className="btn ghost sm" onClick={() => setOpen(!open)} aria-expanded={open}><CircleHelp size={14} /> Using data from earlier steps</button>
      {open && <div className="small" style={{ marginTop: 8, color: 'var(--ink-2)' }}>
        <p>Wrap expressions in double braces. Examples:</p>
        <ul style={{ paddingLeft: 18, margin: '6px 0' }}>
          <li><code>{'{{ $json.email }}'}</code> — a field of the incoming item</li>
          <li><code>{'{{ $node["Webhook"].json.body.name }}'}</code> — output of a named step</li>
          <li><code>{'{{ $trigger.id }}'}</code> — the data that started the run</li>
          <li><code>{'{{ $vars.FORGEJO_TOKEN }}'}</code> — a workspace variable</li>
          <li><code>{'{{ $fn.formatDate($now, "DD/MM/YYYY") }}'}</code>, <code>{'{{ $today }}'}</code></li>
        </ul>
        {fields.length > 0 && <><p>Fields seen in the last run's trigger (click to copy):</p><div className="row wrap" style={{ gap: 4, marginTop: 4 }}>{fields.map((f) => <button key={f} type="button" className="badge plain" style={{ border: 0, cursor: 'pointer', fontFamily: 'var(--mono)' }} onClick={() => navigator.clipboard?.writeText(`{{ $json.${f} }}`)}>{f}</button>)}</div></>}
      </div>}
    </div>
  );
}

function SettingsModal({ settings, workflows, onClose, onSave }) {
  const [s, setS] = useState({ saveData: 'all', mcpEnabled: true, ...settings });
  return (
    <Modal title="Workflow settings" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => onSave(s)}>Apply</button></>}>
      <label className="field"><span className="lbl">Error workflow</span><select value={s.errorWorkflowId || ''} onChange={(e) => setS({ ...s, errorWorkflowId: e.target.value || undefined })}><option value="">None</option>{workflows.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select><span className="hint">Runs when this workflow fails. It needs an "Error trigger". The "Workflow failure alerts" template is a ready-made one.</span></label>
      <label className="field"><span className="lbl">Time limit per run (seconds)</span><input type="number" value={s.timeoutSec || ''} placeholder="900" onChange={(e) => setS({ ...s, timeoutSec: e.target.value ? Number(e.target.value) : undefined })} /></label>
      <label className="field"><span className="lbl">Save run data</span><select value={s.saveData} onChange={(e) => setS({ ...s, saveData: e.target.value })}><option value="all">For every run</option><option value="errors">Only for failed runs (privacy / volume)</option></select></label>
      <label className="row" style={{ marginBottom: 10 }}><input type="checkbox" checked={s.mcpEnabled !== false} onChange={(e) => setS({ ...s, mcpEnabled: e.target.checked })} /> Expose as a tool to AI agents (MCP) when active</label>
      <label className="field"><span className="lbl">Description for agents</span><textarea rows={3} value={s.mcpDescription || ''} onChange={(e) => setS({ ...s, mcpDescription: e.target.value })} placeholder="When should an agent use this workflow, and what input does it expect?" /></label>
    </Modal>
  );
}

function VersionsModal({ id, canEdit, onClose, onRestored }) {
  const [data, setData] = useState(null); const toast = useToast();
  useEffect(() => { api.get(`/workflows/${id}/versions`).then(setData); }, [id]);
  return (
    <Modal title="Version history" onClose={onClose}>
      {!data ? 'Loading…' : <table className="t"><tbody>{data.versions.map((v) => (
        <tr key={v.version}><td><b>v{v.version}</b>{v.version === data.current && <span className="badge ok" style={{ marginLeft: 8 }}>Current</span>}</td><td className="small">{v.note || v.name}<div className="muted">{v.author || '—'} · {new Date(v.createdAt).toLocaleString()}</div></td>
          <td>{canEdit && v.version !== data.current && <button className="btn sm" onClick={async () => { try { const r = await api.post(`/workflows/${id}/versions/${v.version}/restore`); onRestored(r.workflow); } catch (e) { toast(e.message, 'error'); } }}>Restore</button>}</td></tr>))}</tbody></table>}
    </Modal>
  );
}

function DuplicateModal({ id, name, onClose, onDone }) {
  const { workspaces } = useApp(); const toast = useToast();
  const editable = workspaces.filter((w) => ['owner', 'admin', 'editor'].includes(w.role));
  const [target, setTarget] = useState(editable[0]?.id); const [nm, setNm] = useState(`${name} (copy)`);
  return (
    <Modal title="Duplicate workflow" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={async () => { try { onDone((await api.post(`/workflows/${id}/duplicate`, { workspaceId: target, name: nm })).workflow); } catch (e) { toast(e.message, 'error'); } }}>Duplicate</button></>}>
      <label className="field"><span className="lbl">Name</span><input value={nm} onChange={(e) => setNm(e.target.value)} /></label>
      <label className="field"><span className="lbl">Into workspace</span><select value={target} onChange={(e) => setTarget(e.target.value)}>{editable.map((w) => <option key={w.id} value={w.id}>{w.name}{w.kind === 'personal' ? ' (personal)' : ''}</option>)}</select>
        <span className="hint">Copying to another workspace removes connections — pick that workspace's connections after copying.</span></label>
    </Modal>
  );
}
