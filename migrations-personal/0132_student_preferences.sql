-- Single JSON document per student for Classes2 personal tags and favorites.
-- Revision is independent of class_blobs.student_revision.
CREATE TABLE IF NOT EXISTS student_preferences (
  student_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 0,
  last_save_id TEXT,
  preferences_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
