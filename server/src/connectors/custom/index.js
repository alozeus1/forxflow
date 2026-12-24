// Loads custom connectors (OpenAPI imports, Activepieces pieces) from the database into the registry.
import { getDb } from '../../db.js';
import { log } from '../../logger.js';
import { register, unregister, allConnectors } from '../registry.js';
import * as openapi from './openapi.js';
import * as pieces from './pieces.js';

const BUILDERS = { openapi: openapi.buildConnector, activepieces: pieces.buildConnector };

export function registerRow(row) {
  const build = BUILDERS[row.kind];
  if (!build) return null;
  try {
    const def = build(row);
    def.custom = { ...def.custom, rowId: row.id };
    register(def, { replace: true });
    return def;
  } catch (e) {
    log.warn('custom connector could not be loaded', { id: row.id, kind: row.kind, error: e.message });
    return null;
  }
}

export function loadCustomConnectors() {
  for (const c of allConnectors()) if (c.custom) unregister(c.id);
  const rows = getDb().prepare('SELECT * FROM custom_connectors ORDER BY created_at').all();
  let n = 0;
  for (const row of rows) if (registerRow(row)) n++;
  if (rows.length) log.info('custom connectors loaded', { count: n, failed: rows.length - n });
  return n;
}

export { unregister as unregisterCustom };
