// Campaign sender: a ticker that sends due sequence steps, respecting consent, suppression, per-product daily
// limits with domain warm-up, sending windows in the product's time zone, and a test-recipient safety switch.
import { getDb, now, j } from '../db.js';
import { uid } from '../crypto.js';
import { log } from '../logger.js';
import { productSettings, getProduct, getContact, membership, blockedReason, matchesAudience, stopEnrollments, addEvent } from './store.js';
import { buildEmail, publicBase, sign } from './render.js';
import { loadSender, deliver } from './senders.js';
import { isOutage, holdingOff, markFailing, markWorking } from './health.js';

const TICK_MS = 15000;
const PER_TICK_PER_PRODUCT = 40;
const MAX_ATTEMPTS = 3;
let timer = null; let running = false;
const db = () => getDb();

/** Today's sending allowance: the configured limit, ramped up from the first real send when warm-up is on. */
export function dailyAllowance(product, s = productSettings(product)) {
  if (!s.warmup?.enabled) return s.dailyLimit;
  const first = db().prepare('SELECT MIN(sent_at) t FROM cmp_messages WHERE product_id = ? AND test = 0 AND sent_at IS NOT NULL').get(product.id)?.t;
  const days = first ? Math.floor((now() - first) / 86400e3) : 0;
  return Math.max(1, Math.min(s.dailyLimit, Math.floor(s.warmup.start * (1 + s.warmup.growthPct / 100) ** days)));
}
export const sentLast24h = (productId) => db().prepare('SELECT COUNT(*) n FROM cmp_messages WHERE product_id = ? AND test = 0 AND sent_at >= ?').get(productId, now() - 86400e3).n;

export function inSendWindow(s, at = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: s.timezone, hour: 'numeric', hourCycle: 'h23', weekday: 'short' }).formatToParts(at).map((p) => [p.type, p.value]));
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  const hour = Number(parts.hour);
  return s.sendWindow.days.includes(day) && hour >= s.sendWindow.start && hour < s.sendWindow.end;
}

/**
 * Render and deliver one email now. Used by the ticker, test sends and double opt-in confirmations.
 * Returns the cmp_messages row. Throws only for configuration errors when `throwOnConfig`.
 */
export async function sendMessage({ product, contact, mem, step, sequence = null, enrollmentId = null, test = false, to = null, confirmUrl = null, transactional = false }) {
  const s = productSettings(product);
  const id = uid('msg_').toLowerCase();
  const redirect = !test && s.testRecipient ? s.testRecipient : null;
  const isTest = test || !!redirect;
  const rcpt = to || redirect || contact.email;
  db().prepare('INSERT INTO cmp_messages (id, workspace_id, product_id, sequence_id, step_id, enrollment_id, contact_id, email, subject, status, test, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, product.workspace_id, product.id, sequence?.id || null, step.id || null, enrollmentId, contact?.id || null, rcpt, null, 'queued', isTest ? 1 : 0, now());
  try {
    const built = buildEmail({ product, sequence, step, contact, mem, messageId: id, confirmUrl });
    const subject = isTest ? `[TEST${redirect || test ? ` → ${contact?.email || 'sample'}` : ''}] ${built.subject}` : built.subject;
    let r;
    try {
      r = await deliver(loadSender(product, s), s, { to: rcpt, subject, html: built.html, text: built.text, headers: transactional ? { ...built.headers } : built.headers, messageId: id });
    } catch (e) { e.outage = isOutage(e, s); throw e; }
    db().prepare("UPDATE cmp_messages SET status = 'sent', subject = ?, provider = ?, provider_id = ?, links = ?, sent_at = ? WHERE id = ?").run(subject, r.provider, r.providerId || null, JSON.stringify(built.links), now(), id);
  } catch (e) {
    db().prepare("UPDATE cmp_messages SET status = 'failed', error = ? WHERE id = ?").run(String(e.message).slice(0, 500), id);
    if (e.code === 'NO_SENDER') e.config = true;
    throw Object.assign(e, { messageId: id });
  }
  // The email is out: nothing after this point may make it look unsent, or it would go out twice.
  await markWorking(product).catch((e) => log.error('could not record recovery', { productId: product.id, error: e.message }));
  return db().prepare('SELECT * FROM cmp_messages WHERE id = ?').get(id);
}

async function processEnrollment(enr, product, s) {
  const seq = db().prepare('SELECT * FROM cmp_sequences WHERE id = ?').get(enr.sequence_id);
  if (!seq || seq.status === 'archived') return stopEnrollments({ id: enr.id }, 'sequence archived');
  if (seq.status !== 'active') return 'paused';
  const steps = j(seq.steps, []);
  const step = steps[enr.step];
  if (!step) { db().prepare("UPDATE cmp_enrollments SET status = 'completed', next_at = NULL, updated_at = ? WHERE id = ?").run(now(), enr.id); return 'completed'; }
  const contact = getContact(enr.contact_id);
  const mem = contact && membership(contact.id, seq.product_id);
  const blocked = blockedReason(contact, mem);
  if (blocked) return stopEnrollments({ id: enr.id }, blocked);
  if (j(seq.settings, {}).exitWhenLeavingAudience && !matchesAudience(j(seq.audience, {}), contact, mem)) return stopEnrollments({ id: enr.id }, 'left the audience');
  try {
    await sendMessage({ product, contact, mem, step, sequence: seq, enrollmentId: enr.id });
  } catch (e) {
    if (e.outage) { // nobody can be emailed right now: keep this person's place and don't use up their attempts
      if (e.messageId) db().prepare("DELETE FROM cmp_messages WHERE id = ? AND status = 'failed'").run(e.messageId);
      db().prepare('UPDATE cmp_enrollments SET next_at = ? WHERE id = ?').run(now(), enr.id); // back of the queue, so one bad message can't block the rest
      throw e;
    }
    const fails = db().prepare("SELECT COUNT(*) n FROM cmp_messages WHERE enrollment_id = ? AND step_id = ? AND status = 'failed'").get(enr.id, step.id).n;
    if (e.permanent || fails >= MAX_ATTEMPTS) { stopEnrollments({ id: enr.id }, `send failed: ${String(e.message).slice(0, 80)}`); addEvent({ workspaceId: product.workspace_id, productId: product.id, contactId: contact.id, sequenceId: seq.id, type: 'send_failed', data: { error: e.message } }); return 'failed'; }
    db().prepare('UPDATE cmp_enrollments SET next_at = ?, updated_at = ? WHERE id = ?').run(now() + 30 * 60e3 * fails, now(), enr.id);
    return 'retry';
  }
  const next = enr.step + 1;
  if (next < steps.length) db().prepare('UPDATE cmp_enrollments SET step = ?, next_at = ?, updated_at = ? WHERE id = ?').run(next, now() + Math.max(0, Number(steps[next].delayHours) || 0) * 3600e3, now(), enr.id);
  else db().prepare("UPDATE cmp_enrollments SET step = ?, status = 'completed', next_at = NULL, updated_at = ? WHERE id = ?").run(next, now(), enr.id);
  return 'sent';
}

/** One pass of the sender. `ignoreWindow` lets tests and "send now" run outside business hours. */
export async function tickCampaigns({ ignoreWindow = false, workspaceId = null } = {}) {
  if (running) return { skipped: true };
  running = true;
  const summary = { sent: 0, stopped: 0, retry: 0, deferred: 0, errors: [] };
  try {
    const due = db().prepare(`SELECT e.*, p.id AS pid FROM cmp_enrollments e JOIN cmp_products p ON p.id = e.product_id WHERE e.status = 'active' AND e.next_at <= ? ${workspaceId ? 'AND p.workspace_id = ?' : ''} ORDER BY e.next_at LIMIT 2000`).all(now(), ...(workspaceId ? [workspaceId] : []));
    const byProduct = new Map();
    for (const e of due) (byProduct.get(e.pid) || byProduct.set(e.pid, []).get(e.pid)).push(e);
    for (const [pid, list] of byProduct) {
      const product = getProduct(pid); const s = productSettings(product);
      if (!ignoreWindow && !inSendWindow(s)) { summary.deferred += list.length; continue; }
      if (!ignoreWindow && holdingOff(pid)) { summary.deferred += list.length; continue; }
      let budget = Math.min(PER_TICK_PER_PRODUCT, dailyAllowance(product, s) - sentLast24h(pid));
      for (const enr of list) {
        if (budget <= 0) { summary.deferred++; continue; }
        try {
          const r = await processEnrollment(enr, product, s);
          if (r === 'sent') { summary.sent++; budget--; } else if (r === 'retry') summary.retry++; else if (typeof r === 'number' || r === 'failed') summary.stopped++;
        } catch (e) {
          summary.errors.push({ productId: pid, error: e.message });
          await markFailing(product, e);
          break;
        }
      }
    }
  } finally { running = false; }
  return summary;
}

export function startCampaigns() { if (!timer) { timer = setInterval(() => tickCampaigns().catch((e) => log.error('campaign tick failed', { error: e.message })), TICK_MS); timer.unref?.(); } }
export function stopCampaigns() { if (timer) clearInterval(timer); timer = null; }

/** Double opt-in confirmation email (transactional: ignores daily limits, still respects suppression). */
export async function sendConfirmation(product, contact, mem) {
  const s = productSettings(product);
  const url = `${publicBase()}/c/${encodeURIComponent(mem.confirm_token)}`;
  const step = { id: 'confirm', subject: s.confirmSubject || `Please confirm your subscription to {{ product_name }}`,
    body: s.confirmBody || `Hi {{ first_name | there }},\n\nPlease confirm you want emails from **{{ product_name }}**.\n\n[[button: Yes, subscribe me | {{ confirm_url }}]]\n\nIf you did not sign up, ignore this email and you will not hear from us.` };
  return sendMessage({ product, contact, mem, step, confirmUrl: url, transactional: true });
}

export const signedLink = sign;
