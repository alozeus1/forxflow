// Campaigns core: products (brands), contacts, per-product consent, suppression, stages, audiences, enrollment, events.
// Rules that protect deliverability and compliance live here so every entry point (UI, API, forms, app events,
// workflow steps, MCP) behaves the same way.
import { getDb, now, j } from '../db.js';
import { uid, encrypt, decrypt, randomToken } from '../crypto.js';
import { bus } from '../engine/events.js';

export const STAGES = ['lead', 'subscriber', 'trial', 'active', 'churned'];
// Why we may email someone. "unknown" (e.g. a bought or scraped list) can never be emailed.
export const BASES = ['opt_in', 'customer', 'legitimate_interest', 'unknown'];
export const SENDABLE_BASES = ['opt_in', 'customer', 'legitimate_interest'];
// Product events your apps send, and the stage each one moves a contact to.
export const EVENT_STAGE = { signup: 'trial', activated: 'active', subscribed: 'active', churned: 'churned', lead: 'lead' };
export const CONVERSION_EVENTS = ['signup', 'activated', 'subscribed'];

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export function normEmail(e) {
  const s = String(e || '').trim().toLowerCase();
  if (s.length > 254 || !EMAIL_RE.test(s)) return null;
  return s;
}
export const httpErr = (status, message) => Object.assign(new Error(message), { status });
const db = () => getDb();
const clean = (v, max = 200) => (v === undefined || v === null || v === '' ? null : String(v).trim().slice(0, max));

// ---------------- products ----------------
export const DEFAULT_PRODUCT_SETTINGS = {
  fromName: '', fromEmail: '', replyTo: '', senderConnectionId: '',
  dailyLimit: 300, warmup: { enabled: true, start: 30, growthPct: 30 },
  timezone: 'Africa/Lagos', sendWindow: { start: 8, end: 18, days: [1, 2, 3, 4, 5] },
  postalAddress: '', companyName: 'Web Forx Technology Limited', brandColor: '#0f766e',
  trackOpens: true, trackClicks: true, utmSource: 'forxflow',
  doubleOptIn: true, allowedOrigins: [], testRecipient: '', sesConfigurationSet: '',
  alertConnectionId: '', alertChannel: '', // Mattermost: where "cannot send" alerts go
  replyConnectionId: '', // Google connection of the mailbox that receives replies
};

export function productSettings(row) {
  const s = { ...DEFAULT_PRODUCT_SETTINGS, ...j(row.settings, {}) };
  s.warmup = { ...DEFAULT_PRODUCT_SETTINGS.warmup, ...(s.warmup || {}) };
  s.sendWindow = { ...DEFAULT_PRODUCT_SETTINGS.sendWindow, ...(s.sendWindow || {}) };
  return s;
}
export function productSecrets(row) { try { return JSON.parse(decrypt(row.secret_enc)); } catch { return {}; } }
export function setProductSecrets(id, patch) {
  const row = getProduct(id);
  const next = { ...productSecrets(row), ...patch };
  db().prepare('UPDATE cmp_products SET secret_enc = ?, updated_at = ? WHERE id = ?').run(encrypt(JSON.stringify(next)), now(), id);
  return next;
}
export const getProduct = (id) => db().prepare('SELECT * FROM cmp_products WHERE id = ?').get(id);
export const productsIn = (ws) => db().prepare('SELECT * FROM cmp_products WHERE workspace_id = ? ORDER BY name').all(ws);

const slugify = (s) => String(s || '').toLowerCase().replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'product';

export function sanitizeSettings(input = {}, prev = DEFAULT_PRODUCT_SETTINGS) {
  const s = { ...prev };
  const str = (k, max = 300) => { if (input[k] !== undefined) s[k] = String(input[k] ?? '').trim().slice(0, max); };
  ['fromName', 'replyTo', 'senderConnectionId', 'postalAddress', 'companyName', 'timezone', 'utmSource', 'sesConfigurationSet', 'brandColor', 'alertConnectionId', 'replyConnectionId'].forEach((k) => str(k, k === 'postalAddress' ? 400 : 200));
  if (input.fromEmail !== undefined) { const e = input.fromEmail ? normEmail(input.fromEmail) : ''; if (input.fromEmail && !e) throw httpErr(400, 'From email is not a valid address'); s.fromEmail = e; }
  if (input.replyTo) { const e = normEmail(input.replyTo); if (!e) throw httpErr(400, 'Reply-to is not a valid address'); s.replyTo = e; }
  if (input.testRecipient !== undefined) { const e = input.testRecipient ? normEmail(input.testRecipient) : ''; if (input.testRecipient && !e) throw httpErr(400, 'Test recipient is not a valid address'); s.testRecipient = e; }
  if (input.alertChannel !== undefined) {
    const ch = String(input.alertChannel || '').trim().replace(/^[~#]/, '');
    if (ch && !/^[a-z0-9_-]{1,64}(\/[a-z0-9_-]{1,64})?$/.test(ch)) throw httpErr(400, 'Alert channel must be team/channel (as in the Mattermost address bar) or a channel ID');
    s.alertChannel = ch;
  }
  if (input.dailyLimit !== undefined) s.dailyLimit = Math.max(1, Math.min(100000, Math.floor(Number(input.dailyLimit) || 1)));
  for (const k of ['trackOpens', 'trackClicks', 'doubleOptIn']) if (input[k] !== undefined) s[k] = !!input[k];
  if (input.warmup) s.warmup = { enabled: !!input.warmup.enabled, start: Math.max(1, Math.min(5000, Number(input.warmup.start) || 30)), growthPct: Math.max(1, Math.min(200, Number(input.warmup.growthPct) || 30)) };
  if (input.sendWindow) {
    const st = Math.max(0, Math.min(23, Math.floor(Number(input.sendWindow.start ?? 8))));
    const en = Math.max(1, Math.min(24, Math.floor(Number(input.sendWindow.end ?? 18))));
    const days = Array.isArray(input.sendWindow.days) ? [...new Set(input.sendWindow.days.map(Number).filter((d) => d >= 0 && d <= 6))] : prev.sendWindow.days;
    if (en <= st) throw httpErr(400, 'Send window must end after it starts');
    if (!days.length) throw httpErr(400, 'Pick at least one sending day');
    s.sendWindow = { start: st, end: en, days };
  }
  if (input.allowedOrigins !== undefined) s.allowedOrigins = (Array.isArray(input.allowedOrigins) ? input.allowedOrigins : String(input.allowedOrigins).split(/[\s,]+/)).map((o) => String(o).trim().replace(/\/+$/, '')).filter((o) => /^https?:\/\/[^/]+$/.test(o)).slice(0, 20);
  try { new Intl.DateTimeFormat('en', { timeZone: s.timezone }); } catch { throw httpErr(400, `Unknown time zone "${s.timezone}"`); }
  return s;
}

export function createProduct(ws, { name, url, settings }) {
  const n = clean(name, 80); if (!n) throw httpErr(400, 'Product name is required');
  const u = clean(url, 300); if (u && !/^https?:\/\//.test(u)) throw httpErr(400, 'Product URL must start with https://');
  let slug = slugify(n);
  for (let i = 2; db().prepare('SELECT 1 FROM cmp_products WHERE workspace_id = ? AND slug = ?').get(ws, slug); i++) slug = `${slugify(n)}-${i}`;
  const id = uid('prd_').toLowerCase();
  const secrets = { eventSecret: randomToken(32), hookToken: randomToken(18), resendWebhookSecret: '' };
  const s = sanitizeSettings(settings || {}, DEFAULT_PRODUCT_SETTINGS);
  if (!s.allowedOrigins.length && u) s.allowedOrigins = [new URL(u).origin];
  db().prepare('INSERT INTO cmp_products (id, workspace_id, slug, name, url, settings, secret_enc, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, ws, slug, n, u, JSON.stringify(s), encrypt(JSON.stringify(secrets)), now(), now());
  return getProduct(id);
}

export function updateProduct(id, { name, url, settings }) {
  const row = getProduct(id);
  const s = settings ? sanitizeSettings(settings, productSettings(row)) : productSettings(row);
  const u = url !== undefined ? clean(url, 300) : row.url;
  if (u && !/^https?:\/\//.test(u)) throw httpErr(400, 'Product URL must start with https://');
  db().prepare('UPDATE cmp_products SET name = ?, url = ?, settings = ?, updated_at = ? WHERE id = ?').run(clean(name, 80) || row.name, u, JSON.stringify(s), now(), id);
  return getProduct(id);
}

// ---------------- suppression ----------------
export const isSuppressed = (ws, email) => db().prepare('SELECT reason FROM cmp_suppressions WHERE workspace_id = ? AND email = ?').get(ws, email)?.reason || null;

export function suppress(ws, email, reason, detail = null) {
  const e = normEmail(email); if (!e) return false;
  db().prepare('INSERT INTO cmp_suppressions (workspace_id, email, reason, detail, created_at) VALUES (?,?,?,?,?) ON CONFLICT(workspace_id, email) DO NOTHING').run(ws, e, reason, detail ? String(detail).slice(0, 500) : null, now());
  const c = contactByEmail(ws, e);
  if (c) {
    stopEnrollments({ contactId: c.id }, `suppressed:${reason}`);
    addEvent({ workspaceId: ws, contactId: c.id, type: reason === 'complaint' ? 'complaint' : reason === 'bounce' ? 'bounce' : 'unsubscribe', data: { scope: 'all', reason, detail } });
  }
  return true;
}

// ---------------- contacts ----------------
export const contactByEmail = (ws, email) => db().prepare('SELECT * FROM cmp_contacts WHERE workspace_id = ? AND email = ?').get(ws, email);
export const getContact = (id) => db().prepare('SELECT * FROM cmp_contacts WHERE id = ?').get(id);
export const membership = (contactId, productId) => db().prepare('SELECT * FROM cmp_memberships WHERE contact_id = ? AND product_id = ?').get(contactId, productId);

const FIELDS = ['first_name', 'last_name', 'company', 'title', 'phone', 'country', 'timezone'];
const ALIASES = { firstName: 'first_name', lastName: 'last_name', firstname: 'first_name', lastname: 'last_name', 'first name': 'first_name', 'last name': 'last_name', organisation: 'company', organization: 'company', job_title: 'title', jobTitle: 'title' };
export function pickContactFields(input = {}) {
  const out = {};
  for (const [k, v] of Object.entries(input)) { const key = ALIASES[k] || k; if (FIELDS.includes(key) && v !== undefined && v !== null && v !== '') out[key] = clean(v, 120); }
  if (input.name && !out.first_name) { const [f, ...rest] = String(input.name).trim().split(/\s+/); out.first_name = clean(f, 120); if (rest.length && !out.last_name) out.last_name = clean(rest.join(' '), 120); }
  return out;
}
const normTags = (t) => [...new Set((Array.isArray(t) ? t : String(t || '').split(',')).map((x) => String(x).trim().toLowerCase().replace(/[^a-z0-9:_-]+/g, '-').slice(0, 40)).filter(Boolean))].slice(0, 50);

/**
 * Create or update a contact and (optionally) their membership of a product.
 * consent: { basis, source, ip } — required when creating a membership. Unsubscribed members are never re-subscribed
 * here; only a confirmed opt-in (double opt-in link) can do that.
 */
export function upsertContact(ws, input, { productId, consent, stage, pending = false, tags, attributes, source } = {}) {
  const email = normEmail(input.email);
  if (!email) throw httpErr(400, `Invalid email address: ${String(input.email || '').slice(0, 80)}`);
  const fields = pickContactFields(input);
  const t = now();
  let c = contactByEmail(ws, email); let created = false;
  if (!c) {
    const id = uid('ct_').toLowerCase();
    db().prepare(`INSERT INTO cmp_contacts (id, workspace_id, email, ${FIELDS.join(', ')}, tags, attributes, source, created_at, updated_at, last_activity_at) VALUES (?,?,?,${FIELDS.map(() => '?').join(',')},?,?,?,?,?,?)`)
      .run(id, ws, email, ...FIELDS.map((f) => fields[f] ?? null), JSON.stringify(normTags(tags || input.tags)), JSON.stringify(attributes || input.attributes || {}), clean(source || consent?.source, 120), t, t, t);
    c = getContact(id); created = true;
  } else {
    const nextTags = normTags([...j(c.tags, []), ...normTags(tags || input.tags)]);
    const nextAttr = { ...j(c.attributes, {}), ...(attributes || input.attributes || {}) };
    const sets = Object.entries(fields).map(([k]) => `${k} = ?`);
    db().prepare(`UPDATE cmp_contacts SET ${[...sets, 'tags = ?', 'attributes = ?', 'updated_at = ?'].join(', ')} WHERE id = ?`).run(...Object.values(fields), JSON.stringify(nextTags), JSON.stringify(nextAttr), t, c.id);
    c = getContact(c.id);
  }
  let mem = null; let newMember = false;
  if (productId) {
    mem = membership(c.id, productId);
    if (!mem) {
      if (!consent?.basis || !BASES.includes(consent.basis)) throw httpErr(400, `Choose why you may email ${email} (consent basis: ${BASES.join(', ')})`);
      db().prepare('INSERT INTO cmp_memberships (contact_id, product_id, stage, status, consent_basis, consent_source, consent_at, consent_ip, confirm_token, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .run(c.id, productId, STAGES.includes(stage) ? stage : 'lead', pending ? 'pending' : 'subscribed', consent.basis, clean(consent.source, 200), pending ? null : t, clean(consent.ip, 64), pending ? randomToken(18) : null, t, t);
      mem = membership(c.id, productId); newMember = true;
      addEvent({ workspaceId: ws, productId, contactId: c.id, type: pending ? 'pending_confirmation' : 'subscribed_list', data: { basis: consent.basis, source: consent.source } });
    } else if (stage && STAGES.includes(stage) && stage !== mem.stage) {
      setStage(c.id, productId, stage);
      mem = membership(c.id, productId);
    }
  }
  return { contact: c, membership: mem, created, newMember };
}

export function setStage(contactId, productId, stage, { reason } = {}) {
  if (!STAGES.includes(stage)) throw httpErr(400, `Stage must be one of ${STAGES.join(', ')}`);
  const mem = membership(contactId, productId);
  if (!mem || mem.stage === stage) return mem;
  db().prepare('UPDATE cmp_memberships SET stage = ?, updated_at = ? WHERE contact_id = ? AND product_id = ?').run(stage, now(), contactId, productId);
  const c = getContact(contactId);
  addEvent({ workspaceId: c.workspace_id, productId, contactId, type: 'stage_changed', data: { from: mem.stage, to: stage, reason } });
  // Sequences can stop when someone reaches a stage (e.g. a lead-nurture stops once they become a trial user).
  for (const e of db().prepare("SELECT e.id, s.settings FROM cmp_enrollments e JOIN cmp_sequences s ON s.id = e.sequence_id WHERE e.contact_id = ? AND e.product_id = ? AND e.status = 'active'").all(contactId, productId)) {
    if ((j(e.settings, {}).stopOnStages || []).includes(stage)) stopEnrollments({ id: e.id }, `reached:${stage}`);
  }
  autoEnroll(contactId, productId, { kind: 'audience' });
  return membership(contactId, productId);
}

export function unsubscribe(contactId, productId, { scope = 'product', source = 'link' } = {}) {
  const c = getContact(contactId); if (!c) return;
  if (scope === 'all') { suppress(c.workspace_id, c.email, 'unsubscribed', `all brands via ${source}`); db().prepare("UPDATE cmp_memberships SET status = 'unsubscribed', updated_at = ? WHERE contact_id = ?").run(now(), contactId); return; }
  const mem = membership(contactId, productId);
  if (!mem || mem.status === 'unsubscribed') return;
  db().prepare("UPDATE cmp_memberships SET status = 'unsubscribed', updated_at = ? WHERE contact_id = ? AND product_id = ?").run(now(), contactId, productId);
  stopEnrollments({ contactId, productId }, 'unsubscribed');
  addEvent({ workspaceId: c.workspace_id, productId, contactId, type: 'unsubscribe', data: { scope: 'product', source } });
}

export function confirmOptIn(token, ip) {
  const mem = db().prepare("SELECT * FROM cmp_memberships WHERE confirm_token = ? AND status = 'pending'").get(String(token || ''));
  if (!mem) return null;
  db().prepare("UPDATE cmp_memberships SET status = 'subscribed', consent_at = ?, consent_ip = COALESCE(?, consent_ip), confirm_token = NULL, updated_at = ? WHERE contact_id = ? AND product_id = ?").run(now(), clean(ip, 64), now(), mem.contact_id, mem.product_id);
  const c = getContact(mem.contact_id);
  addEvent({ workspaceId: c.workspace_id, productId: mem.product_id, contactId: c.id, type: 'confirmed', data: {} });
  autoEnroll(c.id, mem.product_id, { kind: 'audience' });
  autoEnroll(c.id, mem.product_id, { kind: 'event', event: 'form_submit' });
  return { contact: c, membership: membership(c.id, mem.product_id) };
}

/** Why a contact cannot be emailed for a product right now (null = OK). */
export function blockedReason(contact, mem) {
  if (!contact) return 'contact deleted';
  const sup = isSuppressed(contact.workspace_id, contact.email);
  if (sup) return `suppressed (${sup})`;
  if (!mem) return 'not on this product\'s list';
  if (mem.status === 'unsubscribed') return 'unsubscribed';
  if (mem.status === 'pending') return 'waiting for double opt-in confirmation';
  if (!SENDABLE_BASES.includes(mem.consent_basis)) return 'no lawful basis to email (consent unknown)';
  return null;
}

// ---------------- audiences & enrollment ----------------
export function matchesAudience(aud = {}, contact, mem) {
  if (!mem) return false;
  if (aud.stages?.length && !aud.stages.includes(mem.stage)) return false;
  if (aud.bases?.length && !aud.bases.includes(mem.consent_basis)) return false;
  const tags = j(contact.tags, []);
  if (aud.tagsAny?.length && !aud.tagsAny.some((t) => tags.includes(t))) return false;
  if (aud.tagsAll?.length && !aud.tagsAll.every((t) => tags.includes(t))) return false;
  if (aud.excludeTags?.length && aud.excludeTags.some((t) => tags.includes(t))) return false;
  if (aud.countries?.length && !aud.countries.map((x) => String(x).toLowerCase()).includes(String(contact.country || '').toLowerCase())) return false;
  return true;
}

export function enroll(seq, contactId, { manual = false } = {}) {
  const c = getContact(contactId);
  const mem = membership(contactId, seq.product_id);
  const steps = j(seq.steps, []);
  if (!steps.length) return { ok: false, reason: 'sequence has no steps' };
  const blocked = blockedReason(c, mem);
  if (blocked) return { ok: false, reason: blocked };
  if (!manual && !matchesAudience(j(seq.audience, {}), c, mem)) return { ok: false, reason: 'not in the audience' };
  const t = now();
  const r = db().prepare('INSERT INTO cmp_enrollments (id, sequence_id, contact_id, product_id, status, step, next_at, enrolled_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(sequence_id, contact_id) DO NOTHING')
    .run(uid('enr_').toLowerCase(), seq.id, contactId, seq.product_id, 'active', 0, t + Math.max(0, Number(steps[0].delayHours) || 0) * 3600e3, t, t);
  if (!r.changes) return { ok: false, reason: 'already enrolled' };
  addEvent({ workspaceId: seq.workspace_id, productId: seq.product_id, contactId, sequenceId: seq.id, type: 'enrolled', data: { manual } });
  return { ok: true };
}

/** Enroll a contact into active sequences whose trigger matches: audience (anyone who fits) or a product event. */
export function autoEnroll(contactId, productId, { kind, event } = {}) {
  const seqs = db().prepare("SELECT * FROM cmp_sequences WHERE product_id = ? AND status = 'active'").all(productId);
  const out = [];
  for (const s of seqs) {
    const st = j(s.settings, {});
    const trig = st.trigger || 'audience';
    if (kind === 'audience' && trig !== 'audience') continue;
    if (kind === 'event' && trig !== `event:${event}`) continue;
    const r = enroll(s, contactId);
    if (r.ok) out.push(s.id);
  }
  return out;
}

export function stopEnrollments(where, reason) {
  const cond = []; const args = [];
  if (where.id) { cond.push('id = ?'); args.push(where.id); }
  if (where.contactId) { cond.push('contact_id = ?'); args.push(where.contactId); }
  if (where.productId) { cond.push('product_id = ?'); args.push(where.productId); }
  if (where.sequenceId) { cond.push('sequence_id = ?'); args.push(where.sequenceId); }
  if (!cond.length) return 0;
  return db().prepare(`UPDATE cmp_enrollments SET status = 'stopped', stop_reason = ?, next_at = NULL, updated_at = ? WHERE status = 'active' AND ${cond.join(' AND ')}`).run(String(reason).slice(0, 120), now(), ...args).changes;
}

// ---------------- events ----------------
export function addEvent({ workspaceId, productId = null, contactId = null, type, sequenceId = null, messageId = null, data = {} }) {
  const id = uid('ev_').toLowerCase();
  db().prepare('INSERT INTO cmp_events (id, workspace_id, product_id, contact_id, type, sequence_id, message_id, data, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, workspaceId, productId, contactId, type, sequenceId, messageId, JSON.stringify(data || {}), now());
  if (contactId) db().prepare('UPDATE cmp_contacts SET last_activity_at = ? WHERE id = ?').run(now(), contactId);
  bus.emit('campaign:event', { id, workspaceId, productId, contactId, type, sequenceId, messageId, data });
  return id;
}

/**
 * An event from one of your products (signup, activated, subscribed, churned, or any custom name).
 * Moves the contact's stage, attributes conversions to the last email they clicked (else opened/received) in
 * the last 30 days, stops sequences that should end on conversion, and starts event-triggered sequences.
 */
export function productEvent(product, body, { ip } = {}) {
  const type = String(body.type || body.event || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 40);
  if (!type) throw httpErr(400, 'Event "type" is required (signup, activated, subscribed, churned or your own name)');
  const stage = body.stage && STAGES.includes(body.stage) ? body.stage : EVENT_STAGE[type];
  const { contact, membership: mem } = upsertContact(product.workspace_id, body, {
    productId: product.id, consent: { basis: body.consent?.basis && BASES.includes(body.consent.basis) ? body.consent.basis : 'customer', source: `${product.name} app: ${type}`, ip },
    tags: body.tags, attributes: body.attributes,
  });
  if (stage && mem && stage !== mem.stage) setStage(contact.id, product.id, stage, { reason: `event:${type}` });
  let attribution = null;
  if (CONVERSION_EVENTS.includes(type)) {
    const since = now() - 30 * 86400e3;
    const m = db().prepare('SELECT * FROM cmp_messages WHERE contact_id = ? AND product_id = ? AND test = 0 AND sent_at >= ? AND clicked_at IS NOT NULL ORDER BY clicked_at DESC LIMIT 1').get(contact.id, product.id, since)
      || db().prepare("SELECT * FROM cmp_messages WHERE contact_id = ? AND product_id = ? AND test = 0 AND sent_at >= ? AND status = 'sent' ORDER BY sent_at DESC LIMIT 1").get(contact.id, product.id, since);
    if (m) attribution = { messageId: m.id, sequenceId: m.sequence_id, stepId: m.step_id, via: m.clicked_at ? 'click' : m.opened_at ? 'open' : 'received' };
    for (const e of db().prepare("SELECT e.id, s.settings FROM cmp_enrollments e JOIN cmp_sequences s ON s.id = e.sequence_id WHERE e.contact_id = ? AND e.product_id = ? AND e.status = 'active'").all(contact.id, product.id)) {
      if (j(e.settings, {}).stopOnConversion !== false) stopEnrollments({ id: e.id }, `converted:${type}`);
    }
  }
  const evId = addEvent({ workspaceId: product.workspace_id, productId: product.id, contactId: contact.id, type, sequenceId: attribution?.sequenceId || null, messageId: attribution?.messageId || null, data: { ...(body.data || {}), attribution } });
  const enrolled = autoEnroll(contact.id, product.id, { kind: 'event', event: type });
  return { eventId: evId, contactId: contact.id, stage: membership(contact.id, product.id)?.stage, attribution, enrolledIn: enrolled };
}

/** `before`: when the reply arrived. Sequences started after that are left alone. `message`: the email they answered, if known. `record: false` stops follow-ups without counting another reply. */
export function markReplied(ws, email, { productId, before = now(), message = null, data = {}, record = true } = {}) {
  const c = contactByEmail(ws, normEmail(email) || '');
  if (!c) return { ok: false, reason: 'no such contact' };
  const rows = db().prepare(`SELECT e.id, e.product_id, e.sequence_id, s.settings FROM cmp_enrollments e JOIN cmp_sequences s ON s.id = e.sequence_id WHERE e.contact_id = ? AND e.status = 'active' AND e.enrolled_at <= ? ${productId ? 'AND e.product_id = ?' : ''}`).all(c.id, before, ...(productId ? [productId] : []));
  let stopped = 0;
  for (const r of rows) if (j(r.settings, {}).stopOnReply !== false) stopped += stopEnrollments({ id: r.id }, 'replied');
  if (!record) return { ok: true, stopped };
  const last = message || db().prepare(`SELECT * FROM cmp_messages WHERE contact_id = ? AND test = 0 ${productId ? 'AND product_id = ?' : ''} ORDER BY sent_at DESC LIMIT 1`).get(c.id, ...(productId ? [productId] : []));
  addEvent({ workspaceId: ws, productId: last?.product_id || productId || null, contactId: c.id, type: 'reply', sequenceId: last?.sequence_id || null, messageId: last?.id || null, data });
  return { ok: true, stopped };
}
