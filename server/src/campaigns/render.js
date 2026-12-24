// Email rendering: merge fields, a small safe Markdown dialect, mandatory compliance footer,
// UTM tagging, click/open tracking and signed tokens for tracking/unsubscribe links.
import crypto from 'node:crypto';
import { getDb, j } from '../db.js';
import { encrypt, decrypt, randomToken } from '../crypto.js';
import { config } from '../config.js';
import { productSettings } from './store.js';

// ---- signed tokens (tracking, unsubscribe, confirm) ----
let SECRET = null;
function secret() {
  if (SECRET) return SECRET;
  const db = getDb();
  const row = db.prepare("SELECT value FROM settings WHERE key = 'cmp_token_secret'").get();
  if (row) SECRET = decrypt(row.value);
  else { SECRET = randomToken(32); db.prepare("INSERT INTO settings (key, value) VALUES ('cmp_token_secret', ?) ON CONFLICT(key) DO NOTHING").run(encrypt(SECRET)); SECRET = decrypt(db.prepare("SELECT value FROM settings WHERE key = 'cmp_token_secret'").get().value); }
  return SECRET;
}
export const resetTokenSecretCache = () => { SECRET = null; };
export function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', secret()).update(body).digest('base64url').slice(0, 22);
  return `${body}.${mac}`;
}
export function verify(token) {
  const [body, mac] = String(token || '').split('.');
  if (!body || !mac) return null;
  const want = crypto.createHmac('sha256', secret()).update(body).digest('base64url').slice(0, 22);
  if (mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
  try { return JSON.parse(Buffer.from(body, 'base64url').toString()); } catch { return null; }
}

// ---- merge fields ----
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function mergeVars(contact, product) {
  const a = j(contact?.attributes, {});
  const first = contact?.first_name || '';
  return {
    first_name: first, last_name: contact?.last_name || '', full_name: [first, contact?.last_name].filter(Boolean).join(' '),
    email: contact?.email || '', company: contact?.company || '', title: contact?.title || '', country: contact?.country || '',
    product_name: product?.name || '', product_url: product?.url || '',
    ...Object.fromEntries(Object.entries(a).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v)).map(([k, v]) => [`attributes.${k}`, String(v)])),
  };
}
/** {{ first_name }} or {{ first_name | there }} (fallback). Unknown names render empty. */
// md: values come from contacts (names, companies) — strip Markdown syntax so nobody can inject links or buttons.
const TRUSTED_VARS = new Set(['unsubscribe_url', 'confirm_url', 'product_url']);
export function merge(tpl, vars, { html = false, md = false } = {}) {
  return String(tpl || '').replace(/\{\{\s*([\w.]+)\s*(?:\|\s*([^}]*?))?\s*\}\}/g, (_, k, dflt) => {
    let v = vars[k] !== undefined && vars[k] !== '' ? String(vars[k]) : String(dflt ?? '');
    if (md && !TRUSTED_VARS.has(k)) v = v.replace(/[[\]()*#>|]/g, '').replace(/\{\{|\}\}/g, '');
    return html ? esc(v) : v;
  });
}

// Starter emails mark the parts a person must write as [Write: …]. The older starters used these half-finished
// sentences instead, and sequences created from them are still in people's databases.
const OLD_STARTER_GAPS = ["I'm reaching out because …", 'just floating this back up …', "I don't want to clutter your inbox …", 'Here is the one thing to do first …', 'start by …', 'since you left …'];
/** The first piece of starter text nobody has filled in yet (subject, preview text or body), or null when the email is ready. */
export function unfinishedText(step) {
  for (const part of [step?.subject, step?.preheader, step?.body]) {
    const text = String(part || '');
    const marker = /\[Write:[^\]\n]*\]?/i.exec(text)?.[0];
    if (marker) return marker;
    // Only when the sentence stops there: "since you left … and more" is real writing.
    const gap = OLD_STARTER_GAPS.find((g) => text.split(/\r?\n/).some((line) => line.trimEnd().endsWith(g)));
    if (gap) return gap;
  }
  return null;
}

// ---- Markdown (paragraphs, **bold**, *italic*, [links](url), - lists, # headings, > quotes, buttons) ----
function inline(s) {
  return s
    .replace(/\[\[button:\s*([^\]|]+?)\s*\|\s*(https?:\/\/[^\]\s]+)\s*\]\]/g, (_, t, u) => `\u0000BTN${Buffer.from(JSON.stringify([t, u])).toString('base64')}\u0000`)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+|\{\{\s*[\w.]+\s*\}\})\)/g, (_, t, u) => `<a href="${u}">${t}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
}
export function markdownToHtml(md, color = '#0f766e') {
  const lines = esc(String(md || '').replace(/\r/g, '')).split('\n');
  const out = []; let para = []; let list = null;
  const flushP = () => { if (para.length) { out.push(`<p style="margin:0 0 16px">${inline(para.join('<br>'))}</p>`); para = []; } };
  const flushL = () => { if (list) { out.push(`<${list.t} style="margin:0 0 16px;padding-left:22px">${list.items.map((i) => `<li style="margin:0 0 6px">${inline(i)}</li>`).join('')}</${list.t}>`); list = null; } };
  for (const raw of lines) {
    const l = raw.trimEnd();
    let m;
    if (!l.trim()) { flushP(); flushL(); continue; }
    if ((m = /^(#{1,3})\s+(.*)$/.exec(l))) { flushP(); flushL(); const sz = { 1: 22, 2: 19, 3: 16 }[m[1].length]; out.push(`<h${m[1].length} style="margin:0 0 12px;font-size:${sz}px;line-height:1.3">${inline(m[2])}</h${m[1].length}>`); continue; }
    if ((m = /^\s*[-*]\s+(.*)$/.exec(l))) { flushP(); if (!list || list.t !== 'ul') { flushL(); list = { t: 'ul', items: [] }; } list.items.push(m[1]); continue; }
    if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(l))) { flushP(); if (!list || list.t !== 'ol') { flushL(); list = { t: 'ol', items: [] }; } list.items.push(m[1]); continue; }
    if ((m = /^&gt;\s?(.*)$/.exec(l))) { flushP(); flushL(); out.push(`<blockquote style="margin:0 0 16px;padding:4px 0 4px 14px;border-left:3px solid #d0d7de;color:#4b5768">${inline(m[1])}</blockquote>`); continue; }
    flushL(); para.push(l);
  }
  flushP(); flushL();
  return out.join('\n').replace(/\u0000BTN([A-Za-z0-9+/=]+)\u0000/g, (_, b) => {
    const [t, u] = JSON.parse(Buffer.from(b, 'base64').toString());
    return `<a href="${u}" style="display:inline-block;background:${color};color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:8px">${t}</a>`;
  });
}
export function markdownToText(md) {
  return String(md || '')
    .replace(/\[\[button:\s*([^\]|]+?)\s*\|\s*(\S+?)\s*\]\]/g, '$1: $2')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
    .replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2').replace(/^#{1,3}\s+/gm, '').replace(/^>\s?/gm, '');
}
const htmlToText = (h) => String(h).replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, '$2 ($1)').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|h\d|li|div|tr)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n{3,}/g, '\n\n').trim();

// ---- links ----
function sameSite(url, productUrl) {
  try { const a = new URL(url).hostname.replace(/^www\./, ''); const b = new URL(productUrl).hostname.replace(/^www\./, ''); return a === b || a.endsWith(`.${b}`); } catch { return false; }
}
export function withUtm(url, { product, settings, sequence, stepId }) {
  if (!product?.url || !sameSite(url, product.url)) return url;
  try {
    const u = new URL(url);
    const set = (k, v) => { if (v && !u.searchParams.has(k)) u.searchParams.set(k, v); };
    set('utm_source', settings.utmSource || 'forxflow'); set('utm_medium', 'email'); set('utm_campaign', sequence?.slug || 'campaign'); set('utm_content', stepId || undefined);
    return u.toString();
  } catch { return url; }
}

const REASON = {
  opt_in: (p) => `you signed up for ${esc(p.name)}`,
  customer: (p) => `you have an account with ${esc(p.name)}`,
  legitimate_interest: (p, c) => `we believe ${esc(p.name)} is relevant to your work${c?.company ? ` at ${esc(c.company)}` : ''}`,
};
export const publicBase = () => config.publicUrl.replace(/\/+$/, '');

/**
 * Build a complete message. `message` is the stored cmp_messages row (needs id). Returns subject, html, text,
 * the tracked link list, and List-Unsubscribe headers (RFC 2369 + one-click RFC 8058).
 */
export function buildEmail({ product, sequence, step, contact, mem, messageId, confirmUrl }) {
  const s = productSettings(product);
  const vars = mergeVars(contact, product);
  const unsub = `${publicBase()}/u/${sign({ m: messageId, c: contact?.id, p: product.id })}`;
  vars.unsubscribe_url = unsub;
  if (confirmUrl) vars.confirm_url = confirmUrl;
  const subject = merge(step.subject, vars).replace(/[\r\n]+/g, ' ').trim().slice(0, 250);
  let bodyHtml = (step.format === 'html') ? merge(step.body, vars, { html: true }) : markdownToHtml(merge(step.body, vars, { md: true }), s.brandColor);
  const links = [];
  bodyHtml = bodyHtml.replace(/href="(https?:\/\/[^"]+)"/g, (all, raw) => {
    const href = raw.replace(/&amp;/g, '&');
    if (href === unsub || href.startsWith(`${publicBase()}/u/`) || (confirmUrl && href === confirmUrl)) return all;
    const target = withUtm(href, { product, settings: s, sequence, stepId: step.id });
    if (!s.trackClicks || !messageId) return `href="${esc(target)}"`;
    links.push(target);
    return `href="${publicBase()}/t/c/${sign({ m: messageId, i: links.length - 1 })}"`;
  });
  const reason = (REASON[mem?.consent_basis] || REASON.opt_in)(product, contact);
  const footerHtml = `<p style="margin:28px 0 0;padding-top:16px;border-top:1px solid #e5e7eb;font-size:12px;line-height:1.6;color:#6b7280">
You are receiving this email because ${reason}.
<a href="${unsub}" style="color:#6b7280">Unsubscribe</a> or manage your emails from ${esc(product.name)}.<br>
${esc(s.companyName)}${s.postalAddress ? ` · ${esc(s.postalAddress)}` : ''}</p>`;
  const pixel = s.trackOpens && messageId ? `<img src="${publicBase()}/t/o/${sign({ m: messageId })}.gif" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">` : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f5f7fa"><div style="display:none;max-height:0;overflow:hidden">${esc(merge(step.preheader || '', vars))}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f7fa"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;border-top:4px solid ${esc(s.brandColor)}">
<tr><td style="padding:28px 28px 24px;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1b2330">
${bodyHtml}
${footerHtml}
</td></tr></table></td></tr></table>${pixel}</body></html>`;
  const bodyText = step.format === 'html' ? htmlToText(merge(step.body, vars)) : markdownToText(merge(step.body, vars, { md: true }));
  const text = `${bodyText}\n\n--\nYou are receiving this email because ${htmlToText(reason)}.\nUnsubscribe: ${unsub}\n${s.companyName}${s.postalAddress ? ` · ${s.postalAddress}` : ''}`;
  return {
    subject, html, text, links, unsubscribeUrl: unsub,
    headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
}
