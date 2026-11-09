ALTER TABLE assignments ADD COLUMN extra_time_seconds INTEGER CHECK(extra_time_seconds IS NULL OR extra_time_seconds BETWEEN 0 AND 3600);
ALTER TABLE uploads ADD COLUMN evaluation_attempt_id TEXT;

CREATE TABLE evaluation_attempts (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  participant_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  teacher_asset_id TEXT NOT NULL REFERENCES assets(id),
  teacher_duration REAL NOT NULL CHECK(teacher_duration > 0),
  extra_time_seconds INTEGER NOT NULL CHECK(extra_time_seconds BETWEEN 0 AND 3600),
  status TEXT NOT NULL DEFAULT 'started' CHECK(status IN ('started','submitted')),
  started_at INTEGER NOT NULL,
  submitted_at INTEGER,
  UNIQUE(assignment_id,participant_id)
);
CREATE INDEX evaluation_attempt_assignment ON evaluation_attempts(assignment_id,started_at);
CREATE INDEX evaluation_attempt_participant ON evaluation_attempts(participant_id,assignment_id);
CREATE INDEX uploads_evaluation_attempt ON uploads(evaluation_attempt_id);
