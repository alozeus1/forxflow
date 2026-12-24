// Public webhook receiver: /webhook/:token (production, workflow must be active) and /webhook-test/:token (editor listening).
import { Router, raw } from 'express';
import rateLimit from 'express-rate-limit';
import { getDb, now, j } from '../db.js';
import { config } from '../config.js';
import { hmacHex, safeEqual } from '../crypto.js';
import { log } from '../logger.js';
import { getNodeType } from '../connectors/registry.js';
import { Scope, resolveValue } from '../engine/expression.js';
import { loadVars } from '../engine/executor.js';
import { enqueue, waitForExecution } from '../engine/queue.js';
import { metrics } from '../engine/events.js';

const r = Router();
const listeners = new Map(); // token -> { resolve, timer }

export function listenForTest(token, timeoutMs) {
  return new Promise((resolve) => {
    const prev = listeners.get(token); if (prev) { clearTimeout(prev.timer); prev.resolve({ ok: false, message: 'Superseded by a newer listener' }); }
    const timer = setTimeout(() => { listeners.delete(token); resolve({ ok: false, timeout: true, message: 'No request received yet — send a test event to the test URL and try again.' }); }, timeoutMs);
    listeners.set(token, { resolve, timer });
  });
}

const hookLimiter = rateLimit({ windowMs: 60000, limit: Number(process.env.FORXFLOW_WEBHOOK_RATE_PER_MIN || 300), keyGenerator: (req) => `hook:${req.params.token}`, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Rate limit exceeded for this webhook' } });
const STRIP = new Set(['authorization', 'cookie', 'x-forwarded-for', 'x-real-ip', 'proxy-authorization']);

function parseBody(req) {
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const ct = String(req.headers['content-type'] || '');
  if (!buf.length) return {};
  if (/json/.test(ct)) { try { return JSON.parse(buf.toString('utf8')); } catch { return { _raw: buf.toString('utf8') }; } }
  if (/x-www-form-urlencoded/.test(ct)) return Object.fromEntries(new URLSearchParams(buf.toString('utf8')));
  if (/^text\//.test(ct) || /xml/.test(ct)) return { _raw: buf.toString('utf8') };
  return { _binary: true, _size: buf.length, _base64: buf.length < 5 * 1024 * 1024 ? buf.toString('base64') : undefined };
}

function verify(mode, p, req, rawBody, body) {
  const h = (n) => String(req.headers[n.toLowerCase()] || '');
  const need = () => { if (!p.secret) throw Object.assign(new Error('Webhook secret is not configured on the trigger'), { status: 500 }); };
  switch (mode) {
    case 'none': case undefined: case '': return;
    case 'header': need(); if (!safeEqual(h(p.headerName || 'X-Webhook-Secret'), p.secret)) throw Object.assign(new Error('Invalid secret'), { status: 401 }); return;
    case 'hmac': { need(); const got = h(p.headerName || 'X-Signature').replace(/^sha256=/, ''); if (!safeEqual(got, hmacHex(p.secret, rawBody))) throw Object.assign(new Error('Invalid signature'), { status: 401 }); return; }
    case 'github': { need(); if (!safeEqual(h('x-hub-signature-256'), `sha256=${hmacHex(p.secret, rawBody)}`)) throw Object.assign(new Error('Invalid GitHub signature'), { status: 401 }); return; }
    case 'forgejo': { need(); const sig = h('x-forgejo-signature') || h('x-gitea-signature') || h('x-hub-signature-256').replace(/^sha256=/, ''); if (!safeEqual(sig, hmacHex(p.secret, rawBody))) throw Object.assign(new Error('Invalid Forgejo/Gitea signature'), { status: 401 }); return; }
    case 'gitlab': need(); if (!safeEqual(h('x-gitlab-token'), p.secret)) throw Object.assign(new Error('Invalid GitLab token'), { status: 401 }); return;
    case 'taiga': { need(); if (!safeEqual(h('x-taiga-webhook-signature'), hmacHex(p.secret, rawBody, 'sha1'))) throw Object.assign(new Error('Invalid Taiga signature'), { status: 401 }); return; }
    case 'mattermost': { need(); const tok = body?.token || h('authorization').replace(/^Token\s+/i, ''); if (!safeEqual(tok, p.secret)) throw Object.assign(new Error('Invalid Mattermost token'), { status: 401 }); return; }
    case 'basic': { const m = /^Basic\s+(.+)$/i.exec(h('authorization')); const [u, pw] = m ? Buffer.from(m[1], 'base64').toString().split(/:(.*)/s) : []; if (!p.basicUser || !safeEqual(u || '', p.basicUser) || !safeEqual(pw || '', p.basicPassword || '')) throw Object.assign(new Error('Unauthorized'), { status: 401 }); return; }
    default: throw Object.assign(new Error(`Unknown verification mode ${mode}`), { status: 500 });
  }
}

async function handle(req, res, test) {
  const db = getDb();
  const hook = db.prepare('SELECT * FROM webhooks WHERE token = ?').get(req.params.token);
  if (!hook) return res.status(404).json({ error: 'Webhook not found' });
  const wf = db.prepare('SELECT * FROM workflows WHERE id = ?').get(hook.workflow_id);
  const node = wf && j(wf.definition).nodes.find((n) => n.id === hook.node_id);
  const nt = node && getNodeType(node.type);
  if (!nt) return res.status(404).json({ error: 'Webhook not found' });
  const listening = test && listeners.has(req.params.token);
  if (test && !listening) return res.status(404).json({ error: 'Test URL is only active while the editor is listening — click "Listen for test event" first.' });
  if (!test && !wf.active) return res.status(404).json({ error: 'Workflow is not active' });
  if (node.disabled) return res.status(404).json({ error: 'Trigger is disabled' });
  const method = node.params.method || 'POST';
  if (method !== 'ANY' && req.method !== method && !(req.method === 'HEAD' && method === 'GET')) return res.status(405).json({ error: `Use ${method}` });

  const vars = loadVars(wf.workspace_id);
  const p = resolveValue(node.params, new Scope({ json: {}, vars }));
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const body = parseBody(req);
  try { verify(p.authMode || nt.def.presetAuth || 'none', p, req, rawBody, body); } catch (e) {
    metrics.inc('forxflow_webhook_rejected_total', { reason: e.status === 401 ? 'auth' : 'config' });
    log.warn('webhook rejected', { workflowId: wf.id, reason: e.message, ip: req.ip });
    return res.status(e.status || 401).json({ error: e.message });
  }
  // Event filter for git providers.
  if (p.events) {
    const ev = String(req.headers['x-forgejo-event'] || req.headers['x-gitea-event'] || req.headers['x-github-event'] || req.headers['x-gitlab-event'] || '');
    const allow = String(p.events).split(',').map((s) => s.trim()).filter(Boolean);
    if (ev && allow.length && !allow.includes(ev)) return res.status(200).json({ ignored: true, event: ev });
  }
  // Idempotency (retries from providers).
  const idemHeader = p.idempotencyHeader || (p.authMode === 'github' || nt.def.presetAuth === 'github' ? 'x-github-delivery' : (nt.def.presetAuth === 'forgejo' ? 'x-forgejo-delivery' : null));
  const idemVal = idemHeader ? String(req.headers[idemHeader.toLowerCase()] || '') : String(req.headers['idempotency-key'] || '');
  if (idemVal && !test) {
    const key = `${wf.id}:${idemVal}`.slice(0, 300);
    const prior = db.prepare('SELECT execution_id FROM idempotency WHERE key = ?').get(key);
    if (prior) return res.status(200).json({ duplicate: true, executionId: prior.execution_id });
  }
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !STRIP.has(k)));
  if (body && typeof body === 'object' && 'token' in body && (p.authMode === 'mattermost' || nt.def.presetAuth === 'mattermost')) delete body.token; // don't leak the shared token into execution data
  const item = { body, headers, query: { ...req.query }, method: req.method, receivedAt: new Date().toISOString() };
  const execId = enqueue({ workflow: wf, triggerNodeId: node.id, items: [item], mode: test ? 'test' : 'webhook' });
  if (idemVal && !test) db.prepare('INSERT OR IGNORE INTO idempotency (key, workflow_id, execution_id, created_at) VALUES (?,?,?,?)').run(`${wf.id}:${idemVal}`.slice(0, 300), wf.id, execId, now());
  metrics.inc('forxflow_webhook_received_total', { test: String(!!test) });
  if (listening) { const l = listeners.get(req.params.token); clearTimeout(l.timer); listeners.delete(req.params.token); l.resolve({ ok: true, executionId: execId, sample: item }); }

  const mode = p.responseMode || 'immediately';
  if (mode === 'immediately') return res.status(202).json({ accepted: true, executionId: execId });
  const out = await waitForExecution(execId, 30000, { respondEarly: mode === 'respondNode' });
  if (out.status === 'timeout') return res.status(202).json({ accepted: true, executionId: execId, note: 'Still running' });
  if (mode === 'respondNode' && out.response) {
    const resp = out.response;
    for (const [k, v] of Object.entries(resp.headers || {})) if (!/^(set-cookie|content-length|transfer-encoding)$/i.test(k)) res.setHeader(k, String(v));
    return res.status(resp.status || 200).send(typeof resp.body === 'object' ? resp.body : String(resp.body ?? ''));
  }
  if (out.status === 'error') return res.status(500).json({ error: out.error?.message || 'Workflow failed', executionId: execId });
  const result = (out.result || []).map((i) => i.json);
  return res.status(200).json(result.length === 1 ? result[0] : result);
}

const bodyParser = raw({ type: () => true, limit: `${config.maxPayloadMb}mb` });
r.all('/webhook/:token', hookLimiter, bodyParser, (req, res, next) => handle(req, res, false).catch(next));
r.all('/webhook-test/:token', hookLimiter, bodyParser, (req, res, next) => handle(req, res, true).catch(next));

export default r;
