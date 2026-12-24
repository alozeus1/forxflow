// Central configuration. Every value can be set with an environment variable.
// Secrets (encryption keys, SMTP passwords for the instance mailer, etc.) should be injected
// from a secrets manager (AWS Secrets Manager / SSM Parameter Store) — never baked into images.
import path from 'node:path';
import fs from 'node:fs';

const env = process.env;
const bool = (v, d = false) => (v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));
const int = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

const dataDir = path.resolve(env.FORXFLOW_DATA_DIR || './data');

export const config = {
  env: env.FORXFLOW_ENV || env.NODE_ENV || 'production',
  port: int(env.FORXFLOW_PORT || env.PORT, 5680),
  host: env.FORXFLOW_HOST || '0.0.0.0',
  // Public URL the instance is reachable at (used for webhook + OAuth callback URLs).
  publicUrl: (env.FORXFLOW_PUBLIC_URL || `http://localhost:${int(env.FORXFLOW_PORT || env.PORT, 5680)}`).replace(/\/$/, ''),
  dataDir,
  dbPath: env.FORXFLOW_DB_PATH || path.join(dataDir, 'forxflow.db'),
  // 32-byte key, base64 or hex. Format for rotation: "keyId:base64key,oldId:base64key" — first is primary.
  encryptionKeys: env.FORXFLOW_ENCRYPTION_KEYS || env.FORXFLOW_ENCRYPTION_KEY || '',
  cookieSecure: bool(env.FORXFLOW_COOKIE_SECURE, (env.FORXFLOW_PUBLIC_URL || '').startsWith('https://')),
  trustProxy: env.FORXFLOW_TRUST_PROXY || 'loopback',
  sessionTtlHours: int(env.FORXFLOW_SESSION_TTL_HOURS, 24 * 7),
  workerConcurrency: int(env.FORXFLOW_WORKER_CONCURRENCY, 8),
  executionTimeoutSec: int(env.FORXFLOW_EXECUTION_TIMEOUT_SEC, 900),
  executionRetentionDays: int(env.FORXFLOW_EXECUTION_RETENTION_DAYS, 30),
  maxPayloadMb: int(env.FORXFLOW_MAX_PAYLOAD_MB, 16),
  // Code node: "sandboxed" (worker thread + vm, default) or "disabled".
  codeNode: env.FORXFLOW_CODE_NODE || 'sandboxed',
  codeNodeTimeoutMs: int(env.FORXFLOW_CODE_NODE_TIMEOUT_MS, 10000),
  // Egress (SSRF) control for outbound HTTP made by workflows.
  // By default private/loopback/link-local ranges are BLOCKED except hosts listed in FORXFLOW_EGRESS_ALLOW_HOSTS
  // (comma-separated hostnames or CIDRs, e.g. "mattermost.internal,10.20.0.0/16").
  egressAllowPrivate: bool(env.FORXFLOW_EGRESS_ALLOW_PRIVATE, false),
  egressAllowHosts: (env.FORXFLOW_EGRESS_ALLOW_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean),
  egressDenyHosts: (env.FORXFLOW_EGRESS_DENY_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean),
  httpTimeoutMs: int(env.FORXFLOW_HTTP_TIMEOUT_MS, 30000),
  // Activepieces pieces (MIT-licensed integrations) run in a sandboxed child process.
  // FORXFLOW_PIECES_INSTALL=disabled blocks installs from the UI/API (bake pieces into the image instead).
  piecesDir: env.FORXFLOW_PIECES_DIR || path.join(dataDir, 'pieces'),
  piecesExtraDirs: (env.FORXFLOW_PIECES_DIRS || '').split(',').map((s) => s.trim()).filter(Boolean),
  piecesInstall: env.FORXFLOW_PIECES_INSTALL || 'enabled',
  piecesAllow: (env.FORXFLOW_PIECES_ALLOW || '@activepieces/piece-').split(',').map((s) => s.trim()).filter(Boolean),
  npmRegistry: env.FORXFLOW_NPM_REGISTRY || '',
  pieceTimeoutMs: int(env.FORXFLOW_PIECE_TIMEOUT_MS, 120000),
  metricsToken: env.FORXFLOW_METRICS_TOKEN || '',
  logLevel: env.FORXFLOW_LOG_LEVEL || 'info',
  allowSignup: bool(env.FORXFLOW_ALLOW_SIGNUP, false),
  webDist: env.FORXFLOW_WEB_DIST || path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../web/dist'),
  // Test-only override so the suite can point Google/OpenAI/etc. at a local mock server.
  providerOverrides: (() => {
    try { return env.FORXFLOW_PROVIDER_OVERRIDES ? JSON.parse(env.FORXFLOW_PROVIDER_OVERRIDES) : {}; } catch { return {}; }
  })(),
};

export function ensureDataDir() {
  fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
}

export const isProd = () => config.env === 'production';
