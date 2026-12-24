// SQLite persistence (WAL mode). Single-node by design — back up continuously with Litestream (see deploy/).
import Database from 'better-sqlite3';
import { config, ensureDataDir } from './config.js';
import { log } from './logger.js';

const MIGRATIONS = [
  // v1 — initial schema
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
    password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, onboarded INTEGER NOT NULL DEFAULT 0,
    prefs TEXT NOT NULL DEFAULT '{}', failed_logins INTEGER NOT NULL DEFAULT 0, locked_until INTEGER,
    disabled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, last_login_at INTEGER
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ip TEXT, ua TEXT
  );
  CREATE TABLE workspaces (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('personal','team')),
    owner_id TEXT NOT NULL REFERENCES users(id), description TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '#6366f1',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE memberships (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner','admin','editor','operator','viewer')),
    created_at INTEGER NOT NULL, PRIMARY KEY (workspace_id, user_id)
  );
  CREATE TABLE invites (
    id TEXT PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE, token_hash TEXT NOT NULL UNIQUE,
    workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE, role TEXT, is_admin INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, accepted_at INTEGER
  );
  CREATE TABLE api_keys (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, name TEXT NOT NULL,
    prefix TEXT NOT NULL, secret_hash TEXT NOT NULL, scopes TEXT NOT NULL, created_at INTEGER NOT NULL,
    last_used_at INTEGER, expires_at INTEGER, revoked_at INTEGER, use_count INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE workflows (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 0,
    definition TEXT NOT NULL, settings TEXT NOT NULL DEFAULT '{}', tags TEXT NOT NULL DEFAULT '[]',
    version INTEGER NOT NULL DEFAULT 1, created_by TEXT, updated_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX idx_workflows_ws ON workflows(workspace_id);
  CREATE TABLE workflow_versions (
    id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    version INTEGER NOT NULL, name TEXT NOT NULL, definition TEXT NOT NULL, settings TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '', created_by TEXT, created_at INTEGER NOT NULL, UNIQUE (workflow_id, version)
  );
  CREATE TABLE connections (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    connector TEXT NOT NULL, name TEXT NOT NULL, data_enc TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'untested', last_tested_at INTEGER, last_error TEXT,
    created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX idx_connections_ws ON connections(workspace_id);
  CREATE TABLE executions (
    id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
    status TEXT NOT NULL, mode TEXT NOT NULL, trigger_node TEXT, input TEXT, state TEXT, error TEXT,
    workflow_version INTEGER, workflow_snapshot TEXT, parent_execution_id TEXT, retry_of TEXT, start_node TEXT,
    created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER, resume_at INTEGER, duration_ms INTEGER,
    created_by TEXT
  );
  CREATE INDEX idx_exec_wf ON executions(workflow_id, created_at DESC);
  CREATE INDEX idx_exec_ws ON executions(workspace_id, created_at DESC);
  CREATE INDEX idx_exec_status ON executions(status, resume_at);
  CREATE TABLE webhooks (
    token TEXT PRIMARY KEY, workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL, workspace_id TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE TABLE idempotency (
    key TEXT PRIMARY KEY, workflow_id TEXT NOT NULL, execution_id TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE TABLE poll_state (
    workflow_id TEXT NOT NULL, node_id TEXT NOT NULL, state TEXT NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (workflow_id, node_id)
  );
  CREATE TABLE datastore_tables (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (workspace_id, name)
  );
  CREATE TABLE datastore_rows (
    id TEXT PRIMARY KEY, table_id TEXT NOT NULL REFERENCES datastore_tables(id) ON DELETE CASCADE,
    key TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    UNIQUE (table_id, key)
  );
  CREATE TABLE variables (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    key TEXT NOT NULL, value_enc TEXT NOT NULL, is_secret INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (workspace_id, key)
  );
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, user_id TEXT, workspace_id TEXT,
    action TEXT NOT NULL, target_type TEXT, target_id TEXT, ip TEXT, via TEXT, meta TEXT
  );
  CREATE INDEX idx_audit_ws ON audit_log(workspace_id, ts DESC);
  CREATE TABLE oauth_states (
    state TEXT PRIMARY KEY, connection_id TEXT NOT NULL, user_id TEXT NOT NULL, verifier TEXT, created_at INTEGER NOT NULL
  );
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  // v2 — social planner
  `
  CREATE TABLE social_posts (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    content TEXT NOT NULL, media_url TEXT, channels TEXT NOT NULL, status TEXT NOT NULL,
    scheduled_at INTEGER, published_at INTEGER, tags TEXT NOT NULL DEFAULT '[]', source TEXT NOT NULL DEFAULT 'planner',
    created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX idx_social_due ON social_posts(status, scheduled_at);
  CREATE INDEX idx_social_ws ON social_posts(workspace_id, scheduled_at);
  `,
  // v3 — custom connectors (OpenAPI imports, Activepieces pieces). workspace_id NULL = available to every workspace.
  `
  CREATE TABLE custom_connectors (
    id TEXT PRIMARY KEY, workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL, source TEXT, version TEXT,
    definition TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX idx_cc_slug ON custom_connectors(IFNULL(workspace_id, ''), kind, slug);
  `,
  // v4 — Campaigns: products (brands), contacts with per-product consent, suppression, sequences, sends, events.
  `
  CREATE TABLE cmp_products (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    slug TEXT NOT NULL, name TEXT NOT NULL, url TEXT, settings TEXT NOT NULL DEFAULT '{}', secret_enc TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(workspace_id, slug)
  );
  CREATE TABLE cmp_contacts (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    email TEXT NOT NULL, first_name TEXT, last_name TEXT, company TEXT, title TEXT, phone TEXT, country TEXT, timezone TEXT,
    tags TEXT NOT NULL DEFAULT '[]', attributes TEXT NOT NULL DEFAULT '{}', source TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, last_activity_at INTEGER, UNIQUE(workspace_id, email)
  );
  CREATE TABLE cmp_memberships (
    contact_id TEXT NOT NULL REFERENCES cmp_contacts(id) ON DELETE CASCADE, product_id TEXT NOT NULL REFERENCES cmp_products(id) ON DELETE CASCADE,
    stage TEXT NOT NULL DEFAULT 'lead', status TEXT NOT NULL DEFAULT 'subscribed', consent_basis TEXT NOT NULL, consent_source TEXT, consent_at INTEGER, consent_ip TEXT,
    confirm_token TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (contact_id, product_id)
  );
  CREATE INDEX idx_cmp_mem_product ON cmp_memberships(product_id, stage, status);
  CREATE TABLE cmp_suppressions (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, email TEXT NOT NULL, reason TEXT NOT NULL, detail TEXT,
    created_at INTEGER NOT NULL, PRIMARY KEY (workspace_id, email)
  );
  CREATE TABLE cmp_sequences (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, product_id TEXT NOT NULL REFERENCES cmp_products(id) ON DELETE CASCADE,
    name TEXT NOT NULL, slug TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', audience TEXT NOT NULL DEFAULT '{}', steps TEXT NOT NULL DEFAULT '[]', settings TEXT NOT NULL DEFAULT '{}',
    created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, activated_at INTEGER
  );
  CREATE TABLE cmp_enrollments (
    id TEXT PRIMARY KEY, sequence_id TEXT NOT NULL REFERENCES cmp_sequences(id) ON DELETE CASCADE, contact_id TEXT NOT NULL REFERENCES cmp_contacts(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', step INTEGER NOT NULL DEFAULT 0, next_at INTEGER, stop_reason TEXT,
    enrolled_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(sequence_id, contact_id)
  );
  CREATE INDEX idx_cmp_enr_due ON cmp_enrollments(status, next_at);
  CREATE TABLE cmp_messages (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, product_id TEXT NOT NULL, sequence_id TEXT, step_id TEXT, enrollment_id TEXT, contact_id TEXT,
    email TEXT NOT NULL, subject TEXT, status TEXT NOT NULL, provider TEXT, provider_id TEXT, error TEXT, links TEXT NOT NULL DEFAULT '[]', test INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, sent_at INTEGER, opened_at INTEGER, clicked_at INTEGER, open_count INTEGER NOT NULL DEFAULT 0, click_count INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX idx_cmp_msg_product ON cmp_messages(product_id, sent_at);
  CREATE INDEX idx_cmp_msg_seq ON cmp_messages(sequence_id, step_id);
  CREATE INDEX idx_cmp_msg_contact ON cmp_messages(contact_id, sent_at);
  CREATE INDEX idx_cmp_msg_provider ON cmp_messages(provider_id);
  CREATE TABLE cmp_events (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, product_id TEXT, contact_id TEXT, type TEXT NOT NULL, sequence_id TEXT, message_id TEXT,
    data TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_cmp_ev_product ON cmp_events(product_id, type, created_at);
  CREATE INDEX idx_cmp_ev_contact ON cmp_events(contact_id, created_at);
  `,
  // v5 — Campaigns: is each product able to send? (one row per product, see campaigns/health.js)
  `
  CREATE TABLE cmp_send_health (
    product_id TEXT PRIMARY KEY REFERENCES cmp_products(id) ON DELETE CASCADE, failing_since INTEGER, error TEXT, fails INTEGER NOT NULL DEFAULT 0,
    last_fail_at INTEGER, next_try_at INTEGER NOT NULL DEFAULT 0, event_at INTEGER, alerted_at INTEGER, last_alert_at INTEGER, alert_error TEXT
  );
  `,
  // v6 — Campaigns: automatic reply detection, one row per watched mailbox (see campaigns/replies.js)
  `
  CREATE TABLE cmp_reply_checks (
    connection_id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE, address TEXT, since INTEGER NOT NULL, checked_at INTEGER,
    failing_since INTEGER, fails INTEGER NOT NULL DEFAULT 0, error TEXT, alerted_at INTEGER
  );
  CREATE TABLE cmp_reply_seen (
    connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE, message_id TEXT NOT NULL, seen_at INTEGER NOT NULL, PRIMARY KEY (connection_id, message_id)
  ) WITHOUT ROWID;
  `,
];

let db;

export function openDb(file = config.dbPath) {
  if (db) return db;
  if (file !== ':memory:') ensureDataDir();
  db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

export function closeDb() { if (db) { db.close(); db = undefined; } }

function migrate(d) {
  const cur = d.pragma('user_version', { simple: true });
  for (let v = cur; v < MIGRATIONS.length; v++) {
    d.exec('BEGIN');
    try {
      d.exec(MIGRATIONS[v]);
      d.pragma(`user_version = ${v + 1}`);
      d.exec('COMMIT');
      log.info('db migrated', { version: v + 1 });
    } catch (e) { d.exec('ROLLBACK'); throw e; }
  }
}

export const getDb = () => db || openDb();
export const now = () => Date.now();
export const j = (s, d = null) => { try { return s == null ? d : JSON.parse(s); } catch { return d; } };
