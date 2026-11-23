-- Keep the previous course content and its dependent records available for recovery.
-- Existing class video retention still applies to its media.
CREATE TABLE content_reset_batches (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  note TEXT NOT NULL
);
INSERT INTO content_reset_batches(id,created_at,note)
VALUES('unit-content-reset-v1',CAST(strftime('%s','now') AS INTEGER)*1000,
  'Previous assignments, lessons, unit videos, submissions and discussions retained for recovery');

ALTER TABLE assignments ADD COLUMN archived_at INTEGER;
ALTER TABLE unit_lessons ADD COLUMN archived_at INTEGER;
ALTER TABLE unit_feedback_videos ADD COLUMN archived_at INTEGER;
UPDATE assignments SET archived_at=(SELECT created_at FROM content_reset_batches WHERE id='unit-content-reset-v1');
UPDATE unit_lessons SET archived_at=(SELECT created_at FROM content_reset_batches WHERE id='unit-content-reset-v1');
UPDATE unit_feedback_videos SET archived_at=(SELECT created_at FROM content_reset_batches WHERE id='unit-content-reset-v1');
CREATE INDEX active_assignments_by_unit ON assignments(unit_id,archived_at,position);
CREATE INDEX active_lessons_by_unit ON unit_lessons(unit_id,archived_at,position);

-- Prevent old upload retries and stale clients from reviving archived children.
CREATE TRIGGER archived_assignment_immutable BEFORE UPDATE ON assignments
WHEN OLD.archived_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'Assignment is archived'); END;
CREATE TRIGGER archived_lesson_immutable BEFORE UPDATE ON unit_lessons
WHEN OLD.archived_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'Lesson is archived'); END;
CREATE TRIGGER archived_unit_video_immutable BEFORE UPDATE ON unit_feedback_videos
WHEN OLD.archived_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'Unit video is archived'); END;
CREATE TRIGGER archived_assignment_preserve BEFORE DELETE ON assignments
WHEN OLD.archived_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'Archived assignment must be preserved'); END;
CREATE TRIGGER archived_lesson_preserve BEFORE DELETE ON unit_lessons
WHEN OLD.archived_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'Archived lesson must be preserved'); END;
CREATE TRIGGER archived_unit_video_preserve BEFORE DELETE ON unit_feedback_videos
WHEN OLD.archived_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'Archived unit video must be preserved'); END;
