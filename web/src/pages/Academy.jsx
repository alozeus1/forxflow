import React, { useEffect, useState } from 'react';
import { Check, Award, Users, Presentation } from 'lucide-react';
import { api, useApp, useLoad, useToast } from '../lib.jsx';

export default function Academy() {
  const { ws, workspaces } = useApp();
  const toast = useToast();
  const [teacher, setTeacher] = useState(false);
  const [tab, setTab] = useState('learn');
  const [track, setTrack] = useState('all');
  const { data, reload } = useLoad(() => api.get(`/academy${teacher ? '?teacher=1' : ''}`), [teacher]);
  const [sel, setSel] = useState(null);
  const isTechLab = (l) => /openapi|swagger|webhook|mcp|api key|expression|variable|secret|error/i.test(`${l.title} ${l.goal}`);
  const allLabs = (data?.modules || []).flatMap((m) => m.labs.map((l) => ({ ...l, module: m })));
  const visibleModules = (data?.modules || []).map((m) => ({
    ...m,
    labs: m.labs.filter((l) => track === 'all' || (track === 'marketing' ? !isTechLab(l) : isTechLab(l))),
  })).filter((m) => m.labs.length > 0);
  const labs = allLabs;
  useEffect(() => { if (data && !sel) setSel((labs.find((l) => !data.completed[l.id]) || labs[0])?.id); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const lab = labs.find((l) => l.id === sel);
  const doneCount = labs.filter((l) => data?.completed[l.id]).length;
  const check = async () => {
    const r = await api.post(`/academy/check/${lab.id}`);
    if (r.passed) { toast(`Lab complete: ${lab.title}`); reload(); const next = labs.find((l) => l.id !== lab.id && !data.completed[l.id]); if (next) setSel(next.id); }
    else toast(`Not yet — ${r.hint}`, 'error');
  };
  const cohortWs = workspaces.filter((w) => w.kind === 'team' && ['owner', 'admin'].includes(w.role));

  return (
    <div className="page" style={{ maxWidth: 1300 }}>
      <div className="page-head">
        <div><h1>Academy</h1><p>Learn ForxFlow by building real automations. Each lab checks itself when you've done it. No IT background needed.</p></div>
        {data?.instructor && <div className="row"><label className="row small"><input type="checkbox" checked={teacher} onChange={(e) => setTeacher(e.target.checked)} /> <Presentation size={15} /> Show teacher notes</label></div>}
      </div>
      {data?.instructor && <div className="tabs" role="tablist"><button role="tab" aria-selected={tab === 'learn'} className={tab === 'learn' ? 'on' : ''} onClick={() => setTab('learn')}>Learning path</button><button role="tab" aria-selected={tab === 'cohort'} className={tab === 'cohort' ? 'on' : ''} onClick={() => setTab('cohort')}><Users size={14} /> Cohort progress</button></div>}
      {tab === 'cohort' ? <Cohort workspaces={cohortWs.length ? cohortWs : [ws]} labs={labs} /> : (
        <div className="ac-grid">
          <aside>
            <div className="panel" style={{ padding: 14, marginBottom: 14 }}>
              <div className="spread"><b>Your progress</b><span className="small muted">{doneCount} of {labs.length} labs</span></div>
              <div className="progress" style={{ marginTop: 8 }} role="progressbar" aria-valuenow={doneCount} aria-valuemax={labs.length}><i style={{ width: `${labs.length ? (doneCount / labs.length) * 100 : 0}%` }} /></div>
              {doneCount === labs.length && labs.length > 0 && <p className="small" style={{ marginTop: 8, color: 'var(--ok)' }}><Award size={14} /> Path complete — you're ready to build for the team.</p>}
              <div className="row wrap" style={{ gap: 5, marginTop: 12 }}>
                {[['all', 'All labs'], ['marketing', 'Everyday'], ['tech', 'Technical']].map(([k, l]) => (
                  <button key={k} type="button" className={`chip ${track === k ? 'on' : ''}`} style={{ padding: '4px 9px', fontSize: 12 }} aria-pressed={track === k} onClick={() => setTrack(k)}>{l}</button>
                ))}
              </div>
            </div>
            {visibleModules.map((m, mi) => (
              <div className="ac-mod" key={m.id}>
                <h3>Module {mi + 1}: {m.title}</h3>
                {m.labs.map((l) => (
                  <button key={l.id} className={`ac-lab ${sel === l.id ? 'on' : ''}`} onClick={() => setSel(l.id)} aria-current={sel === l.id}>
                    <span className={`check ${data.completed[l.id] ? 'done' : ''}`}>{data.completed[l.id] && <Check size={12} strokeWidth={3} />}</span>
                    <span><span style={{ fontWeight: 500 }}>{l.title}</span><div className="small muted">{l.minutes} min</div></span>
                  </button>))}
              </div>))}
          </aside>
          {lab && <article className="panel"><div className="panel-b doc" style={{ maxWidth: 'none' }}>
            <div className="small muted">{lab.module.title} · about {lab.minutes} minutes</div>
            <h2 style={{ margin: '6px 0 4px' }}>{lab.title}</h2>
            {data.completed[lab.id] && <span className="badge success">Completed {new Date(data.completed[lab.id]).toLocaleDateString()}</span>}
            <p style={{ marginTop: 12 }}><b>Goal:</b> {lab.goal}</p>
            <div className="callout why"><b>Think of it like this</b><p className="small" style={{ marginTop: 4 }}>{lab.why}</p></div>
            <h3>Steps</h3>
            <ol className="ac-steps">{lab.steps.map((s) => <li key={s}>{s}</li>)}</ol>
            <div className="callout hint"><b>Stuck?</b><p className="small" style={{ marginTop: 4 }}>{lab.hint}</p></div>
            {teacher && lab.teacherNotes && <div className="callout teach"><b>Teacher notes</b><p className="small" style={{ marginTop: 4 }}>{lab.teacherNotes}</p></div>}
            <div className="row" style={{ marginTop: 16 }}>
              <button className="btn primary" onClick={check}>{data.completed[lab.id] ? 'Check again' : 'Check my work'}</button>
              <span className="small muted">Checks look at what you built in any workspace you belong to.</span>
            </div>
          </div></article>}
        </div>)}
    </div>
  );
}

function Cohort({ workspaces, labs }) {
  const [wsId, setWsId] = useState(workspaces[0]?.id);
  const { data, error } = useLoad(() => api.get(`/academy/cohort?workspaceId=${wsId}`), [wsId]);
  return (<div className="stack">
    <div className="row"><label className="small">Cohort workspace</label><select style={{ width: 'auto' }} value={wsId} onChange={(e) => setWsId(e.target.value)}>{workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
      <span className="small muted">Invite learners to this workspace (Settings → Members). Each learner practises in their own personal workspace.</span></div>
    {error ? <p className="err-text">{error.message}</p> : (
      <div className="panel" style={{ overflowX: 'auto' }}><table className="t cohort"><thead><tr><th>Learner</th><th>Done</th>{labs.map((l, i) => <th key={l.id} title={l.title} className="c">{i + 1}</th>)}</tr></thead>
        <tbody>{(data?.learners || []).map((u) => (
          <tr key={u.userId}><td><b>{u.name}</b><div className="small muted">{u.email}</div></td><td><b>{u.count}</b>/{labs.length}</td>
            {labs.map((l) => <td key={l.id} className="c">{u.completed[l.id] ? <Check size={14} color="var(--ok)" aria-label="done" /> : <span className="muted" aria-label="not done">·</span>}</td>)}</tr>))}</tbody></table>
        <p className="small muted" style={{ padding: '8px 14px' }}>Columns follow the lab order in the learning path (hover a number for the lab name).</p></div>)}
  </div>);
}
