CREATE TABLE IF NOT EXISTS classes (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, teacher_id TEXT NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS units (
  id TEXT PRIMARY KEY, class_id TEXT NOT NULL REFERENCES classes(id), title TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS assignments (
  id TEXT PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES units(id), title TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '', target TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS enrollments (
  class_id TEXT NOT NULL REFERENCES classes(id), student_id TEXT NOT NULL REFERENCES users(id), PRIMARY KEY(class_id,student_id)
);
CREATE TABLE IF NOT EXISTS teacher_states (
  user_id TEXT PRIMARY KEY REFERENCES users(id), revision INTEGER NOT NULL DEFAULT 0,
  library_json TEXT NOT NULL DEFAULT '[]', session_json TEXT NOT NULL DEFAULT '{}', write_token TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL,
  object_key TEXT NOT NULL, filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL,
  archived_at INTEGER, archive_expires_at INTEGER, archive_deleted_at INTEGER
);
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL REFERENCES assignments(id), student_id TEXT NOT NULL REFERENCES users(id),
  asset_id TEXT NOT NULL REFERENCES assets(id), review_json TEXT NOT NULL DEFAULT '{}', render_key TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0, published INTEGER NOT NULL DEFAULT 0,
  published_asset_id TEXT REFERENCES assets(id), publish_id TEXT UNIQUE, created_at INTEGER NOT NULL,
  UNIQUE(assignment_id,student_id)
);
CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL,
  assignment_id TEXT, submission_id TEXT, asset_id TEXT NOT NULL, object_key TEXT NOT NULL,
  multipart_id TEXT NOT NULL, filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
  metadata_json TEXT NOT NULL, render_key TEXT, source_asset_id TEXT, expected_version INTEGER,
  state TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS upload_parts (
  upload_id TEXT NOT NULL REFERENCES uploads(id) ON DELETE CASCADE, part_number INTEGER NOT NULL,
  etag TEXT NOT NULL, size INTEGER NOT NULL, PRIMARY KEY(upload_id,part_number)
);
CREATE TABLE IF NOT EXISTS object_deletions (
  object_key TEXT PRIMARY KEY, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS classes_teacher ON classes(teacher_id);
CREATE INDEX IF NOT EXISTS units_class ON units(class_id);
CREATE INDEX IF NOT EXISTS assignments_unit ON assignments(unit_id);
CREATE INDEX IF NOT EXISTS enrollments_student ON enrollments(student_id);
CREATE INDEX IF NOT EXISTS submissions_student ON submissions(student_id);
CREATE INDEX IF NOT EXISTS assets_owner ON assets(owner_id);
CREATE INDEX IF NOT EXISTS assets_expiry ON assets(archive_expires_at);
CREATE INDEX IF NOT EXISTS uploads_expiry ON uploads(state,created_at);
