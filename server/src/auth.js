// Authentication (session cookie or API key) + workspace RBAC.
import { getDb, now, j } from './db.js';
import { config } from './config.js';
import { randomToken, sha256, uid } from './crypto.js';

export const ROLE_RANK = { viewer: 1, operator: 2, editor: 3, admin: 4, owner: 5 };
export const SCOPES = [
  'workflows:read', 'workflows:write', 'workflows:run',
  'executions:read', 'executions:write',
  'connections:read', 'connections:write',
  'datastore:read', 'datastore:write', 'variables:read', 'variables:write', 'mcp',
  'campaigns:read', 'campaigns:write',
];
// Map scope -> minimum role required to hold it (an API key can never exceed its owner's role).
const SCOPE_MIN_ROLE = {
  'campaigns:read': 'operator', 'campaigns:write': 'editor',
  'workflows:read': 'viewer', 'executions:read': 'viewer', 'connections:read': 'viewer', 'datastore:read': 'viewer', 'variables:read': 'viewer',
  'workflows:run': 'operator', 'executions:write': 'operator', mcp: 'operator',
  'workflows:write': 'editor', 'connections:write': 'editor', 'datastore:write': 'editor', 'variables:write': 'editor',
};

export class HttpError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}

export const SESSION_COOKIE = 'ff_session';

export function createSession(userId, req) {
  const token = randomToken(32);
  const ttl = config.sessionTtlHours * 3600 * 1000;
  getDb().prepare('INSERT INTO sessions (id,user_id,token_hash,created_at,expires_at,ip,ua) VALUES (?,?,?,?,?,?,?)')
    .run(uid('ses_'), userId, sha256(token), now(), now() + ttl, req.ip || null, String(req.headers['user-agent'] || '').slice(0, 200));
  return { token, maxAge: ttl };
}

export function setSessionCookie(res, token, maxAge) {
  res.cookie(SESSION_COOKIE, token, { httpOnly: true, secure: config.cookieSecure, sameSite: 'lax', maxAge, path: '/' });
}

function userFromSession(token) {
  const row = getDb().prepare(`SELECT u.* , s.id AS session_id, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`).get(sha256(token));
  if (!row || row.expires_at < now() || row.disabled) return null;
  return row;
}

export function parseApiKey(raw) {
  // Format: ffk_<id>_<secret>
  const m = /^ffk_([A-Za-z0-9]+)_([A-Za-z0-9_-]{20,})$/.exec(raw || '');
  if (!m) return null;
  const row = getDb().prepare('SELECT * FROM api_keys WHERE prefix = ?').get(m[1]);
  if (!row || row.revoked_at || (row.expires_at && row.expires_at < now())) return null;
  if (sha256(m[2]) !== row.secret_hash) return null;
  const user = getDb().prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
  if (!user || user.disabled) return null;
  getDb().prepare('UPDATE api_keys SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?').run(now(), row.id);
  return { key: { ...row, scopes: j(row.scopes, []) }, user };
}

export function createApiKey({ userId, workspaceId, name, scopes, expiresInDays }) {
  const prefix = uid('').slice(0, 10).replace(/[^A-Za-z0-9]/g, 'x');
  const secret = randomToken(30);
  const id = uid('key_');
  getDb().prepare(`INSERT INTO api_keys (id,user_id,workspace_id,name,prefix,secret_hash,scopes,created_at,expires_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(id, userId, workspaceId, name, prefix, sha256(secret), JSON.stringify(scopes), now(),
    expiresInDays ? now() + expiresInDays * 86400000 : null);
  return { id, token: `ffk_${prefix}_${secret}`, prefix };
}

// Express middleware: attaches req.user, req.apiKey, req.authVia. Does not reject.
export function authenticate(req, _res, next) {
  const authz = req.headers.authorization || '';
  if (authz.startsWith('Bearer ffk_')) {
    const r = parseApiKey(authz.slice(7).trim());
    if (r) { req.user = r.user; req.apiKey = r.key; req.authVia = 'api_key'; }
    else req.authError = 'Invalid or expired API key';
  } else if (req.cookies?.[SESSION_COOKIE]) {
    const u = userFromSession(req.cookies[SESSION_COOKIE]);
    if (u) { req.user = u; req.authVia = 'session'; }
  }
  next();
}

export function requireUser(req, _res, next) {
  if (!req.user) return next(new HttpError(401, req.authError || 'Authentication required'));
  // CSRF defence for cookie sessions: state-changing requests must carry a custom header,
  // which browsers will not send cross-site without a CORS preflight (which we never grant).
  if (req.authVia === 'session' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-forxflow-csrf'] !== '1') {
    return next(new HttpError(403, 'Missing CSRF header'));
  }
  next();
}

export function requireAdmin(req, _res, next) {
  if (!req.user?.is_admin) return next(new HttpError(403, 'Instance admin required'));
  if (req.apiKey) return next(new HttpError(403, 'Admin endpoints are not available to API keys'));
  next();
}

export function membership(userId, workspaceId) {
  return getDb().prepare('SELECT role FROM memberships WHERE user_id = ? AND workspace_id = ?').get(userId, workspaceId)?.role || null;
}

// Resolve the workspace for the request and enforce role + (for API keys) scope.
export function wsAccess(req, workspaceId, minRole, scope) {
  if (!workspaceId) throw new HttpError(400, 'workspaceId is required');
  if (req.apiKey) {
    if (req.apiKey.workspace_id !== workspaceId) throw new HttpError(403, 'API key is not valid for this workspace');
    if (scope && !req.apiKey.scopes.includes(scope)) throw new HttpError(403, `API key lacks scope "${scope}"`);
  }
  const role = membership(req.user.id, workspaceId);
  if (!role) throw new HttpError(404, 'Workspace not found');
  if (ROLE_RANK[role] < ROLE_RANK[minRole]) throw new HttpError(403, `Requires ${minRole} role in this workspace`);
  return role;
}

export function validateScopes(scopes, role) {
  if (!Array.isArray(scopes) || !scopes.length) throw new HttpError(400, 'At least one scope is required');
  for (const s of scopes) {
    if (!SCOPES.includes(s)) throw new HttpError(400, `Unknown scope ${s}`);
    if (ROLE_RANK[role] < ROLE_RANK[SCOPE_MIN_ROLE[s]]) throw new HttpError(403, `Your role (${role}) cannot grant scope ${s}`);
  }
}

export function publicUser(u) {
  if (!u) return null;
  return { id: u.id, email: u.email, name: u.name, isAdmin: !!u.is_admin, onboarded: !!u.onboarded, prefs: j(u.prefs, {}), createdAt: u.created_at, lastLoginAt: u.last_login_at, disabled: !!u.disabled };
}
