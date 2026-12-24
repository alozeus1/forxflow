import { Router } from 'express';
import { getDb, now, j } from '../db.js';
import { decryptJson } from '../crypto.js';
import { requireUser, wsAccess, HttpError } from '../auth.js';
import { audit } from '../audit.js';
import { wrap } from './util.js';
import { PLATFORMS, platformFor, validatePost, createPost, serializePost, tickSocial } from '../engine/social.js';
import { callLLM } from '../connectors/ai.js';
import { request, requestOk } from '../lib/http.js';

const r = Router();
r.use(requireUser);

const parseWhen = (v) => { if (v === null || v === undefined || v === '') return null; const t = typeof v === 'number' ? v : Date.parse(v); if (Number.isNaN(t)) throw new HttpError(400, 'Invalid schedule date'); return t; };
const loadPost = (req, id, role = 'viewer', scope = 'workflows:read') => {
  const p = getDb().prepare('SELECT * FROM social_posts WHERE id = ?').get(id);
  if (!p) throw new HttpError(404, 'Post not found');
  wsAccess(req, p.workspace_id, role, scope); return p;
};

r.get('/platforms', (req, res) => res.json({ platforms: Object.fromEntries(Object.entries(PLATFORMS).map(([k, p]) => [k, { label: p.label, limit: p.limit, options: p.options || [] }])) }));

r.get('/channels', wrap(async (req, res) => {
  const ws = req.query.workspaceId || req.apiKey?.workspace_id; wsAccess(req, ws, 'viewer', 'connections:read');
  const rows = getDb().prepare(`SELECT * FROM connections WHERE workspace_id = ? AND connector IN (${Object.keys(PLATFORMS).map(() => '?').join(',')}) ORDER BY name`).all(ws, ...Object.keys(PLATFORMS));
  res.json({ channels: rows.map((c) => ({ connectionId: c.id, name: c.name, connector: c.connector, platform: PLATFORMS[c.connector].label, status: c.status, account: j(c.meta, {}).account || null, defaults: j(c.meta, {}).socialDefaults || {}, limit: platformFor(c.connector, j(c.meta, {}).socialDefaults || {}).limit })) });
}));

r.patch('/channels/:id', wrap(async (req, res) => {
  const c = getDb().prepare('SELECT * FROM connections WHERE id = ?').get(req.params.id);
  if (!c || !PLATFORMS[c.connector]) throw new HttpError(404, 'Channel not found');
  wsAccess(req, c.workspace_id, 'editor', 'connections:write');
  const allowed = new Set((PLATFORMS[c.connector].options || []).map((o) => o.key));
  const defaults = Object.fromEntries(Object.entries(req.body.defaults || {}).filter(([k, v]) => allowed.has(k) && typeof v === 'string').map(([k, v]) => [k, v.trim()]));
  getDb().prepare('UPDATE connections SET meta = ? WHERE id = ?').run(JSON.stringify({ ...j(c.meta, {}), socialDefaults: defaults }), c.id);
  res.json({ ok: true, defaults });
}));

r.get('/posts', wrap(async (req, res) => {
  const ws = req.query.workspaceId || req.apiKey?.workspace_id; wsAccess(req, ws, 'viewer', 'workflows:read');
  const where = ['workspace_id = ?']; const a = [ws];
  if (req.query.from) { where.push('(scheduled_at >= ? OR scheduled_at IS NULL)'); a.push(Number(req.query.from)); }
  if (req.query.to) { where.push('(scheduled_at < ? OR scheduled_at IS NULL)'); a.push(Number(req.query.to)); }
  if (req.query.status) { where.push('status = ?'); a.push(String(req.query.status)); }
  const rows = getDb().prepare(`SELECT * FROM social_posts WHERE ${where.join(' AND ')} ORDER BY COALESCE(scheduled_at, created_at) LIMIT 1000`).all(...a);
  res.json({ posts: rows.map(serializePost) });
}));

r.post('/posts', wrap(async (req, res) => {
  const ws = req.body.workspaceId || req.apiKey?.workspace_id; wsAccess(req, ws, 'editor', 'workflows:write');
  const b = req.body;
  if (String(b.content || '').length > 70000) throw new HttpError(400, 'Text too long');
  const at = b.publishNow ? now() : parseWhen(b.scheduledAt);
  if (!b.draft && at && at < now() - 60000 && !b.publishNow) throw new HttpError(400, 'Scheduled time is in the past — choose a future time or "Post now"');
  const problems = b.draft ? [] : validatePost(b, ws);
  if (problems.length) throw new HttpError(400, 'Fix these before scheduling', problems.map((message) => ({ message })));
  const p = createPost({ workspaceId: ws, content: b.content, mediaUrl: b.mediaUrl, channels: b.channels || [], scheduledAt: at, draft: !!b.draft, tags: Array.isArray(b.tags) ? b.tags.slice(0, 10) : [], source: req.authVia === 'mcp' ? 'agent' : 'planner', userId: req.user.id });
  audit(req, b.draft ? 'social.draft_saved' : 'social.scheduled', { workspaceId: ws, targetType: 'social_post', targetId: p.id, meta: { channels: (b.channels || []).length, at } });
  if (b.publishNow) { await tickSocial(); return res.status(201).json({ post: serializePost(getDb().prepare('SELECT * FROM social_posts WHERE id = ?').get(p.id)) }); }
  res.status(201).json({ post: serializePost(p) });
}));

r.patch('/posts/:id', wrap(async (req, res) => {
  const p = loadPost(req, req.params.id, 'editor', 'workflows:write');
  if (!['draft', 'scheduled', 'failed', 'canceled'].includes(p.status)) throw new HttpError(409, `A ${p.status} post can't be edited`);
  const b = req.body;
  const next = { content: b.content ?? p.content, mediaUrl: b.mediaUrl ?? p.media_url, channels: b.channels ?? j(p.channels, []) };
  const draft = b.draft ?? p.status === 'draft';
  const at = b.scheduledAt !== undefined ? parseWhen(b.scheduledAt) : p.scheduled_at;
  if (!draft) { const problems = validatePost(next, p.workspace_id); if (problems.length) throw new HttpError(400, 'Fix these before scheduling', problems.map((message) => ({ message }))); }
  const chs = next.channels.map((c) => ({ connectionId: c.connectionId, text: c.text || undefined, options: c.options || {}, status: 'pending', attempts: 0 }));
  getDb().prepare('UPDATE social_posts SET content = ?, media_url = ?, channels = ?, status = ?, scheduled_at = ?, updated_at = ? WHERE id = ?')
    .run(next.content, next.mediaUrl || null, JSON.stringify(chs), draft ? 'draft' : 'scheduled', draft ? at : (at || now()), now(), p.id);
  audit(req, 'social.updated', { workspaceId: p.workspace_id, targetType: 'social_post', targetId: p.id });
  res.json({ post: serializePost(getDb().prepare('SELECT * FROM social_posts WHERE id = ?').get(p.id)) });
}));

r.post('/posts/:id/retry', wrap(async (req, res) => {
  const p = loadPost(req, req.params.id, 'operator', 'workflows:run');
  if (!['failed', 'partial'].includes(p.status)) throw new HttpError(400, 'Only failed or partially published posts can be retried');
  const chs = j(p.channels, []).map((c) => (c.status === 'failed' ? { ...c, status: 'pending', attempts: 0, error: undefined, nextAttemptAt: undefined } : c));
  getDb().prepare("UPDATE social_posts SET channels = ?, status = 'scheduled', scheduled_at = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(chs), now(), now(), p.id);
  await tickSocial();
  res.json({ post: serializePost(getDb().prepare('SELECT * FROM social_posts WHERE id = ?').get(p.id)) });
}));

r.delete('/posts/:id', wrap(async (req, res) => {
  const p = loadPost(req, req.params.id, 'editor', 'workflows:write');
  if (p.status === 'publishing') throw new HttpError(409, 'This post is publishing right now');
  getDb().prepare('DELETE FROM social_posts WHERE id = ?').run(p.id);
  audit(req, 'social.deleted', { workspaceId: p.workspace_id, targetType: 'social_post', targetId: p.id });
  res.json({ ok: true });
}));

// AI drafting / rewriting with one of the workspace's AI connections.
r.post('/ai-draft', wrap(async (req, res) => {
  const ws = req.body.workspaceId; wsAccess(req, ws, 'editor', 'workflows:write');
  const c = getDb().prepare("SELECT * FROM connections WHERE id = ? AND workspace_id = ? AND connector IN ('openai','anthropic','ollama')").get(req.body.connectionId, ws);
  if (!c) throw new HttpError(400, 'Choose an AI connection (OpenAI, Anthropic or Ollama)');
  const platforms = (req.body.platforms || []).filter((p) => PLATFORMS[p]);
  const limit = Math.min(...platforms.map((p) => PLATFORMS[p].limit), 3000);
  const out = await callLLM({ provider: c.connector, cred: decryptJson(c.data_enc), http: { request, requestOk }, model: req.body.model, maxTokens: 800, temperature: 0.7,
    system: `You write social media posts for Web Forx Technology Limited. Tone: ${String(req.body.tone || 'professional, warm, concise').slice(0, 100)}. Max ${limit} characters. Return only the post text — no quotes, no preamble. Use at most 3 relevant hashtags.`,
    messages: [{ role: 'user', content: String(req.body.prompt || '').slice(0, 4000) }] });
  res.json({ text: out.text.trim().replace(/^"|"$/g, ''), limit });
}));

export default r;
