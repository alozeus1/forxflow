import { Router } from 'express';
import { getDb, now, j } from '../db.js';
import { uid } from '../crypto.js';
import { requireUser, wsAccess, HttpError, ROLE_RANK } from '../auth.js';
import { audit } from '../audit.js';
import { wrap, str } from './util.js';
import { workspacesFor } from './auth.js';
import { stopWorkflowTriggers } from '../engine/triggers.js';

const r = Router();
r.use(requireUser);

r.get('/', (req, res) => {
  let list = workspacesFor(req.user.id);
  if (req.apiKey) list = list.filter((w) => w.id === req.apiKey.workspace_id);
  res.json({ workspaces: list });
});

r.post('/', wrap(async (req, res) => {
  if (req.apiKey) throw new HttpError(403, 'API keys cannot create workspaces');
  const db = getDb();
  const name = str(req.body.name, 'name', { max: 80 });
  const id = uid('ws_');
  db.transaction(() => {
    db.prepare("INSERT INTO workspaces (id, name, kind, owner_id, description, color, created_at) VALUES (?,?,?,?,?,?,?)")
      .run(id, name, 'team', req.user.id, str(req.body.description, 'description', { required: false, max: 300 }) || '', /^#[0-9a-f]{6}$/i.test(req.body.color || '') ? req.body.color : '#0ea5e9', now());
    db.prepare('INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?,?,?,?)').run(id, req.user.id, 'owner', now());
  })();
  audit(req, 'workspace.created', { workspaceId: id, meta: { name } });
  res.status(201).json({ workspace: workspacesFor(req.user.id).find((w) => w.id === id) });
}));

r.patch('/:id', wrap(async (req, res) => {
  wsAccess(req, req.params.id, 'admin');
  const db = getDb();
  if (req.body.name !== undefined) db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(str(req.body.name, 'name', { max: 80 }), req.params.id);
  if (req.body.description !== undefined) db.prepare('UPDATE workspaces SET description = ? WHERE id = ?').run(String(req.body.description).slice(0, 300), req.params.id);
  if (req.body.color && /^#[0-9a-f]{6}$/i.test(req.body.color)) db.prepare('UPDATE workspaces SET color = ? WHERE id = ?').run(req.body.color, req.params.id);
  audit(req, 'workspace.updated', { workspaceId: req.params.id });
  res.json({ workspace: workspacesFor(req.user.id).find((w) => w.id === req.params.id) });
}));

r.delete('/:id', wrap(async (req, res) => {
  wsAccess(req, req.params.id, 'owner');
  const db = getDb();
  const ws = db.prepare('SELECT * FROM workspaces WHERE id = ?').get(req.params.id);
  if (ws.kind === 'personal') throw new HttpError(400, 'Personal workspaces cannot be deleted');
  for (const w of db.prepare('SELECT id FROM workflows WHERE workspace_id = ?').all(ws.id)) stopWorkflowTriggers(w.id);
  db.prepare('DELETE FROM executions WHERE workspace_id = ?').run(ws.id);
  db.prepare('DELETE FROM workspaces WHERE id = ?').run(ws.id);
  audit(req, 'workspace.deleted', { workspaceId: ws.id, meta: { name: ws.name } });
  res.json({ ok: true });
}));

r.get('/:id/members', wrap(async (req, res) => {
  wsAccess(req, req.params.id, 'viewer');
  const rows = getDb().prepare('SELECT u.id, u.name, u.email, m.role, m.created_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at').all(req.params.id);
  res.json({ members: rows.map((x) => ({ userId: x.id, name: x.name, email: x.email, role: x.role, joinedAt: x.created_at })) });
}));

r.post('/:id/members', wrap(async (req, res) => {
  wsAccess(req, req.params.id, 'admin');
  const db = getDb();
  const ws = db.prepare('SELECT * FROM workspaces WHERE id = ?').get(req.params.id);
  if (ws.kind === 'personal') throw new HttpError(400, 'Personal workspaces are private — create a shared workspace to collaborate');
  const role = req.body.role || 'editor';
  if (!ROLE_RANK[role] || role === 'owner') throw new HttpError(400, 'Invalid role');
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(String(req.body.email || '').toLowerCase().trim());
  if (!u) throw new HttpError(404, 'No user with that email — send them an invite first');
  db.prepare('INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?,?,?,?) ON CONFLICT(workspace_id, user_id) DO UPDATE SET role = excluded.role').run(ws.id, u.id, role, now());
  audit(req, 'member.added', { workspaceId: ws.id, targetType: 'user', targetId: u.id, meta: { role } });
  res.status(201).json({ ok: true });
}));

r.patch('/:id/members/:userId', wrap(async (req, res) => {
  const myRole = wsAccess(req, req.params.id, 'admin');
  const role = req.body.role;
  if (!ROLE_RANK[role] || role === 'owner') throw new HttpError(400, 'Invalid role');
  const cur = getDb().prepare('SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?').get(req.params.id, req.params.userId);
  if (!cur) throw new HttpError(404, 'Member not found');
  if (cur.role === 'owner') throw new HttpError(400, 'Cannot change the owner role');
  if (ROLE_RANK[role] > ROLE_RANK[myRole]) throw new HttpError(403, 'Cannot grant a role above your own');
  getDb().prepare('UPDATE memberships SET role = ? WHERE workspace_id = ? AND user_id = ?').run(role, req.params.id, req.params.userId);
  audit(req, 'member.role_changed', { workspaceId: req.params.id, targetType: 'user', targetId: req.params.userId, meta: { role } });
  res.json({ ok: true });
}));

r.delete('/:id/members/:userId', wrap(async (req, res) => {
  const self = req.params.userId === req.user.id;
  wsAccess(req, req.params.id, self ? 'viewer' : 'admin');
  const cur = getDb().prepare('SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?').get(req.params.id, req.params.userId);
  if (!cur) throw new HttpError(404, 'Member not found');
  if (cur.role === 'owner') throw new HttpError(400, 'The owner cannot be removed');
  getDb().prepare('DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?').run(req.params.id, req.params.userId);
  audit(req, 'member.removed', { workspaceId: req.params.id, targetType: 'user', targetId: req.params.userId });
  res.json({ ok: true });
}));

r.get('/:id/stats', wrap(async (req, res) => {
  wsAccess(req, req.params.id, 'viewer', 'executions:read');
  const db = getDb(); const id = req.params.id; const since = now() - 7 * 86400000;
  const byStatus = Object.fromEntries(db.prepare('SELECT status, COUNT(*) c FROM executions WHERE workspace_id = ? AND created_at > ? GROUP BY status').all(id, since).map((x) => [x.status, x.c]));
  const daily = db.prepare(`SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') d, SUM(status = 'success') ok, SUM(status = 'error') err FROM executions WHERE workspace_id = ? AND created_at > ? GROUP BY d ORDER BY d`).all(id, since);
  const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
  res.json({
    workflows: db.prepare('SELECT COUNT(*) c FROM workflows WHERE workspace_id = ?').get(id).c,
    activeWorkflows: db.prepare('SELECT COUNT(*) c FROM workflows WHERE workspace_id = ? AND active = 1').get(id).c,
    connections: db.prepare('SELECT COUNT(*) c FROM connections WHERE workspace_id = ?').get(id).c,
    executions7d: total, byStatus, successRate: total ? Math.round(((byStatus.success || 0) / total) * 1000) / 10 : null, daily,
    avgDurationMs: db.prepare("SELECT AVG(duration_ms) a FROM executions WHERE workspace_id = ? AND created_at > ? AND status = 'success'").get(id, since).a,
  });
}));

export default r;
