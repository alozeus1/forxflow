import React, { useEffect, useLayoutEffect, useState } from 'react';

const STEPS = [
  { sel: '[data-tour="workspace"]', title: 'Switch workspaces here', body: 'Your personal workspace is private. Shared workspaces hold the team\'s workflows, connections and variables. Everything you see follows the selected workspace.' },
  { sel: '[data-tour="nav-workflows"]', title: 'Workflows', body: 'Build automations on a drag-and-drop canvas, or switch to Steps view for a simple top-to-bottom list.' },
  { sel: '[data-tour="nav-connections"]', title: 'Connect your apps once', body: 'Mattermost, Taiga, Forgejo, Google, AI providers and more. Secrets are encrypted and never shown again after saving.' },
  { sel: '[data-tour="nav-executions"]', title: 'See every run', body: 'Inspect the data each step received and produced. Retry a failed run from the failed step without repeating earlier side effects.' },
  { sel: '[data-tour="nav-social"]', title: 'Plan social posts', body: 'Connect LinkedIn, X, Facebook, Mastodon, Telegram or Mattermost channels, write once, and schedule posts on a calendar.' },
  { sel: '[data-tour="nav-academy"]', title: 'Learn by doing', body: 'The Academy walks you through hands-on labs. Each lab checks itself when you have built the right thing.' },
  { sel: '[data-tour="nav-developer"]', title: 'For developers and agents', body: 'Create API keys, call the REST API, and connect Claude, Codex, Hermes or any MCP client so agents can build and run workflows.' },
  { sel: '[data-tour="quick-new"]', title: 'Start building', body: 'Create a blank workflow or start from a template. You can replay this tour from the Guide at any time.' },
];

export default function Tour({ onClose }) {
  const [i, setI] = useState(0);
  const [rect, setRect] = useState(null);
  const step = STEPS[i];
  useLayoutEffect(() => {
    const el = document.querySelector(step.sel);
    if (!el) { setRect(null); return; }
    el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect(); setRect({ top: r.top - 6, left: r.left - 6, width: r.width + 12, height: r.height + 12 });
  }, [i, step.sel]);
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); if (e.key === 'ArrowRight') setI((x) => Math.min(x + 1, STEPS.length - 1)); if (e.key === 'ArrowLeft') setI((x) => Math.max(x - 1, 0)); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const cardPos = rect ? { top: Math.min(rect.top, window.innerHeight - 220), left: Math.min(rect.left + rect.width + 14, window.innerWidth - 350) } : { top: '30%', left: 'calc(50% - 165px)' };
  return (<>
    {rect ? <div className="tour-spot" style={rect} /> : <div className="overlay" style={{ zIndex: 299 }} />}
    <div className="tour-card" style={cardPos} role="dialog" aria-label="Product tour">
      <div className="small muted">Tip {i + 1} of {STEPS.length}</div>
      <h3>{step.title}</h3>
      <p className="small" style={{ color: 'var(--ink-2)' }}>{step.body}</p>
      <div className="spread" style={{ marginTop: 14 }}>
        <button className="btn ghost sm" onClick={onClose}>Skip tour</button>
        <div className="row">
          {i > 0 && <button className="btn sm" onClick={() => setI(i - 1)}>Back</button>}
          {i < STEPS.length - 1 ? <button className="btn primary sm" onClick={() => setI(i + 1)} autoFocus>Next</button> : <button className="btn primary sm" onClick={onClose} autoFocus>Done</button>}
        </div>
      </div>
    </div>
  </>);
}
