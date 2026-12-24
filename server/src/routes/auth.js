import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { getDb, now, j } from '../db.js';
import { config } from '../config.js';
import { hashPassword, verifyPassword, passwordProblems, uid, randomToken, sha256 } from '../crypto.js';
import { createSession, setSessionCookie, SESSION_COOKIE, requireUser, requireAdmin, publicUser, HttpError, ROLE_RANK } from '../auth.js';
import { audit } from '../audit.js';
import { wrap, str, isEmail } from './util.js';
import { seedWelcome } from '../templates.js';

const r = Router();
const loginLimiter = rateLimit({ windowMs: 15 * 60000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many attempts, try again later' } });

export function createUser({ email, name, password, isAdmin = false }) {
  const db = getDb();
  const id = uid('usr_');
  db.prepare('INSERT INTO users (id, email, name, password_hash, is_admin, created_at) VALUES (?,?,?,?,?,?)').run(id, email.toLowerCase(), name, hashPassword(password), isAdmin ? 1 : 0, now());
  // Every user gets an isolated personal workspace.
  const ws = uid('ws_');
  db.prepare("INSERT INTO workspaces (id, name, kind, owner_id, description, color, created_at) VALUES (?,?,?,?,?,?,?)").run(ws, `${name.split(' ')[0]}'s space`, 'personal', id, 'Your private sandbox — only you can see it.', '#8b5cf6', now());
  db.prepare('INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?,?,?,?)').run(ws, id, 'owner', now());
  return { id, personalWorkspaceId: ws };
}

export function workspacesFor(userId) {
  return getDb().prepare(`SELECT w.*, m.role, (SELECT COUNT(*) FROM memberships mm WHERE mm.workspace_id = w.id) AS members,
      (SELECT COUNT(*) FROM workflows f WHERE f.workspace_id = w.id) AS workflows
    FROM workspaces w JOIN memberships m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY w.kind DESC, w.created_at`).all(userId)
    .map((w) => ({ id: w.id, name: w.name, kind: w.kind, description: w.description, color: w.color, role: w.role, members: w.members, workflows: w.workflows, ownerId: w.owner_id }));
}

r.get('/status', (req, res) => {
  const count = getDb().prepare('SELECT COUNT(*) c FROM users').get().c;
  res.json({ setupRequired: count === 0, authenticated: !!req.user, allowSignup: config.allowSignup });
});

r.post('/setup', loginLimiter, wrap(async (req, res) => {
  const db = getDb();
  if (db.prepare('SELECT COUNT(*) c FROM users').get().c > 0) throw new HttpError(409, 'Setup already completed');
  const name = str(req.body.name, 'name', { max: 100 });
  const email = str(req.body.email, 'email', { max: 254 });
  if (!isEmail(email)) throw new HttpError(400, 'Invalid email');
  const pwErr = passwordProblems(req.body.password); if (pwErr) throw new HttpError(400, pwErr);
  const company = str(req.body.companyName, 'companyName', { required: false, max: 100 }) || 'Web Forx Technology Limited';
  const tx = db.transaction(() => {
    const u = createUser({ email, name, password: req.body.password, isAdmin: true });
    const team = uid('ws_');
    db.prepare("INSERT INTO workspaces (id, name, kind, owner_id, description, color, created_at) VALUES (?,?,?,?,?,?,?)").run(team, company, 'team', u.id, 'Shared automations for the whole team.', '#6366f1', now());
    db.prepare('INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?,?,?,?)').run(team, u.id, 'owner', now());
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('company_name', ?)").run(company);
    return { ...u, team };
  });
  const u = tx();
  seedWelcome(u.personalWorkspaceId, u.id);
  req.user = { id: u.id };
  const s = createSession(u.id, req);
  setSessionCookie(res, s.token, s.maxAge);
  audit(req, 'instance.setup', { workspaceId: u.team });
  res.status(201).json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id)), workspaces: workspacesFor(u.id) });
}));

r.post('/login', loginLimiter, wrap(async (req, res) => {
  const db = getDb();
  const email = String(req.body.email || '').trim().toLowerCase();
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const fail = () => { throw new HttpError(401, 'Invalid email or password'); };
  if (!u) { verifyPassword('x', 'scrypt$32768$AAAA$AAAA'); fail(); }
  if (u.disabled) throw new HttpError(403, 'Account disabled');
  if (u.locked_until && u.locked_until > now()) throw new HttpError(429, 'Account temporarily locked after repeated failures — try again in 15 minutes');
  if (!verifyPassword(String(req.body.password || ''), u.password_hash)) {
    const f = u.failed_logins + 1;
    db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?').run(f >= 10 ? 0 : f, f >= 10 ? now() + 15 * 60000 : null, u.id);
    audit({ ...req, user: { id: u.id } }, 'auth.login_failed');
    fail();
  }
  db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?').run(now(), u.id);
  const s = createSession(u.id, req);
  setSessionCookie(res, s.token, s.maxAge);
  audit({ ...req, user: u }, 'auth.login');
  res.json({ user: publicUser(u), workspaces: workspacesFor(u.id) });
}));

r.post('/logout', (req, res) => {
  const t = req.cookies?.[SESSION_COOKIE];
  if (t) getDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(t));
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.json({ ok: true });
});

r.get('/me', requireUser, (req, res) => res.json({ user: publicUser(req.user), workspaces: workspacesFor(req.user.id), via: req.authVia, apiKey: req.apiKey ? { id: req.apiKey.id, workspaceId: req.apiKey.workspace_id, scopes: req.apiKey.scopes } : undefined }));

r.patch('/me', requireUser, wrap(async (req, res) => {
  const db = getDb();
  if (req.body.name !== undefined) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(str(req.body.name, 'name', { max: 100 }), req.user.id);
  if (req.body.onboarded !== undefined) db.prepare('UPDATE users SET onboarded = ? WHERE id = ?').run(req.body.onboarded ? 1 : 0, req.user.id);
  if (req.body.prefs && typeof req.body.prefs === 'object') {
    const merged = { ...j(req.user.prefs, {}), ...req.body.prefs };
    if (JSON.stringify(merged).length > 10000) throw new HttpError(400, 'prefs too large');
    db.prepare('UPDATE users SET prefs = ? WHERE id = ?').run(JSON.stringify(merged), req.user.id);
  }
  res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)) });
}));

r.post('/password', requireUser, wrap(async (req, res) => {
  if (req.apiKey) throw new HttpError(403, 'Not available to API keys');
  if (!verifyPassword(String(req.body.current || ''), req.user.password_hash)) throw new HttpError(400, 'Current password is incorrect');
  const pwErr = passwordProblems(req.body.next); if (pwErr) throw new HttpError(400, pwErr);
  getDb().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(req.body.next), req.user.id);
  getDb().prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(req.user.id, req.user.session_id || '');
  audit(req, 'auth.password_changed');
  res.json({ ok: true });
}));

// ---- invites ----
r.post('/invites', requireUser, wrap(async (req, res) => {
  const db = getDb();
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!isEmail(email)) throw new HttpError(400, 'Invalid email');
  const wsId = req.body.workspaceId || null; const role = req.body.role || 'editor';
  if (!ROLE_RANK[role] || role === 'owner') throw new HttpError(400, 'Invalid role');
  if (req.body.isAdmin && !req.user.is_admin) throw new HttpError(403, 'Only instance admins can invite admins');
  if (wsId) {
    const my = db.prepare('SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?').get(wsId, req.user.id)?.role;
    if (!my || ROLE_RANK[my] < ROLE_RANK.admin) throw new HttpError(403, 'Requires admin role in that workspace');
  } else if (!req.user.is_admin) throw new HttpError(403, 'Only instance admins can invite without a workspace');
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(409, 'A user with that email already exists — add them as a member instead');
  const token = randomToken(24);
  db.prepare('INSERT INTO invites (id, email, token_hash, workspace_id, role, is_admin, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(uid('inv_'), email, sha256(token), wsId, role, req.body.isAdmin ? 1 : 0, req.user.id, now(), now() + 7 * 86400000);
  audit(req, 'invite.created', { workspaceId: wsId, meta: { email, role } });
  res.status(201).json({ inviteUrl: `${config.publicUrl}/invite/${token}`, expiresInDays: 7 });
}));

r.get('/invite/:token', (req, res) => {
  const inv = getDb().prepare('SELECT i.*, w.name AS ws_name FROM invites i LEFT JOIN workspaces w ON w.id = i.workspace_id WHERE token_hash = ?').get(sha256(req.params.token));
  if (!inv || inv.accepted_at || inv.expires_at < now()) return res.status(404).json({ error: 'Invite is invalid or expired' });
  res.json({ email: inv.email, workspaceName: inv.ws_name, role: inv.role });
});

r.post('/accept-invite', loginLimiter, wrap(async (req, res) => {
  const db = getDb();
  const inv = db.prepare('SELECT * FROM invites WHERE token_hash = ?').get(sha256(String(req.body.token || '')));
  if (!inv || inv.accepted_at || inv.expires_at < now()) throw new HttpError(404, 'Invite is invalid or expired');
  const name = str(req.body.name, 'name', { max: 100 });
  const pwErr = passwordProblems(req.body.password); if (pwErr) throw new HttpError(400, pwErr);
  const u = db.transaction(() => {
    const created = createUser({ email: inv.email, name, password: req.body.password, isAdmin: !!inv.is_admin });
    if (inv.workspace_id) db.prepare('INSERT OR IGNORE INTO memberships (workspace_id, user_id, role, created_at) VALUES (?,?,?,?)').run(inv.workspace_id, created.id, inv.role || 'editor', now());
    db.prepare('UPDATE invites SET accepted_at = ? WHERE id = ?').run(now(), inv.id);
    return created;
  })();
  seedWelcome(u.personalWorkspaceId, u.id);
  const s = createSession(u.id, req); setSessionCookie(res, s.token, s.maxAge);
  audit({ ...req, user: { id: u.id } }, 'invite.accepted', { workspaceId: inv.workspace_id });
  res.status(201).json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id)), workspaces: workspacesFor(u.id) });
}));

// ---- admin: users ----
r.get('/users', requireUser, requireAdmin, (req, res) => res.json({ users: getDb().prepare('SELECT * FROM users ORDER BY created_at').all().map(publicUser) }));
r.patch('/users/:id', requireUser, requireAdmin, wrap(async (req, res) => {
  const db = getDb();
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) throw new HttpError(404, 'User not found');
  if (u.id === req.user.id && (req.body.disabled || req.body.isAdmin === false)) throw new HttpError(400, 'You cannot disable or demote yourself');
  if (req.body.disabled !== undefined) { db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(req.body.disabled ? 1 : 0, u.id); if (req.body.disabled) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id); }
  if (req.body.isAdmin !== undefined) db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(req.body.isAdmin ? 1 : 0, u.id);
  audit(req, 'user.updated', { targetType: 'user', targetId: u.id, meta: req.body });
  res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id)) });
}));

export default r;
