// Outbound HTTP for workflows with SSRF protection enforced at socket-connect time
// (defeats DNS rebinding: the resolved IP is checked, not just the hostname).
import dns from 'node:dns';
import net from 'node:net';
import { Agent, ProxyAgent, fetch as ufetch } from 'undici';
import { config } from '../config.js';

import { makeEgressPolicy, isPrivateIp, EgressError } from './egress.js';

export { isPrivateIp, EgressError };
export const currentEgressPolicy = () => ({ allowPrivate: config.egressAllowPrivate, allowHosts: config.egressAllowHosts, denyHosts: config.egressDenyHosts });
// Rebuilt whenever the live config changes (tests and admins can adjust it at runtime).
let POLICY = null; let SIG = '';
const getPolicy = () => { const p = currentEgressPolicy(); const sig = JSON.stringify(p); if (sig !== SIG) { SIG = sig; POLICY = makeEgressPolicy(p); } return POLICY; };
export const reloadEgressPolicy = () => { SIG = ''; };
const checkTarget = (hostname, ip) => getPolicy().checkTarget(hostname, ip);

function guardedLookup(hostname, options, cb) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    try { for (const a of addrs) checkTarget(hostname, a.address); } catch (e) { return cb(e); }
    if (options && options.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}

const proxyUrl = process.env.FORXFLOW_HTTP_PROXY || '';
const dispatcher = proxyUrl
  ? new ProxyAgent({ uri: proxyUrl })
  : new Agent({ connect: { lookup: guardedLookup, timeout: 10000 }, headersTimeout: config.httpTimeoutMs, bodyTimeout: config.httpTimeoutMs });

const MAX_RESPONSE = 25 * 1024 * 1024;

/**
 * request({ url, method, headers, query, json, body, form, timeoutMs, responseType: 'auto'|'json'|'text'|'base64' })
 * Returns { status, ok, headers, body }. Throws on network/egress errors; does NOT throw on HTTP status.
 */
export async function request(opts) {
  const u = new URL(opts.url);
  if (!['http:', 'https:'].includes(u.protocol)) throw new EgressError(`Unsupported protocol ${u.protocol}`);
  if (opts.query) for (const [k, v] of Object.entries(opts.query)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  // With a proxy, the connect-time check doesn't see the target, so pre-resolve and check.
  if (proxyUrl) {
    const addrs = net.isIP(u.hostname) ? [{ address: u.hostname }] : await dns.promises.lookup(u.hostname, { all: true });
    for (const a of addrs) checkTarget(u.hostname, a.address);
  } else if (net.isIP(u.hostname.replace(/^\[|\]$/g, ''))) {
    checkTarget(u.hostname, u.hostname.replace(/^\[|\]$/g, ''));
  }
  const headers = { 'user-agent': 'ForxFlow/1.0 (+https://webforxtech.com)', ...(opts.headers || {}) };
  let body = opts.body;
  if (opts.json !== undefined) { body = JSON.stringify(opts.json); headers['content-type'] ??= 'application/json'; }
  else if (opts.form) { body = new URLSearchParams(opts.form).toString(); headers['content-type'] ??= 'application/x-www-form-urlencoded'; }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(new Error(`HTTP request timed out after ${opts.timeoutMs || config.httpTimeoutMs}ms`)), opts.timeoutMs || config.httpTimeoutMs);
  try {
    let res;
    try {
      res = await ufetch(u, { method: (opts.method || 'GET').toUpperCase(), headers, body, dispatcher, signal: ctrl.signal, redirect: 'manual' });
    } catch (e) {
      // undici wraps connect errors as "fetch failed" — surface the real reason.
      const cause = e?.cause;
      if (cause?.code === 'EGRESS_BLOCKED') throw cause;
      if (cause) throw Object.assign(new Error(`Request to ${u.host} failed: ${cause.code || ''} ${cause.message || ''}`.trim()), { code: cause.code });
      throw e;
    }
    // Follow redirects manually so each hop is re-checked by the guarded lookup (max 5).
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location') && (opts._hops || 0) < 5) {
      const next = new URL(res.headers.get('location'), u).toString();
      const keepBody = [307, 308].includes(res.status);
      return request({ ...opts, url: next, query: undefined, method: keepBody ? opts.method : 'GET', json: keepBody ? opts.json : undefined, body: keepBody ? opts.body : undefined, form: keepBody ? opts.form : undefined, _hops: (opts._hops || 0) + 1 });
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_RESPONSE) throw new Error('Response too large');
    const ct = res.headers.get('content-type') || '';
    let out;
    const rt = opts.responseType || 'auto';
    if (rt === 'base64') out = buf.toString('base64');
    else if (rt === 'text') out = buf.toString('utf8');
    else if (rt === 'json' || (rt === 'auto' && /json/.test(ct))) {
      const txt = buf.toString('utf8');
      try { out = txt ? JSON.parse(txt) : null; } catch { out = txt; }
    } else out = buf.toString('utf8');
    return { status: res.status, ok: res.ok, headers: Object.fromEntries(res.headers.entries()), body: out };
  } finally { clearTimeout(t); }
}

// Convenience: request + throw a descriptive error when the status is not 2xx.
export async function requestOk(opts, label = 'Request') {
  const r = await request(opts);
  if (!r.ok) {
    const detail = typeof r.body === 'string' ? r.body.slice(0, 500) : JSON.stringify(r.body)?.slice(0, 500);
    const e = new Error(`${label} failed: HTTP ${r.status} — ${detail}`);
    e.status = r.status; e.response = r.body;
    throw e;
  }
  return r.body;
}

/** For non-HTTP clients (SMTP, etc.): resolve a host and enforce the same egress policy. */
export async function assertEgressAllowed(hostname) {
  const addrs = net.isIP(hostname) ? [{ address: hostname }] : await dns.promises.lookup(hostname, { all: true });
  for (const a of addrs) checkTarget(hostname, a.address);
}
