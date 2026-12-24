// Automatic reply detection: every 2 minutes, look at new mail in each product's reply mailbox (Google Workspace or Gmail)
// and stop follow-ups for people who answered. Only message headers are requested, never the text of an email, and only
// Gmail's message IDs are stored (so a message is not counted twice).
import addressparser from 'nodemailer/lib/addressparser/index.js';
import { getDb, now } from '../db.js';
import { log } from '../logger.js';
import { requestOk } from '../lib/http.js';
import { googleToken, gurl } from '../lib/google.js';
import { loadNodeCredential } from '../engine/triggers.js';
import { contactByEmail, getContact, markReplied, normEmail, productSettings } from './store.js';
import { postAlert, oneLine } from './health.js';

const MIN = 60e3; const DAY = 86400e3;
const CHECK_MS = 2 * MIN;
const LOOK_BACK = 7 * DAY;        // the first check also picks up recent replies
const OVERLAP = 60 * MIN;         // re-list a little, so mail that arrives late is not missed; seen IDs prevent double counting
const PER_CHECK = 300;            // a huge backlog is worked through over several checks, oldest first
const CLOCK_SLACK = 2 * MIN;
const ALERT_AFTER_FAILS = 3;      // about 5 minutes
const SCOPE = ['https://www.googleapis.com/auth/gmail.readonly'];
const HEADERS = ['From', 'Reply-To', 'Subject', 'In-Reply-To', 'References', 'Auto-Submitted', 'Precedence', 'Content-Type', 'Return-Path',
  'X-Autoreply', 'X-Autorespond', 'X-Autoresponder', 'X-Auto-Response-Suppress', 'X-Original-From', 'X-Original-Sender'];
const db = () => getDb();
let timer = null;
const running = new Map(); // connection id → the check in progress

// ---------------- reading one message ----------------
const AUTO_SUBJECT = /^\s*(auto(matic|mated)?[\s:-]*(reply|response)|autoreply|out of (the )?office|ooo\b|abwesenheits|automatische antwort|r[ée]ponse automatique|respuesta autom[áa]tica|resposta autom[áa]tica)/i;

/** Sent by a machine (out of office, delivery failure, read receipt), not typed by a person. `h` has lower-case header names. */
export function isAutomatic(h) {
  const auto = String(h['auto-submitted'] || '').trim().toLowerCase();
  if (auto && !/^no\b/.test(auto)) return true;
  if (h['x-autoreply'] || h['x-autorespond'] || h['x-autoresponder'] || h['x-auto-response-suppress']) return true;
  // "list" is not here on purpose: a shared address run as a Google Group marks every message that way, people's replies too.
  if (/\b(bulk|junk|auto_reply)\b/i.test(h.precedence || '')) return true;
  if (/^\s*multipart\/report/i.test(h['content-type'] || '')) return true;
  if (String(h['return-path'] || '').trim() === '<>') return true;
  if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply)@/i.test(address(h.from) || '')) return true;
  return AUTO_SUBJECT.test(h.subject || '');
}

function address(v) { try { return normEmail(addressparser(String(v || ''), { flatten: true })[0]?.address); } catch { return null; } }

/** Who wrote it. A Google Group can put its own address in From, and keeps the real one in X-Original-From. */
function writer(h, own) {
  const from = address(h.from);
  if (from && !own.has(from)) return from;
  return [h['x-original-from'], h['x-original-sender'], h['reply-to']].map(address).find((a) => a && !own.has(a)) || null;
}

/** ada+test@x.io answers as ada@x.io, and Gmail ignores dots. */
function baseAddress(email) {
  const [user, domain] = String(email).split('@'); const plain = user.split('+')[0];
  return `${['gmail.com', 'googlemail.com'].includes(domain) ? plain.replace(/\./g, '') : plain}@${domain}`;
}

const marks = (list) => list.map(() => '?').join(',');

/** The campaign email this one answers, from In-Reply-To and References (SES reports only the part before the @). */
function answeredMessage(h, productIds) {
  const refs = [...`${h['in-reply-to'] || ''} ${h.references || ''}`.matchAll(/<([^<>\s]{1,300})>/g)].map((m) => m[1]).slice(0, 50);
  if (!refs.length) return null;
  const ids = [...new Set(refs.flatMap((r) => [r, r.split('@')[0]]))];
  return db().prepare(`SELECT * FROM cmp_messages WHERE provider_id IN (${marks(ids)}) AND product_id IN (${marks(productIds)}) AND test = 0 ORDER BY sent_at DESC LIMIT 1`).get(...ids, ...productIds) || null;
}

/** Decide what one incoming message means and act on it. Returns 'reply' | 'automatic' | 'other'. */
export function handleIncoming(products, { headers: h, receivedAt }) {
  const ws = products[0].workspace_id;
  const own = new Set(products.flatMap((p) => { const s = productSettings(p); return [s.replyTo, s.fromEmail].filter(Boolean); }));
  const from = writer(h, own);
  if (!from) return 'other';
  const answered = answeredMessage(h, products.map((p) => p.id));
  let contact = contactByEmail(ws, from);
  if (!contact && answered) { const c = getContact(answered.contact_id); if (c && baseAddress(c.email) === baseAddress(from)) contact = c; }
  if (!contact) return 'other';
  if (isAutomatic(h)) return 'automatic';

  const at = receivedAt + CLOCK_SLACK;
  const direct = answered?.contact_id === contact.id ? answered : null;
  // Someone who writes a fresh email instead of pressing Reply has also answered, if we emailed them recently.
  const emailed = db().prepare('SELECT 1 FROM cmp_messages WHERE contact_id = ? AND product_id = ? AND test = 0 AND sent_at IS NOT NULL AND created_at BETWEEN ? AND ?');
  const about = direct ? products.filter((p) => p.id === direct.product_id) : products.filter((p) => emailed.get(contact.id, p.id, receivedAt - 90 * DAY, at));
  let counted = false;
  for (const p of about) {
    // Already recorded: this message (or a later one) by an earlier check, or by hand or a workflow after it arrived.
    // That only avoids counting it twice. Follow-ups are always stopped, since a sequence may have started in between.
    const known = db().prepare(`SELECT 1 FROM cmp_events WHERE contact_id = ? AND product_id = ? AND type = 'reply'
      AND COALESCE(json_extract(data, '$.receivedAt'), created_at) >= ?`).get(contact.id, p.id, receivedAt);
    const { stopped } = markReplied(ws, contact.email, { productId: p.id, before: at, message: direct, data: { detected: true, receivedAt }, record: !known });
    if (!known || stopped) counted = true;
  }
  return counted ? 'reply' : 'other';
}

// ---------------- checking one mailbox ----------------
const productsWatching = (connectionId) => db().prepare("SELECT * FROM cmp_products WHERE json_extract(settings, '$.replyConnectionId') = ?").all(connectionId);
const state = (connectionId) => db().prepare('SELECT * FROM cmp_reply_checks WHERE connection_id = ?').get(connectionId);
const save = (connectionId, patch) => {
  const keys = Object.keys(patch);
  db().prepare(`UPDATE cmp_reply_checks SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE connection_id = ?`).run(...Object.values(patch), connectionId);
};

async function readMailbox(connectionId, products) {
  const started = now();
  const cred = await loadNodeCredential({ credentialId: connectionId }, products[0].workspace_id, { def: { authConnectors: ['google'] } });
  const headers = { authorization: `Bearer ${await googleToken(cred, SCOPE)}` };
  const base = gurl('https://gmail.googleapis.com/gmail/v1/users/me');
  const get = (path, query) => requestOk({ url: `${base}${path}`, query, headers }, 'Gmail');
  if (!state(connectionId).address) save(connectionId, { address: (await get('/profile')).emailAddress || null });

  // Spam and trash are left out by Gmail itself. Archived and labelled mail is included, because filters move replies around.
  const after = Math.floor((state(connectionId).since - OVERLAP) / 1000);
  const ids = []; let pageToken;
  do {
    const r = await get('/messages', { q: `after:${after} -in:sent -in:drafts -in:chats`, maxResults: 500, pageToken });
    ids.push(...(r.messages || []).map((m) => m.id)); pageToken = r.nextPageToken;
  } while (pageToken); // all of it: a page left out here would never be looked at again
  const seen = db().prepare('SELECT 1 FROM cmp_reply_seen WHERE connection_id = ? AND message_id = ?');
  const fresh = ids.filter((id) => !seen.get(connectionId, id)).reverse(); // Gmail lists newest first
  const batch = fresh.slice(0, PER_CHECK);
  const out = { checked: 0, replies: 0, automatic: 0, waiting: fresh.length - batch.length };
  const qs = `format=metadata&fields=${encodeURIComponent('id,internalDate,payload/headers')}&${HEADERS.map((x) => `metadataHeaders=${x}`).join('&')}`;
  for (let i = 0; i < batch.length; i += 10) {
    const mails = await Promise.all(batch.slice(i, i + 10).map((id) => get(`/messages/${encodeURIComponent(id)}?${qs}`).then((m) => ({ id, m }), (e) => { if (e.status === 404) return { id }; throw e; })));
    db().transaction(() => {
      for (const { id, m } of mails) {
        db().prepare('INSERT OR IGNORE INTO cmp_reply_seen (connection_id, message_id, seen_at) VALUES (?,?,?)').run(connectionId, id, now());
        if (!m) continue; // deleted meanwhile
        const h = Object.fromEntries((m.payload?.headers || []).map((x) => [x.name.toLowerCase(), x.value]));
        let what = 'other';
        try { what = handleIncoming(products, { headers: h, receivedAt: Number(m.internalDate) }); } catch (e) { log.error('could not process an incoming email', { connectionId, messageId: id, error: e.message }); } // one odd message must not block the rest
        out.checked++; if (what === 'reply') out.replies++; if (what === 'automatic') out.automatic++;
      }
    })();
  }
  if (!out.waiting) save(connectionId, { since: started });
  db().prepare('DELETE FROM cmp_reply_seen WHERE connection_id = ? AND seen_at < ?').run(connectionId, state(connectionId).since - 30 * DAY);
  return out;
}

/** Tell each product's Mattermost channel, once per channel. */
async function tell(products, text) {
  const done = new Set(); let sent = false;
  for (const p of products) {
    const s = productSettings(p); const key = `${s.alertConnectionId}|${s.alertChannel}`;
    if (done.has(key)) continue; done.add(key);
    try { sent = (await postAlert(p, text)) || sent; } catch (e) { log.warn('reply check alert not delivered', { productId: p.id, error: e.message }); }
  }
  return sent;
}

/** Say what to do about the usual cause (the Google sign-in ended); otherwise keep Google's own words. */
const reason = (e) => (e.status === 401 || /invalid_grant/.test(e.message) ? 'Google no longer accepts the sign-in for this mailbox. Open the connection and connect with Google again' : oneLine(e.message, 300) || 'Unknown error');

async function check(connectionId) {
  const products = productsWatching(connectionId);
  if (!products.length) return null;
  db().prepare('INSERT OR IGNORE INTO cmp_reply_checks (connection_id, since) VALUES (?,?)').run(connectionId, now() - LOOK_BACK);
  const names = products.map((p) => oneLine(p.name, 80)).join(', ');
  try {
    const out = await readMailbox(connectionId, products);
    const prev = state(connectionId);
    save(connectionId, { checked_at: now(), failing_since: null, fails: 0, error: null, alerted_at: null });
    if (prev.alerted_at) await tell(products, `:white_check_mark: **Replies are being checked again** for ${names}.`);
    if (out.replies) log.info('campaign replies found', { connectionId, replies: out.replies });
    return out;
  } catch (e) {
    const prev = state(connectionId);
    if (!prev) throw e; // the connection was deleted during the check
    const error = reason(e); const fails = prev.fails + 1;
    save(connectionId, { failing_since: prev.failing_since || now(), fails, error });
    log.warn('campaign reply check failed', { connectionId, error, fails });
    if (fails >= ALERT_AFTER_FAILS && !prev.alerted_at && await tell(products, `:warning: **Replies are not being checked** for ${names}\nReason: \`${error}\`\nFollow-ups are still going out, also to people who replied since. Replies that arrive meanwhile are found once the Google connection is fixed.`)) save(connectionId, { alerted_at: now() });
    throw new Error(error);
  }
}

/** Check one mailbox now. Two callers at once share the same check. */
export function checkMailbox(connectionId) {
  if (!running.has(connectionId)) running.set(connectionId, check(connectionId).finally(() => running.delete(connectionId)));
  return running.get(connectionId);
}

/** Check every mailbox. One that is slow or broken does not hold up the others. */
export async function checkReplies() {
  const list = db().prepare("SELECT DISTINCT c.id FROM connections c JOIN cmp_products p ON p.workspace_id = c.workspace_id AND json_extract(p.settings, '$.replyConnectionId') = c.id").all();
  await Promise.allSettled(list.map((c) => checkMailbox(c.id)));
}

/** A product started watching this mailbox: look back over recent mail again, for its contacts too. */
export function lookBack(connectionId) {
  db().prepare('DELETE FROM cmp_reply_checks WHERE connection_id = ?').run(connectionId);
  db().prepare('DELETE FROM cmp_reply_seen WHERE connection_id = ?').run(connectionId);
}

/** What the app shows for a product, or null when no mailbox is chosen. */
export function replyCheck(product) {
  const id = productSettings(product).replyConnectionId;
  if (!id) return null;
  if (!db().prepare("SELECT 1 FROM connections WHERE id = ? AND workspace_id = ? AND connector = 'google'").get(id, product.workspace_id)) return { failing: true, error: 'The Google connection was removed' };
  const s = state(id);
  return { failing: !!s?.failing_since, error: s?.error || null, since: s?.failing_since || null, checkedAt: s?.checked_at || null, address: s?.address || null };
}

export const replyProblemsIn = (ws) => db().prepare('SELECT * FROM cmp_products WHERE workspace_id = ? ORDER BY name').all(ws)
  .map((p) => ({ productId: p.id, productName: p.name, ...replyCheck(p) })).filter((x) => x.failing);

export function startReplies() { if (!timer) { timer = setInterval(() => checkReplies().catch((e) => log.error('reply check failed', { error: e.message })), CHECK_MS); timer.unref?.(); } }
export function stopReplies() { if (timer) clearInterval(timer); timer = null; }
