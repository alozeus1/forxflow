import React, { useEffect, useRef, useState } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Plus, Trash2, Send, Play, Pause, Archive, Copy, ChevronUp, ChevronDown, UserPlus } from 'lucide-react';
import { api, useApp, useLoad, Modal, useToast } from '../lib.jsx';
import { STAGE_LABEL, SeqStatus, SendingProblems, triggerLabel } from './Campaigns.jsx';

const MERGE = [['{{ first_name | there }}', 'First name'], ['{{ company }}', 'Company'], ['{{ product_name }}', 'Product'], ['[[button: Start free | https://]]', 'Button'], ['[link text](https://)', 'Link']];
const EVENTS = ['signup', 'activated', 'subscribed', 'churned', 'form_submit'];

export default function SequenceEditor() {
  const { id } = useParams();
  const { ws, user } = useApp(); const toast = useToast(); const nav = useNavigate();
  const { data, reload } = useLoad(() => api.get(`/campaigns/sequences/${id}`), [id]);
  const { data: prodData } = useLoad(() => (data ? api.get(`/campaigns/products/${data.sequence.productId}`) : Promise.resolve(null)), [data?.sequence.productId]);
  const [seq, setSeq] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [enrolling, setEnrolling] = useState(false);
  useEffect(() => { if (data && !dirty) setSeq(structuredClone(data.sequence)); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const canEdit = ['owner', 'admin', 'editor'].includes(ws.role) && seq?.status !== 'archived';
  if (!seq) return <div className="page"><div className="empty">Loading…</div></div>;
  const product = prodData?.product;
  const set = (patch) => { setSeq((s) => ({ ...s, ...patch })); setDirty(true); };
  const setStep = (i, patch) => set({ steps: seq.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const setAud = (patch) => set({ audience: { ...seq.audience, ...patch } });
  const setSt = (patch) => set({ settings: { ...seq.settings, ...patch } });
  const save = async () => { setBusy(true); try { await api.put(`/campaigns/sequences/${id}`, { name: seq.name, steps: seq.steps, audience: seq.audience, settings: seq.settings }); setDirty(false); toast('Saved'); await reload(); } catch (e) { toast(e.message, 'error'); } setBusy(false); };
  const status = async (s) => {
    if (dirty) await save();
    if (s === 'active' && !window.confirm(seq.settings.trigger === 'audience' ? `Activate? Everyone who fits the audience now (${data.audienceSize}) and later will get these emails, within ${product?.name}'s daily limit and sending hours.` : 'Activate? People will start getting these emails when the trigger happens.')) return;
    if (s === 'archived' && !window.confirm('Archive? Everyone still in progress stops. This cannot be undone (you can duplicate it).')) return;
    try { const r = await api.post(`/campaigns/sequences/${id}/status`, { status: s }); toast(s === 'active' ? `Active${r.enrolled ? ` — ${r.enrolled} people started` : ''}` : s === 'paused' ? 'Paused — nobody gets the next email until you resume' : 'Archived'); reload(); } catch (e) { toast(e.message, 'error'); }
  };
  const test = async () => { if (dirty) await save(); try { const r = await api.post(`/campaigns/sequences/${id}/test`, { stepId: seq.steps[sel].id }); toast(`Test sent to ${r.to}`); } catch (e) { toast(e.message, 'error'); } };
  const dup = async () => { try { const r = await api.post(`/campaigns/sequences/${id}/duplicate`, {}); nav(`/app/campaigns/sequences/${r.sequence.id}`); } catch (e) { toast(e.message, 'error'); } };
  const move = (i, d) => { const s = [...seq.steps]; [s[i], s[i + d]] = [s[i + d], s[i]]; set({ steps: s }); setSel(i + d); };
  const step = seq.steps[sel] || seq.steps[0];
  const trig = seq.settings.trigger || 'audience';
  const funnel = Object.fromEntries((data.funnel || []).map((f) => [f.stepId, f]));
  return (
    <div className="page cmp seq-page">
      <Link to="/app/campaigns?tab=sequences" className="back"><ArrowLeft size={15} /> Sequences</Link>
      <div className="seq-head">
        <div className="grow"><input className="title-input" value={seq.name} readOnly={!canEdit} onChange={(e) => set({ name: e.target.value })} aria-label="Sequence name" />
          <div className="small muted"><SeqStatus s={seq.status} problem={product?.problem} /> {product?.name} · {seq.enrollments.active || 0} in progress · {seq.enrollments.completed || 0} finished · {data.conversions} sign-ups from this sequence</div></div>
        <div className="row wrap">
          {canEdit && <button className="btn" onClick={() => setEnrolling(true)}><UserPlus size={15} /> Add people</button>}
          <button className="btn" onClick={dup}><Copy size={15} /> Duplicate</button>
          {canEdit && seq.status !== 'active' && <button className="btn" onClick={() => status('archived')}><Archive size={15} /> Archive</button>}
          {canEdit && <button className="btn" onClick={save} disabled={!dirty || busy}>{dirty ? 'Save' : 'Saved'}</button>}
          {canEdit && (seq.status === 'active' ? <button className="btn" onClick={() => status('paused')}><Pause size={15} /> Pause</button> : <button className="btn primary" onClick={() => status('active')}><Play size={15} /> {seq.status === 'paused' ? 'Resume' : 'Activate'}</button>)}
        </div>
      </div>
      {product && <SendingProblems productId={product.id} />}
      {product && !product.ready.ok && <div className="callout warn small"><b>{product.name} can't send yet:</b> {product.ready.problems.join(' · ')}. <Link to={`/app/campaigns/products/${product.id}?tab=settings`}>Fix in product settings</Link></div>}

      <div className="seq-grid">
        <aside className="panel pad seq-rules">
          <h2 className="h3" style={{ marginTop: 0 }}>Who gets it</h2>
          <label className="field"><span className="lbl">Starts when</span>
            <select value={trig} disabled={!canEdit} onChange={(e) => setSt({ trigger: e.target.value })}>
              <option value="audience">Anyone in the audience (now and later)</option>
              {EVENTS.map((ev) => <option key={ev} value={`event:${ev}`}>App event: {ev}</option>)}
              <option value="manual">Only when added by hand or a workflow</option>
            </select><span className="hint">{triggerLabel(trig)}</span></label>
          <div className="field"><span className="lbl">Stages</span><div className="row wrap">{Object.entries(STAGE_LABEL).map(([k, l]) => { const on = (seq.audience.stages || []).includes(k); return <button type="button" key={k} disabled={!canEdit} className={`chip ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => setAud({ stages: on ? seq.audience.stages.filter((x) => x !== k) : [...(seq.audience.stages || []), k] })}>{l}</button>; })}</div><span className="hint">None selected = every stage.</span></div>
          <label className="field"><span className="lbl">Has any of these tags</span><input value={(seq.audience.tagsAny || []).join(', ')} readOnly={!canEdit} onChange={(e) => setAud({ tagsAny: e.target.value.split(',').map((t) => t.trim()).filter(Boolean) })} placeholder="ngo, lagos" /></label>
          <label className="field"><span className="lbl">Skip people tagged</span><input value={(seq.audience.excludeTags || []).join(', ')} readOnly={!canEdit} onChange={(e) => setAud({ excludeTags: e.target.value.split(',').map((t) => t.trim()).filter(Boolean) })} placeholder="competitor, do-not-pitch" /></label>
          <p className="small"><b>{data.audienceSize}</b> people fit right now and can be emailed.</p>
          <h2 className="h3">Stop sending when</h2>
          <label className="row small"><input type="checkbox" disabled={!canEdit} checked={seq.settings.stopOnConversion !== false} onChange={(e) => setSt({ stopOnConversion: e.target.checked })} /> they sign up, activate or pay</label>
          <label className="row small"><input type="checkbox" disabled={!canEdit} checked={seq.settings.stopOnReply !== false} onChange={(e) => setSt({ stopOnReply: e.target.checked })} /> they reply</label>
          {product && seq.settings.stopOnReply !== false && !product.settings.replyConnectionId && <p className="hint" style={{ marginTop: 0 }}>No mailbox is being watched, so someone has to mark replies by hand. <Link to={`/app/campaigns/products/${product.id}?tab=settings`}>Choose a mailbox</Link></p>}
          <label className="row small"><input type="checkbox" disabled={!canEdit} checked={!!seq.settings.exitWhenLeavingAudience} onChange={(e) => setSt({ exitWhenLeavingAudience: e.target.checked })} /> they no longer fit the audience</label>
          <p className="hint">Unsubscribes, bounces and spam reports always stop everything.</p>
        </aside>

        <section className="seq-steps">
          <ol className="steps-list">{seq.steps.map((s, i) => (
            <li key={s.id} className={i === sel ? 'on' : ''}>
              {i > 0 && <div className="wait">then wait {s.delayHours >= 24 && s.delayHours % 24 === 0 ? `${s.delayHours / 24} day${s.delayHours === 24 ? '' : 's'}` : `${s.delayHours} hours`}</div>}
              {i === 0 && <div className="wait">{s.delayHours ? `wait ${s.delayHours >= 24 && s.delayHours % 24 === 0 ? `${s.delayHours / 24} days` : `${s.delayHours} hours`} after they start` : 'sent as soon as they start'}</div>}
              <button className="step-card" onClick={() => setSel(i)} aria-current={i === sel}><span className="num">{i + 1}</span><span className="subj">{s.subject || <i className="muted">No subject yet</i>}</span>
                {funnel[s.id]?.sent > 0 && <span className="small muted">{funnel[s.id].sent} sent · {Math.round((funnel[s.id].clicked / funnel[s.id].sent) * 100)}% clicked</span>}</button>
            </li>))}</ol>
          {canEdit && seq.steps.length < 20 && <button className="btn sm" onClick={() => { set({ steps: [...seq.steps, { id: `st_new${Date.now().toString(36)}`, subject: '', body: '', delayHours: 72, format: 'markdown' }] }); setSel(seq.steps.length); }}><Plus size={14} /> Add email</button>}
        </section>

        <section className="panel pad seq-compose">
          {step && <>
            <div className="spread"><h2 className="h3" style={{ margin: 0 }}>Email {sel + 1}</h2>
              <div className="row">{canEdit && sel > 0 && <button className="btn ghost sm icon" aria-label="Move up" onClick={() => move(sel, -1)}><ChevronUp size={15} /></button>}
                {canEdit && sel < seq.steps.length - 1 && <button className="btn ghost sm icon" aria-label="Move down" onClick={() => move(sel, 1)}><ChevronDown size={15} /></button>}
                {canEdit && seq.steps.length > 1 && seq.status !== 'active' && <button className="btn ghost sm icon danger" aria-label="Delete email" onClick={() => { set({ steps: seq.steps.filter((_, j) => j !== sel) }); setSel(Math.max(0, sel - 1)); }}><Trash2 size={15} /></button>}</div></div>
            <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
              <label className="field"><span className="lbl">{sel === 0 ? 'Wait after they start' : 'Wait after the previous email'}</span>
                <div className="row"><input type="number" min="0" className="inline-num wide" value={step.delayHours >= 24 && step.delayHours % 24 === 0 ? step.delayHours / 24 : step.delayHours} onChange={(e) => setStep(sel, { delayHours: Number(e.target.value) * (step.delayHours >= 24 && step.delayHours % 24 === 0 ? 24 : 1) })} aria-label="Wait amount" />
                  <select value={step.delayHours >= 24 && step.delayHours % 24 === 0 ? 'd' : 'h'} onChange={(e) => setStep(sel, { delayHours: e.target.value === 'd' ? Math.max(1, Math.round(step.delayHours / 24)) * 24 : step.delayHours })} aria-label="Wait unit"><option value="h">hours</option><option value="d">days</option></select></div></label>
              <label className="field"><span className="lbl">Subject</span><input value={step.subject} onChange={(e) => setStep(sel, { subject: e.target.value })} placeholder="Short, personal, no ALL CAPS" maxLength={200} /></label>
              <label className="field"><span className="lbl">Preview text (optional)</span><input value={step.preheader || ''} onChange={(e) => setStep(sel, { preheader: e.target.value })} placeholder="Shown next to the subject in the inbox" /></label>
              <div className="field"><span className="lbl">Message</span>
                <div className="merge-bar">{MERGE.map(([t, l]) => <button type="button" key={l} className="chip" onClick={() => setStep(sel, { body: `${step.body}${step.body && !step.body.endsWith('\n') ? ' ' : ''}${t}` })}>{l}</button>)}</div>
                <textarea rows={14} value={step.body} onChange={(e) => setStep(sel, { body: e.target.value })} placeholder={'Hi {{ first_name | there }},\n\nWrite like a person. One idea, one link, one clear next step.'} aria-label="Message body" />
                <span className="hint">Markdown: **bold**, [link](https://…), - lists. The unsubscribe link and your postal address are added automatically.</span></div>
            </fieldset>
            <Preview productId={seq.productId} sequenceId={seq.id} step={step} />
            <button className="btn" onClick={test}><Send size={15} /> Send a test to {user.email}</button>
          </>}
        </section>
      </div>
      {enrolling && <EnrollModal id={id} onClose={() => setEnrolling(false)} onDone={() => { setEnrolling(false); reload(); }} />}
    </div>
  );
}

function Preview({ productId, sequenceId, step }) {
  const { ws } = useApp();
  const [pv, setPv] = useState(null);
  const t = useRef(null);
  useEffect(() => {
    clearTimeout(t.current);
    t.current = setTimeout(() => api.post('/campaigns/preview', { workspaceId: ws.id, productId, sequenceId, step }).then(setPv).catch(() => {}), 350);
    return () => clearTimeout(t.current);
  }, [step.subject, step.body, step.preheader, productId]); // eslint-disable-line react-hooks/exhaustive-deps
  return (<div className="preview">
    <div className="pv-head"><span className="small muted">Preview for a sample contact (Ada from Example Ltd)</span><b>{pv?.subject || 'Subject'}</b></div>
    <iframe title="Email preview" sandbox="" srcDoc={pv?.html || ''} />
  </div>);
}

function EnrollModal({ id, onClose, onDone }) {
  const toast = useToast();
  const [emails, setEmails] = useState('');
  const go = async () => {
    try { const r = await api.post(`/campaigns/sequences/${id}/enroll`, { emails: emails.split(/[\s,;]+/).filter(Boolean) }); toast(`${r.enrolled} added${r.results.length ? ` · ${r.results.length} skipped (${[...new Set(r.results.map((x) => x.reason))].join(', ')})` : ''}`); onDone(); } catch (e) { toast(e.message, 'error'); }
  };
  return (<Modal title="Add people to this sequence" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!emails.trim()} onClick={go}>Add</button></>}>
    <label className="field"><span className="lbl">Email addresses of existing contacts</span><textarea rows={6} value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="one per line" /></label>
    <p className="hint">People who unsubscribed, bounced, haven't confirmed or have no consent basis are skipped automatically.</p>
  </Modal>);
}
