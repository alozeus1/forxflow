import { Router } from 'express';
import { getDb, now, j } from '../db.js';
import { requireUser, wsAccess, ROLE_RANK } from '../auth.js';
import { wrap } from './util.js';
import { evaluate, publicModules, ALL_LABS } from '../academy.js';

const r = Router();
r.use(requireUser);

// Instructors = instance admins or admins/owners of any shared workspace.
const isInstructor = (u) => !!u.is_admin || !!getDb().prepare("SELECT 1 FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? AND w.kind = 'team' AND m.role IN ('owner','admin') LIMIT 1").get(u.id);

function syncProgress(user) {
  const results = evaluate(user.id);
  const prefs = j(user.prefs, {});
  const done = { ...(prefs.academy || {}) };
  let changed = false;
  for (const [id, ok] of Object.entries(results)) if (ok && !done[id]) { done[id] = now(); changed = true; }
  if (changed) getDb().prepare('UPDATE users SET prefs = ? WHERE id = ?').run(JSON.stringify({ ...prefs, academy: done }), user.id);
  return done;
}

r.get('/', (req, res) => {
  const instructor = isInstructor(req.user);
  const done = syncProgress(req.user);
  res.json({ modules: publicModules(instructor && req.query.teacher === '1'), completed: done, total: ALL_LABS.length, instructor });
});

r.post('/check/:labId', (req, res) => {
  const lab = ALL_LABS.find((l) => l.id === req.params.labId);
  if (!lab) return res.status(404).json({ error: 'Unknown lab' });
  const done = syncProgress(req.user);
  res.json({ labId: lab.id, passed: !!done[lab.id], completedAt: done[lab.id] || null, hint: done[lab.id] ? null : lab.hint });
});

// Cohort progress for instructors: members of a shared workspace.
r.get('/cohort', wrap(async (req, res) => {
  const ws = req.query.workspaceId;
  const role = wsAccess(req, ws, 'viewer');
  if (!req.user.is_admin && ROLE_RANK[role] < ROLE_RANK.admin) return res.status(403).json({ error: 'Instructor view needs admin role in this workspace' });
  const members = getDb().prepare('SELECT u.* FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY u.name').all(ws);
  res.json({ labs: ALL_LABS.map((l) => ({ id: l.id, title: l.title, moduleId: l.moduleId })), learners: members.map((u) => {
    const done = syncProgress(u);
    return { userId: u.id, name: u.name, email: u.email, completed: done, count: Object.keys(done).filter((k) => ALL_LABS.some((l) => l.id === k)).length, lastLoginAt: u.last_login_at };
  }) });
}));

export default r;
