-- Teacher-only generic assignment videos use the same review data shape without impersonating students.
CREATE TABLE assignment_inbox_reviews (
  id TEXT PRIMARY KEY REFERENCES uploads(id),
  assignment_id TEXT NOT NULL REFERENCES assignments(id),
  teacher_id TEXT NOT NULL REFERENCES users(id),
  filename TEXT NOT NULL,
  asset_id TEXT NOT NULL REFERENCES assets(id),
  review_json TEXT NOT NULL DEFAULT '{}',
  render_key TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  published INTEGER NOT NULL DEFAULT 0,
  published_asset_id TEXT REFERENCES assets(id),
  evaluated_asset_id TEXT REFERENCES assets(id),
  submission_locked INTEGER NOT NULL DEFAULT 0,
  publish_id TEXT UNIQUE,
  published_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX assignment_inbox_reviews_assignment ON assignment_inbox_reviews(assignment_id);
CREATE TRIGGER protect_assignment_on_teacher_video AFTER INSERT ON assignment_inbox_reviews
BEGIN
 UPDATE assignments SET has_submissions=1 WHERE id=NEW.assignment_id;
END;
