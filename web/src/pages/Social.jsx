import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Settings2, Sparkles, Send, CalendarDays, List, RotateCcw, Trash2 } from 'lucide-react';
import { api, useApp, useLoad, useToast, Modal, AppIcon, ago } from '../lib.jsx';
import { ConnectionModal } from './Connections.jsx';

const SOCIAL = ['linkedin', 'x', 'facebook', 'mastodon', 'telegram', 'discord', 'slack', 'mattermost'];
const STATUS_LABEL = { draft: 'Draft', scheduled: 'Scheduled', publishing: 'Publishing', published: 'Published', partial: 'Partly published', failed: 'Failed' };
const STATUS_CLASS = { draft: 'plain', scheduled: 'queued', publishing: 'running', published: 'success', partial: 'error', failed: 'error' };
const pad = (n) => String(n).padStart(2, '0');
const toLocalInput = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

export default function Social() {
  const { ws, connectorById } = useApp();
  const toast = useToast();
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [view, setView] = useState('calendar');
  const [composer, setComposer] = useState(null);
  const [addChannel, setAddChannel] = useState(false);
  const [channelSettings, setChannelSettings] = useState(null);
  const canEdit = ['owner', 'admin', 'editor'].includes(ws.role);
  const channels = useLoad(() => api.get(`/social/channels?workspaceId=${ws.id}`), [ws.id]);
  const platforms = useLoad(() => api.get('/social/platforms'), []);
  const from = new Date(month.getFullYear(), month.getMonth() - 1, 20).getTime();
  const to = new Date(month.getFullYear(), month.getMonth() + 1, 12).getTime();
  const posts = useLoad(() => api.get(`/social/posts?workspaceId=${ws.id}${view === 'calendar' ? `&from=${from}&to=${to}` : ''}`), [ws.id, month.getTime(), view]);
  const chById = Object.fromEntries((channels.data?.channels || []).map((c) => [c.connectionId, c]));

  const grid = useMemo(() => {
    const start = new Date(month); start.setDate(1 - ((start.getDay() + 6) % 7)); // weeks start Monday
    return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  }, [month]);
  const byDay = useMemo(() => {
    const m = {};
    for (const p of posts.data?.posts || []) { const d = new Date(p.scheduledAt || p.createdAt); (m[dayKey(d)] ||= []).push(p); }
    return m;
  }, [posts.data]);
  const today = dayKey(new Date());
  const reload = () => { posts.reload(); channels.reload(); };

  const hasChannels = (channels.data?.channels?.length || 0) > 0;
  return (
    <div className="page" style={{ maxWidth: 1400 }}>
      <div className="page-head">
        <div><h1>Social planner</h1><p>Write once, tailor per channel, and schedule ahead. Posts publish automatically at their time and retry if a platform hiccups.</p></div>
        {canEdit && (
          <div className="row wrap">
            {!hasChannels && channels.data && <button className="btn primary" onClick={() => setAddChannel(true)}><Plus size={16} /> Add channel</button>}
            <button
              className={hasChannels ? 'btn primary' : 'btn'}
              onClick={() => setComposer({ scheduledAt: Date.now() + 3600000 })}
              disabled={!hasChannels}
              title={!hasChannels ? 'Connect a social channel first to write and schedule posts' : ''}
            >
              <Plus size={16} /> New post
            </button>
          </div>
        )}
      </div>

      <section className="panel" style={{ marginBottom: 18 }}>
        <div className="panel-h"><h3>Channels</h3>{canEdit && <button className={hasChannels ? 'btn sm' : 'btn sm primary'} onClick={() => setAddChannel(true)}><Plus size={14} /> Add channel</button>}</div>
        <div className="panel-b">
          {channels.data && !channels.data.channels.length ? <p className="muted">No channels yet. Add LinkedIn, X, a Facebook Page, Instagram (through Facebook), Mastodon, Telegram, Discord, Slack or a Mattermost channel.</p> : (
            <div className="row wrap">{(channels.data?.channels || []).map((c) => (
              <div key={c.connectionId} className="chip" style={{ cursor: 'default' }}>
                <AppIcon connector={connectorById[c.connector]} size={22} />
                <span><b>{c.name}</b> <span className="small muted">{c.platform}{c.status === 'error' ? ' · failing' : ''}</span></span>
                {canEdit && <button className="btn ghost sm icon" aria-label={`Settings for ${c.name}`} onClick={() => setChannelSettings(c)}><Settings2 size={14} /></button>}
              </div>))}</div>)}
        </div>
      </section>

      <div className="spread" style={{ marginBottom: 12 }}>
        <div className="row">
          {view === 'calendar' && <>
            <button className="btn sm icon" aria-label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><ChevronLeft size={15} /></button>
            <h2 style={{ minWidth: 190, textAlign: 'center' }}>{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
            <button className="btn sm icon" aria-label="Next month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><ChevronRight size={15} /></button>
            <button className="btn sm" onClick={() => { const d = new Date(); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)); }}>Today</button>
          </>}
        </div>
        <div className="row" role="group" aria-label="View" style={{ gap: 0, border: '1px solid var(--line)', borderRadius: 7, padding: 2 }}>
          <button className={`btn sm ${view === 'calendar' ? '' : 'ghost'}`} style={{ border: 0 }} aria-pressed={view === 'calendar'} onClick={() => setView('calendar')}><CalendarDays size={14} /> Calendar</button>
          <button className={`btn sm ${view === 'list' ? '' : 'ghost'}`} style={{ border: 0 }} aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={14} /> List</button>
        </div>
      </div>

      {view === 'calendar' ? (
        <div className="cal" role="grid" aria-label="Post calendar">
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="cal-h" role="columnheader">{d}</div>)}
          {grid.map((d) => {
            const k = dayKey(d); const items = byDay[k] || []; const out = d.getMonth() !== month.getMonth();
            const past = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59) < new Date();
            return (
              <div key={k} role="gridcell" className={`cal-d ${out ? 'out' : ''} ${k === today ? 'today' : ''}`}
                onDoubleClick={() => canEdit && !past && setComposer({ scheduledAt: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 10, 0).getTime() })}>
                <div className="spread"><span className="cal-n">{d.getDate()}</span>
                  {canEdit && !past && <button className="btn ghost sm icon cal-add" aria-label={`New post on ${d.toDateString()}`} onClick={() => setComposer({ scheduledAt: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 10, 0).getTime() })}><Plus size={13} /></button>}</div>
                {items.slice(0, 4).map((p) => (
                  <button key={p.id} className={`cal-post s-${p.status}`} onClick={() => setComposer(p)} title={p.content}>
                    <span className="cal-time">{p.scheduledAt ? new Date(p.scheduledAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Draft'}</span>
                    <span className="app-stack">{p.channels.slice(0, 3).map((c) => <AppIcon key={c.connectionId} connector={connectorById[chById[c.connectionId]?.connector]} size={14} />)}</span>
                    <span className="cal-txt">{p.content}</span>
                  </button>))}
                {items.length > 4 && <span className="small muted">+{items.length - 4} more</span>}
              </div>);
          })}
        </div>
      ) : (
        <div className="panel">{posts.data && !posts.data.posts.length ? (
          <div className="empty">
            <h3>{hasChannels ? 'No posts yet' : 'Connect your first social channel'}</h3>
            <p>{hasChannels ? 'Create one with "New post" to schedule or publish right away.' : 'Add LinkedIn, X, Facebook, Instagram or Slack first so you have a place to publish.'}</p>
            {canEdit && !hasChannels && <button className="btn primary" onClick={() => setAddChannel(true)}><Plus size={15} /> Add channel</button>}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="t"><thead><tr><th>When</th><th>Post</th><th>Channels</th><th>Status</th><th /></tr></thead><tbody>
              {[...(posts.data?.posts || [])].reverse().map((p) => (
                <tr key={p.id} className="click" onClick={() => setComposer(p)}>
                  <td className="small">{p.scheduledAt ? new Date(p.scheduledAt).toLocaleString() : 'Draft'}</td>
                  <td style={{ maxWidth: 420 }}><div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.content}</div>{p.source !== 'planner' && <span className="small muted">from {p.source}</span>}</td>
                  <td><span className="app-stack">{p.channels.map((c) => <AppIcon key={c.connectionId} connector={connectorById[chById[c.connectionId]?.connector]} size={20} />)}</span></td>
                  <td><span className={`badge ${STATUS_CLASS[p.status]}`}>{STATUS_LABEL[p.status] || p.status}</span></td>
                  <td className="small muted">{ago(p.updatedAt)}</td>
                </tr>))}</tbody></table>
          </div>)}</div>
      )}

      {composer && <Composer post={composer} channels={channels.data?.channels || []} platforms={platforms.data?.platforms || {}} canEdit={canEdit} onClose={() => setComposer(null)} onSaved={(msg) => { setComposer(null); toast(msg); reload(); }} />}
      {addChannel && <ConnectionModal workspaceId={ws.id} apps={SOCIAL} onClose={() => setAddChannel(false)} onSaved={() => { setAddChannel(false); channels.reload(); toast('Channel added'); }} />}
      {channelSettings && <ChannelSettings channel={channelSettings} platform={platforms.data?.platforms?.[channelSettings.connector]} onClose={() => setChannelSettings(null)} onSaved={() => { setChannelSettings(null); channels.reload(); toast('Channel settings saved'); }} />}
    </div>
  );
}

function ChannelSettings({ channel, platform, onClose, onSaved }) {
  const [d, setD] = useState(channel.defaults || {});
  const toast = useToast();
  return (
    <Modal title={`${channel.name} settings`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={async () => { try { await api.patch(`/social/channels/${channel.connectionId}`, { defaults: d }); onSaved(); } catch (e) { toast(e.message, 'error'); } }}>Save</button></>}>
      {!platform?.options?.length ? <p className="muted">This channel needs no extra settings.</p> : platform.options.map((o) => (
        <label className="field" key={o.key}><span className="lbl">{o.label}{o.required && <span className="err-text"> *</span>}</span>
          {o.type === 'select' ? <select value={d[o.key] || o.choices[0]} onChange={(e) => setD({ ...d, [o.key]: e.target.value })}>{o.choices.map((c) => <option key={c} value={c}>{c}</option>)}</select>
            : <input value={d[o.key] || ''} placeholder={o.placeholder} onChange={(e) => setD({ ...d, [o.key]: e.target.value })} />}</label>))}
      <p className="hint">These become the defaults every time you post to this channel.</p>
    </Modal>
  );
}

function Composer({ post, channels, platforms, canEdit, onClose, onSaved }) {
  const { ws, connectorById } = useApp();
  const toast = useToast();
  const existing = !!post.id;
  const locked = existing && ['published', 'publishing', 'partial'].includes(post.status);
  const [content, setContent] = useState(post.content || '');
  const [mediaUrl, setMediaUrl] = useState(post.mediaUrl || '');
  const [selected, setSelected] = useState(() => post.channels?.map((c) => c.connectionId) || (channels.length === 1 ? [channels[0].connectionId] : []));
  const [overrides, setOverrides] = useState(() => Object.fromEntries((post.channels || []).filter((c) => c.text).map((c) => [c.connectionId, c.text])));
  const [when, setWhen] = useState(toLocalInput(post.scheduledAt || Date.now() + 3600000));
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState([]);
  const [ai, setAi] = useState(null);
  const aiConns = useLoad(() => api.get(`/connections?workspaceId=${ws.id}`).then((d) => d.connections.filter((c) => ['openai', 'anthropic', 'ollama'].includes(c.connector))), [ws.id]);
  const chosen = channels.filter((c) => selected.includes(c.connectionId));
  const textFor = (c) => overrides[c.connectionId] ?? content;
  const lenFor = (c) => [...textFor(c)].length + (mediaUrl && c.connector !== 'facebook' ? mediaUrl.length + 1 : 0);

  const submit = async (mode) => {
    setBusy(true); setProblems([]);
    const body = { workspaceId: ws.id, content, mediaUrl: mediaUrl || null, channels: selected.map((id) => ({ connectionId: id, text: overrides[id] || undefined })),
      scheduledAt: mode === 'schedule' ? new Date(when).getTime() : undefined, publishNow: mode === 'now', draft: mode === 'draft' };
    try {
      const r = existing ? await api.patch(`/social/posts/${post.id}`, { ...body, draft: mode === 'draft', scheduledAt: mode === 'now' ? Date.now() : body.scheduledAt }) : await api.post('/social/posts', body);
      onSaved(mode === 'draft' ? 'Draft saved' : mode === 'now' ? (r.post.status === 'published' ? 'Published' : `Publishing — status: ${r.post.status}`) : `Scheduled for ${new Date(when).toLocaleString()}`);
    } catch (e) { setProblems(e.details?.map((d) => d.message) || [e.message]); setBusy(false); }
  };
  const draftWithAi = async () => {
    if (!ai?.connectionId) return;
    setAi({ ...ai, busy: true });
    try { const r = await api.post('/social/ai-draft', { workspaceId: ws.id, connectionId: ai.connectionId, prompt: ai.prompt || content, tone: ai.tone, platforms: chosen.map((c) => c.connector) }); setContent(r.text); setAi(null); }
    catch (e) { toast(e.message, 'error'); setAi({ ...ai, busy: false }); }
  };

  return (
    <Modal wide title={existing ? (locked ? 'Post details' : 'Edit post') : 'New post'} onClose={onClose}
      footer={locked ? <>
        {['failed', 'partial'].includes(post.status) && canEdit && <button className="btn" onClick={async () => { const r = await api.post(`/social/posts/${post.id}/retry`); onSaved(`Retry: ${STATUS_LABEL[r.post.status]}`); }}><RotateCcw size={14} /> Retry failed channels</button>}
        <button className="btn" onClick={onClose}>Close</button></> : <>
        {existing && canEdit && <button className="btn danger" style={{ marginRight: 'auto' }} onClick={async () => { if (window.confirm('Delete this post?')) { await api.del(`/social/posts/${post.id}`); onSaved('Post deleted'); } }}><Trash2 size={14} /> Delete</button>}
        <button className="btn" disabled={busy || !canEdit} onClick={() => submit('draft')}>Save draft</button>
        <button className="btn" disabled={busy || !canEdit || !selected.length} onClick={() => submit('now')}><Send size={14} /> Post now</button>
        <button className="btn primary" disabled={busy || !canEdit || !selected.length} onClick={() => submit('schedule')}>Schedule</button></>}>
      <div className="composer">
        <div>
          <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>Channels</div>
          <div className="row wrap" style={{ marginBottom: 14 }}>{channels.map((c) => (
            <button key={c.connectionId} type="button" disabled={locked} className={`chip ${selected.includes(c.connectionId) ? 'on' : ''}`} aria-pressed={selected.includes(c.connectionId)}
              onClick={() => setSelected(selected.includes(c.connectionId) ? selected.filter((x) => x !== c.connectionId) : [...selected, c.connectionId])}>
              <AppIcon connector={connectorById[c.connector]} size={18} />{c.name}</button>))}</div>
          <label className="field"><span className="lbl spread">Post text {!locked && canEdit && <button type="button" className="btn ghost sm" onClick={() => setAi(ai ? null : { connectionId: aiConns.data?.[0]?.id, tone: 'professional, warm, concise', prompt: '' })}><Sparkles size={13} /> Write with AI</button>}</span>
            <textarea rows={7} value={content} readOnly={locked} onChange={(e) => setContent(e.target.value)} placeholder="What do you want to share?" /></label>
          {ai && <div className="list-item" style={{ marginBottom: 14 }}>
            {aiConns.data?.length ? <>
              <label className="field"><span className="lbl">AI connection</span><select value={ai.connectionId} onChange={(e) => setAi({ ...ai, connectionId: e.target.value })}>{aiConns.data.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
              <label className="field"><span className="lbl">What should the post say?</span><textarea rows={2} value={ai.prompt} onChange={(e) => setAi({ ...ai, prompt: e.target.value })} placeholder="Announce our DevOps internship cohort opening on 1 December. Leave blank to rewrite the current text." /></label>
              <label className="field"><span className="lbl">Tone</span><input value={ai.tone} onChange={(e) => setAi({ ...ai, tone: e.target.value })} /></label>
              <button type="button" className="btn primary sm" disabled={ai.busy} onClick={draftWithAi}><Sparkles size={13} /> {ai.busy ? 'Writing…' : 'Write draft'}</button>
            </> : <p className="small muted">Add an OpenAI, Anthropic or Ollama connection to draft with AI.</p>}
          </div>}
          <label className="field"><span className="lbl">Image or link URL (optional)</span><input value={mediaUrl} readOnly={locked} onChange={(e) => setMediaUrl(e.target.value)} placeholder="https://webforxtech.com/careers" /><span className="hint">Instagram needs a public JPEG image URL.</span></label>
          {!locked && <label className="field"><span className="lbl">Publish at (your local time)</span><input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></label>}
          {problems.length > 0 && <div style={{ background: 'var(--bad-wash)', padding: 10, borderRadius: 8 }} role="alert">{problems.map((p) => <div key={p} className="small err-text">{p}</div>)}</div>}
        </div>
        <div>
          <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>Preview per channel</div>
          {!chosen.length && <p className="small muted">Select channels to preview how the post looks on each.</p>}
          {chosen.map((c) => {
            const limit = platforms[c.connector]?.limit || c.limit; const len = lenFor(c); const over = len > limit;
            const pc = post.channels?.find((x) => x.connectionId === c.connectionId);
            return (
              <div key={c.connectionId} className="preview">
                <div className="spread"><div className="row"><AppIcon connector={connectorById[c.connector]} size={22} /><b>{c.name}</b></div>
                  <span className={`small ${over ? 'err-text' : 'muted'}`}>{len}/{limit}</span></div>
                {pc && pc.status !== 'pending' && <div className="small" style={{ margin: '6px 0' }}><span className={`badge ${pc.status === 'published' ? 'success' : pc.status === 'failed' ? 'error' : 'queued'}`}>{pc.status}</span> {pc.error && <span className="err-text">{pc.error}</span>}{pc.result?.url && <a href={pc.result.url} target="_blank" rel="noreferrer"> view post</a>}</div>}
                <div className="preview-body">{textFor(c) || <span className="muted">Nothing to post yet</span>}{mediaUrl && <div className="preview-media">{mediaUrl}</div>}</div>
                {!locked && <details><summary className="small" style={{ cursor: 'pointer' }}>Customise for {c.platform}</summary>
                  <textarea rows={3} value={overrides[c.connectionId] ?? ''} placeholder="Leave empty to use the main text" onChange={(e) => setOverrides({ ...overrides, [c.connectionId]: e.target.value })} style={{ marginTop: 6 }} /></details>}
              </div>);
          })}
        </div>
      </div>
    </Modal>
  );
}
