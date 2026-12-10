-- Preserve independent asset revision triggers from 0139.
-- Invalidate archived metadata only when its projection changes.
DROP TRIGGER IF EXISTS teacher_sync_inactive_class_after_update;
CREATE TRIGGER teacher_sync_inactive_class_after_update
AFTER UPDATE OF active,teacher_revision,student_revision,marked_for_deletion,
  member_count,updated_at,last_save_id,teacher_id ON class_blobs
WHEN (OLD.active=0 OR NEW.active=0)
  AND (OLD.active IS NOT NEW.active OR OLD.teacher_revision IS NOT NEW.teacher_revision
    OR OLD.student_revision IS NOT NEW.student_revision
    OR OLD.marked_for_deletion IS NOT NEW.marked_for_deletion
    OR OLD.member_count IS NOT NEW.member_count OR OLD.updated_at IS NOT NEW.updated_at
    OR OLD.last_save_id IS NOT NEW.last_save_id OR OLD.teacher_id IS NOT NEW.teacher_id)
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,inactive_classes_revision)
  SELECT NEW.teacher_id,0,1 WHERE NEW.active=0
  ON CONFLICT(teacher_id) DO UPDATE SET inactive_classes_revision=inactive_classes_revision+1;
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,inactive_classes_revision)
  SELECT OLD.teacher_id,0,1 WHERE OLD.active=0
    AND (NEW.active<>0 OR OLD.teacher_id IS NOT NEW.teacher_id)
  ON CONFLICT(teacher_id) DO UPDATE SET inactive_classes_revision=inactive_classes_revision+1;
END;

DROP TRIGGER IF EXISTS teacher_sync_inactive_activity_update;
CREATE TRIGGER teacher_sync_inactive_activity_update
AFTER UPDATE OF activity_json,class_id ON class_assignment_activity
WHEN OLD.activity_json IS NOT NEW.activity_json OR OLD.class_id IS NOT NEW.class_id
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,inactive_classes_revision)
  SELECT DISTINCT teacher_id,0,1 FROM class_blobs
    WHERE class_id IN (OLD.class_id,NEW.class_id) AND active=0
  ON CONFLICT(teacher_id) DO UPDATE SET inactive_classes_revision=inactive_classes_revision+1;
END;
