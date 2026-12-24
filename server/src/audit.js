import { getDb, now } from './db.js';

// Append-only audit trail. Ship to CloudWatch/SIEM via the JSON logs or the /api/v1/audit endpoint.
export function audit(req, action, { workspaceId = null, targetType = null, targetId = null, meta = null } = {}) {
  const userId = req?.user?.id || null;
  const via = req?.authVia || (req ? 'session' : 'system');
  getDb().prepare(`INSERT INTO audit_log (ts,user_id,workspace_id,action,target_type,target_id,ip,via,meta) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(now(), userId, workspaceId, action, targetType, targetId, req?.ip || null, via, meta ? JSON.stringify(meta) : null);
}
