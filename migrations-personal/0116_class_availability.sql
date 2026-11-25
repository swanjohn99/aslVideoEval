-- Class periods categorize navigation; assignment dates control student access.
ALTER TABLE classes ADD COLUMN starts_at INTEGER;
ALTER TABLE classes ADD COLUMN ends_at INTEGER;
ALTER TABLE classes ADD COLUMN timing_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE units ADD COLUMN starts_at INTEGER;
ALTER TABLE unit_lessons ADD COLUMN starts_at INTEGER;
ALTER TABLE assignments ADD COLUMN release_at INTEGER;
ALTER TABLE assignments ADD COLUMN closes_at INTEGER;
ALTER TABLE assignments ADD COLUMN timing_revision INTEGER NOT NULL DEFAULT 0;

-- Preserve access to existing assignments. New assignments are drafts because
-- release_at has no database default.
UPDATE assignments SET release_at=COALESCE(
  (SELECT c.created_at FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=assignments.unit_id),
  CAST(strftime('%s','now') AS INTEGER)*1000
) WHERE release_at IS NULL AND archived_at IS NULL;

CREATE INDEX classes_period ON classes(owner_id,starts_at,ends_at);
CREATE INDEX assignments_availability ON assignments(unit_id,release_at,closes_at);

CREATE TABLE class_copy_requests (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_request_id TEXT NOT NULL,
  source_class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  request_fingerprint TEXT NOT NULL,
  result_class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id,client_request_id)
);
