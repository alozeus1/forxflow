import React, { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import {
  Workflow, Globe, Database, Brain, MessageSquare, SquareKanban, GitBranch, Sheet, HardDrive, Mail, Calendar, MailCheck, Grid2x2, Hash,
  MessageCircle, Send, AtSign, Sparkles, Bot, Cpu, Cloud, Rss, Webhook, Clock, Play, OctagonX, X, Copy, Check, Plus, Trash2, Braces,
  PlugZap, CalendarClock, Pencil, Split, GitFork, Filter, Merge, ListTree, Group, ArrowDownWideNarrow, CopyMinus, Hourglass, Code, Reply, Circle, Fingerprint, TriangleAlert, CornerDownRight, ListEnd, Puzzle, BellRing, RefreshCw, Megaphone,
} from 'lucide-react';

// ---------- API ----------
export class ApiError extends Error { constructor(status, message, details) { super(message); this.status = status; this.details = details; } }
export async function api(method, path, body) {
  const res = await fetch(`/api/v1${path}`, { method, credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-forxflow-csrf': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) throw new ApiError(res.status, data?.error || `Request failed (${res.status})`, data?.details);
  return data;
}
api.get = (p) => api('GET', p); api.post = (p, b) => api('POST', p, b ?? {}); api.put = (p, b) => api('PUT', p, b); api.patch = (p, b) => api('PATCH', p, b); api.del = (p) => api('DELETE', p);

export function useLoad(fn, deps = []) {
  const [state, set] = useState({ data: null, error: null, loading: true });
  const run = useCallback(async () => {
    set((s) => ({ ...s, loading: true }));
    try { set({ data: await fn(), error: null, loading: false }); } catch (e) { set({ data: null, error: e, loading: false }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { run(); }, [run]);
  return { ...state, reload: run };
}

// ---------- app context ----------
export const AppCtx = createContext(null);
export const useApp = () => useContext(AppCtx);

// ---------- toasts ----------
const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }) {
  const [list, setList] = useState([]);
  const push = useCallback((msg, kind = 'info') => {
    const id = Math.random();
    setList((l) => [...l, { id, msg, kind }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), kind === 'error' ? 7000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {list.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.kind === 'error' ? <OctagonX size={16} /> : <Check size={16} />}<span>{t.msg}</span></div>)}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------- small components ----------
export function Modal({ title, onClose, children, footer, wide }) {
  useEffect(() => { const k = (e) => e.key === 'Escape' && onClose?.(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-h"><h2>{title}</h2><button className="btn ghost icon" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
        <div className="modal-b">{children}</div>
        {footer && <div className="modal-f">{footer}</div>}
      </div>
    </div>
  );
}

const ICONS = { workflow: Workflow, globe: Globe, database: Database, brain: Brain, 'message-square': MessageSquare, 'kanban-square': SquareKanban, 'git-branch': GitBranch, sheet: Sheet,
  'hard-drive': HardDrive, mail: Mail, calendar: Calendar, 'mail-check': MailCheck, 'grid-2x2': Grid2x2, hash: Hash, 'message-circle': MessageCircle, send: Send, 'at-sign': AtSign,
  sparkles: Sparkles, bot: Bot, cpu: Cpu, cloud: Cloud, rss: Rss, webhook: Webhook, clock: Clock, play: Play, braces: Braces,
  puzzle: Puzzle, bell: BellRing, megaphone: Megaphone, 'plug-zap': PlugZap, 'calendar-clock': CalendarClock, pencil: Pencil, split: Split, 'git-fork': GitFork, filter: Filter, merge: Merge, 'list-tree': ListTree, group: Group, sort: ArrowDownWideNarrow, dedupe: CopyMinus, hourglass: Hourglass, code: Code, reply: Reply, circle: Circle, fingerprint: Fingerprint, alert: TriangleAlert, 'corner-down-right': CornerDownRight, 'list-end': ListEnd, stop: OctagonX };
const LETTERS = { github: 'GH', gitlab: 'GL', trello: 'J', chrome: 'G', twitter: 'X', linkedin: 'in', facebook: 'f' };
const NODE_ICON = { 'core.webhook': 'webhook', 'core.schedule': 'clock', 'core.manual': 'play', 'core.error': 'alert', 'core.subworkflow': 'corner-down-right', 'core.set': 'pencil', 'core.if': 'split',
  'core.switch': 'git-fork', 'core.filter': 'filter', 'core.merge': 'merge', 'core.splitOut': 'list-tree', 'core.aggregate': 'group', 'core.limit': 'list-end', 'core.dedupe': 'dedupe', 'core.sort': 'sort',
  'core.wait': 'hourglass', 'core.code': 'code', 'core.executeWorkflow': 'workflow', 'core.respondWebhook': 'reply', 'core.stopError': 'stop', 'core.noop': 'circle', 'core.crypto': 'fingerprint', 'core.parseJson': 'braces',
  'ai.agent': 'bot', 'ai.classify': 'git-fork', 'ai.extract': 'braces' };
export function AppIcon({ connector, type, size = 30 }) {
  const name = (type && NODE_ICON[type]) || connector?.icon;
  const Ico = ICONS[name];
  const s = size <= 22 ? 'sm' : '';
  return (
    <span className={`app-ico ${s}`} style={{ background: connector?.color || '#64748b', width: size, height: size }} aria-hidden="true">
      {Ico ? <Ico size={Math.round(size * 0.55)} strokeWidth={2} /> : <b style={{ fontSize: size * 0.42, fontWeight: 600 }}>{LETTERS[name] || (connector?.name || '?')[0]}</b>}
    </span>
  );
}

export const Toggle = ({ on, onChange, label, disabled }) => <button type="button" className={`toggle ${on ? 'on' : ''}`} role="switch" aria-checked={!!on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} />;
export const StatusBadge = ({ s }) => <span className={`badge ${s}`}>{({ success: 'Succeeded', error: 'Failed', running: 'Running', queued: 'Queued', waiting: 'Waiting', canceled: 'Canceled', 'error-continued': 'Failed (continued)', skipped: 'Skipped', ok: 'Working', untested: 'Not tested' })[s] || s}</span>;

export const MODE_LABEL = {
  manual: 'Editor',
  webhook: 'Webhook',
  schedule: 'Schedule',
  poll: 'App event',
  api: 'REST API',
  mcp: 'AI agent (MCP)',
  retry: 'Retry',
  error: 'Error handler',
  subworkflow: 'Another workflow',
  test: 'Test event',
};

export function humanizeError(message) {
  if (!message) return { summary: '', raw: '' };
  const raw = String(message);
  const dns = raw.match(/getaddrinfo\s+(?:ENOTFOUND|EAI_AGAIN)\s+([^\s:]+)/i);
  if (dns) return { summary: `Could not reach "${dns[1]}" — check the server address in Connections`, raw };
  if (/ECONNREFUSED/i.test(raw)) return { summary: 'Connection refused — check that the service is running and the URL is correct', raw };
  if (/ETIMEDOUT|timed out/i.test(raw)) return { summary: 'The service took too long to respond and timed out', raw };
  if (/\b(401|403)\b|unauthorized|invalid.*(token|key|password)/i.test(raw)) return { summary: 'Sign-in was rejected — reconnect or update your credentials in Connections', raw };
  if (/\b429\b|rate limit/i.test(raw)) return { summary: 'Rate limit reached — the external app asked ForxFlow to slow down', raw };
  return { summary: raw, raw };
}

// Everyday & marketing-first connector priority order so marketers see familiar tools first.
const CONNECTOR_PRIORITY = [
  'campaigns', 'social_planner', 'google', 'gmail', 'gsheets', 'gdrive', 'gcalendar',
  'smtp', 'resend', 'linkedin', 'x', 'facebook', 'mattermost', 'slack', 'ai', 'openai', 'anthropic',
  'telegram', 'discord', 'mastodon', 'apprise', 'core', 'rss',
  'ollama', 'taiga', 'jira', 'github', 'gitlab', 'forgejo', 'http', 'aws', 'mcp',
];

export function sortConnectorsForUsers(list) {
  const rank = (c) => {
    const idx = CONNECTOR_PRIORITY.indexOf(c.id);
    return idx === -1 ? 500 : idx;
  };
  return [...(list || [])].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

const JS_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function formatJsonExpr(segments) {
  return `{{ $json${segments.map((k) => (JS_IDENT.test(k) ? `.${k}` : `[${JSON.stringify(k)}]`)).join('')} }}`;
}

export function collectUpstreamFields(nodeId, edges, runMeta) {
  if (!nodeId || !Array.isArray(edges) || !runMeta?.state?.nodes) return [];
  const incoming = edges.filter((e) => e.target === nodeId);
  if (!incoming.length) return [];
  const out = [];
  const seen = new Set();
  const walk = (o, segs) => {
    if (out.length >= 32 || !o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o)) {
      if (out.length >= 32) break;
      const next = [...segs, k];
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        walk(v, next);
      } else {
        const expr = formatJsonExpr(next);
        if (!seen.has(expr)) {
          seen.add(expr);
          const label = next.map((s, i) => (i === 0 ? s : JS_IDENT.test(s) ? `.${s}` : `[${JSON.stringify(s)}]`)).join('');
          out.push({ label, expr, sample: Array.isArray(v) ? `[${v.length} items]` : v });
        }
      }
    }
  };
  for (const edge of incoming) {
    const upRun = runMeta.state.nodes[edge.source];
    if (!upRun?.outputs) continue;
    const handle = edge.sourceHandle || 'main';
    const items = upRun.outputs[handle];
    if (!Array.isArray(items) || !items.length) continue;
    for (const item of items.slice(0, 5)) {
      if (item?.json && typeof item.json === 'object') walk(item.json, []);
    }
  }
  return out;
}

export function CopyRow({ value, label }) {
  const [done, setDone] = useState(false);
  return (
    <div className="copy-row">
      <code aria-label={label}>{value}</code>
      <button className="btn sm icon" type="button" aria-label={`Copy ${label || ''}`} onClick={async () => { try { await navigator.clipboard.writeText(value); } catch { /* insecure context */ } setDone(true); setTimeout(() => setDone(false), 1200); }}>{done ? <Check size={14} /> : <Copy size={14} />}</button>
    </div>
  );
}

export const Json = ({ value, light }) => <pre className={`json ${light ? 'light' : ''}`}>{JSON.stringify(value, null, 2)}</pre>;

export function ago(ts) {
  if (!ts) return '—';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return `${Math.max(s, 0)}s ago`; if (s < 3600) return `${Math.round(s / 60)}m ago`; if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
export const dur = (ms) => (ms == null ? '—' : ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60000)} min`);

// ---------- schema-driven field renderer ----------
const visible = (f, values, fields) => !f.showIf || Object.entries(f.showIf).every(([k, v]) => {
  const cur = values?.[k] ?? fields.find((x) => x.key === k)?.default;
  return Array.isArray(v) ? v.includes(cur) : cur === v;
});

export function Fields({ fields, values, onChange, ctx = {} }) {
  const set = (k, v) => onChange({ ...values, [k]: v });
  return fields.filter((f) => !f.hidden && visible(f, values, fields)).map((f) => <FieldInput key={f.key} f={f} value={values?.[f.key]} onChange={(v) => set(f.key, v)} ctx={ctx} />);
}

function FieldInput({ f, value, onChange, ctx }) {
  const fieldId = useId();
  const v = value ?? f.default ?? (f.type === 'list' || f.type === 'keyvalue' ? [] : f.type === 'boolean' ? false : '');
  const isExpr = typeof v === 'string' && v.includes('{{');
  const reqProps = f.required ? { 'aria-required': true } : {};
  let input;
  let hasSingleControl = true;
  if (f.type === 'info') return <p className="hint field-info">{f.text}</p>;
  switch (f.type) {
    case 'boolean': return <label className="row" style={{ marginBottom: 14 }}><input type="checkbox" checked={!!v} onChange={(e) => onChange(e.target.checked)} /> <span>{f.label}</span></label>;
    case 'select': input = <select id={fieldId} {...reqProps} value={v} onChange={(e) => onChange(e.target.value)}>{f.options.map((o) => <option key={o.value} value={o.value}>{o.label || '(none)'}</option>)}</select>; break;
    case 'number': input = <input id={fieldId} {...reqProps} type="text" inputMode="numeric" className={isExpr ? 'expr code' : ''} value={v} placeholder={f.placeholder} onChange={(e) => onChange(/^-?\d+(\.\d+)?$/.test(e.target.value) ? Number(e.target.value) : e.target.value)} />; break;
    case 'password': input = f.multiline ? <textarea id={fieldId} {...reqProps} className="code" rows={5} value={v} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value)} autoComplete="off" spellCheck={false} /> : <input id={fieldId} {...reqProps} type="password" value={v} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value)} autoComplete="new-password" />; break;
    case 'text': input = <textarea id={fieldId} {...reqProps} rows={4} className={isExpr ? 'expr' : ''} value={v} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value)} />; break;
    case 'code': input = <textarea id={fieldId} {...reqProps} rows={12} className="code" spellCheck={false} value={v} onChange={(e) => onChange(e.target.value)} />; break;
    case 'json': {
      const txt = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
      input = <JsonField id={fieldId} text={txt} onChange={onChange} />; break;
    }
    case 'keyvalue': {
      hasSingleControl = false;
      const rows = Array.isArray(v) ? v : Object.entries(v || {}).map(([key, value]) => ({ key, value }));
      input = (<div>{rows.map((r, i) => (
        <div className="kv-row" key={i}>
          <input value={r.key} placeholder="Name" onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} />
          <input value={r.value} className={String(r.value).includes('{{') ? 'expr' : ''} placeholder="Value" onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
          <button type="button" className="btn ghost sm icon" aria-label="Remove" onClick={() => onChange(rows.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
        </div>))}
        <button type="button" className="btn sm" onClick={() => onChange([...rows, { key: '', value: '' }])}><Plus size={14} /> Add</button></div>);
      break;
    }
    case 'list': {
      hasSingleControl = false;
      const rows = Array.isArray(v) ? v : [];
      input = (<div>{rows.map((r, i) => (
        <div className="list-item" key={i}>
          <div className="spread" style={{ marginBottom: 6 }}><span className="small muted">#{i + 1}</span><button type="button" className="btn ghost sm icon" aria-label="Remove" onClick={() => onChange(rows.filter((_, j) => j !== i))}><Trash2 size={14} /></button></div>
          <Fields fields={f.fields} values={r} onChange={(nv) => onChange(rows.map((x, j) => (j === i ? nv : x)))} ctx={ctx} />
        </div>))}
        <button type="button" className="btn sm" onClick={() => onChange([...rows, Object.fromEntries(f.fields.map((x) => [x.key, x.default ?? '']))])}><Plus size={14} /> {f.addLabel || (f.label.length <= 24 ? `Add ${f.label.toLowerCase().replace(/s$/, '')}` : 'Add')}</button></div>);
      break;
    }
    default:
      if (f.widget === 'connectionPicker' && ctx.connections) {
        const opts = ctx.connections.filter((c) => !f.connector || c.connector === f.connector);
        input = <select id={fieldId} {...reqProps} value={v} onChange={(e) => onChange(e.target.value)}><option value="">{opts.length ? 'Choose a connection…' : 'No matching connections yet — add one under Connections'}</option>{opts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>;
      } else if (f.widget === 'socialChannels' && ctx.connections) {
        hasSingleControl = false;
        const social = ctx.connections.filter((c) => ['linkedin', 'x', 'facebook', 'mastodon', 'telegram', 'discord', 'slack', 'mattermost'].includes(c.connector));
        const sel = String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
        input = social.length ? <div className="row wrap">{social.map((c) => <button type="button" key={c.id} className={`chip ${sel.includes(c.id) ? 'on' : ''}`} aria-pressed={sel.includes(c.id)}
          onClick={() => onChange((sel.includes(c.id) ? sel.filter((x) => x !== c.id) : [...sel, c.id]).join(','))}>{c.name}</button>)}</div> : <span className="hint">Connect channels in the Social planner first.</span>;
      } else if (f.widget === 'pieceOptions') {
        input = <PieceOptions id={fieldId} f={f} value={v} onChange={onChange} ctx={ctx} isExpr={isExpr} />;
      } else if (f.widget === 'workflowPicker' && ctx.workflows) {
        input = <select id={fieldId} {...reqProps} value={v} onChange={(e) => onChange(e.target.value)}><option value="">Choose a workflow…</option>{ctx.workflows.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>;
      } else input = <input id={fieldId} {...reqProps} type="text" className={isExpr ? 'expr code' : ''} value={v} readOnly={f.readonly} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value)} />;
  }
  const canInsertData = Array.isArray(ctx.availableFields) && ctx.availableFields.length > 0 && !f.readonly && !['boolean', 'select', 'password', 'code', 'json', 'keyvalue', 'list'].includes(f.type) && !['connectionPicker', 'socialChannels', 'workflowPicker'].includes(f.widget);
  const insertToken = (expr) => {
    const cur = String(v ?? '');
    onChange(cur ? `${cur}${cur.endsWith(' ') ? '' : ' '}${expr}` : expr);
  };
  return (
    <div className="field">
      <div className="field-head">
        {hasSingleControl ? (
          <label className="lbl" htmlFor={fieldId}>{f.label}{f.required && <span className="err-text" aria-hidden="true"> *</span>}</label>
        ) : (
          <span className="lbl">{f.label}{f.required && <span className="err-text" aria-hidden="true"> *</span>}</span>
        )}
        {canInsertData && <InlineFieldPicker fields={ctx.availableFields} fieldLabel={f.label} onPick={insertToken} />}
      </div>
      {input}
      {f.help && <span className="hint">{f.help}</span>}
    </div>
  );
}

function InlineFieldPicker({ fields, fieldLabel, onPick }) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onDown = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); };
  }, [open]);
  return (
    <span className="field-picker" ref={boxRef}>
      <button type="button" className="field-picker-btn" aria-expanded={open} aria-label={fieldLabel ? `Insert data into ${fieldLabel}` : 'Insert data'} onClick={() => setOpen((o) => !o)}>
        <Plus size={11} /> Insert data
      </button>
      {open && (
        <div className="field-pop" role="listbox" aria-label="Insert data from previous step">
          <div className="small muted" style={{ padding: '4px 8px 6px', borderBottom: '1px solid var(--line-2)' }}>Click a field to insert it</div>
          {fields.map((item) => (
            <button key={item.expr} type="button" role="option" className="field-pop-item" onClick={() => { onPick(item.expr); setOpen(false); }}>
              <code>{item.label}</code>
              {item.sample !== undefined && <span title={String(item.sample)}>{String(item.sample)}</span>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

// Options that a piece loads live from the app (channels, boards, lists…). Falls back to free text / expressions.
function PieceOptions({ id, f, value, onChange, ctx, isExpr }) {
  const [state, setState] = useState({ loading: false, options: null, error: null });
  const multi = !!f.multi;
  const selected = multi ? String(value || '').split(',').map((x) => x.trim()).filter(Boolean) : [];
  const load = async () => {
    if (!ctx.workspaceId) return;
    setState({ loading: true, options: state.options, error: null });
    try {
      const r = await api.post(`/custom-connectors/${f.connectorId}/options`, { workspaceId: ctx.workspaceId, action: f.actionId, prop: f.key, connectionId: ctx.credentialId || null, params: ctx.params || {} });
      setState({ loading: false, options: r.options || [], error: r.disabled ? (r.placeholder || 'Not available yet — fill in the earlier fields') : null });
    } catch (e) { setState({ loading: false, options: null, error: e.message }); }
  };
  const opts = state.options || [];
  return (<div>
    <div className="row">
      {opts.length && !isExpr && !multi
        ? <select id={id} value={value || ''} onChange={(e) => onChange(e.target.value)}><option value="">Choose…</option>{opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}{value && !opts.some((o) => o.value === value) && <option value={value}>{value}</option>}</select>
        : <input id={id} type="text" className={isExpr ? 'expr code' : ''} value={value || ''} placeholder={multi ? 'Comma-separated IDs, or load the options' : 'An ID or {{ expression }}, or load the options'} onChange={(e) => onChange(e.target.value)} />}
      <button type="button" className="btn sm" onClick={load} disabled={state.loading} title={ctx.credentialId ? 'Load options from the app' : 'Choose a connection first, then load options'}>
        <RefreshCw size={13} className={state.loading ? 'spin' : ''} /> {state.loading ? 'Loading' : 'Load'}</button>
    </div>
    {multi && opts.length > 0 && <div className="row wrap" style={{ marginTop: 6 }}>{opts.slice(0, 60).map((o) => <button type="button" key={o.value} className={`chip ${selected.includes(o.value) ? 'on' : ''}`} aria-pressed={selected.includes(o.value)}
      onClick={() => onChange((selected.includes(o.value) ? selected.filter((x) => x !== o.value) : [...selected, o.value]).join(','))}>{o.label}</button>)}</div>}
    {state.error && <span className="hint err-text">{state.error}</span>}
  </div>);
}

function JsonField({ id, text, onChange }) {
  const [local, setLocal] = useState(text);
  const [err, setErr] = useState(null);
  const last = useRef(text);
  useEffect(() => { if (text !== last.current) { setLocal(text); last.current = text; } }, [text]);
  return (<>
    <textarea id={id} className="code" rows={Math.min(14, Math.max(3, local.split('\n').length))} spellCheck={false} value={local}
      onChange={(e) => {
        const t = e.target.value; setLocal(t);
        try { const parsed = JSON.parse(t); setErr(null); last.current = JSON.stringify(parsed, null, 2); onChange(parsed); }
        catch { if (/^\s*\{\{[\s\S]*\}\}\s*$/.test(t) || !/^\s*[[{]/.test(t)) { setErr(null); last.current = t; onChange(t); } else setErr('Not valid JSON yet'); }
      }} />
    {err && <span className="hint err-text">{err}</span>}
  </>);
}
