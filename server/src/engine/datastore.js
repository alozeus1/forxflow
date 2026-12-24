// Built-in data store (Zapier "Storage" / n8n "Data tables") — per-workspace tables of JSON rows keyed by a string.
import { getDb, now, j } from '../db.js';
import { uid } from '../crypto.js';

export function ensureTable(workspaceId, name) {
  const db = getDb();
  let t = db.prepare('SELECT * FROM datastore_tables WHERE workspace_id = ? AND name = ?').get(workspaceId, name);
  if (!t) {
    t = { id: uid('tbl_'), workspace_id: workspaceId, name, created_at: now() };
    db.prepare('INSERT INTO datastore_tables (id, workspace_id, name, created_at) VALUES (?,?,?,?)').run(t.id, workspaceId, name, t.created_at);
  }
  return t;
}

export function datastoreApi(workspaceId) {
  const db = getDb();
  return {
    get(table, key) {
      const t = ensureTable(workspaceId, table);
      const r = db.prepare('SELECT * FROM datastore_rows WHERE table_id = ? AND key = ?').get(t.id, String(key));
      return r ? { key: r.key, ...j(r.data, {}), _updatedAt: r.updated_at } : null;
    },
    set(table, key, data, merge = true) {
      const t = ensureTable(workspaceId, table);
      const prev = db.prepare('SELECT data FROM datastore_rows WHERE table_id = ? AND key = ?').get(t.id, String(key));
      const next = merge && prev ? { ...j(prev.data, {}), ...data } : data;
      db.prepare(`INSERT INTO datastore_rows (id, table_id, key, data, created_at, updated_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(table_id, key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`).run(uid('row_'), t.id, String(key), JSON.stringify(next), now(), now());
      return { key: String(key), ...next };
    },
    delete(table, key) {
      const t = ensureTable(workspaceId, table);
      return db.prepare('DELETE FROM datastore_rows WHERE table_id = ? AND key = ?').run(t.id, String(key)).changes > 0;
    },
    list(table, limit = 100, offset = 0) {
      const t = ensureTable(workspaceId, table);
      return db.prepare('SELECT * FROM datastore_rows WHERE table_id = ? ORDER BY updated_at DESC LIMIT ? OFFSET ?').all(t.id, limit, offset).map((r) => ({ key: r.key, ...j(r.data, {}) }));
    },
    increment(table, key, field = 'count', by = 1) {
      const cur = this.get(table, key) || {};
      return this.set(table, key, { [field]: Number(cur[field] || 0) + Number(by) });
    },
  };
}
