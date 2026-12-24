// Social planner engine: schedule posts to many channels; a 15-second ticker publishes due posts through the
// existing connectors, with per-channel retries (3 attempts, backoff) and partial-success tracking.
import { getDb, now, j } from '../db.js';
import { uid, decryptJson, encryptJson } from '../crypto.js';
import { log } from '../logger.js';
import { getNodeType, getConnector } from '../connectors/registry.js';
import { request, requestOk } from '../lib/http.js';
import { refreshOAuthIfNeeded } from '../lib/oauth2.js';
import { datastoreApi } from './datastore.js';
import { metrics } from './events.js';

const withMedia = (t, m) => (m ? `${t}\n${m}` : t);
export const PLATFORMS = {
  linkedin: { label: 'LinkedIn', limit: 3000, action: 'linkedin.post', map: (t, o, m) => ({ text: withMedia(t, m), author: o.author || undefined }), options: [{ key: 'author', label: 'Post as (URN, blank = you)', placeholder: 'urn:li:organization:123' }] },
  x: { label: 'X', limit: 280, action: 'x.post', map: (t, _o, m) => ({ text: withMedia(t, m) }) },
  facebook: { label: 'Facebook Page / Instagram', limit: 63206, action: 'facebook.pagePost', map: (t, o, m) => ({ message: t, link: o.link || m || undefined }),
    options: [{ key: 'target', label: 'Publish to', type: 'select', choices: ['page', 'instagram'] }],
    resolve: (o) => (o.target === 'instagram' ? { action: 'facebook.instagramPost', limit: 2200, needsMedia: true, map: (t, _o, m) => ({ imageUrl: m, caption: t }) } : null) },
  mastodon: { label: 'Mastodon', limit: 500, action: 'mastodon.post', map: (t, _o, m) => ({ status: withMedia(t, m), visibility: 'public' }) },
  telegram: { label: 'Telegram', limit: 4096, action: 'telegram.sendMessage', map: (t, o, m) => ({ chatId: o.chatId, text: withMedia(t, m) }), options: [{ key: 'chatId', label: 'Channel / chat (e.g. @webforx)', required: true }] },
  discord: { label: 'Discord', limit: 2000, action: 'discord.send', map: (t, _o, m) => ({ content: withMedia(t, m) }) },
  slack: { label: 'Slack', limit: 4000, action: 'slack.postMessage', map: (t, o, m) => ({ channel: o.channel, text: withMedia(t, m) }), options: [{ key: 'channel', label: 'Channel', placeholder: '#announcements', required: true }] },
  mattermost: { label: 'Mattermost', limit: 16383, action: 'mattermost.postMessage', map: (t, o, m) => ({ channelId: o.channelId, team: o.team, channel: o.channel, message: withMedia(t, m) }),
    options: [{ key: 'team', label: 'Team', placeholder: 'webforx' }, { key: 'channel', label: 'Channel', placeholder: 'announcements' }, { key: 'channelId', label: 'or Channel ID' }] },
};

export function platformFor(connector, options = {}) {
  const p = PLATFORMS[connector];
  if (!p) return null;
  const alt = p.resolve?.(options);
  return { ...p, ...(alt || {}) };
}

/** Run a connector action outside a workflow (used by the planner). */
export async function invokeAction(type, params, workspaceId, connectionId) {
  const nt = getNodeType(type);
  if (!nt) throw new Error(`Unknown action ${type}`);
  const db = getDb();
  const row = db.prepare('SELECT * FROM connections WHERE id = ? AND workspace_id = ?').get(connectionId, workspaceId);
  if (!row) throw Object.assign(new Error('Channel connection no longer exists'), { noRetry: true });
  let credential = decryptJson(row.data_enc);
  const authDef = getConnector(row.connector);
  if (authDef?.auth?.type === 'oauth2' && credential.refreshToken) {
    const upd = await refreshOAuthIfNeeded(authDef, row, credential);
    if (upd) { credential = upd; db.prepare('UPDATE connections SET data_enc = ?, updated_at = ? WHERE id = ?').run(encryptJson(upd), now(), row.id); }
  }
  const item = { json: {} };
  return nt.def.run({ params, item, items: [item], credential, connection: { id: row.id, name: row.name, connector: row.connector, meta: j(row.meta, {}) },
    http: { request, requestOk }, log: () => {}, store: datastoreApi(workspaceId), inputs: {}, vars: {}, workflow: {}, execution: {} });
}

export function validatePost({ content, mediaUrl, channels }, workspaceId) {
  const problems = [];
  if (!Array.isArray(channels) || !channels.length) problems.push('Pick at least one channel');
  const db = getDb();
  for (const ch of channels || []) {
    const row = db.prepare('SELECT connector, name, meta FROM connections WHERE id = ? AND workspace_id = ?').get(ch.connectionId, workspaceId);
    if (!row) { problems.push(`Channel ${ch.connectionId} not found`); continue; }
    const opts = { ...(j(row.meta, {}).socialDefaults || {}), ...(ch.options || {}) };
    const p = platformFor(row.connector, opts);
    if (!p) { problems.push(`${row.name} is not a social channel`); continue; }
    const text = ch.text || content || '';
    if (!text.trim() && !(p.needsMedia && mediaUrl)) problems.push(`${row.name}: text is empty`);
    const len = [...withMedia(text, p.needsMedia ? '' : mediaUrl || '')].length;
    if (len > p.limit) problems.push(`${row.name}: ${len}/${p.limit} characters`);
    if (p.needsMedia && !mediaUrl) problems.push(`${row.name}: Instagram posts need a public image URL`);
    for (const o of p.options || []) if (o.required && !opts[o.key]) problems.push(`${row.name}: set "${o.label}"`);
  }
  return problems;
}

export function serializePost(r) {
  return { id: r.id, workspaceId: r.workspace_id, content: r.content, mediaUrl: r.media_url, channels: j(r.channels, []), status: r.status,
    scheduledAt: r.scheduled_at, publishedAt: r.published_at, tags: j(r.tags, []), source: r.source, createdAt: r.created_at, updatedAt: r.updated_at };
}

export function createPost({ workspaceId, content, mediaUrl, channels, scheduledAt, draft, tags = [], source = 'planner', userId }) {
  const id = uid('post_');
  const chs = channels.map((c) => ({ connectionId: c.connectionId, text: c.text || undefined, options: c.options || {}, status: 'pending', attempts: 0 }));
  const status = draft ? 'draft' : 'scheduled';
  getDb().prepare('INSERT INTO social_posts (id, workspace_id, content, media_url, channels, status, scheduled_at, tags, source, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, workspaceId, content || '', mediaUrl || null, JSON.stringify(chs), status, scheduledAt || (draft ? null : now()), JSON.stringify(tags), source, userId, now(), now());
  setImmediate(tickSocial);
  return getDb().prepare('SELECT * FROM social_posts WHERE id = ?').get(id);
}

const RETRY_MS = [0, 2 * 60000, 10 * 60000];
async function publish(post) {
  const db = getDb();
  const chs = j(post.channels, []);
  let retryAt = null;
  for (const ch of chs) {
    if (ch.status !== 'pending' && ch.status !== 'retrying') continue;
    if (ch.nextAttemptAt && ch.nextAttemptAt > now()) { retryAt = Math.min(retryAt ?? Infinity, ch.nextAttemptAt); continue; }
    const row = db.prepare('SELECT connector, name, meta FROM connections WHERE id = ? AND workspace_id = ?').get(ch.connectionId, post.workspace_id);
    ch.attempts = (ch.attempts || 0) + 1;
    try {
      if (!row) throw Object.assign(new Error('Channel connection was deleted'), { noRetry: true });
      const opts = { ...(j(row.meta, {}).socialDefaults || {}), ...(ch.options || {}) };
      const p = platformFor(row.connector, opts);
      const out = await invokeAction(p.action, p.map(ch.text || post.content, opts, post.media_url || ''), post.workspace_id, ch.connectionId);
      const o = Array.isArray(out) ? out[0] : out;
      Object.assign(ch, { status: 'published', publishedAt: now(), result: { id: o?.id || o?.ts || o?.messageId || o?.message_id || null, url: o?.url || null }, error: undefined, nextAttemptAt: undefined });
      metrics.inc('forxflow_social_published_total', { platform: row.connector });
    } catch (e) {
      const fatal = e.noRetry || (e.status >= 400 && e.status < 500 && ![408, 429].includes(e.status));
      if (!fatal && ch.attempts < RETRY_MS.length) { ch.status = 'retrying'; ch.nextAttemptAt = now() + RETRY_MS[ch.attempts]; retryAt = Math.min(retryAt ?? Infinity, ch.nextAttemptAt); }
      else ch.status = 'failed';
      ch.error = e.message.slice(0, 500);
      metrics.inc('forxflow_social_failed_total', { platform: row?.connector || 'unknown' });
      log.warn('social publish failed', { postId: post.id, channel: row?.name, error: e.message });
    }
  }
  const pub = chs.filter((c) => c.status === 'published').length;
  const failed = chs.filter((c) => c.status === 'failed').length;
  const status = retryAt ? 'scheduled' : pub === chs.length ? 'published' : pub && failed ? 'partial' : 'failed';
  db.prepare('UPDATE social_posts SET channels = ?, status = ?, scheduled_at = ?, published_at = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(chs), status, retryAt ?? post.scheduled_at, pub ? (post.published_at || now()) : null, now(), post.id);
}

let running = false;
export async function tickSocial() {
  if (running) return; running = true;
  try {
    const db = getDb();
    for (;;) {
      const p = db.prepare("UPDATE social_posts SET status = 'publishing' WHERE id = (SELECT id FROM social_posts WHERE status = 'scheduled' AND scheduled_at <= ? ORDER BY scheduled_at LIMIT 1) RETURNING *").get(now());
      if (!p) break;
      try { await publish(p); } catch (e) { log.error('social publisher crashed', { error: e.message }); db.prepare("UPDATE social_posts SET status = 'failed' WHERE id = ?").run(p.id); }
    }
  } finally { running = false; }
}

let timer = null;
export function startSocial() {
  // Posts left "publishing" by a crash: retry the channels that hadn't published yet.
  getDb().prepare("UPDATE social_posts SET status = 'scheduled' WHERE status = 'publishing'").run();
  timer = setInterval(() => tickSocial().catch(() => {}), 15000); timer.unref();
}
export function stopSocial() { clearInterval(timer); }
