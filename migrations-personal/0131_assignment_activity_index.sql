-- Covering index for zero-BLOB per-class assignment lock and activity queries.
-- Supports counting started and submitted students per assignment without reading BLOB columns.
CREATE INDEX IF NOT EXISTS idx_assignment_response_blobs_class_assignment_submitted
    ON assignment_response_blobs (class_id, assignment_id, submitted_at);
