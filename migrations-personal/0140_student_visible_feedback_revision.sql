-- Separate student-visible feedback from the teacher's optimistic write revision.
DROP TRIGGER IF EXISTS student_response_sync_update;

ALTER TABLE assignment_response_blobs
  ADD COLUMN published_feedback_revision INTEGER NOT NULL DEFAULT 0;

-- Preserve the last published snapshot; seed a monotonic token for legacy rows.
UPDATE assignment_response_blobs
SET published_feedback_revision = MAX(1, teacher_revision)
WHERE published_at IS NOT NULL OR published_feedback_data IS NOT NULL;

-- Force one refresh of all existing response caches, including pre-counter rows.
INSERT INTO student_response_sync_revisions(student_id, revision)
SELECT DISTINCT student_id, 1 FROM assignment_response_blobs WHERE 1
ON CONFLICT(student_id) DO UPDATE SET revision = revision + 1;

CREATE TRIGGER student_response_sync_update
AFTER UPDATE OF student_revision, published_feedback_revision, locked, published_at,
  started_at, submitted_at, assignment_version, assignment_id, class_id, student_id
ON assignment_response_blobs
WHEN OLD.student_revision IS NOT NEW.student_revision
  OR OLD.published_feedback_revision IS NOT NEW.published_feedback_revision
  OR OLD.locked IS NOT NEW.locked
  OR OLD.published_at IS NOT NEW.published_at
  OR OLD.started_at IS NOT NEW.started_at
  OR OLD.submitted_at IS NOT NEW.submitted_at
  OR OLD.assignment_version IS NOT NEW.assignment_version
  OR OLD.assignment_id IS NOT NEW.assignment_id
  OR OLD.class_id IS NOT NEW.class_id
  OR OLD.student_id IS NOT NEW.student_id
BEGIN
  INSERT INTO student_response_sync_revisions(student_id, revision) VALUES(NEW.student_id, 1)
  ON CONFLICT(student_id) DO UPDATE SET revision = revision + 1;
  INSERT INTO student_response_sync_revisions(student_id, revision)
  SELECT OLD.student_id, 1 WHERE OLD.student_id IS NOT NEW.student_id
  ON CONFLICT(student_id) DO UPDATE SET revision = revision + 1;
END;

-- During migration-before-Worker deployment, an older Worker may publish
-- without setting the new revision. Maintain the token atomically for that
-- narrow compatibility path. New draft writes never include this column.
CREATE TRIGGER student_feedback_legacy_publication
AFTER UPDATE OF published_feedback_data ON assignment_response_blobs
WHEN OLD.published_feedback_revision IS NEW.published_feedback_revision
  AND OLD.published_feedback_data IS NOT NEW.published_feedback_data
BEGIN
  UPDATE assignment_response_blobs
  SET published_feedback_revision = MAX(published_feedback_revision+1,teacher_revision)
  WHERE assignment_id=NEW.assignment_id AND student_id=NEW.student_id;
END;
