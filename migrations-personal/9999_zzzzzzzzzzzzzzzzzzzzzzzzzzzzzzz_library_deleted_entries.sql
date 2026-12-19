-- Tombstone deleted Library entry IDs so replaying a frozen base_revision=0
-- create after a lost acknowledgement never resurrects a deleted entry or
-- re-registers its media references.
CREATE TABLE library_deleted_entries (
  entry_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  deleted_at INTEGER NOT NULL
);

CREATE TRIGGER library_blobs_record_delete AFTER DELETE ON library_blobs
WHEN EXISTS(SELECT 1 FROM users WHERE id = OLD.owner_id)
BEGIN
  INSERT OR IGNORE INTO library_deleted_entries(entry_id, owner_id, deleted_at)
  VALUES(OLD.entry_id, OLD.owner_id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

CREATE TRIGGER library_blobs_reject_resurrect BEFORE INSERT ON library_blobs
WHEN EXISTS(SELECT 1 FROM library_deleted_entries WHERE entry_id = NEW.entry_id)
BEGIN
  SELECT RAISE(ABORT, 'WORKSPACE_CHANGED');
END;
