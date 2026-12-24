import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, Link, useSearchParams } from 'react-router-dom';
import { Plus, Upload, Download, Search, ArrowLeft, ShieldCheck, AlertTriangle, KeyRound, Copy, X } from 'lucide-react';
import { api, useApp, useLoad, Modal, useToast, ago, CopyRow } from '../lib.jsx';

export const STAGE_LABEL = { lead: 'Lead', subscriber: 'Subscriber', trial: 'Trial', active: 'Active', churned: 'Churned' };
export const BASIS = {
  opt_in: { label: 'They opted in', help: 'They signed up on a form, at an event or asked to hear from you. Strongest basis everywhere.' },
  customer: { label: 'They are a customer or user', help: 'They have an account with this product. Fine for product and related marketing; they can opt out any time.' },
  legitimate_interest: { label: 'B2B: relevant to their job', help: 'Work addresses of people whose role makes the product relevant (cold B2B outreach). Allowed with an easy opt-out under US CAN-SPAM; stricter in the EU/UK for individuals. Keep volumes modest.' },
  unknown: { label: 'Unknown / bought list', help: 'ForxFlow stores them but never emails them until you record a real basis.' },
};
const pct = (v) => `${(v || 0).toFixed(1)}%`;
const n = (v) => (v || 0).toLocaleString();

/** "Cannot send" and "replies are not being checked" banners. Checks every 30 seconds, so a problem appears without a page reload. */
export function SendingProblems({ productId, onChange }) {
  const { ws } = useApp();
  const [list, setList] = useState([]); const [replies, setReplies] = useState([]);
  const seen = useRef(null); const changed = useRef(onChange); changed.current = onChange;
  useEffect(() => {
    let live = true; seen.current = null;
    const check = async () => {
      try {
        const { problems, replyProblems } = await api.get(`/campaigns/problems?workspaceId=${ws.id}`);
        if (!live) return;
        const mine = productId ? problems.filter((p) => p.productId === productId) : problems;
        const key = mine.map((p) => p.productId).join();
        if (seen.current !== null && seen.current !== key) changed.current?.();
        seen.current = key; setList(mine); setReplies((replyProblems || []).filter((p) => !productId || p.productId === productId));
      } catch { /* viewers have no access; keep the last known state on a network blip */ }
    };
    check(); const t = setInterval(check, 30000);
    return () => { live = false; clearInterval(t); };
  }, [ws.id, productId]);
  return (<div aria-live="polite">{list.map((p) => (
    <div key={p.productId} className="callout bad" role="alert">
      <b><AlertTriangle size={15} /> {p.productName} cannot send email</b>
      <p className="small">Reason: {p.error}</p>
      <p className="small">{n(p.waiting)} {p.waiting === 1 ? 'person is' : 'people are'} waiting. The problem started {ago(p.since)}. Nobody has been dropped, and ForxFlow keeps trying.
        {p.alert === 'sent' && ' Your Mattermost channel has been told.'}{p.alert === 'failed' && ` The Mattermost alert also failed: ${p.alertError}`}{p.alert === 'not_set_up' && ' No alert channel is set up for this product.'}</p>
      <p className="small"><Link to="/app/connections">Check the connection</Link> · <Link to={`/app/campaigns/products/${p.productId}?tab=settings`}>Sender &amp; rules</Link></p>
    </div>))}{replies.map((p) => (
    <div key={p.productId} className="callout bad" role="alert">
      <b><AlertTriangle size={15} /> Replies to {p.productName} are not being checked</b>
      <p className="small">Reason: {p.error}</p>
      <p className="small">{p.since ? `The problem started ${ago(p.since)}. ` : ''}Follow-ups are still going out, even to people who have replied. Replies that arrive meanwhile are found once this is fixed.</p>
      <p className="small"><Link to="/app/connections">Check the Google connection</Link> · <Link to={`/app/campaigns/products/${p.productId}?tab=settings`}>Sender &amp; rules</Link></p>
    </div>))}</div>);
}

export default function Campaigns() {
  const { ws } = useApp();
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') || 'overview';
  const { data, reload } = useLoad(() => api.get(`/campaigns/overview?workspaceId=${ws.id}`), [ws.id]);
  const canEdit = ['owner', 'admin', 'editor'].includes(ws.role);
  const tabs = [['overview', 'Products'], ['contacts', 'Contacts'], ['sequences', 'Sequences'], ['suppressions', 'Do-not-email list']];
  return (
    <div className="page cmp">
      <div className="page-head"><div><h1>Campaigns</h1><p>Grow your products with email that people asked for — contacts, consent, follow-up sequences and results in one place. Unsubscribes, bounces and spam reports are handled for you.</p></div></div>
      <SendingProblems onChange={reload} />
      {ws.kind === 'personal' && <div className="callout small" style={{ marginTop: 0 }}>Tip: run campaigns in a team workspace such as “Marketing”, so colleagues can help and contact data stays away from engineering workflows.</div>}
      <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setSp({ tab: k })}>{l}</button>)}</div>
      {tab === 'overview' && <Overview data={data} reload={reload} canEdit={canEdit} />}
      {tab === 'contacts' && <Contacts products={data?.products || []} canEdit={canEdit} />}
      {tab === 'sequences' && <SequenceList products={data?.products || []} canEdit={canEdit} />}
      {tab === 'suppressions' && <Suppressions canEdit={canEdit} isAdmin={['owner', 'admin'].includes(ws.role)} />}
    </div>
  );
}

// ---------------- products overview ----------------
function Overview({ data, reload, canEdit }) {
  const [adding, setAdding] = useState(false);
  const nav = useNavigate();
  if (!data) return <div className="empty">Loading…</div>;
  const ps = data.products;
  return (<>
    <div className="stat-strip">
      <div><b>{n(data.totals.contacts)}</b><span>Contacts</span></div>
      <div><b>{n(ps.reduce((a, p) => a + p.stats.mailable, 0))}</b><span>Can be emailed today</span></div>
      <div><b>{n(data.totals.activeSequences)}</b><span>Active sequences</span></div>
      <div><b>{n(ps.reduce((a, p) => a + p.stats.attributedConversions, 0))}</b><span>Sign-ups from email, 30 days</span></div>
    </div>
    <div className="spread" style={{ marginBottom: 12 }}><h2 className="h2">Products</h2>{canEdit && <button className="btn primary" onClick={() => setAdding(true)}><Plus size={16} /> Add product</button>}</div>
    {!ps.length && <div className="panel empty"><h3>Add the first product you want to grow</h3><p>A product is a brand with its own sender, audience and results — for example WFT Connect, ApexPredict or EduSuc.</p>{canEdit && <button className="btn primary" onClick={() => setAdding(true)}><Plus size={16} /> Add product</button>}</div>}
    <div className="prod-grid">{ps.map((p) => <ProductCard key={p.id} p={p} onOpen={() => nav(`/app/campaigns/products/${p.id}`)} />)}</div>
    {adding && <AddProduct onClose={() => setAdding(false)} onDone={(id) => { setAdding(false); reload(); nav(`/app/campaigns/products/${id}?tab=settings`); }} />}
  </>);
}

function Health({ s }) {
  const bad = s.rates.complaint >= 0.3 || s.rates.bounce >= 5; const warn = !bad && (s.rates.complaint >= 0.1 || s.rates.bounce >= 2);
  if (!s.sent) return <span className="badge plain">No sends yet</span>;
  return <span className={`badge ${bad ? 'error' : warn ? 'warn' : 'ok'}`} title="Spam complaints should stay under 0.1% and bounces under 2% to keep inbox placement">{bad ? 'Deliverability at risk' : warn ? 'Watch deliverability' : 'Healthy sending'}</span>;
}

function StageBar({ stages }) {
  const order = ['lead', 'subscriber', 'trial', 'active', 'churned'];
  const total = order.reduce((a, k) => a + (stages[k] || 0), 0);
  if (!total) return <div className="stage-bar empty" aria-label="No contacts yet" />;
  return (<div><div className="stage-bar" role="img" aria-label={order.map((k) => `${STAGE_LABEL[k]} ${stages[k] || 0}`).join(', ')}>
    {order.map((k) => stages[k] ? <span key={k} className={`sg-${k}`} style={{ flexGrow: stages[k] }} /> : null)}</div>
    <div className="stage-legend">{order.filter((k) => stages[k]).map((k) => <span key={k}><i className={`sg-${k}`} />{STAGE_LABEL[k]} {n(stages[k])}</span>)}</div></div>);
}

function ProductCard({ p, onOpen }) {
  const s = p.stats;
  return (
    <button className="prod-card" onClick={onOpen} style={{ '--brand': p.settings.brandColor }}>
      <div className="spread"><div><h3>{p.name}</h3><span className="small muted">{p.url ? new URL(p.url).host : 'No website set'}</span></div>
        {p.problem ? <span className="badge error">Cannot send</span> : p.ready.ok ? <Health s={s} /> : <span className="badge warn"><AlertTriangle size={12} /> Setup needed</span>}</div>
      <div className="kpis">
        <div><b>{n(s.mailable)}</b><span>can be emailed</span></div>
        <div><b>{n(s.sent)}</b><span>sent, 30 days</span></div>
        <div><b>{pct(s.rates.click)}</b><span>clicked</span></div>
        <div><b>{n(s.attributedConversions)}</b><span>sign-ups from email</span></div>
      </div>
      <StageBar stages={s.stages} />
      <div className="small muted">{p.ready.ok ? `${n(p.sentLast24h)} of ${n(p.allowanceToday)} emails used in the last 24 hours${p.inSendWindow ? '' : ' · outside sending hours'}` : p.ready.problems[0]}</div>
    </button>
  );
}

function AddProduct({ onClose, onDone }) {
  const { ws } = useApp(); const toast = useToast();
  const [f, setF] = useState({ name: '', url: '' }); const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); try { const r = await api.post('/campaigns/products', { workspaceId: ws.id, ...f }); toast(`${r.product.name} added — finish its sender settings`); onDone(r.product.id); } catch (e) { toast(e.message, 'error'); setBusy(false); } };
  return (<Modal title="Add a product" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.name} onClick={save}>Add product</button></>}>
    <label className="field"><span className="lbl">Product name</span><input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="ApexPredict" /></label>
    <label className="field"><span className="lbl">Website</span><input type="url" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://apexpredict.com" /><span className="hint">Links to this site get campaign tracking (UTM) tags, and its sign-up forms may post to ForxFlow.</span></label>
  </Modal>);
}

// ---------------- product page ----------------
export function ProductPage() {
  const { id } = useParams();
  const { ws } = useApp();
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') || 'results';
  const { data, reload } = useLoad(() => api.get(`/campaigns/products/${id}`), [id]);
  const canEdit = ['owner', 'admin', 'editor'].includes(ws.role);
  if (!data) return <div className="page"><div className="empty">Loading…</div></div>;
  const p = data.product;
  return (
    <div className="page cmp">
      <Link to="/app/campaigns" className="back"><ArrowLeft size={15} /> Campaigns</Link>
      <div className="page-head"><div><h1>{p.name}</h1><p>{p.url ? <a href={p.url} target="_blank" rel="noreferrer">{p.url}</a> : 'No website set'} · sends as {p.settings.fromEmail ? `${p.settings.fromName || ''} <${p.settings.fromEmail}>` : '— not set —'}</p></div>
        {!p.ready.ok && <div className="callout warn small" style={{ margin: 0, maxWidth: 380 }}><b>Before you can send</b><ul>{p.ready.problems.map((x) => <li key={x}>{x}</li>)}</ul></div>}</div>
      <SendingProblems productId={p.id} onChange={tab === 'results' ? reload : undefined} />
      <div className="tabs" role="tablist">{[['results', 'Results'], ['settings', 'Sender & rules'], ['connect', 'Connect your app']].map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setSp({ tab: k })}>{l}</button>)}</div>
      {tab === 'results' && <Results data={data} />}
      {tab === 'settings' && <ProductSettings p={p} canEdit={canEdit} onSaved={reload} />}
      {tab === 'connect' && <ConnectApp p={p} canEdit={canEdit} onChanged={reload} />}
    </div>
  );
}

function Results({ data }) {
  const s = data.stats; const nav = useNavigate();
  const max = Math.max(1, ...data.series.map((d) => d.sent));
  return (<>
    <div className="stat-strip six">
      <div><b>{n(s.sent)}</b><span>Delivered emails</span></div>
      <div><b>{pct(s.rates.open)}</b><span>Opened <i title="Apple Mail opens emails automatically, so treat opens as a rough signal">ⓘ</i></span></div>
      <div><b>{pct(s.rates.click)}</b><span>Clicked</span></div>
      <div><b>{n(s.replied)}</b><span>Replied</span></div>
      <div><b>{n(s.attributedConversions)}</b><span>Sign-ups from email</span></div>
      <div><b>{pct(s.rates.unsubscribe)}</b><span>Unsubscribed</span></div>
    </div>
    <div className="panel pad">
      <div className="spread"><h2 className="h2">Last 30 days</h2><span className="legend small"><i className="lg-sent" /> sent <i className="lg-click" /> clicked <i className="lg-conv" /> sign-ups</span></div>
      <div className="chart" role="img" aria-label="Emails sent, clicks and sign-ups per day for the last 30 days">
        {data.series.map((d) => (<div key={d.date} className="col" title={`${d.date}: ${d.sent} sent, ${d.clicked} clicked, ${d.conversions} sign-ups`}>
          <span className="bar" style={{ height: `${(d.sent / max) * 100}%` }}><span className="clk" style={{ height: `${d.sent ? (d.clicked / d.sent) * 100 : 0}%` }} /></span>
          {d.conversions > 0 && <span className="dot">{d.conversions}</span>}</div>))}
      </div>
      <div className="spread small muted"><span>{data.series[0]?.date}</span><span>Bounces {pct(s.rates.bounce)} · Spam reports {pct(s.rates.complaint)} {data.product.problem ? <span className="badge error">Cannot send</span> : <Health s={s} />}</span><span>{data.series.at(-1)?.date}</span></div>
    </div>
    <div className="panel" style={{ marginTop: 16 }}>
      <div className="panel-h"><h2 className="h2">Sequences</h2></div>
      {!data.sequences.length ? <div className="empty compact"><p>No sequences yet. Create one from the Sequences tab.</p></div> :
        <div className="table-wrap"><table className="t"><thead><tr><th>Sequence</th><th>Status</th><th>In progress</th><th>Sent</th><th>Opened</th><th>Clicked</th><th>Sign-ups</th></tr></thead><tbody>
          {data.sequences.map((q) => <tr key={q.id} className="clickable" onClick={() => nav(`/app/campaigns/sequences/${q.id}`)}><td><b>{q.name}</b></td><td><SeqStatus s={q.status} problem={data.product.problem} /></td><td>{n(q.enrollments.active)}</td><td>{n(q.stats.sent)}</td>
            <td>{q.stats.sent ? pct((q.stats.opened / q.stats.sent) * 100) : '—'}</td><td>{q.stats.sent ? pct((q.stats.clicked / q.stats.sent) * 100) : '—'}</td><td>{n(q.conversions)}</td></tr>)}</tbody></table></div>}
    </div>
    <div className="panel" style={{ marginTop: 16 }}><div className="panel-h"><h2 className="h2">Recent activity</h2></div>
      {!data.recent.length ? <div className="empty compact"><p>Activity appears here when people sign up, click, reply or unsubscribe.</p></div> :
        <ul className="activity">{data.recent.map((e, i) => <li key={i}><span className={`ev ev-${e.type}`}>{EV[e.type] || e.type}</span><span>{e.email || '—'}</span><span className="muted small">{ago(e.at)}</span></li>)}</ul>}</div>
  </>);
}
export const EV = { signup: 'Signed up', activated: 'Activated', subscribed: 'Became paying', churned: 'Churned', click: 'Clicked', open: 'Opened', reply: 'Replied', unsubscribe: 'Unsubscribed', bounce: 'Bounced', complaint: 'Spam report', form_submit: 'Form sign-up', confirmed: 'Confirmed opt-in', enrolled: 'Started sequence', stage_changed: 'Stage changed', subscribed_list: 'Added to list', pending_confirmation: 'Awaiting confirmation', soft_bounce: 'Soft bounce', send_failed: 'Send failed', cannot_send: 'Sending stopped working', sending_restored: 'Sending works again' };
export const SeqStatus = ({ s, problem }) => (s === 'active' && problem) ? <span className="badge error" title={problem.error}>Cannot send</span> : <span className={`badge ${{ active: 'ok', paused: 'warn', draft: 'plain', archived: 'plain' }[s]}`}>{{ active: 'Active', paused: 'Paused', draft: 'Draft', archived: 'Archived' }[s]}</span>;

function ProductSettings({ p, canEdit, onSaved }) {
  const { ws } = useApp(); const toast = useToast();
  const { data: ov } = useLoad(() => api.get(`/campaigns/overview?workspaceId=${ws.id}`), [ws.id]);
  const [s, setS] = useState({ ...p.settings, name: p.name, url: p.url || '' });
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setS((x) => ({ ...x, [k]: v }));
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const save = async () => {
    setBusy(true);
    try { const { name, url, ...settings } = s; await api.patch(`/campaigns/products/${p.id}`, { name, url, settings }); toast('Saved'); onSaved(); } catch (e) { toast(e.message, 'error'); }
    setBusy(false);
  };
  const testAlert = async () => { try { await api.post(`/campaigns/products/${p.id}/test-alert`); toast('Test alert sent to Mattermost'); } catch (e) { toast(e.message, 'error'); } };
  const [checking, setChecking] = useState(false);
  const checkReplies = async () => {
    setChecking(true);
    try {
      const r = await api.post(`/campaigns/products/${p.id}/check-replies`);
      toast(`Looked at ${n(r.checked)} new ${r.checked === 1 ? 'email' : 'emails'}: ${n(r.replies)} ${r.replies === 1 ? 'reply' : 'replies'}, ${n(r.automatic)} automatic${r.waiting ? `. ${n(r.waiting)} older emails are still to be checked` : ''}`);
    } catch (e) { toast(e.message, 'error'); }
    setChecking(false); onSaved();
  };
  return (<fieldset disabled={!canEdit} className="settings-grid">
    <section className="panel pad">
      <h2 className="h2">Who it comes from</h2>
      <div className="row2"><label className="field"><span className="lbl">Product name</span><input value={s.name} onChange={(e) => set('name', e.target.value)} /></label>
        <label className="field"><span className="lbl">Website</span><input value={s.url} onChange={(e) => set('url', e.target.value)} placeholder="https://" /></label></div>
      <label className="field"><span className="lbl">Send with</span>
        <select value={s.senderConnectionId} onChange={(e) => set('senderConnectionId', e.target.value)}><option value="">Choose a connection…</option>
          {(ov?.senders || []).map((c) => <option key={c.id} value={c.id}>{c.name} — {{ aws: 'Amazon SES', smtp: 'SMTP', resend: 'Resend' }[c.connector]}</option>)}</select>
        <span className="hint">Amazon SES through the server's IAM role is the recommended choice. Add the connection under Connections → AWS, SMTP or Resend.</span></label>
      <div className="row2"><label className="field"><span className="lbl">From name</span><input value={s.fromName} onChange={(e) => set('fromName', e.target.value)} placeholder="Godwill at ApexPredict" /></label>
        <label className="field"><span className="lbl">From address</span><input value={s.fromEmail} onChange={(e) => set('fromEmail', e.target.value)} placeholder="hello@mail.apexpredict.com" /></label></div>
      <label className="field"><span className="lbl">Replies go to</span><input value={s.replyTo} onChange={(e) => set('replyTo', e.target.value)} placeholder="Same as From" /></label>
      <label className="field"><span className="lbl">Watch this mailbox for replies</span>
        <select value={s.replyConnectionId} onChange={(e) => set('replyConnectionId', e.target.value)}><option value="">None. I'll mark replies by hand</option>
          {(ov?.mailboxes || []).map((c) => <option key={c.id} value={c.id}>{c.name}{c.account ? ` (${c.account})` : ''}</option>)}</select>
        <span className="hint">Pick the Google connection of the mailbox that receives mail for {s.replyTo || s.fromEmail || 'the address above'}. When someone answers, their follow-ups stop within about 2 minutes. Out-of-office messages don't count. ForxFlow looks at who wrote and the subject, never the text.</span></label>
      {p.settings.replyConnectionId && <div className="row wrap" style={{ marginBottom: 12 }}>
        <span className="small muted">{p.replyCheck?.failing ? `Not working: ${p.replyCheck.error}` : p.replyCheck?.checkedAt ? `Watching ${p.replyCheck.address || 'the mailbox'}. Last checked ${ago(p.replyCheck.checkedAt)}.` : 'Not checked yet.'}</span>
        {canEdit && <button type="button" className="btn sm" onClick={checkReplies} disabled={checking || s.replyConnectionId !== p.settings.replyConnectionId}>{checking ? 'Checking…' : 'Check now'}</button>}</div>}
      <label className="field"><span className="lbl">Postal address (shown in every email)</span><input value={s.postalAddress} onChange={(e) => set('postalAddress', e.target.value)} placeholder="Street, City, Country" /><span className="hint">Required by US CAN-SPAM for marketing email.</span></label>
      <div className="row2"><label className="field"><span className="lbl">Company name in footer</span><input value={s.companyName} onChange={(e) => set('companyName', e.target.value)} /></label>
        <label className="field"><span className="lbl">Brand colour</span><input type="color" value={s.brandColor} onChange={(e) => set('brandColor', e.target.value)} /></label></div>
    </section>
    <section className="panel pad">
      <h2 className="h2">How much and when</h2>
      <div className="row2"><label className="field"><span className="lbl">Daily limit</span><input type="number" min="1" value={s.dailyLimit} onChange={(e) => set('dailyLimit', Number(e.target.value))} /></label>
        <label className="field"><span className="lbl">Time zone</span><input value={s.timezone} onChange={(e) => set('timezone', e.target.value)} placeholder="Africa/Lagos" /></label></div>
      <label className="row small" style={{ marginBottom: 6 }}><input type="checkbox" checked={s.warmup.enabled} onChange={(e) => set('warmup', { ...s.warmup, enabled: e.target.checked })} /> Warm up a new sending domain gradually</label>
      {s.warmup.enabled && <p className="hint" style={{ marginTop: 0 }}>Starts at <input className="inline-num" type="number" value={s.warmup.start} onChange={(e) => set('warmup', { ...s.warmup, start: Number(e.target.value) })} /> emails a day and grows <input className="inline-num" type="number" value={s.warmup.growthPct} onChange={(e) => set('warmup', { ...s.warmup, growthPct: Number(e.target.value) })} />% each day until it reaches the daily limit. Today: {p.allowanceToday}.</p>}
      <div className="field"><span className="lbl">Sending hours</span>
        <div className="row"><select value={s.sendWindow.start} onChange={(e) => set('sendWindow', { ...s.sendWindow, start: Number(e.target.value) })} aria-label="From hour">{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}</select>
          <span>to</span><select value={s.sendWindow.end} onChange={(e) => set('sendWindow', { ...s.sendWindow, end: Number(e.target.value) })} aria-label="To hour">{Array.from({ length: 24 }, (_, h) => <option key={h + 1} value={h + 1}>{String(h + 1).padStart(2, '0')}:00</option>)}</select></div>
        <div className="row wrap" style={{ marginTop: 8 }}>{days.map((d, i) => <button type="button" key={d} className={`chip ${s.sendWindow.days.includes(i) ? 'on' : ''}`} aria-pressed={s.sendWindow.days.includes(i)} onClick={() => set('sendWindow', { ...s.sendWindow, days: s.sendWindow.days.includes(i) ? s.sendWindow.days.filter((x) => x !== i) : [...s.sendWindow.days, i].sort() })}>{d}</button>)}</div></div>
      <h3 className="h3">Tracking and safety</h3>
      <label className="row small"><input type="checkbox" checked={s.trackClicks} onChange={(e) => set('trackClicks', e.target.checked)} /> Track clicks and add campaign (UTM) tags to links to {s.url ? new URL(s.url).host : 'your site'}</label>
      <label className="row small"><input type="checkbox" checked={s.trackOpens} onChange={(e) => set('trackOpens', e.target.checked)} /> Track opens (approximate — Apple Mail pre-loads images)</label>
      <label className="row small"><input type="checkbox" checked={s.doubleOptIn} onChange={(e) => set('doubleOptIn', e.target.checked)} /> Website sign-ups must confirm by email (double opt-in)</label>
      <label className="field" style={{ marginTop: 12 }}><span className="lbl">Test mode: send everything to</span><input value={s.testRecipient} onChange={(e) => set('testRecipient', e.target.value)} placeholder="Leave blank to send for real" /><span className="hint">While set, every email goes to this address instead, marked [TEST], and doesn't count in results. Use it on staging.</span></label>
      <h3 className="h3">If it cannot send, tell us in Mattermost</h3>
      <div className="row2"><label className="field"><span className="lbl">Mattermost connection</span>
        <select value={s.alertConnectionId} onChange={(e) => set('alertConnectionId', e.target.value)}><option value="">No alerts</option>
          {(ov?.alertConnections || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="field"><span className="lbl">Alert channel</span><input value={s.alertChannel} onChange={(e) => set('alertChannel', e.target.value)} placeholder="webforx/alerts" /></label></div>
      <p className="hint" style={{ marginTop: 0 }}>Use team/channel from the Mattermost address bar. One alert is sent per outage, and another when sending works again.</p>
      {canEdit && <div className="row wrap"><button className="btn primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button>
        <button type="button" className="btn" onClick={testAlert} disabled={busy || !p.settings.alertConnectionId || !p.settings.alertChannel}>Send a test alert</button></div>}
    </section>
  </fieldset>);
}

function ConnectApp({ p, canEdit, onChanged }) {
  const toast = useToast();
  const [secret, setSecret] = useState(null);
  const [resend, setResend] = useState('');
  const rotate = async () => { if (!window.confirm('Create a new event secret? Your apps stop working until you update them with it.')) return; try { const r = await api.post(`/campaigns/products/${p.id}/rotate-secret`, {}); setSecret(r.eventSecret); } catch (e) { toast(e.message, 'error'); } };
  const saveResend = async () => { try { await api.patch(`/campaigns/products/${p.id}`, { resendWebhookSecret: resend }); setResend(''); toast('Resend signing secret saved'); onChanged(); } catch (e) { toast(e.message, 'error'); } };
  const e = p.endpoints;
  const node = `// Node.js — call when someone signs up, activates or pays\nimport crypto from 'node:crypto';\nconst body = JSON.stringify({ type: 'signup', email: user.email, first_name: user.firstName, attributes: { plan: user.plan } });\nconst ts = Math.floor(Date.now() / 1000);\nconst sig = crypto.createHmac('sha256', process.env.FORXFLOW_EVENT_SECRET).update(\`\${ts}.\${body}\`).digest('hex');\nawait fetch('${e.events}', { method: 'POST', body,\n  headers: { 'content-type': 'application/json', 'x-forxflow-timestamp': String(ts), 'x-forxflow-signature': \`sha256=\${sig}\` } });`;
  const py = `# Python\nimport hmac, hashlib, json, time, os, requests\nbody = json.dumps({"type": "activated", "email": user.email})\nts = str(int(time.time()))\nsig = hmac.new(os.environ["FORXFLOW_EVENT_SECRET"].encode(), f"{ts}.{body}".encode(), hashlib.sha256).hexdigest()\nrequests.post("${e.events}", data=body, headers={"content-type": "application/json", "x-forxflow-timestamp": ts, "x-forxflow-signature": f"sha256={sig}"}, timeout=5)`;
  const form = `<form action="${e.form}" method="post">\n  <input type="email" name="email" required placeholder="you@example.com">\n  <input type="text" name="first_name" placeholder="First name">\n  <input type="text" name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">\n  <label><input type="checkbox" name="consent" value="on" required> Email me news about ${p.name}. I can unsubscribe any time.</label>\n  <input type="hidden" name="redirect" value="${p.url || 'https://your-site'}/thanks">\n  <button>Join</button>\n</form>`;
  return (<div className="connect-grid">
    <section className="panel pad">
      <h2 className="h2">1 · Tell ForxFlow when people sign up</h2>
      <p className="small muted">Your app sends a signed event. ForxFlow moves the person's stage (signup → trial, activated or subscribed → active, churned), stops nurture emails once they convert, starts onboarding sequences and credits the email they clicked.</p>
      <CopyRow value={e.events} label="events URL" />
      <div className="row" style={{ margin: '10px 0' }}><KeyRound size={15} /><span className="small">Event secret: {secret ? <code className="secret">{secret}</code> : <code>{p.eventSecretHint}</code>}</span>
        {canEdit && <button className="btn sm" onClick={rotate}>{secret ? 'Rotate again' : 'Create a new secret'}</button>}</div>
      {secret && <div className="callout warn small">Copy it now and store it in AWS Secrets Manager (or your app's secret store) as <code>FORXFLOW_EVENT_SECRET</code>. It won't be shown again.</div>}
      <p className="small muted">The secret was shown once when the product was created. If you didn't save it, create a new one.</p>
      <Snippet code={node} /><Snippet code={py} />
    </section>
    <SimulateEvent p={p} canEdit={canEdit} />
    <section className="panel pad">
      <h2 className="h2">2 · Collect sign-ups on your website</h2>
      <p className="small muted">Paste this form into any page on {(p.settings.allowedOrigins || []).join(', ') || 'your site (set the website on Sender & rules)'}. It includes a hidden spam trap and a required consent box{p.settings.doubleOptIn ? ', and people confirm by email before they get anything' : ''}.</p>
      <Snippet code={form} />
    </section>
    <section className="panel pad">
      <h2 className="h2">3 · Bounces and spam reports</h2>
      <p className="small muted">So ForxFlow stops emailing addresses that bounce or complain — this protects your domain's reputation.</p>
      <h3 className="h3">Amazon SES</h3>
      <ol className="small steps"><li>SES → Configuration sets → create one with an event destination: <b>Amazon SNS</b>, events <b>Bounce</b> and <b>Complaint</b>.</li><li>Subscribe this HTTPS URL to the SNS topic (ForxFlow confirms the subscription automatically):</li></ol>
      <CopyRow value={e.sesWebhook} label="SES/SNS webhook URL" />
      <p className="hint">Then put the configuration set name in Sender & rules → it's sent with every email.</p>
      <h3 className="h3">Resend</h3>
      <ol className="small steps"><li>Resend → Webhooks → add this URL with events <b>email.bounced</b> and <b>email.complained</b>.</li><li>Paste the webhook's signing secret below.</li></ol>
      <CopyRow value={e.resendWebhook} label="Resend webhook URL" />
      {canEdit && <div className="row" style={{ marginTop: 8 }}><input type="password" value={resend} onChange={(ev) => setResend(ev.target.value)} placeholder={p.hasResendSecret ? 'Saved — paste to replace' : 'whsec_…'} aria-label="Resend signing secret" /><button className="btn" disabled={!resend} onClick={saveResend}>Save</button></div>}
    </section>
  </div>);
}
// Lets you test the app → ForxFlow link before writing any code in your app.
function SimulateEvent({ p, canEdit }) {
  const toast = useToast();
  const [f, setF] = useState({ type: 'signup', email: '' });
  const [out, setOut] = useState(null);
  if (!canEdit) return null;
  const send = async () => { try { const r = await api.post(`/campaigns/products/${p.id}/events`, f); setOut(r); toast(`Recorded: ${f.email} is now ${r.stage || 'unchanged'}`); } catch (e) { toast(e.message, 'error'); } };
  return (<section className="panel pad">
    <h2 className="h2">Try it: simulate an app event</h2>
    <p className="small muted">Pretend {p.name} just told ForxFlow about a user — no code needed. Use a test address; the contact is created if new (as a customer of {p.name}).</p>
    <div className="row wrap">
      <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} aria-label="Event type" style={{ width: 'auto' }}>{['signup', 'activated', 'subscribed', 'churned'].map((t) => <option key={t} value={t}>{t}</option>)}</select>
      <input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="test-user@example.com" aria-label="Email of the user" style={{ flex: 1, minWidth: 200 }} />
      <button className="btn" disabled={!f.email} onClick={send}>Send event</button>
    </div>
    {out && <p className="small" style={{ marginTop: 8 }}>Stage: <b>{out.stage}</b>{out.attribution ? ` · credited to an email (${out.attribution.via})` : ' · no recent campaign email to credit'}{out.enrolledIn?.length ? ` · started ${out.enrolledIn.length} sequence(s)` : ''}</p>}
  </section>);
}

function Snippet({ code }) {
  const toast = useToast();
  return <div className="snippet"><button className="btn ghost sm icon" aria-label="Copy code" onClick={() => { navigator.clipboard?.writeText(code); toast('Copied'); }}><Copy size={14} /></button><pre><code>{code}</code></pre></div>;
}

// ---------------- contacts ----------------
function Contacts({ products, canEdit }) {
  const { ws } = useApp();
  const [q, setQ] = useState(''); const [productId, setProductId] = useState(''); const [stage, setStage] = useState(''); const [status, setStatus] = useState('');
  const [modal, setModal] = useState(null); const [open, setOpen] = useState(null);
  const qs = new URLSearchParams({ workspaceId: ws.id, ...(q ? { q } : {}), ...(productId ? { productId } : {}), ...(productId && stage ? { stage } : {}), ...(productId && status ? { status } : {}), limit: '200' });
  const { data, reload } = useLoad(() => api.get(`/campaigns/contacts?${qs}`), [qs.toString()]);
  const isAdmin = ['owner', 'admin'].includes(ws.role);
  return (<>
    <div className="toolbar">
      <div className="search"><Search size={15} /><input type="search" placeholder="Search name, email or company" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search contacts" /></div>
      <select value={productId} onChange={(e) => setProductId(e.target.value)} aria-label="Product"><option value="">All products</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      {productId && <select value={stage} onChange={(e) => setStage(e.target.value)} aria-label="Stage"><option value="">Any stage</option>{Object.entries(STAGE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}
      {productId && <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">Any status</option><option value="subscribed">Subscribed</option><option value="pending">Awaiting confirmation</option><option value="unsubscribed">Unsubscribed</option></select>}
      <span className="grow" />
      {isAdmin && <a className="btn" href={`/api/v1/campaigns/contacts/export?workspaceId=${ws.id}`}><Download size={15} /> Export</a>}
      {canEdit && <button className="btn" onClick={() => setModal('import')} disabled={!products.length}><Upload size={15} /> Import CSV</button>}
      {canEdit && <button className="btn primary" onClick={() => setModal('add')} disabled={!products.length}><Plus size={15} /> Add contact</button>}
    </div>
    {!products.length && <div className="callout small">Add a product first — every contact joins a product's list with a reason you may email them.</div>}
    <div className="panel">
      {data && !data.contacts.length ? <div className="empty"><h3>No contacts {q || productId ? 'match' : 'yet'}</h3><p>Import a CSV, embed the sign-up form, or let your apps send sign-up events.</p></div> :
        <div className="table-wrap"><table className="t"><thead><tr><th>Contact</th><th>Products</th><th>Tags</th><th>Last activity</th></tr></thead><tbody>
          {(data?.contacts || []).map((c) => {
            const fullName = [c.firstName, c.lastName].filter(Boolean).join(' ');
            const subLine = fullName ? [c.email, c.company].filter(Boolean).join(' · ') : (c.company || '');
            return (
              <tr key={c.id} className="clickable" onClick={() => setOpen(c.id)}>
                <td><b>{fullName || c.email}</b>{subLine && <div className="small muted">{subLine}</div>}</td>
                <td>{c.suppressed ? <span className="badge error">Do not email · {c.suppressed.reason}</span> : c.memberships.map((m) => <span key={m.productId} className={`badge plain mem ${m.status}`} title={`${BASIS[m.consentBasis]?.label}${m.status !== 'subscribed' ? ` · ${m.status}` : ''}`}>{m.productName} · {STAGE_LABEL[m.stage]}{m.status === 'unsubscribed' ? ' · unsubscribed' : m.status === 'pending' ? ' · unconfirmed' : ''}</span>)}</td>
                <td>{c.tags.slice(0, 4).map((t) => <span key={t} className="tag">{t}</span>)}</td>
                <td className="small muted">{ago(c.lastActivityAt || c.updatedAt)}</td></tr>
            );
          })}</tbody></table></div>}
      {data && data.total > data.contacts.length && <p className="small muted" style={{ padding: '10px 14px' }}>Showing {data.contacts.length} of {n(data.total)} — search or filter to narrow down.</p>}
    </div>
    {modal === 'import' && <ImportContacts products={products} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
    {modal === 'add' && <AddContact products={products} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
    {open && <ContactDrawer id={open} products={products} canEdit={canEdit} onClose={() => setOpen(null)} onChanged={reload} />}
  </>);
}

function BasisPicker({ value, onChange }) {
  return <fieldset className="basis"><legend className="lbl">Why may you email them?</legend>{Object.entries(BASIS).map(([k, b]) => <label key={k} className={`basis-opt ${value === k ? 'on' : ''}`}><input type="radio" name="basis" value={k} checked={value === k} onChange={() => onChange(k)} /><span><b>{b.label}</b><span className="small muted">{b.help}</span></span></label>)}</fieldset>;
}

function ImportContacts({ products, onClose, onDone }) {
  const { ws } = useApp(); const toast = useToast();
  const [f, setF] = useState({ productId: products[0]?.id || '', consentBasis: '', consentSource: '', tags: '', csv: '' });
  const [result, setResult] = useState(null); const [busy, setBusy] = useState(false);
  const rows = useMemo(() => Math.max(0, f.csv.trim().split(/\r?\n/).length - 1), [f.csv]);
  const onFile = async (file) => { if (!file) return; if (file.size > 10 * 1024 * 1024) { toast('That file is over 10 MB — split it', 'error'); return; } const t = await file.text(); setF((x) => ({ ...x, csv: t })); };
  const run = async () => { setBusy(true); try { const r = await api.post('/campaigns/contacts/import', { workspaceId: ws.id, productId: f.productId, consentBasis: f.consentBasis, consentSource: f.consentSource, tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean), csv: f.csv }); setResult(r); } catch (e) { toast(e.message, 'error'); } setBusy(false); };
  return (<Modal title="Import contacts" wide onClose={onClose} footer={result ? <button className="btn primary" onClick={onDone}>Done</button> : <><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.csv || !f.consentBasis || !f.productId} onClick={run}>{busy ? 'Importing…' : `Import ${rows || ''} contacts`}</button></>}>
    {result ? (<div><p><b>{result.created}</b> new contacts, <b>{result.updated}</b> updated, <b>{result.addedToProduct}</b> added to the list.</p>
      {result.skipped.length > 0 && <><p className="small">Skipped {result.skipped.length}:</p><ul className="small">{result.skipped.slice(0, 20).map((s) => <li key={s.row}>Row {s.row}{s.email ? ` (${s.email})` : ''}: {s.reason}</li>)}</ul></>}</div>) : (<div className="import-grid">
      <div>
        <label className="field"><span className="lbl">Add them to</span><select value={f.productId} onChange={(e) => setF({ ...f, productId: e.target.value })}>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <BasisPicker value={f.consentBasis} onChange={(v) => setF({ ...f, consentBasis: v })} />
        <label className="field"><span className="lbl">Where did this list come from?</span><input value={f.consentSource} onChange={(e) => setF({ ...f, consentSource: e.target.value })} placeholder="e.g. Lagos Tech Fest sign-up sheet, Nov 2026" /><span className="hint">Kept as your consent record.</span></label>
        <label className="field"><span className="lbl">Tags for everyone (optional)</span><input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} placeholder="event-2026, ngo" /></label>
      </div>
      <div>
        <label className="field"><span className="lbl">CSV file</span><input type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.target.files?.[0])} /></label>
        <label className="field"><span className="lbl">…or paste</span><textarea className="code" rows={10} value={f.csv} onChange={(e) => setF({ ...f, csv: e.target.value })} placeholder={'email,first_name,company,tags\nada@acme.io,Ada,Acme,ngo|vip'} spellCheck={false} /></label>
        <p className="hint">Needs an <code>email</code> column. Recognised: first_name, last_name, company, title, phone, country, tags (separate with |), stage. Other columns are kept as attributes you can use in emails, e.g. {'{{ attributes.plan }}'}.</p>
      </div></div>)}
  </Modal>);
}

function AddContact({ products, onClose, onDone }) {
  const { ws } = useApp(); const toast = useToast();
  const [f, setF] = useState({ email: '', firstName: '', lastName: '', company: '', productId: products[0]?.id || '', consentBasis: '', stage: 'lead', tags: '' });
  const save = async () => { try { await api.post('/campaigns/contacts', { workspaceId: ws.id, email: f.email, first_name: f.firstName, last_name: f.lastName, company: f.company, productId: f.productId, consentBasis: f.consentBasis, stage: f.stage, tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean) }); toast('Contact saved'); onDone(); } catch (e) { toast(e.message, 'error'); } };
  return (<Modal title="Add contact" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.email || !f.consentBasis} onClick={save}>Save contact</button></>}>
    <label className="field"><span className="lbl">Email</span><input type="email" autoFocus value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
    <div className="row2"><label className="field"><span className="lbl">First name</span><input value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} /></label><label className="field"><span className="lbl">Last name</span><input value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} /></label></div>
    <label className="field"><span className="lbl">Company</span><input value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} /></label>
    <div className="row2"><label className="field"><span className="lbl">Product</span><select value={f.productId} onChange={(e) => setF({ ...f, productId: e.target.value })}>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label className="field"><span className="lbl">Stage</span><select value={f.stage} onChange={(e) => setF({ ...f, stage: e.target.value })}>{Object.entries(STAGE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label></div>
    <BasisPicker value={f.consentBasis} onChange={(v) => setF({ ...f, consentBasis: v })} />
    <label className="field"><span className="lbl">Tags</span><input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} placeholder="vip, lagos" /></label>
  </Modal>);
}

function ContactDrawer({ id, products, canEdit, onClose, onChanged }) {
  const toast = useToast();
  const { data, reload } = useLoad(() => api.get(`/campaigns/contacts/${id}`), [id]);
  const [addTo, setAddTo] = useState({ productId: '', consentBasis: '' });
  const act = async (fn, msg) => { try { await fn(); toast(msg); reload(); onChanged(); } catch (e) { toast(e.message, 'error'); } };
  if (!data) return <aside className="drawer" aria-label="Contact"><div className="empty">Loading…</div></aside>;
  const c = data.contact;
  const notIn = products.filter((p) => !c.memberships.some((m) => m.productId === p.id));
  return (<>
    <div className="drawer-bg" onClick={onClose} />
    <aside className="drawer" aria-label={`Contact ${c.email}`}>
      <div className="spread"><div><h2 className="h2">{[c.firstName, c.lastName].filter(Boolean).join(' ') || c.email}</h2><div className="small muted">{c.email}{c.company ? ` · ${c.title ? `${c.title}, ` : ''}${c.company}` : ''}</div></div><button className="btn ghost icon" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
      {c.suppressed && <div className="callout warn small"><b>On the do-not-email list</b> ({c.suppressed.reason}, {ago(c.suppressed.at)}). No product can email this address.</div>}
      <h3 className="h3">Products</h3>
      {c.memberships.map((m) => <div key={m.productId} className="mem-row">
        <div><b>{m.productName}</b><div className="small muted"><ShieldCheck size={12} /> {BASIS[m.consentBasis]?.label}{m.consentSource ? ` — ${m.consentSource}` : ''}{m.consentAt ? `, ${new Date(m.consentAt).toLocaleDateString()}` : ''}</div></div>
        <div className="row">{m.status !== 'subscribed' && <span className="badge plain">{m.status === 'pending' ? 'Awaiting confirmation' : 'Unsubscribed'}</span>}
          <select value={m.stage} disabled={!canEdit} aria-label={`Stage in ${m.productName}`} onChange={(e) => act(() => api.patch(`/campaigns/contacts/${c.id}`, { productId: m.productId, stage: e.target.value }), 'Stage updated')}>{Object.entries(STAGE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {canEdit && m.status === 'subscribed' && <button className="btn sm" title="Stops their follow-ups for this product" onClick={() => act(() => api.post(`/campaigns/contacts/${c.id}/replied`, { productId: m.productId }), 'Marked as replied. Follow-ups stopped')}>Replied</button>}
          {canEdit && m.status === 'subscribed' && <button className="btn sm" onClick={() => act(() => api.post(`/campaigns/contacts/${c.id}/unsubscribe`, { productId: m.productId }), 'Unsubscribed')}>Unsubscribe</button>}</div></div>)}
      {canEdit && notIn.length > 0 && <details className="add-mem"><summary className="small">Add to another product</summary>
        <select value={addTo.productId} onChange={(e) => setAddTo({ ...addTo, productId: e.target.value })}><option value="">Choose…</option>{notIn.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <BasisPicker value={addTo.consentBasis} onChange={(v) => setAddTo({ ...addTo, consentBasis: v })} />
        <button className="btn sm" disabled={!addTo.productId || !addTo.consentBasis} onClick={() => act(() => api.patch(`/campaigns/contacts/${c.id}`, addTo), 'Added')}>Add</button></details>}
      {data.enrollments.length > 0 && <><h3 className="h3">Sequences</h3><ul className="plain-list small">{data.enrollments.map((e) => <li key={e.sequenceId}><Link to={`/app/campaigns/sequences/${e.sequenceId}`}>{e.name}</Link> — {e.status === 'active' ? `email ${e.step + 1} ${e.nextAt ? ago(e.nextAt).replace(' ago', '') : ''}` : e.status}{e.stopReason ? ` (${stopReason(e.stopReason)})` : ''}</li>)}</ul></>}
      <h3 className="h3">Timeline</h3>
      <ul className="activity">{data.timeline.map((e, i) => <li key={i}><span className={`ev ev-${e.type}`}>{EV[e.type] || e.type}</span><span className="small">{[e.product, e.sequence].filter(Boolean).join(' · ')}{e.data?.url ? ` · ${e.data.url.replace(/\?.*/, '')}` : ''}{e.data?.to ? ` → ${STAGE_LABEL[e.data.to]}` : ''}</span><span className="muted small">{ago(e.at)}</span></li>)}</ul>
      {canEdit && <div className="danger-zone"><button className="btn sm danger" onClick={() => { if (window.confirm(`Erase ${c.email}? This deletes their data (right to erasure). Their address stays on the do-not-email list so they are never contacted again.`)) act(async () => { await api.del(`/campaigns/contacts/${c.id}`); onClose(); }, 'Contact erased'); }}>Erase this person</button></div>}
    </aside>
  </>);
}

// ---------------- sequences list ----------------
function SequenceList({ products, canEdit }) {
  const { ws } = useApp(); const nav = useNavigate(); const toast = useToast();
  const { data } = useLoad(() => api.get(`/campaigns/sequences?workspaceId=${ws.id}`), [ws.id]);
  const [creating, setCreating] = useState(false);
  const [f, setF] = useState({ productId: '', name: '', kind: 'nurture' });
  const create = async () => {
    const starters = {
      nurture: { settings: { trigger: 'audience', stopOnConversion: true, stopOnReply: true }, audience: { stages: ['lead', 'subscriber'] }, steps: [
        { subject: 'Quick question, {{ first_name | there }}', body: 'Hi {{ first_name | there }},\n\nI\'m reaching out because [Write: why this person, and why now].\n\n[[button: See how it works | PRODUCT_URL]]\n\nBest,\nGodwill', delayHours: 0 },
        { subject: 'Re: quick question', body: 'Hi {{ first_name | there }}, just floating this back up.\n\n[Write: one new reason to reply]', delayHours: 72 },
        { subject: 'Should I close your file?', body: 'Hi {{ first_name | there }}, I don\'t want to clutter your inbox.\n\n[Write: your last question, and how to reach you later]', delayHours: 120 }] },
      onboarding: { settings: { trigger: 'event:signup', stopOnConversion: false, stopOnReply: false, stopOnStages: ['active'] }, audience: {}, steps: [
        { subject: 'Welcome to {{ product_name }} 👋', body: 'Hi {{ first_name | there }},\n\nWelcome! Here is the one thing to do first:\n\n[Write: the first step in your app]\n\n[[button: Get started | PRODUCT_URL]]', delayHours: 0 },
        { subject: 'Did you try this yet?', body: 'Hi {{ first_name | there }}, most people who stick with {{ product_name }} start by [Write: the action that helps new users most].', delayHours: 48 }] },
      winback: { settings: { trigger: 'audience', stopOnConversion: true, stopOnReply: true }, audience: { stages: ['churned'] }, steps: [
        { subject: 'We miss you, {{ first_name | there }}', body: 'Hi {{ first_name | there }}, a lot has changed in {{ product_name }} since you left:\n\n[Write: two or three real improvements]', delayHours: 0 }] },
      broadcast: { settings: { trigger: 'audience' }, audience: {}, steps: [{ subject: '', body: '', delayHours: 0 }] },
    }[f.kind];
    const p = products.find((x) => x.id === f.productId);
    const steps = starters.steps.map((s) => ({ ...s, body: s.body.replace(/PRODUCT_URL/g, p?.url || 'https://') }));
    try { const r = await api.post('/campaigns/sequences', { workspaceId: ws.id, productId: f.productId, name: f.name, ...starters, steps }); nav(`/app/campaigns/sequences/${r.sequence.id}`); } catch (e) { toast(e.message, 'error'); }
  };
  const byId = Object.fromEntries(products.map((p) => [p.id, p]));
  return (<>
    <div className="toolbar"><span className="grow" />{canEdit && <button className="btn primary" disabled={!products.length} onClick={() => { setF({ productId: products[0]?.id, name: '', kind: 'nurture' }); setCreating(true); }}><Plus size={15} /> New sequence</button>}</div>
    <div className="panel">
      {data && !data.sequences.length ? <div className="empty"><h3>No sequences yet</h3><p>A sequence is a series of emails sent with gaps between them — a welcome series, a follow-up for leads, or a one-off announcement.</p></div> :
        <table className="t"><thead><tr><th>Sequence</th><th>Product</th><th>Status</th><th>Starts when</th><th>In progress</th><th>Sent</th><th>Clicked</th></tr></thead><tbody>
          {(data?.sequences || []).map((q) => <tr key={q.id} className="clickable" onClick={() => nav(`/app/campaigns/sequences/${q.id}`)}><td><b>{q.name}</b><div className="small muted">{q.steps.length} email{q.steps.length === 1 ? '' : 's'}</div></td><td>{byId[q.productId]?.name}</td><td><SeqStatus s={q.status} problem={byId[q.productId]?.problem} /></td>
            <td className="small">{triggerLabel(q.settings.trigger)}</td><td>{n(q.enrollments.active)}</td><td>{n(q.stats.sent)}</td><td>{q.stats.sent ? pct((q.stats.clicked / q.stats.sent) * 100) : '—'}</td></tr>)}</tbody></table>}
    </div>
    {creating && <Modal title="New sequence" onClose={() => setCreating(false)} footer={<><button className="btn" onClick={() => setCreating(false)}>Cancel</button><button className="btn primary" disabled={!f.name || !f.productId} onClick={create}>Create draft</button></>}>
      <label className="field"><span className="lbl">Product</span><select value={f.productId} onChange={(e) => setF({ ...f, productId: e.target.value })}>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label className="field"><span className="lbl">Name</span><input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Association leaders — intro" /></label>
      <fieldset className="basis"><legend className="lbl">Start from</legend>{[['nurture', 'Lead follow-up', '3 emails over a week; stops when they sign up or reply.'], ['onboarding', 'Welcome new users', 'Starts when your app sends a sign-up event; stops once they are active.'], ['winback', 'Win back churned users', 'One email to people marked churned.'], ['broadcast', 'One-off announcement', 'A single email to everyone who fits the audience.']].map(([k, l, h]) =>
        <label key={k} className={`basis-opt ${f.kind === k ? 'on' : ''}`}><input type="radio" name="kind" checked={f.kind === k} onChange={() => setF({ ...f, kind: k })} /><span><b>{l}</b><span className="small muted">{h}</span></span></label>)}</fieldset>
    </Modal>}
  </>);
}
export const stopReason = (r = '') => {
  const [k, v] = String(r).split(':');
  return ({ converted: `they ${({ signup: 'signed up', activated: 'activated', subscribed: 'started paying' })[v] || v}`, reached: `they became ${STAGE_LABEL[v] || v}`, replied: 'they replied', unsubscribed: 'they unsubscribed', suppressed: `on the do-not-email list (${v})` })[k] || r;
};
export const triggerLabel = (t = 'audience') => (t === 'audience' ? 'Anyone in the audience' : t === 'manual' ? 'Only when added by hand or a workflow' : `App event: ${t.slice(6)}`);

// ---------------- suppression ----------------
function Suppressions({ canEdit, isAdmin }) {
  const { ws } = useApp(); const toast = useToast();
  const { data, reload } = useLoad(() => api.get(`/campaigns/suppressions?workspaceId=${ws.id}`), [ws.id]);
  const [emails, setEmails] = useState('');
  const add = async () => { try { const r = await api.post('/campaigns/suppressions', { workspaceId: ws.id, emails }); toast(`${r.added} added`); setEmails(''); reload(); } catch (e) { toast(e.message, 'error'); } };
  const remove = async (s) => {
    if (!window.confirm(s.reason === 'complaint' ? `${s.email} reported you as spam. Remove only if they asked you in writing. Continue?` : `Allow emailing ${s.email} again?`)) return;
    try { await api.del(`/campaigns/suppressions/${encodeURIComponent(s.email)}?workspaceId=${ws.id}${s.reason === 'complaint' ? '&confirm=true' : ''}`); reload(); } catch (e) { toast(e.message, 'error'); }
  };
  const label = { unsubscribed: 'Unsubscribed from everything', bounce: 'Hard bounce', complaint: 'Spam report', manual: 'Added by hand', erased: 'Data erased' };
  return (<>
    <p className="small muted">Nobody on this list gets any marketing email from any product in this workspace. ForxFlow adds people automatically when they unsubscribe from everything, an address bounces permanently or someone reports spam.</p>
    {canEdit && <div className="row" style={{ marginBottom: 14 }}><input value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="Add addresses (comma-separated)" aria-label="Addresses to block" /><button className="btn" disabled={!emails} onClick={add}>Add</button></div>}
    <div className="panel">{data && !data.suppressions.length ? <div className="empty compact"><p>The list is empty.</p></div> :
      <table className="t"><thead><tr><th>Email</th><th>Reason</th><th>Since</th><th /></tr></thead><tbody>{(data?.suppressions || []).map((s) => <tr key={s.email}><td>{s.email}</td><td>{label[s.reason] || s.reason}<div className="small muted">{s.detail}</div></td><td className="small muted">{ago(s.created_at)}</td><td>{isAdmin && s.reason !== 'erased' && <button className="btn sm" onClick={() => remove(s)}>Remove</button>}</td></tr>)}</tbody></table>}</div>
  </>);
}

