-- Non-destructive, resumable instructional Library migration.
CREATE TABLE library_rollout_queue (
  owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_attempt_at INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER
);
CREATE INDEX library_rollout_pending ON library_rollout_queue(last_attempt_at,owner_id) WHERE completed_at IS NULL;
INSERT INTO library_rollout_queue(owner_id)
  SELECT owner_id FROM teaching_library_entries
  UNION SELECT owner_id FROM unit_library_entries;

-- Keep the deletion receipt separate from the live document. A retry must
-- not restore a deleted legacy ID even if the legacy tables are retained.
CREATE TABLE library_rollout_deleted (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL,
  PRIMARY KEY(owner_id,entry_id)
);
CREATE TRIGGER library_rollout_record_delete AFTER DELETE ON library_blobs
WHEN EXISTS(SELECT 1 FROM users WHERE id=OLD.owner_id)
  AND (EXISTS(SELECT 1 FROM teaching_library_entries WHERE id=OLD.entry_id AND owner_id=OLD.owner_id)
    OR EXISTS(SELECT 1 FROM unit_library_entries WHERE id=OLD.entry_id AND owner_id=OLD.owner_id))
BEGIN
  INSERT OR IGNORE INTO library_rollout_deleted(owner_id,entry_id) VALUES(OLD.owner_id,OLD.entry_id);
END;
