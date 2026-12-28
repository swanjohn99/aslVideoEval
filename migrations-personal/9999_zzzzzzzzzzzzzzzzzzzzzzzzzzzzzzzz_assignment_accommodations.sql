-- Per-student assignment accommodations and server-enforced recording attempts (#379).
-- Keyed to a single class occurrence (class_id, assignment_id, user_id) so Library
-- sources, other occurrences, and class defaults remain unchanged.

CREATE TABLE IF NOT EXISTS class_blob_assignment_accommodations (
  class_id TEXT NOT NULL REFERENCES class_blobs(class_id) ON DELETE CASCADE,
  assignment_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  max_attempts_mode TEXT NOT NULL DEFAULT 'inherit'
    CHECK(max_attempts_mode IN ('inherit','limit','unlimited')),
  max_attempts INTEGER
    CHECK(max_attempts IS NULL OR (max_attempts >= 1 AND max_attempts <= 100)),
  time_limit_mode TEXT NOT NULL DEFAULT 'inherit'
    CHECK(time_limit_mode IN ('inherit','limit','unlimited')),
  time_limit_seconds INTEGER
    CHECK(time_limit_seconds IS NULL OR (time_limit_seconds >= 1 AND time_limit_seconds <= 3600)),
  continuous_recording_mode TEXT NOT NULL DEFAULT 'inherit'
    CHECK(continuous_recording_mode IN ('inherit','required','allowed')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (class_id, assignment_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_assignment_accommodations_user
  ON class_blob_assignment_accommodations (user_id, class_id);

-- Removing a student from a class clears active accommodations while preserving
-- attempt history, accepted submissions, and teacher feedback.
CREATE TRIGGER IF NOT EXISTS trg_assignment_accommodations_cleanup_on_membership_delete
AFTER DELETE ON class_blob_memberships
BEGIN
  DELETE FROM class_blob_assignment_accommodations
  WHERE class_id = OLD.class_id AND user_id = OLD.user_id;
END;

CREATE TABLE IF NOT EXISTS class_blob_assignment_attempts (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL REFERENCES class_blobs(class_id) ON DELETE CASCADE,
  assignment_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  attempt_number INTEGER NOT NULL CHECK(attempt_number >= 1),
  status TEXT NOT NULL DEFAULT 'started'
    CHECK(status IN ('started','submitted','abandoned')),
  asset_id TEXT,
  effective_time_limit_seconds INTEGER,
  effective_continuous_recording INTEGER NOT NULL DEFAULT 0,
  effective_max_attempts INTEGER,
  started_at INTEGER NOT NULL,
  submitted_at INTEGER,
  UNIQUE (class_id, assignment_id, student_id, attempt_number)
);

CREATE INDEX IF NOT EXISTS idx_assignment_attempts_student
  ON class_blob_assignment_attempts (class_id, assignment_id, student_id, attempt_number);
