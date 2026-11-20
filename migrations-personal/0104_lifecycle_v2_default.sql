-- Promote databases created before v2 became the only supported lifecycle.
UPDATE lifecycle_policy SET active_protocol=2, writes_available=1,
  activated_at=COALESCE(activated_at,CAST(strftime('%s','now') AS INTEGER)*1000),
  updated_at=CAST(strftime('%s','now') AS INTEGER)*1000 WHERE singleton=1;
