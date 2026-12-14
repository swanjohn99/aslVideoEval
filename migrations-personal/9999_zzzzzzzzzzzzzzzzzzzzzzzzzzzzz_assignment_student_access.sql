-- Per-assignment relational student access restrictions and grants, plus
-- per-member invalidation counter for zero-BLOB-read student sync checks.
CREATE TABLE IF NOT EXISTS class_blob_assignment_restrictions (
  class_id TEXT NOT NULL REFERENCES class_blobs(class_id) ON DELETE CASCADE,
  assignment_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (class_id, assignment_id)
);

CREATE TABLE IF NOT EXISTS class_blob_assignment_grants (
  class_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (class_id, assignment_id, user_id),
  FOREIGN KEY (class_id, assignment_id)
    REFERENCES class_blob_assignment_restrictions(class_id, assignment_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_assignment_grants_user
  ON class_blob_assignment_grants (user_id, class_id);

ALTER TABLE class_blob_memberships
  ADD COLUMN assignment_access_revision INTEGER NOT NULL DEFAULT 0;

-- Removing a student from a class automatically clears assignment grants so
-- restored/re-enrolled accounts do not inherit prior restricted grants.
CREATE TRIGGER IF NOT EXISTS trg_assignment_grants_cleanup_on_membership_delete
AFTER DELETE ON class_blob_memberships
BEGIN
  DELETE FROM class_blob_assignment_grants
  WHERE class_id = OLD.class_id AND user_id = OLD.user_id;
END;
