// Campaigns API: products (brands), contacts, suppression, sequences, stats.
import { Router } from 'express';
import { getDb, now, j } from '../db.js';
import { uid, randomToken } from '../crypto.js';
import { requireUser, wsAccess, HttpError } from '../auth.js';
import { audit } from '../audit.js';
import { wrap } from './util.js';
import { config } from '../config.js';
import {
  STAGES, BASES, SENDABLE_BASES, normEmail, getProduct, productsIn, productSettings, productSecrets, setProductSecrets, createProduct, updateProduct,
  upsertContact, getContact, setStage, unsubscribe, suppress, enroll, stopEnrollments, markReplied, productEvent, matchesAudience, blockedReason, membership,
} from '../campaigns/store.js';
import { buildEmail, unfinishedText } from '../campaigns/render.js';
import { sendMessage, tickCampaigns, dailyAllowance, sentLast24h, inSendWindow } from '../campaigns/engine.js';
import { SENDER_CONNECTORS } from '../campaigns/senders.js';
import { sendingProblem, problemsIn, postAlert, retrySoon } from '../campaigns/health.js';
import { replyCheck, replyProblemsIn, checkMailbox, lookBack } from '../campaigns/replies.js';

const r = Router();
r.use(requireUser);
const db = () => getDb();
const asHttp = (e) => (e instanceof HttpError ? e : new HttpError(e.status || 400, e.message));
const W = (req) => req.query.workspaceId || req.body?.workspaceId || req.apiKey?.workspace_id;
const read = (req, ws) => wsAccess(req, ws, 'operator', 'campaigns:read');
const write = (req, ws) => wsAccess(req, ws, 'editor', 'campaigns:write');
const loadProduct = (req, id, mode = 'read') => { const p = getProduct(id); if (!p) throw new HttpError(404, 'Product not found'); (mode === 'write' ? write : read)(req, p.workspace_id); return p; };
const loadSeq = (req, id, mode = 'read') => { const s = db().prepare('SELECT * FROM cmp_sequences WHERE id = ?').get(id); if (!s) throw new HttpError(404, 'Sequence not found'); (mode === 'write' ? write : read)(req, s.workspace_id); return s; };
const loadContact = (req, id, mode = 'read') => { const c = getContact(id); if (!c) throw new HttpError(404, 'Contact not found'); (mode === 'write' ? write : read)(req, c.workspace_id); return c; };

// ---------- serializers ----------
function endpoints(p) {
  const base = config.publicUrl.replace(/\/+$/, '');
  const sec = productSecrets(p);
  return { form: `${base}/f/${p.id}`, events: `${base}/e/${p.id}`, sesWebhook: `${base}/hooks/ses/${p.id}/${sec.hookToken}`, resendWebhook: `${base}/hooks/resend/${p.id}/${sec.hookToken}` };
}
function serializeProduct(p, { full = false } = {}) {
  const s = productSettings(p);
  const sec = productSecrets(p);
  const out = { id: p.id, slug: p.slug, name: p.name, url: p.url, settings: s, createdAt: p.created_at, updatedAt: p.updated_at,
    ready: readiness(p, s), problem: sendingProblem(p), replyCheck: replyCheck(p), allowanceToday: dailyAllowance(p, s), sentLast24h: sentLast24h(p.id), inSendWindow: inSendWindow(s) };
  if (full) out.endpoints = endpoints(p), out.hasResendSecret = !!sec.resendWebhookSecret, out.eventSecretHint = `${sec.eventSecret.slice(0, 4)}…`;
  return out;
}
function readiness(p, s) {
  const problems = [];
  if (!s.senderConnectionId) problems.push('Choose a sending connection');
  else { const c = db().prepare('SELECT connector, status FROM connections WHERE id = ? AND workspace_id = ?').get(s.senderConnectionId, p.workspace_id); if (!c) problems.push('The sending connection was removed'); else if (!SENDER_CONNECTORS.includes(c.connector)) problems.push('The sending connection is not SES, SMTP or Resend'); }
  if (!s.fromEmail) problems.push('Set the From address');
  if (!s.postalAddress) problems.push('Add your postal address (required in marketing email by CAN-SPAM)');
  return { ok: problems.length === 0, problems };
}
function serializeContact(c, { withMemberships = true } = {}) {
  const out = { id: c.id, email: c.email, firstName: c.first_name, lastName: c.last_name, company: c.company, title: c.title, phone: c.phone, country: c.country, timezone: c.timezone,
    tags: j(c.tags, []), attributes: j(c.attributes, {}), source: c.source, createdAt: c.created_at, updatedAt: c.updated_at, lastActivityAt: c.last_activity_at };
  if (withMemberships) out.memberships = db().prepare('SELECT m.*, p.name AS product_name FROM cmp_memberships m JOIN cmp_products p ON p.id = m.product_id WHERE m.contact_id = ?').all(c.id)
    .map((m) => ({ productId: m.product_id, productName: m.product_name, stage: m.stage, status: m.status, consentBasis: m.consent_basis, consentSource: m.consent_source, consentAt: m.consent_at }));
  const sup = db().prepare('SELECT reason, created_at FROM cmp_suppressions WHERE workspace_id = ? AND email = ?').get(c.workspace_id, c.email);
  out.suppressed = sup ? { reason: sup.reason, at: sup.created_at } : null;
  return out;
}
function serializeSeq(s) {
  const counts = Object.fromEntries(db().prepare('SELECT status, COUNT(*) n FROM cmp_enrollments WHERE sequence_id = ? GROUP BY status').all(s.id).map((x) => [x.status, x.n]));
  return { id: s.id, productId: s.product_id, name: s.name, slug: s.slug, status: s.status, audience: j(s.audience, {}), steps: j(s.steps, []), settings: j(s.settings, {}),
    createdAt: s.created_at, updatedAt: s.updated_at, activatedAt: s.activated_at, enrollments: counts };
}

// ---------- stats ----------
function messageStats(where, args) {
  const m = db().prepare(`SELECT COUNT(*) sent, SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) opened, SUM(CASE WHEN clicked_at IS NOT NULL THEN 1 ELSE 0 END) clicked,
    SUM(CASE WHEN status = 'bounced' THEN 1 ELSE 0 END) bounced, SUM(CASE WHEN status = 'complained' THEN 1 ELSE 0 END) complained
    FROM cmp_messages WHERE test = 0 AND sent_at IS NOT NULL AND ${where}`).get(...args);
  return { sent: m.sent || 0, opened: m.opened || 0, clicked: m.clicked || 0, bounced: m.bounced || 0, complained: m.complained || 0 };
}
function eventCounts(where, args) {
  return Object.fromEntries(db().prepare(`SELECT type, COUNT(DISTINCT contact_id) n FROM cmp_events WHERE ${where} GROUP BY type`).all(...args).map((x) => [x.type, x.n]));
}
function productStats(p, days = 30) {
  const since = now() - days * 86400e3;
  const m = messageStats('product_id = ? AND sent_at >= ?', [p.id, since]);
  const ev = eventCounts('product_id = ? AND created_at >= ?', [p.id, since]);
  const conv = db().prepare("SELECT COUNT(*) n FROM cmp_events WHERE product_id = ? AND created_at >= ? AND type IN ('signup','activated','subscribed') AND message_id IS NOT NULL").get(p.id, since).n;
  const stages = Object.fromEntries(db().prepare("SELECT stage, COUNT(*) n FROM cmp_memberships WHERE product_id = ? AND status != 'unsubscribed' GROUP BY stage").all(p.id).map((x) => [x.stage, x.n]));
  const audience = db().prepare("SELECT COUNT(*) n FROM cmp_memberships m JOIN cmp_contacts c ON c.id = m.contact_id WHERE m.product_id = ? AND m.status = 'subscribed' AND NOT EXISTS (SELECT 1 FROM cmp_suppressions s WHERE s.workspace_id = c.workspace_id AND s.email = c.email)").get(p.id).n;
  const rate = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  return { days, ...m, replied: ev.reply || 0, unsubscribed: ev.unsubscribe || 0, signups: ev.signup || 0, activated: ev.activated || 0, subscribedPaid: ev.subscribed || 0, attributedConversions: conv,
    rates: { open: rate(m.opened, m.sent), click: rate(m.clicked, m.sent), bounce: rate(m.bounced, m.sent), complaint: rate(m.complained, m.sent), unsubscribe: rate(ev.unsubscribe || 0, m.sent), conversion: rate(conv, m.sent) },
    stages, mailable: audience };
}
function series(p, days = 30) {
  const since = now() - days * 86400e3;
  const day = (t) => new Date(t).toISOString().slice(0, 10);
  const out = {}; for (let i = days - 1; i >= 0; i--) out[day(now() - i * 86400e3)] = { sent: 0, clicked: 0, conversions: 0 };
  for (const x of db().prepare('SELECT sent_at, clicked_at FROM cmp_messages WHERE product_id = ? AND test = 0 AND sent_at >= ?').all(p.id, since)) { out[day(x.sent_at)] && out[day(x.sent_at)].sent++; if (x.clicked_at && out[day(x.clicked_at)]) out[day(x.clicked_at)].clicked++; }
  for (const x of db().prepare("SELECT created_at FROM cmp_events WHERE product_id = ? AND created_at >= ? AND type IN ('signup','activated','subscribed')").all(p.id, since)) if (out[day(x.created_at)]) out[day(x.created_at)].conversions++;
  return Object.entries(out).map(([date, v]) => ({ date, ...v }));
}
function sequenceFunnel(s) {
  const steps = j(s.steps, []);
  return steps.map((st, i) => ({ stepId: st.id, index: i + 1, subject: st.subject, delayHours: st.delayHours, ...messageStats('sequence_id = ? AND step_id = ?', [s.id, st.id]) }));
}

// ---------- overview ----------
r.get('/overview', wrap(async (req, res) => {
  const ws = W(req); read(req, ws);
  const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
  const products = productsIn(ws).map((p) => ({ ...serializeProduct(p), stats: productStats(p, days) }));
  const contacts = db().prepare('SELECT COUNT(*) n FROM cmp_contacts WHERE workspace_id = ?').get(ws).n;
  const suppressed = db().prepare('SELECT COUNT(*) n FROM cmp_suppressions WHERE workspace_id = ?').get(ws).n;
  const activeSeqs = db().prepare("SELECT COUNT(*) n FROM cmp_sequences WHERE workspace_id = ? AND status = 'active'").get(ws).n;
  res.json({ products, totals: { contacts, suppressed, activeSequences: activeSeqs }, stages: STAGES, bases: BASES, senders: db().prepare(`SELECT id, name, connector, status FROM connections WHERE workspace_id = ? AND connector IN (${SENDER_CONNECTORS.map(() => '?').join(',')}) ORDER BY name`).all(ws, ...SENDER_CONNECTORS),
    alertConnections: db().prepare("SELECT id, name FROM connections WHERE workspace_id = ? AND connector = 'mattermost' ORDER BY name").all(ws),
    mailboxes: db().prepare("SELECT id, name, meta FROM connections WHERE workspace_id = ? AND connector = 'google' ORDER BY name").all(ws).map((c) => ({ id: c.id, name: c.name, account: j(c.meta, {}).account || null })) });
}));
// Small and cheap: the app polls this to show "cannot send" and "replies are not being checked" banners.
r.get('/problems', wrap(async (req, res) => { const ws = W(req); read(req, ws); res.json({ problems: problemsIn(ws), replyProblems: replyProblemsIn(ws) }); }));

// ---------- products ----------
r.post('/products', wrap(async (req, res) => {
  const ws = W(req); write(req, ws);
  try {
    const p = createProduct(ws, req.body || {});
    audit(req, 'campaign_product.created', { workspaceId: ws, targetType: 'cmp_product', targetId: p.id, meta: { name: p.name } });
    res.status(201).json({ product: serializeProduct(p, { full: true }), eventSecret: productSecrets(p).eventSecret });
  } catch (e) { throw asHttp(e); }
}));
r.get('/products/:id', wrap(async (req, res) => {
  const p = loadProduct(req, req.params.id);
  const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
  const seqs = db().prepare('SELECT * FROM cmp_sequences WHERE product_id = ? ORDER BY created_at DESC').all(p.id).map((s) => ({ ...serializeSeq(s), stats: messageStats('sequence_id = ?', [s.id]),
    conversions: db().prepare("SELECT COUNT(*) n FROM cmp_events WHERE sequence_id = ? AND type IN ('signup','activated','subscribed')").get(s.id).n }));
  res.json({ product: serializeProduct(p, { full: true }), stats: productStats(p, days), series: series(p, Math.min(days, 90)), sequences: seqs,
    recent: db().prepare('SELECT e.type, e.created_at, e.data, c.email FROM cmp_events e LEFT JOIN cmp_contacts c ON c.id = e.contact_id WHERE e.product_id = ? ORDER BY e.created_at DESC LIMIT 25').all(p.id).map((e) => ({ type: e.type, at: e.created_at, email: e.email, data: j(e.data, {}) })) });
}));
r.patch('/products/:id', wrap(async (req, res) => {
  const p = loadProduct(req, req.params.id, 'write');
  try {
    const s = req.body.settings || {};
    if (s.senderConnectionId) { const c = db().prepare('SELECT connector FROM connections WHERE id = ? AND workspace_id = ?').get(s.senderConnectionId, p.workspace_id); if (!c || !SENDER_CONNECTORS.includes(c.connector)) throw new HttpError(400, 'Choose an AWS (SES), SMTP or Resend connection from this workspace'); }
    if (s.alertConnectionId && !db().prepare("SELECT 1 FROM connections WHERE id = ? AND workspace_id = ? AND connector = 'mattermost'").get(s.alertConnectionId, p.workspace_id)) throw new HttpError(400, 'Choose a Mattermost connection from this workspace for alerts');
    if (s.replyConnectionId && !db().prepare("SELECT 1 FROM connections WHERE id = ? AND workspace_id = ? AND connector = 'google'").get(s.replyConnectionId, p.workspace_id)) throw new HttpError(400, 'Choose a Google connection from this workspace for the reply mailbox');
    const mailboxBefore = productSettings(p).replyConnectionId;
    if (req.body.resendWebhookSecret !== undefined) setProductSecrets(p.id, { resendWebhookSecret: String(req.body.resendWebhookSecret || '').trim() });
    const u = updateProduct(p.id, req.body);
    retrySoon(p.id);
    if (s.replyConnectionId && s.replyConnectionId !== mailboxBefore) lookBack(s.replyConnectionId);
    audit(req, 'campaign_product.updated', { workspaceId: p.workspace_id, targetType: 'cmp_product', targetId: p.id, meta: { keys: Object.keys(s) } });
    res.json({ product: serializeProduct(u, { full: true }) });
  } catch (e) { throw asHttp(e); }
}));
r.post('/products/:id/test-alert', wrap(async (req, res) => {
  const p = loadProduct(req, req.params.id, 'write');
  let sent;
  try { sent = await postAlert(p, `:bell: Test alert for **${p.name}**. ForxFlow will post here if its campaigns cannot send.`); } catch (e) { throw new HttpError(502, `Alert not delivered: ${e.message}`); }
  if (!sent) throw new HttpError(400, 'Choose a Mattermost connection and a channel, then save');
  res.json({ ok: true });
}));
r.post('/products/:id/check-replies', wrap(async (req, res) => {
  const p = loadProduct(req, req.params.id, 'write');
  const id = productSettings(p).replyConnectionId;
  if (!id) throw new HttpError(400, 'Choose the mailbox that receives replies, then save');
  if (!db().prepare("SELECT 1 FROM connections WHERE id = ? AND workspace_id = ? AND connector = 'google'").get(id, p.workspace_id)) throw new HttpError(400, 'The Google connection was removed. Choose another one');
  try { const out = await checkMailbox(id); res.json({ ...out, address: replyCheck(p).address }); } catch (e) { throw new HttpError(502, `Could not read the mailbox: ${e.message}`); }
}));
r.post('/products/:id/rotate-secret', wrap(async (req, res) => {
  const p = loadProduct(req, req.params.id, 'write');
  const what = req.body.which === 'hook' ? 'hookToken' : 'eventSecret';
  const next = setProductSecrets(p.id, { [what]: randomToken(what === 'hookToken' ? 18 : 32) });
  audit(req, 'campaign_product.secret_rotated', { workspaceId: p.workspace_id, targetType: 'cmp_product', targetId: p.id, meta: { which: what } });
  res.json(what === 'eventSecret' ? { eventSecret: next.eventSecret } : { endpoints: endpoints(getProduct(p.id)) });
}));
r.delete('/products/:id', wrap(async (req, res) => {
  const p = loadProduct(req, req.params.id, 'write');
  wsAccess(req, p.workspace_id, 'admin', 'campaigns:write');
  db().prepare('DELETE FROM cmp_products WHERE id = ?').run(p.id);
  audit(req, 'campaign_product.deleted', { workspaceId: p.workspace_id, targetType: 'cmp_product', targetId: p.id, meta: { name: p.name } });
  res.json({ ok: true });
}));

// ---------- contacts ----------
r.get('/contacts', wrap(async (req, res) => {
  const ws = W(req); read(req, ws);
  const where = ['c.workspace_id = ?']; const args = [ws];
  if (req.query.q) { where.push('(c.email LIKE ? OR c.first_name LIKE ? OR c.last_name LIKE ? OR c.company LIKE ?)'); const q = `%${String(req.query.q).toLowerCase()}%`; args.push(q, q, q, q); }
  if (req.query.tag) { where.push("EXISTS (SELECT 1 FROM json_each(c.tags) t WHERE t.value = ?)"); args.push(String(req.query.tag).toLowerCase()); }
  if (req.query.productId) {
    where.push('EXISTS (SELECT 1 FROM cmp_memberships m WHERE m.contact_id = c.id AND m.product_id = ?' + (req.query.stage ? ' AND m.stage = ?' : '') + (req.query.status ? ' AND m.status = ?' : '') + ')');
    args.push(req.query.productId); if (req.query.stage) args.push(req.query.stage); if (req.query.status) args.push(req.query.status);
  }
  if (req.query.suppressed === 'true') where.push('EXISTS (SELECT 1 FROM cmp_suppressions s WHERE s.workspace_id = c.workspace_id AND s.email = c.email)');
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100)); const offset = Math.max(0, Number(req.query.offset) || 0);
  const total = db().prepare(`SELECT COUNT(*) n FROM cmp_contacts c WHERE ${where.join(' AND ')}`).get(...args).n;
  const rows = db().prepare(`SELECT c.* FROM cmp_contacts c WHERE ${where.join(' AND ')} ORDER BY c.updated_at DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
  res.json({ total, contacts: rows.map((c) => serializeContact(c)) });
}));

r.post('/contacts', wrap(async (req, res) => {
  const ws = W(req); write(req, ws);
  const b = req.body || {};
  if (b.productId) { const p = getProduct(b.productId); if (!p || p.workspace_id !== ws) throw new HttpError(400, 'Unknown product'); }
  try {
    const out = upsertContact(ws, b, { productId: b.productId, consent: b.consentBasis ? { basis: b.consentBasis, source: b.consentSource || `added by ${req.user.email}` } : undefined, stage: b.stage, tags: b.tags, attributes: b.attributes, source: b.source || 'manual' });
    if (b.productId && out.newMember) (await import('../campaigns/store.js')).autoEnroll(out.contact.id, b.productId, { kind: 'audience' });
    audit(req, out.created ? 'contact.created' : 'contact.updated', { workspaceId: ws, targetType: 'contact', targetId: out.contact.id });
    res.status(out.created ? 201 : 200).json({ contact: serializeContact(getContact(out.contact.id)) });
  } catch (e) { throw asHttp(e); }
}));

// CSV (or JSON rows) import. Every row needs a consent basis — chosen once for the whole file.
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  const s = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; continue; }
    if (ch === '"') q = true; else if (ch === ',' || ch === ';' || ch === '\t') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((x) => x.some((c) => String(c).trim() !== ''));
}
r.post('/contacts/import', wrap(async (req, res) => {
  const ws = W(req); write(req, ws);
  const b = req.body || {};
  const p = getProduct(b.productId);
  if (!p || p.workspace_id !== ws) throw new HttpError(400, 'Choose which product these contacts belong to');
  if (!BASES.includes(b.consentBasis)) throw new HttpError(400, `Say why you may email these people: ${BASES.join(', ')}`);
  let records = Array.isArray(b.rows) ? b.rows : null;
  if (!records) {
    const grid = parseCsv(b.csv);
    if (grid.length < 2) throw new HttpError(400, 'The file needs a header row and at least one contact');
    const head = grid[0].map((h) => String(h).trim().toLowerCase().replace(/\s+/g, '_'));
    if (!head.some((h) => ['email', 'email_address', 'e-mail'].includes(h))) throw new HttpError(400, 'No "email" column found in the header row');
    records = grid.slice(1).map((r0) => Object.fromEntries(head.map((h, i) => [['email_address', 'e-mail'].includes(h) ? 'email' : h, r0[i] ?? ''])));
  }
  if (records.length > 20000) throw new HttpError(413, 'Import at most 20,000 contacts at a time');
  const out = { created: 0, updated: 0, addedToProduct: 0, skipped: [] };
  const tx = db().transaction(() => {
    records.forEach((rec, i) => {
      try {
        const { tags, ...rest } = rec;
        const known = ['email', 'first_name', 'last_name', 'name', 'company', 'title', 'phone', 'country', 'timezone', 'firstname', 'lastname', 'organization', 'organisation', 'job_title'];
        const attributes = Object.fromEntries(Object.entries(rest).filter(([k, v]) => !known.includes(k) && v !== '' && k !== 'stage').map(([k, v]) => [k.slice(0, 40), String(v).slice(0, 300)]));
        const r0 = upsertContact(ws, rest, { productId: p.id, consent: { basis: b.consentBasis, source: b.consentSource || `import by ${req.user.email}` }, stage: STAGES.includes(rec.stage) ? rec.stage : b.stage, tags: [...(b.tags || []), ...String(tags || '').split(/[|,]/)], attributes, source: b.source || 'import' });
        if (r0.created) out.created++; else out.updated++;
        if (r0.newMember) out.addedToProduct++;
      } catch (e) { out.skipped.push({ row: i + 2, email: rec.email || null, reason: e.message }); }
    });
  });
  tx();
  out.skipped = out.skipped.slice(0, 200);
  audit(req, 'contacts.imported', { workspaceId: ws, targetType: 'cmp_product', targetId: p.id, meta: { created: out.created, updated: out.updated, skipped: out.skipped.length, basis: b.consentBasis } });
  res.json(out);
}));

r.get('/contacts/export', wrap(async (req, res) => {
  const ws = W(req);
  if (req.apiKey) throw new HttpError(403, 'Exporting contacts needs a signed-in workspace admin (API keys cannot export personal data in bulk)');
  wsAccess(req, ws, 'admin', 'campaigns:read');
  const rows = db().prepare('SELECT * FROM cmp_contacts WHERE workspace_id = ? ORDER BY email').all(ws);
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['email', 'first_name', 'last_name', 'company', 'title', 'country', 'tags', 'products', 'suppressed'].join(',')];
  for (const c of rows) {
    const s = serializeContact(c);
    lines.push([c.email, c.first_name, c.last_name, c.company, c.title, c.country, s.tags.join('|'), s.memberships.map((m) => `${m.productName}:${m.stage}:${m.status}`).join('|'), s.suppressed?.reason || ''].map(q).join(','));
  }
  audit(req, 'contacts.exported', { workspaceId: ws, meta: { count: rows.length } });
  res.type('text/csv').set('content-disposition', 'attachment; filename="contacts.csv"').send(lines.join('\n'));
}));

r.get('/contacts/:id', wrap(async (req, res) => {
  const c = loadContact(req, req.params.id);
  res.json({ contact: serializeContact(c),
    timeline: db().prepare('SELECT e.type, e.created_at, e.data, p.name AS product, s.name AS sequence FROM cmp_events e LEFT JOIN cmp_products p ON p.id = e.product_id LEFT JOIN cmp_sequences s ON s.id = e.sequence_id WHERE e.contact_id = ? ORDER BY e.created_at DESC LIMIT 100').all(c.id).map((e) => ({ type: e.type, at: e.created_at, product: e.product, sequence: e.sequence, data: j(e.data, {}) })),
    messages: db().prepare('SELECT id, subject, status, sent_at, opened_at, clicked_at, test, error FROM cmp_messages WHERE contact_id = ? ORDER BY created_at DESC LIMIT 50').all(c.id),
    enrollments: db().prepare('SELECT e.*, s.name FROM cmp_enrollments e JOIN cmp_sequences s ON s.id = e.sequence_id WHERE e.contact_id = ? ORDER BY e.enrolled_at DESC').all(c.id).map((e) => ({ sequenceId: e.sequence_id, name: e.name, status: e.status, step: e.step, nextAt: e.next_at, stopReason: e.stop_reason })) });
}));
r.patch('/contacts/:id', wrap(async (req, res) => {
  const c = loadContact(req, req.params.id, 'write');
  try {
    const b = req.body || {};
    if (Array.isArray(b.tags)) db().prepare('UPDATE cmp_contacts SET tags = ? WHERE id = ?').run(JSON.stringify([]), c.id);
    upsertContact(c.workspace_id, { ...b, email: c.email }, { tags: b.tags, attributes: b.attributes });
    if (b.productId && b.stage) setStage(c.id, b.productId, b.stage, { reason: `set by ${req.user.email}` });
    if (b.productId && b.consentBasis && !membership(c.id, b.productId)) upsertContact(c.workspace_id, { email: c.email }, { productId: b.productId, consent: { basis: b.consentBasis, source: `added by ${req.user.email}` } });
    audit(req, 'contact.updated', { workspaceId: c.workspace_id, targetType: 'contact', targetId: c.id });
    res.json({ contact: serializeContact(getContact(c.id)) });
  } catch (e) { throw asHttp(e); }
}));
r.post('/contacts/:id/unsubscribe', wrap(async (req, res) => {
  const c = loadContact(req, req.params.id, 'write');
  unsubscribe(c.id, req.body.productId, { scope: req.body.scope === 'all' ? 'all' : 'product', source: `by ${req.user.email}` });
  audit(req, 'contact.unsubscribed', { workspaceId: c.workspace_id, targetType: 'contact', targetId: c.id, meta: { scope: req.body.scope || 'product' } });
  res.json({ contact: serializeContact(getContact(c.id)) });
}));
r.post('/contacts/:id/replied', wrap(async (req, res) => { const c = loadContact(req, req.params.id, 'write'); res.json(markReplied(c.workspace_id, c.email, { productId: req.body.productId })); }));
// Right to erasure: removes the contact, their enrollments and events, and anonymises sent-message records.
r.delete('/contacts/:id', wrap(async (req, res) => {
  const c = loadContact(req, req.params.id, 'write');
  const tx = db().transaction(() => {
    db().prepare("UPDATE cmp_messages SET email = 'erased', contact_id = NULL WHERE contact_id = ?").run(c.id);
    db().prepare('DELETE FROM cmp_events WHERE contact_id = ?').run(c.id);
    db().prepare('DELETE FROM cmp_contacts WHERE id = ?').run(c.id);
    if (req.query.keepSuppression !== 'false') db().prepare("INSERT INTO cmp_suppressions (workspace_id, email, reason, detail, created_at) VALUES (?,?,?,?,?) ON CONFLICT(workspace_id, email) DO NOTHING").run(c.workspace_id, c.email, 'erased', 'kept so we never email them again', now());
  });
  tx();
  audit(req, 'contact.erased', { workspaceId: c.workspace_id, targetType: 'contact', targetId: c.id });
  res.json({ ok: true });
}));

// ---------- suppression list ----------
r.get('/suppressions', wrap(async (req, res) => { const ws = W(req); read(req, ws); res.json({ suppressions: db().prepare('SELECT email, reason, detail, created_at FROM cmp_suppressions WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 1000').all(ws) }); }));
r.post('/suppressions', wrap(async (req, res) => {
  const ws = W(req); write(req, ws);
  const emails = (Array.isArray(req.body.emails) ? req.body.emails : String(req.body.emails || '').split(/[\s,;]+/)).map(normEmail).filter(Boolean);
  if (!emails.length) throw new HttpError(400, 'Add at least one valid email');
  for (const e of emails) suppress(ws, e, 'manual', req.body.detail || `added by ${req.user.email}`);
  audit(req, 'suppression.added', { workspaceId: ws, meta: { count: emails.length } });
  res.json({ added: emails.length });
}));
r.delete('/suppressions/:email', wrap(async (req, res) => {
  const ws = W(req); wsAccess(req, ws, 'admin', 'campaigns:write');
  const e = normEmail(req.params.email);
  const row = db().prepare('SELECT reason FROM cmp_suppressions WHERE workspace_id = ? AND email = ?').get(ws, e);
  if (!row) throw new HttpError(404, 'Not on the suppression list');
  if (row.reason === 'complaint' && req.query.confirm !== 'true') throw new HttpError(409, 'This person reported your email as spam. Only remove them if they asked you to, in writing — add ?confirm=true.');
  db().prepare('DELETE FROM cmp_suppressions WHERE workspace_id = ? AND email = ?').run(ws, e);
  audit(req, 'suppression.removed', { workspaceId: ws, meta: { email: e, reason: row.reason } });
  res.json({ ok: true });
}));

// ---------- sequences ----------
function cleanSteps(steps) {
  if (!Array.isArray(steps)) throw new HttpError(400, 'steps must be a list');
  if (steps.length > 20) throw new HttpError(400, 'A sequence can have at most 20 emails');
  return steps.map((s, i) => {
    const subject = String(s.subject || '').trim().slice(0, 200);
    const body = String(s.body || '').slice(0, 50000);
    return { id: s.id && /^[\w-]{1,40}$/.test(s.id) ? s.id : uid('st_').toLowerCase(), subject, preheader: String(s.preheader || '').slice(0, 200), body, format: s.format === 'html' ? 'html' : 'markdown',
      delayHours: Math.max(0, Math.min(24 * 90, Number(s.delayHours ?? (i === 0 ? 0 : 72)) || 0)) };
  });
}
/** Real people must never receive starter text that nobody finished writing. */
function assertFinished(steps) {
  steps.forEach((st, i) => {
    const gap = unfinishedText(st);
    if (gap) throw new HttpError(400, `Email ${i + 1} still has unfinished text: "${gap}". Replace it before this goes to real people.`);
  });
}
function cleanAudience(a = {}) {
  const arr = (v, ok) => (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim().toLowerCase()).filter((x) => x && (!ok || ok.includes(x))).slice(0, 50);
  return { stages: arr(a.stages, STAGES), bases: arr(a.bases, SENDABLE_BASES), tagsAny: arr(a.tagsAny), tagsAll: arr(a.tagsAll), excludeTags: arr(a.excludeTags), countries: arr(a.countries) };
}
function cleanSeqSettings(s = {}) {
  const trigger = s.trigger === 'manual' || s.trigger === 'audience' || /^event:[a-z0-9_.-]{1,40}$/.test(String(s.trigger)) ? s.trigger : 'audience';
  return { trigger, stopOnConversion: s.stopOnConversion !== false, stopOnReply: s.stopOnReply !== false, stopOnStages: (s.stopOnStages || []).filter((x) => STAGES.includes(x)), exitWhenLeavingAudience: !!s.exitWhenLeavingAudience };
}
r.get('/sequences', wrap(async (req, res) => {
  const ws = W(req); read(req, ws);
  const rows = db().prepare(`SELECT * FROM cmp_sequences WHERE workspace_id = ? ${req.query.productId ? 'AND product_id = ?' : ''} ORDER BY updated_at DESC`).all(ws, ...(req.query.productId ? [req.query.productId] : []));
  res.json({ sequences: rows.map((s) => ({ ...serializeSeq(s), stats: messageStats('sequence_id = ?', [s.id]) })) });
}));
r.post('/sequences', wrap(async (req, res) => {
  const ws = W(req); write(req, ws);
  const p = getProduct(req.body.productId);
  if (!p || p.workspace_id !== ws) throw new HttpError(400, 'Choose the product this sequence promotes');
  const name = String(req.body.name || '').trim().slice(0, 100); if (!name) throw new HttpError(400, 'Name the sequence');
  const steps = cleanSteps(req.body.steps || [{ subject: '', body: '' }]);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'sequence';
  const id = uid('seq_').toLowerCase();
  db().prepare('INSERT INTO cmp_sequences (id, workspace_id, product_id, name, slug, status, audience, steps, settings, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, ws, p.id, name, slug, 'draft', JSON.stringify(cleanAudience(req.body.audience)), JSON.stringify(steps), JSON.stringify(cleanSeqSettings(req.body.settings)), req.user.id, now(), now());
  audit(req, 'sequence.created', { workspaceId: ws, targetType: 'cmp_sequence', targetId: id, meta: { name } });
  res.status(201).json({ sequence: serializeSeq(db().prepare('SELECT * FROM cmp_sequences WHERE id = ?').get(id)) });
}));
r.get('/sequences/:id', wrap(async (req, res) => {
  const s = loadSeq(req, req.params.id);
  const p = getProduct(s.product_id);
  const aud = j(s.audience, {});
  const members = db().prepare('SELECT c.*, m.stage, m.status AS mstatus, m.consent_basis FROM cmp_memberships m JOIN cmp_contacts c ON c.id = m.contact_id WHERE m.product_id = ?').all(p.id);
  const matching = members.filter((c) => matchesAudience(aud, c, { stage: c.stage, consent_basis: c.consent_basis }) && !blockedReason(c, { status: c.mstatus, consent_basis: c.consent_basis })).length;
  res.json({ sequence: serializeSeq(s), funnel: sequenceFunnel(s), audienceSize: matching,
    conversions: db().prepare("SELECT COUNT(*) n FROM cmp_events WHERE sequence_id = ? AND type IN ('signup','activated','subscribed')").get(s.id).n });
}));
r.put('/sequences/:id', wrap(async (req, res) => {
  const s = loadSeq(req, req.params.id, 'write');
  if (s.status === 'archived') throw new HttpError(400, 'Archived sequences cannot be edited — duplicate it instead');
  const prevSteps = j(s.steps, []);
  const steps = req.body.steps ? cleanSteps(req.body.steps) : prevSteps;
  // Active sequences can be edited, but steps that people already passed are kept so their position stays valid.
  if (s.status === 'active' && steps.length < prevSteps.length) throw new HttpError(400, 'Pause the sequence before removing emails from it');
  if (s.status === 'active' && req.body.steps) assertFinished(steps);
  db().prepare('UPDATE cmp_sequences SET name = ?, audience = ?, steps = ?, settings = ?, updated_at = ? WHERE id = ?').run(String(req.body.name || s.name).slice(0, 100),
    JSON.stringify(req.body.audience ? cleanAudience(req.body.audience) : j(s.audience, {})), JSON.stringify(steps), JSON.stringify(req.body.settings ? cleanSeqSettings(req.body.settings) : j(s.settings, {})), now(), s.id);
  audit(req, 'sequence.updated', { workspaceId: s.workspace_id, targetType: 'cmp_sequence', targetId: s.id });
  res.json({ sequence: serializeSeq(db().prepare('SELECT * FROM cmp_sequences WHERE id = ?').get(s.id)) });
}));
r.post('/sequences/:id/status', wrap(async (req, res) => {
  const s = loadSeq(req, req.params.id, 'write');
  const status = req.body.status;
  if (!['active', 'paused', 'archived'].includes(status)) throw new HttpError(400, 'status must be active, paused or archived');
  let enrolled = 0;
  if (status === 'active') {
    const p = getProduct(s.product_id); const ready = readiness(p, productSettings(p));
    if (!ready.ok) throw new HttpError(400, `${p.name} is not ready to send: ${ready.problems.join('; ')}`, ready.problems);
    const steps = j(s.steps, []);
    const bad = steps.findIndex((st) => !st.subject || !st.body.trim());
    if (!steps.length || bad >= 0) throw new HttpError(400, `Email ${bad + 1 || 1} needs a subject and a body`);
    assertFinished(steps);
    db().prepare("UPDATE cmp_sequences SET status = 'active', activated_at = COALESCE(activated_at, ?), updated_at = ? WHERE id = ?").run(now(), now(), s.id);
    const fresh = db().prepare('SELECT * FROM cmp_sequences WHERE id = ?').get(s.id);
    const trig = j(s.settings, {}).trigger || 'audience';
    if (trig === 'audience' && req.body.enrollExisting !== false) {
      for (const m of db().prepare("SELECT contact_id FROM cmp_memberships WHERE product_id = ? AND status = 'subscribed'").all(s.product_id)) if (enroll(fresh, m.contact_id).ok) enrolled++;
    }
  } else {
    db().prepare('UPDATE cmp_sequences SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), s.id);
    if (status === 'archived') stopEnrollments({ sequenceId: s.id }, 'sequence archived');
  }
  audit(req, `sequence.${status}`, { workspaceId: s.workspace_id, targetType: 'cmp_sequence', targetId: s.id, meta: { enrolled } });
  res.json({ sequence: serializeSeq(db().prepare('SELECT * FROM cmp_sequences WHERE id = ?').get(s.id)), enrolled });
}));
r.post('/sequences/:id/enroll', wrap(async (req, res) => {
  const s = loadSeq(req, req.params.id, 'write');
  const ids = Array.isArray(req.body.contactIds) ? req.body.contactIds : [];
  for (const e of Array.isArray(req.body.emails) ? req.body.emails : []) { const c = db().prepare('SELECT id FROM cmp_contacts WHERE workspace_id = ? AND email = ?').get(s.workspace_id, normEmail(e)); if (c) ids.push(c.id); }
  const results = ids.slice(0, 5000).map((id) => { const c = getContact(id); return c && c.workspace_id === s.workspace_id ? { contactId: id, ...enroll(s, id, { manual: true }) } : { contactId: id, ok: false, reason: 'not found' }; });
  res.json({ enrolled: results.filter((x) => x.ok).length, results: results.filter((x) => !x.ok).slice(0, 100) });
}));
r.post('/sequences/:id/duplicate', wrap(async (req, res) => {
  const s = loadSeq(req, req.params.id, 'write');
  const id = uid('seq_').toLowerCase();
  const steps = j(s.steps, []).map((st) => ({ ...st, id: uid('st_').toLowerCase() }));
  db().prepare('INSERT INTO cmp_sequences (id, workspace_id, product_id, name, slug, status, audience, steps, settings, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, s.workspace_id, s.product_id, `${s.name} (copy)`.slice(0, 100), `${s.slug}-copy`, 'draft', s.audience, JSON.stringify(steps), s.settings, req.user.id, now(), now());
  res.status(201).json({ sequence: serializeSeq(db().prepare('SELECT * FROM cmp_sequences WHERE id = ?').get(id)) });
}));

// Preview and test send. Test emails go to you (or a given address), are marked [TEST] and never count in stats.
function sampleContact(ws, contactId) {
  if (contactId) { const c = getContact(contactId); if (c && c.workspace_id === ws) return c; }
  return { id: null, workspace_id: ws, email: 'ada@example.com', first_name: 'Ada', last_name: 'Obi', company: 'Example Ltd', attributes: '{}', tags: '[]' };
}
r.post('/preview', wrap(async (req, res) => {
  const ws = W(req); read(req, ws);
  const p = getProduct(req.body.productId); if (!p || p.workspace_id !== ws) throw new HttpError(400, 'Unknown product');
  const c = sampleContact(ws, req.body.contactId);
  const step = cleanSteps([req.body.step || {}])[0];
  const seq = req.body.sequenceId ? db().prepare('SELECT * FROM cmp_sequences WHERE id = ? AND workspace_id = ?').get(req.body.sequenceId, ws) : { slug: 'preview' };
  const built = buildEmail({ product: p, sequence: seq, step, contact: c, mem: c.id ? membership(c.id, p.id) : { consent_basis: 'opt_in' }, messageId: null });
  res.json({ subject: built.subject, html: built.html, text: built.text });
}));
r.post('/sequences/:id/test', wrap(async (req, res) => {
  const s = loadSeq(req, req.params.id, 'write');
  const p = getProduct(s.product_id);
  const step = j(s.steps, []).find((x) => x.id === req.body.stepId) || j(s.steps, [])[0];
  if (!step) throw new HttpError(400, 'Add an email first');
  const to = normEmail(req.body.to || req.user.email);
  if (!to) throw new HttpError(400, 'Enter a valid test address');
  try {
    const m = await sendMessage({ product: p, contact: sampleContact(s.workspace_id, req.body.contactId), mem: { consent_basis: 'opt_in' }, step, sequence: s, test: true, to });
    res.json({ ok: true, to, messageId: m.id });
  } catch (e) { throw new HttpError(e.config ? 400 : 502, e.message); }
}));

// Apply a product event from inside ForxFlow (UI "simulate", REST clients with an API key).
r.post('/products/:id/events', wrap(async (req, res) => {
  const p = loadProduct(req, req.params.id, 'write');
  try { res.json({ ok: true, ...productEvent(p, req.body || {}, { ip: req.ip }) }); } catch (e) { throw asHttp(e); }
}));

// Run the sender now (admins; useful while testing — respects limits, optionally ignores the time window).
r.post('/send-now', wrap(async (req, res) => {
  const ws = W(req); wsAccess(req, ws, 'admin', 'campaigns:write');
  res.json(await tickCampaigns({ ignoreWindow: !!req.body.ignoreWindow, workspaceId: ws }));
}));

export default r;
