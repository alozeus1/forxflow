// Express application: security middleware, API, webhooks, MCP, static web UI.
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { log } from './logger.js';
import { getDb } from './db.js';
import { authenticate, HttpError, requireUser } from './auth.js';
import authRoutes from './routes/auth.js';
import workspaceRoutes from './routes/workspaces.js';
import workflowRoutes from './routes/workflows.js';
import executionRoutes from './routes/executions.js';
import connectionRoutes from './routes/connections.js';
import hookRoutes from './routes/hooks.js';
import { api as miscRoutes, oauthCallback } from './routes/misc.js';
import { mcpRouter } from './mcp.js';
import socialRoutes from './routes/social.js';
import academyRoutes from './routes/academy.js';
import customRoutes from './routes/custom.js';
import campaignRoutes from './routes/campaigns.js';
import campaignPublic from './campaigns/public.js';
import { openapi } from './openapi.js';
import { metrics } from './engine/events.js';
import { queueStats } from './engine/queue.js';
import { safeEqual } from './crypto.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy === 'true' ? true : config.trustProxy);

  app.use(helmet({
    contentSecurityPolicy: { useDefaults: true, directives: {
      'default-src': ["'self'"], 'script-src': ["'self'"], 'style-src': ["'self'", "'unsafe-inline'"], 'img-src': ["'self'", 'data:', 'https:'],
      'connect-src': ["'self'"], 'font-src': ["'self'", 'data:'], 'frame-ancestors': ["'none'"], 'form-action': ["'self'"], 'upgrade-insecure-requests': config.cookieSecure ? [] : null } },
    strictTransportSecurity: config.cookieSecure ? { maxAge: 31536000, includeSubDomains: true } : false,
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  }));

  // Request log + metrics
  app.use((req, res, next) => {
    const t = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - t) / 1e6;
      const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : req.path.startsWith('/webhook') ? '/webhook/:token' : req.path.startsWith('/assets') ? '/assets' : 'other';
      metrics.inc('forxflow_http_requests_total', { method: req.method, status: String(res.statusCode)[0] + 'xx' });
      if (!req.path.startsWith('/assets') && req.path !== '/healthz') log.info('http', { method: req.method, route, status: res.statusCode, ms: Math.round(ms), ip: req.ip, user: req.user?.id });
    });
    next();
  });

  app.get('/healthz', (req, res) => res.json({ status: 'ok' }));
  app.get('/readyz', (req, res) => {
    try { getDb().prepare('SELECT 1').get(); res.json({ status: 'ready', queue: queueStats() }); } catch (e) { res.status(503).json({ status: 'not-ready', error: e.message }); }
  });
  app.get('/metrics', (req, res) => {
    if (config.metricsToken && !safeEqual(String(req.headers.authorization || ''), `Bearer ${config.metricsToken}`)) return res.status(401).end();
    if (!config.metricsToken && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return res.status(403).send('Set FORXFLOW_METRICS_TOKEN to expose metrics remotely\n');
    const q = queueStats(); metrics.gauge('forxflow_queue_queued', q.queued); metrics.gauge('forxflow_queue_waiting', q.waiting);
    res.type('text/plain; version=0.0.4').send(metrics.render());
  });

  // Webhooks (raw body, public, before JSON parsing).
  app.use(hookRoutes);
  // Campaign tracking, unsubscribe, opt-in, lead forms, product events, bounce webhooks (public, signed).
  app.use(campaignPublic);

  app.use(cookieParser());
  app.use(authenticate);

  // MCP (API-key auth).
  app.use('/mcp', rateLimit({ windowMs: 60000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false }), mcpRouter);

  // OAuth redirect target.
  app.get('/oauth/callback', oauthCallback);

  const apiRouter = express.Router();
  apiRouter.use(express.json({ limit: `${config.maxPayloadMb}mb` }));
  apiRouter.use(rateLimit({ windowMs: 60000, limit: Number(process.env.FORXFLOW_API_RATE_PER_MIN || 1200), keyGenerator: (req) => req.apiKey?.id || req.user?.id || ipKeyGenerator(req.ip), standardHeaders: 'draft-7', legacyHeaders: false }));
  apiRouter.get('/openapi.json', (req, res) => res.json(openapi()));
  apiRouter.use('/auth', authRoutes);
  apiRouter.use('/workspaces', workspaceRoutes);
  apiRouter.use('/workflows', workflowRoutes);
  apiRouter.use('/executions', executionRoutes);
  apiRouter.use('/connections', connectionRoutes);
  apiRouter.use('/social', socialRoutes);
  apiRouter.use('/academy', academyRoutes);
  apiRouter.use('/custom-connectors', customRoutes);
  apiRouter.use('/campaigns', campaignRoutes);
  apiRouter.use('/', miscRoutes);
  apiRouter.use((req, res) => res.status(404).json({ error: 'Not found' }));
  app.use('/api/v1', apiRouter);

  // Static web UI (SPA).
  const dist = config.webDist;
  if (fs.existsSync(path.join(dist, 'index.html'))) {
    app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y', index: false }));
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/|mcp|webhook).*/, (req, res) => { res.setHeader('cache-control', 'no-cache'); res.sendFile(path.join(dist, 'index.html')); });
  } else {
    app.get('/', (req, res) => res.type('text').send('ForxFlow API is running. Build the web UI with `npm run build:web`.'));
  }

  // Errors
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Payload too large' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    const status = err instanceof HttpError ? err.status : err.status && err.status < 600 ? err.status : 500;
    if (status >= 500) log.error('request failed', { path: req.path, error: err.message, stack: err.stack });
    res.status(status).json({ error: status >= 500 && !(err instanceof HttpError) ? 'Internal server error' : err.message, ...(err.details ? { details: err.details } : {}) });
  });
  return app;
}
