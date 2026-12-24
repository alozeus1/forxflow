#!/usr/bin/env node
// ForxFlow server entrypoint.
import { config } from './config.js';
import { log } from './logger.js';
import { openDb, closeDb } from './db.js';
import { loadKeyring } from './crypto.js';
import { registerAll } from './connectors/index.js';
import { loadCustomConnectors } from './connectors/custom/index.js';
import { startCampaigns, stopCampaigns } from './campaigns/engine.js';
import { startReplies, stopReplies } from './campaigns/replies.js';
import { createApp } from './app.js';
import { startQueue, stopQueue } from './engine/queue.js';
import { bootTriggers, stopAllTriggers } from './engine/triggers.js';
import { startSocial, stopSocial } from './engine/social.js';

export async function start({ port = config.port } = {}) {
  loadKeyring();
  openDb();
  registerAll();
  loadCustomConnectors();
  const app = createApp();
  startQueue();
  bootTriggers();
  startSocial();
  startCampaigns();
  startReplies();
  const server = await new Promise((resolve) => { const s = app.listen(port, config.host, () => resolve(s)); });
  server.keepAliveTimeout = 65000; server.headersTimeout = 66000; // play nicely with ALB/Caddy keep-alives
  log.info('ForxFlow started', { port: server.address().port, publicUrl: config.publicUrl, env: config.env });
  return { app, server, async stop() {
    stopAllTriggers();
    stopSocial();
    stopCampaigns();
    stopReplies();
    await new Promise((r) => server.close(r));
    const left = await stopQueue();
    if (left) log.warn('shutdown with executions still running', { count: left });
    closeDb();
  } };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  if (config.env === 'production' && !config.encryptionKeys) log.warn('FORXFLOW_ENCRYPTION_KEYS is not set — a local key file will be used. Use a secrets manager in production.');
  if (config.env === 'production' && !config.publicUrl.startsWith('https://')) log.warn('FORXFLOW_PUBLIC_URL is not https — set it to your TLS URL so cookies are secure and webhook URLs are correct.');
  const inst = await start();
  let stopping = false;
  const shutdown = async (sig) => {
    if (stopping) return; stopping = true;
    log.info('shutting down', { signal: sig });
    const t = setTimeout(() => process.exit(1), 30000); t.unref();
    await inst.stop(); process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (e) => log.error('unhandled rejection', { error: e?.message, stack: e?.stack }));
}
