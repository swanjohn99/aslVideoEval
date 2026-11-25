-- Keep publication separate from draft scheduling. release_at remains the
-- legacy publication gate: -1 means published with an inherited start.
ALTER TABLE assignments ADD COLUMN schedule_starts_at INTEGER;
-- Test-environment migration: reset old schedule/release values, not teaching content or submissions.
ALTER TABLE classes ADD COLUMN schedule_timezone TEXT NOT NULL DEFAULT 'UTC';
-- Archived children are immutable and retain their historical schedules.
UPDATE assignments SET schedule_starts_at=NULL,release_at=NULL,closes_at=NULL,timing_revision=timing_revision+1 WHERE archived_at IS NULL;
UPDATE unit_lessons SET starts_at=NULL WHERE archived_at IS NULL;
UPDATE units SET starts_at=NULL;
UPDATE classes SET starts_at=NULL,ends_at=NULL,timing_revision=timing_revision+1;
CREATE TRIGGER immutable_class_timezone BEFORE UPDATE OF schedule_timezone ON classes
WHEN NEW.schedule_timezone IS NOT OLD.schedule_timezone
BEGIN SELECT RAISE(ABORT,'Class timezone is fixed at creation'); END;

-- D1 triggers close the race between route validation and the write.
CREATE TRIGGER validate_class_schedule_descendants BEFORE UPDATE OF starts_at,ends_at ON classes
WHEN NEW.starts_at IS NOT OLD.starts_at OR NEW.ends_at IS NOT OLD.ends_at
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM units u WHERE u.class_id=NEW.id AND (u.starts_at IS NOT NULL AND (u.starts_at<COALESCE(NEW.starts_at,0) OR (NEW.ends_at IS NOT NULL AND u.starts_at>=NEW.ends_at))))
    OR EXISTS(SELECT 1 FROM unit_lessons l JOIN units u ON u.id=l.unit_id WHERE u.class_id=NEW.id AND l.archived_at IS NULL AND l.hidden=0 AND (l.starts_at IS NOT NULL AND (l.starts_at<COALESCE(NULLIF(MAX(COALESCE(NEW.starts_at,0),COALESCE(u.starts_at,0)),0),0) OR (NEW.ends_at IS NOT NULL AND l.starts_at>=NEW.ends_at))))
    OR EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id WHERE u.class_id=NEW.id AND a.archived_at IS NULL AND ((a.schedule_starts_at IS NOT NULL AND (a.schedule_starts_at<COALESCE(NULLIF(MAX(COALESCE(NEW.starts_at,0),COALESCE(u.starts_at,0)),0),0) OR (NEW.ends_at IS NOT NULL AND a.schedule_starts_at>=NEW.ends_at))) OR (a.closes_at IS NOT NULL AND (a.closes_at<=COALESCE(NULLIF(MAX(COALESCE(NEW.starts_at,0),COALESCE(u.starts_at,0)),0),0) OR (NEW.ends_at IS NOT NULL AND a.closes_at>NEW.ends_at))) OR (COALESCE(a.schedule_starts_at,NULLIF(MAX(COALESCE(NEW.starts_at,0),COALESCE(u.starts_at,0)),0)) IS NOT NULL AND COALESCE(a.closes_at,NEW.ends_at) IS NOT NULL AND COALESCE(a.schedule_starts_at,NULLIF(MAX(COALESCE(NEW.starts_at,0),COALESCE(u.starts_at,0)),0))>=COALESCE(a.closes_at,NEW.ends_at)) OR (a.release_at IS NOT NULL AND (a.release_at=-1 OR a.schedule_starts_at IS NOT NULL) AND (COALESCE(a.schedule_starts_at,NULLIF(MAX(COALESCE(NEW.starts_at,0),COALESCE(u.starts_at,0)),0)) IS NULL OR COALESCE(a.closes_at,NEW.ends_at) IS NULL))))
    THEN RAISE(ABORT,'Class schedule conflicts with a child schedule') END;
END;
CREATE TRIGGER validate_unit_schedule_descendants BEFORE UPDATE OF starts_at ON units
WHEN NEW.starts_at IS NOT OLD.starts_at
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM classes c WHERE c.id=NEW.class_id AND (NEW.starts_at IS NOT NULL AND (NEW.starts_at<COALESCE(c.starts_at,0) OR (c.ends_at IS NOT NULL AND NEW.starts_at>=c.ends_at))))
    OR EXISTS(SELECT 1 FROM unit_lessons l JOIN classes c ON c.id=NEW.class_id WHERE l.unit_id=NEW.id AND l.hidden=0 AND l.archived_at IS NULL AND (l.starts_at IS NOT NULL AND (l.starts_at<COALESCE(NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(NEW.starts_at,0)),0),0) OR (c.ends_at IS NOT NULL AND l.starts_at>=c.ends_at))))
    OR EXISTS(SELECT 1 FROM assignments a JOIN classes c ON c.id=NEW.class_id WHERE a.unit_id=NEW.id AND a.archived_at IS NULL AND ((a.schedule_starts_at IS NOT NULL AND (a.schedule_starts_at<COALESCE(NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(NEW.starts_at,0)),0),0) OR (c.ends_at IS NOT NULL AND a.schedule_starts_at>=c.ends_at))) OR (a.closes_at IS NOT NULL AND (a.closes_at<=COALESCE(NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(NEW.starts_at,0)),0),0) OR (c.ends_at IS NOT NULL AND a.closes_at>c.ends_at))) OR (COALESCE(a.schedule_starts_at,NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(NEW.starts_at,0)),0)) IS NOT NULL AND COALESCE(a.closes_at,c.ends_at) IS NOT NULL AND COALESCE(a.schedule_starts_at,NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(NEW.starts_at,0)),0))>=COALESCE(a.closes_at,c.ends_at)) OR (a.release_at IS NOT NULL AND (a.release_at=-1 OR a.schedule_starts_at IS NOT NULL) AND (COALESCE(a.schedule_starts_at,NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(NEW.starts_at,0)),0)) IS NULL OR COALESCE(a.closes_at,c.ends_at) IS NULL))))
    THEN RAISE(ABORT,'Unit schedule conflicts with its parent or a child schedule') END;
END;
CREATE TRIGGER validate_lesson_schedule_update BEFORE UPDATE OF starts_at ON unit_lessons
WHEN NEW.starts_at IS NOT OLD.starts_at
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=NEW.unit_id AND (NEW.starts_at IS NOT NULL AND (NEW.starts_at<COALESCE(NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0)),0),0) OR (c.ends_at IS NOT NULL AND NEW.starts_at>=c.ends_at))))
    THEN RAISE(ABORT,'Lesson schedule is outside its parent schedule') END;
END;
CREATE TRIGGER validate_lesson_schedule_insert BEFORE INSERT ON unit_lessons
WHEN NEW.starts_at IS NOT NULL
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=NEW.unit_id AND (NEW.starts_at IS NOT NULL AND (NEW.starts_at<COALESCE(NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0)),0),0) OR (c.ends_at IS NOT NULL AND NEW.starts_at>=c.ends_at))))
    THEN RAISE(ABORT,'Lesson schedule is outside its parent schedule') END;
END;
CREATE TRIGGER validate_assignment_schedule_update BEFORE UPDATE OF schedule_starts_at,closes_at,release_at ON assignments
WHEN NEW.schedule_starts_at IS NOT OLD.schedule_starts_at OR NEW.closes_at IS NOT OLD.closes_at OR NEW.release_at IS NOT OLD.release_at
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=NEW.unit_id AND ((NEW.schedule_starts_at IS NOT NULL AND (NEW.schedule_starts_at<COALESCE(NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0)),0),0) OR (c.ends_at IS NOT NULL AND NEW.schedule_starts_at>=c.ends_at))) OR (NEW.closes_at IS NOT NULL AND (NEW.closes_at<=COALESCE(NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0)),0),0) OR (c.ends_at IS NOT NULL AND NEW.closes_at>c.ends_at))) OR (COALESCE(NEW.schedule_starts_at,NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0)),0)) IS NOT NULL AND COALESCE(NEW.closes_at,c.ends_at) IS NOT NULL AND COALESCE(NEW.schedule_starts_at,NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0)),0))>=COALESCE(NEW.closes_at,c.ends_at)) OR (NEW.release_at IS NOT NULL AND (NEW.release_at=-1 OR NEW.schedule_starts_at IS NOT NULL) AND (COALESCE(NEW.schedule_starts_at,NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0)),0)) IS NULL OR COALESCE(NEW.closes_at,c.ends_at) IS NULL))))
    THEN RAISE(ABORT,'Assignment schedule is outside its parent schedule') END;
END;
