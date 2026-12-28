-- Append-only record of admin actions. The API only ever inserts and reads rows;
-- there is no update or delete path for this table.
CREATE TABLE admin_audit_log (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_uid TEXT NOT NULL,
  actor_email TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_label TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  reason TEXT,
  changes JSONB NOT NULL DEFAULT '[]'::jsonb
);

CREATE INDEX admin_audit_log_created_idx ON admin_audit_log (created_at DESC);
CREATE INDEX admin_audit_log_actor_idx ON admin_audit_log (actor_uid);
CREATE INDEX admin_audit_log_action_idx ON admin_audit_log (action);
CREATE INDEX admin_audit_log_target_idx ON admin_audit_log (target_type, target_id);
