-- Cache tokens describe the returned projection, not every physical row write.
DROP TRIGGER IF EXISTS teacher_sync_assets_after_update;
CREATE TRIGGER teacher_sync_assets_after_update
AFTER UPDATE OF id, owner_id, kind, filename, mime, size, metadata_json,
  archive_expires_at, archive_deleted_at, object_key ON assets
WHEN OLD.id IS NOT NEW.id OR OLD.owner_id IS NOT NEW.owner_id
  OR OLD.kind IS NOT NEW.kind OR OLD.filename IS NOT NEW.filename
  OR OLD.mime IS NOT NEW.mime OR OLD.size IS NOT NEW.size
  OR OLD.metadata_json IS NOT NEW.metadata_json
  OR OLD.archive_expires_at IS NOT NEW.archive_expires_at
  OR OLD.archive_deleted_at IS NOT NEW.archive_deleted_at
  OR OLD.object_key IS NOT NEW.object_key
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,inactive_classes_revision)
  VALUES(NEW.owner_id,1,0)
  ON CONFLICT(teacher_id) DO UPDATE SET assets_revision=assets_revision+1;
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,inactive_classes_revision)
  SELECT OLD.owner_id,1,0 WHERE OLD.owner_id IS NOT NEW.owner_id
  ON CONFLICT(teacher_id) DO UPDATE SET assets_revision=assets_revision+1;
END;

-- Only noncommitted workflows with an asset can exclude an asset from the list.
-- Invalidate both owners when moving an exclusion between owners. Multiple
-- workflows for one asset may conservatively invalidate more than once.
DROP TRIGGER IF EXISTS teacher_sync_workflows_after_update;
CREATE TRIGGER teacher_sync_workflows_after_update
AFTER UPDATE OF status,asset_id,owner_id ON media_workflows
WHEN (OLD.asset_id IS NOT NULL AND OLD.status<>'committed')
       IS NOT (NEW.asset_id IS NOT NULL AND NEW.status<>'committed')
  OR ((OLD.asset_id IS NOT NULL AND OLD.status<>'committed')
      AND (NEW.asset_id IS NOT NULL AND NEW.status<>'committed')
      AND (OLD.asset_id IS NOT NEW.asset_id OR OLD.owner_id IS NOT NEW.owner_id))
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,inactive_classes_revision)
  SELECT NEW.owner_id,1,0 WHERE NEW.asset_id IS NOT NULL AND NEW.status<>'committed'
  ON CONFLICT(teacher_id) DO UPDATE SET assets_revision=assets_revision+1;
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,inactive_classes_revision)
  SELECT OLD.owner_id,1,0 WHERE OLD.asset_id IS NOT NULL AND OLD.status<>'committed'
    AND (OLD.owner_id IS NOT NEW.owner_id OR NEW.asset_id IS NULL OR NEW.status='committed')
  ON CONFLICT(teacher_id) DO UPDATE SET assets_revision=assets_revision+1;
END;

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
