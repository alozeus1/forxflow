// Public (unauthenticated) campaign endpoints: tracking, unsubscribe, opt-in confirmation, lead forms,
// signed product events, and provider bounce/complaint webhooks. Every endpoint validates a signature or token.
import express from 'express';
import crypto from 'node:crypto';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { getDb, now, j } from '../db.js';
import { log } from '../logger.js';
import { request } from '../lib/http.js';
import { providerUrl } from '../lib/oauth2.js';
import { verify } from './render.js';
import { getProduct, productSettings, productSecrets, getContact, membership, unsubscribe, confirmOptIn, upsertContact, normEmail, productEvent, suppress, addEvent, autoEnroll, contactByEmail } from './store.js';
import { sendConfirmation } from './engine.js';

const r = express.Router();
const db = () => getDb();
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = (title, body, color = '#0f766e') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{margin:0;background:#f5f7fa;font:16px/1.6 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1b2330}main{max-width:520px;margin:10vh auto;background:#fff;border-radius:12px;border-top:4px solid ${esc(color)};padding:28px}
h1{font-size:22px;margin:0 0 10px}p{margin:0 0 14px;color:#4b5768}button{font:600 15px inherit;border-radius:8px;padding:11px 18px;cursor:pointer;border:1px solid #cfd6de;background:#fff;margin:4px 8px 4px 0}button.primary{background:${esc(color)};border-color:${esc(color)};color:#fff}
button:focus-visible{outline:3px solid #99d5cf;outline-offset:2px}small{color:#6b7686}</style></head><body><main>${body}</main></body></html>`;
const noStore = (res) => res.set({ 'cache-control': 'no-store, private', 'x-robots-tag': 'noindex' });

const messageFrom = (tok) => { const p = verify(tok); return p?.m ? { p, m: db().prepare('SELECT * FROM cmp_messages WHERE id = ?').get(p.m) } : null; };

// ---- open / click tracking ----
r.get('/t/o/:tok', (req, res) => {
  const found = messageFrom(String(req.params.tok).replace(/\.gif$/, ''));
  if (found?.m && !found.m.test) {
    const first = !found.m.opened_at;
    db().prepare('UPDATE cmp_messages SET opened_at = COALESCE(opened_at, ?), open_count = open_count + 1 WHERE id = ?').run(now(), found.m.id);
    if (first) addEvent({ workspaceId: found.m.workspace_id, productId: found.m.product_id, contactId: found.m.contact_id, sequenceId: found.m.sequence_id, messageId: found.m.id, type: 'open' });
  }
  noStore(res).set({ 'content-type': 'image/gif', 'cross-origin-resource-policy': 'cross-origin' }).send(GIF);
});

r.get('/t/c/:tok', (req, res) => {
  const found = messageFrom(req.params.tok);
  const links = found?.m ? j(found.m.links, []) : [];
  const target = links[Number(found?.p?.i)];
  if (!target) return res.status(404).type('html').send(page('Link expired', '<h1>This link is no longer available</h1><p>It may be from an old or test email.</p>'));
  if (!found.m.test) {
    const first = !found.m.clicked_at;
    db().prepare('UPDATE cmp_messages SET clicked_at = COALESCE(clicked_at, ?), opened_at = COALESCE(opened_at, ?), click_count = click_count + 1 WHERE id = ?').run(now(), now(), found.m.id);
    if (first) addEvent({ workspaceId: found.m.workspace_id, productId: found.m.product_id, contactId: found.m.contact_id, sequenceId: found.m.sequence_id, messageId: found.m.id, type: 'click', data: { url: target } });
  }
  noStore(res).redirect(302, target);
});

// ---- unsubscribe (GET shows a page so link scanners can't unsubscribe people; POST is RFC 8058 one-click) ----
const unsubCtx = (tok) => { const p = verify(tok); if (!p?.p) return null; const product = getProduct(p.p); const contact = p.c ? getContact(p.c) : null; return product ? { p, product, contact } : null; };
r.get('/u/:tok', (req, res) => {
  const ctx = unsubCtx(req.params.tok);
  noStore(res).type('html');
  if (!ctx) return res.status(404).send(page('Unsubscribe', '<h1>Link not recognised</h1><p>Reply to the email and we will remove you by hand.</p>'));
  const s = productSettings(ctx.product);
  const mem = ctx.contact && membership(ctx.contact.id, ctx.product.id);
  const already = mem?.status === 'unsubscribed';
  res.send(page(`Unsubscribe from ${ctx.product.name}`, `<h1>${already ? 'You are unsubscribed' : `Unsubscribe from ${esc(ctx.product.name)}?`}</h1>
<p>${ctx.contact ? esc(ctx.contact.email) : 'This address'} ${already ? `will not get marketing email from ${esc(ctx.product.name)}.` : `will stop getting marketing email from ${esc(ctx.product.name)}.`}</p>
<form method="post" action="/u/${esc(req.params.tok)}">${already ? '' : `<button class="primary" name="scope" value="product">Unsubscribe from ${esc(ctx.product.name)}</button>`}
<button name="scope" value="all">Unsubscribe from everything by ${esc(s.companyName)}</button></form><p><small>Service emails about your account may still be sent.</small></p>`, s.brandColor));
});
r.post('/u/:tok', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
  const ctx = unsubCtx(req.params.tok);
  if (!ctx?.contact) return res.status(404).type('text').send('Unknown unsubscribe link');
  const oneClick = req.body?.['List-Unsubscribe'] === 'One-Click';
  const scope = req.body?.scope === 'all' ? 'all' : 'product';
  unsubscribe(ctx.contact.id, ctx.product.id, { scope, source: oneClick ? 'one-click' : 'unsubscribe page' });
  if (oneClick) return res.status(200).type('text').send('Unsubscribed');
  const s = productSettings(ctx.product);
  noStore(res).type('html').send(page('Unsubscribed', `<h1>You're unsubscribed</h1><p>${esc(ctx.contact.email)} will not get ${scope === 'all' ? `marketing email from ${esc(s.companyName)} again` : `marketing email from ${esc(ctx.product.name)} again`}. It can take a few minutes to take effect.</p>`, s.brandColor));
});

// ---- double opt-in confirmation ----
r.get('/c/:token', (req, res) => {
  const out = confirmOptIn(req.params.token, req.ip);
  noStore(res).type('html');
  if (!out) return res.status(404).send(page('Confirmation', '<h1>This link has already been used or has expired</h1><p>If you meant to subscribe, sign up again.</p>'));
  const product = getProduct(out.membership.product_id); const s = productSettings(product);
  res.send(page('Subscribed', `<h1>You're subscribed 🎉</h1><p>Thanks, ${esc(out.contact.first_name || out.contact.email)}. You'll hear from ${esc(product.name)} soon.</p>${product.url ? `<p><a href="${esc(product.url)}">Continue to ${esc(product.name)}</a></p>` : ''}`, s.brandColor));
});

// ---- lead capture forms (embed on your product sites) ----
const formLimiter = rateLimit({ windowMs: 10 * 60e3, limit: 20, keyGenerator: (req) => ipKeyGenerator(req.ip), standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many sign-ups from this address — try again later' } });
function cors(req, res, product) {
  const origin = req.headers.origin;
  const allowed = productSettings(product).allowedOrigins;
  if (origin && allowed.includes(origin)) res.set({ 'access-control-allow-origin': origin, vary: 'Origin', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' });
  return !origin || allowed.includes(origin);
}
r.options('/f/:productId', (req, res) => { const p = getProduct(req.params.productId); if (!p || !cors(req, res, p)) return res.status(403).end(); res.status(204).end(); });
r.post('/f/:productId', formLimiter, express.urlencoded({ extended: false, limit: '16kb' }), express.json({ limit: '16kb' }), async (req, res) => {
  const product = getProduct(req.params.productId);
  if (!product) return res.status(404).json({ error: 'Unknown form' });
  if (!cors(req, res, product)) return res.status(403).json({ error: 'This site is not allowed to submit to the form' });
  const b = req.body || {};
  const wantsHtml = !String(req.headers.accept || '').includes('application/json') && !req.is('application/json');
  const s = productSettings(product);
  const done = (status, msg, ok) => {
    if (ok && b.redirect) { try { const u = new URL(String(b.redirect)); if (s.allowedOrigins.includes(u.origin) || (product.url && u.origin === new URL(product.url).origin)) return res.redirect(303, u.toString()); } catch { /* ignore */ } }
    return wantsHtml ? res.status(status).type('html').send(page(ok ? 'Thank you' : 'Sign-up', `<h1>${ok ? 'Thank you!' : 'Something is missing'}</h1><p>${esc(msg)}</p>`, s.brandColor)) : res.status(status).json(ok ? { ok: true, message: msg } : { error: msg });
  };
  if (b.website || b.url_hp) return done(200, 'Thanks!', true); // honeypot: pretend success for bots
  const email = normEmail(b.email);
  if (!email) return done(400, 'Please enter a valid email address.', false);
  if (!['true', 'on', 'yes', '1', true].includes(b.consent)) return done(400, 'Please tick the box to agree to receive emails.', false);
  try {
    const pending = s.doubleOptIn;
    const existing = contactByEmail(product.workspace_id, email);
    const prevMem = existing && membership(existing.id, product.id);
    const { contact, membership: mem } = upsertContact(product.workspace_id, { ...b, email }, { productId: product.id, pending, consent: { basis: 'opt_in', source: `form: ${String(b.form || req.headers.origin || 'website').slice(0, 80)}`, ip: req.ip }, tags: b.tags, source: 'form' });
    addEvent({ workspaceId: product.workspace_id, productId: product.id, contactId: contact.id, type: 'form_submit', data: { form: b.form || null, origin: req.headers.origin || null } });
    if (pending && mem.status === 'pending') await sendConfirmation(product, contact, mem).catch((e) => log.warn('confirmation email failed', { productId: product.id, error: e.message }));
    if (!pending && !prevMem) autoEnroll(contact.id, product.id, { kind: 'event', event: 'form_submit' });
    return done(200, pending && mem.status === 'pending' ? 'Check your inbox and click the link to confirm.' : 'You are on the list.', true);
  } catch (e) { return done(e.status || 500, e.status ? e.message : 'Something went wrong — please try again.', false); }
});

// ---- product events from your apps (signed) ----
r.post('/e/:productId', rateLimit({ windowMs: 60e3, limit: 600, keyGenerator: (req) => req.params.productId }), express.raw({ type: '*/*', limit: '64kb' }), (req, res) => {
  const product = getProduct(req.params.productId);
  if (!product) return res.status(404).json({ error: 'Unknown product' });
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  const ts = String(req.headers['x-forxflow-timestamp'] || '');
  const sig = String(req.headers['x-forxflow-signature'] || '').replace(/^sha256=/, '');
  const secret = productSecrets(product).eventSecret;
  const want = crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
  if (!/^\d{10,13}$/.test(ts) || Math.abs(Date.now() - (ts.length === 10 ? Number(ts) * 1000 : Number(ts))) > 5 * 60e3) return res.status(401).json({ error: 'Missing or stale X-ForxFlow-Timestamp (unix seconds, within 5 minutes)' });
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return res.status(401).json({ error: 'Bad X-ForxFlow-Signature (HMAC-SHA256 of "<timestamp>.<body>" with the product secret)' });
  let body; try { body = JSON.parse(raw); } catch { return res.status(400).json({ error: 'Body must be JSON' }); }
  try { res.json({ ok: true, ...productEvent(product, body, { ip: req.ip }) }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// ---- bounces & complaints ----
const hookProduct = (req) => { const p = getProduct(req.params.productId); return p && productSecrets(p).hookToken === req.params.token ? p : null; };
const byProvider = (product, providerId) => providerId && db().prepare('SELECT * FROM cmp_messages WHERE product_id = ? AND provider_id = ?').get(product.id, String(providerId));
function bounce(product, msg, email, kind, detail) {
  const permanent = kind === 'complaint' || kind === 'hard';
  if (msg) db().prepare('UPDATE cmp_messages SET status = ?, error = ? WHERE id = ?').run(kind === 'complaint' ? 'complained' : 'bounced', String(detail || kind).slice(0, 300), msg.id);
  if (permanent && email) suppress(product.workspace_id, email, kind === 'complaint' ? 'complaint' : 'bounce', detail);
  else if (msg?.contact_id) addEvent({ workspaceId: product.workspace_id, productId: product.id, contactId: msg.contact_id, messageId: msg.id, type: 'soft_bounce', data: { detail } });
}

// Amazon SNS (SES notifications or SES event publishing). Signature verified against the AWS signing certificate.
const certCache = new Map();
async function verifySns(m) {
  const certUrl = new URL(m.SigningCertURL || 'https://invalid');
  if (certUrl.protocol !== 'https:' || !/^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(certUrl.hostname) || !certUrl.pathname.endsWith('.pem')) return false;
  let pem = certCache.get(certUrl.href);
  if (!pem) { const r = await request({ url: providerUrl(certUrl.href), responseType: 'text' }); if (!r.ok) return false; pem = r.body; certCache.set(certUrl.href, pem); }
  const keys = m.Type === 'Notification' ? ['Message', 'MessageId', ...(m.Subject !== undefined ? ['Subject'] : []), 'Timestamp', 'TopicArn', 'Type'] : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  const str = keys.map((k) => `${k}\n${m[k]}\n`).join('');
  try { return crypto.createVerify(m.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1').update(str, 'utf8').verify(pem, m.Signature, 'base64'); } catch { return false; }
}
r.post('/hooks/ses/:productId/:token', express.text({ type: '*/*', limit: '256kb' }), async (req, res) => {
  const product = hookProduct(req);
  if (!product) return res.status(404).end();
  let m; try { m = JSON.parse(req.body); } catch { return res.status(400).end(); }
  if (!(await verifySns(m))) return res.status(401).json({ error: 'SNS signature verification failed' });
  if (m.Type === 'SubscriptionConfirmation') {
    const u = new URL(m.SubscribeURL);
    if (u.protocol === 'https:' && /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(u.hostname)) await request({ url: providerUrl(u.href) }).catch((e) => log.warn('SNS subscribe confirm failed', { error: e.message }));
    return res.json({ ok: true, confirmed: true });
  }
  if (m.Type !== 'Notification') return res.json({ ok: true });
  let n; try { n = JSON.parse(m.Message); } catch { return res.json({ ok: true }); }
  const type = n.notificationType || n.eventType;
  const msg = byProvider(product, n.mail?.messageId);
  if (type === 'Bounce') for (const rcp of n.bounce?.bouncedRecipients || []) bounce(product, msg, rcp.emailAddress, n.bounce.bounceType === 'Permanent' ? 'hard' : 'soft', `${n.bounce.bounceType}/${n.bounce.bounceSubType}: ${rcp.diagnosticCode || ''}`);
  if (type === 'Complaint') for (const rcp of n.complaint?.complainedRecipients || []) bounce(product, msg, rcp.emailAddress, 'complaint', n.complaint.complaintFeedbackType || 'complaint');
  res.json({ ok: true });
});

// Resend webhooks (Svix-signed).
r.post('/hooks/resend/:productId/:token', express.text({ type: '*/*', limit: '256kb' }), (req, res) => {
  const product = hookProduct(req);
  if (!product) return res.status(404).end();
  const secret = productSecrets(product).resendWebhookSecret;
  if (!secret) return res.status(409).json({ error: 'Add the Resend signing secret in the product settings first' });
  const id = req.headers['svix-id']; const ts = req.headers['svix-timestamp']; const sigs = String(req.headers['svix-signature'] || '');
  if (!id || !ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return res.status(401).end();
  const key = Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64');
  const want = crypto.createHmac('sha256', key).update(`${id}.${ts}.${req.body}`).digest('base64');
  if (!sigs.split(' ').some((s) => { const v = s.split(',')[1] || ''; return v.length === want.length && crypto.timingSafeEqual(Buffer.from(v), Buffer.from(want)); })) return res.status(401).json({ error: 'Bad signature' });
  let ev; try { ev = JSON.parse(req.body); } catch { return res.status(400).end(); }
  const msg = byProvider(product, ev.data?.email_id);
  const to = Array.isArray(ev.data?.to) ? ev.data.to[0] : ev.data?.to;
  if (ev.type === 'email.bounced') bounce(product, msg, to || msg?.email, ev.data?.bounce?.type === 'Transient' ? 'soft' : 'hard', ev.data?.bounce?.message || 'bounced');
  if (ev.type === 'email.complained') bounce(product, msg, to || msg?.email, 'complaint', 'complaint');
  res.json({ ok: true });
});

export default r;
