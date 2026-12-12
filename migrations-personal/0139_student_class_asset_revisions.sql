-- Independent student asset synchronization. Versioned browser keys invalidate
-- old caches once, without a bulk scan or backfill.
ALTER TABLE class_blobs ADD COLUMN assets_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE teacher_sync_revisions ADD COLUMN own_assets_revision INTEGER NOT NULL DEFAULT 0;

-- Actual link changes affect only the associated class. Rich text attachments
-- are authorized separately and do not appear in the video metadata list.
CREATE TRIGGER student_class_asset_link_insert
AFTER INSERT ON media_references
WHEN NEW.source_type='class' AND substr(NEW.asset_id,1,11)<>'attachment:'
BEGIN
  UPDATE class_blobs SET assets_revision=assets_revision+1 WHERE class_id=NEW.source_id;
END;

CREATE TRIGGER student_class_asset_link_delete
AFTER DELETE ON media_references
WHEN OLD.source_type='class' AND substr(OLD.asset_id,1,11)<>'attachment:'
BEGIN
  UPDATE class_blobs SET assets_revision=assets_revision+1 WHERE class_id=OLD.source_id;
END;

CREATE TRIGGER student_class_asset_link_update
AFTER UPDATE OF source_type,source_id,asset_id ON media_references
WHEN OLD.source_type IS NOT NEW.source_type OR OLD.source_id IS NOT NEW.source_id OR OLD.asset_id IS NOT NEW.asset_id
BEGIN
  UPDATE class_blobs SET assets_revision=assets_revision+1
  WHERE (OLD.source_type='class' AND class_id=OLD.source_id AND substr(OLD.asset_id,1,11)<>'attachment:')
     OR (NEW.source_type='class' AND class_id=NEW.source_id AND substr(NEW.asset_id,1,11)<>'attachment:');
END;

-- Prevent reusing a key across unpublish/republish cycles.
CREATE TRIGGER student_class_asset_visibility_update
AFTER UPDATE OF student_data,marked_for_deletion ON class_blobs
WHEN ((OLD.student_data IS NOT NULL AND OLD.marked_for_deletion=0)
  <> (NEW.student_data IS NOT NULL AND NEW.marked_for_deletion=0))
BEGIN
  UPDATE class_blobs SET assets_revision=assets_revision+1 WHERE class_id=NEW.class_id;
END;

-- Keep teacher counters (including separate 0136 class-link triggers), but
-- increment own_assets_revision only for changes to visible owned metadata.
DROP TRIGGER IF EXISTS teacher_sync_assets_after_insert;
DROP TRIGGER IF EXISTS teacher_sync_assets_after_update;
DROP TRIGGER IF EXISTS teacher_sync_assets_after_delete;
DROP TRIGGER IF EXISTS teacher_sync_workflows_after_insert;
DROP TRIGGER IF EXISTS teacher_sync_workflows_after_update;
DROP TRIGGER IF EXISTS teacher_sync_workflows_after_delete;

CREATE TRIGGER teacher_sync_assets_after_insert
AFTER INSERT ON assets
WHEN NEW.archive_deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM media_workflows WHERE asset_id=NEW.id AND status<>'committed')
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,own_assets_revision)
  SELECT NEW.owner_id WHERE 1
  ON CONFLICT(teacher_id) DO UPDATE SET assets_revision=assets_revision+1,own_assets_revision=own_assets_revision+1;
  UPDATE class_blobs SET assets_revision=assets_revision+1
  WHERE class_id IN (SELECT source_id FROM media_references WHERE source_type='class' AND (asset_id=NEW.id));
END;

CREATE TRIGGER teacher_sync_assets_after_delete
AFTER DELETE ON assets
WHEN OLD.archive_deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM media_workflows WHERE asset_id=OLD.id AND status<>'committed')
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,own_assets_revision)
  SELECT OLD.owner_id WHERE 1
  ON CONFLICT(teacher_id) DO UPDATE SET assets_revision=assets_revision+1,own_assets_revision=own_assets_revision+1;
  UPDATE class_blobs SET assets_revision=assets_revision+1
  WHERE class_id IN (SELECT source_id FROM media_references WHERE source_type='class' AND (asset_id=OLD.id));
END;

CREATE TRIGGER teacher_sync_assets_after_update
AFTER UPDATE OF id,owner_id,kind,filename,mime,size,metadata_json,archive_expires_at,archive_deleted_at ON assets
WHEN ((OLD.archive_deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM media_workflows WHERE asset_id=OLD.id AND status<>'committed')) <> (NEW.archive_deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM media_workflows WHERE asset_id=NEW.id AND status<>'committed')))
  OR (((OLD.archive_deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM media_workflows WHERE asset_id=OLD.id AND status<>'committed')) OR (NEW.archive_deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM media_workflows WHERE asset_id=NEW.id AND status<>'committed'))) AND (
      OLD.id IS NOT NEW.id
      OR OLD.owner_id IS NOT NEW.owner_id
      OR OLD.kind IS NOT NEW.kind
      OR OLD.filename IS NOT NEW.filename
      OR OLD.mime IS NOT NEW.mime
      OR OLD.size IS NOT NEW.size
      OR OLD.archive_expires_at IS NOT NEW.archive_expires_at
      OR COALESCE(CASE WHEN json_valid(OLD.metadata_json) THEN json_extract(OLD.metadata_json,'$.duration') END,0) IS NOT COALESCE(CASE WHEN json_valid(NEW.metadata_json) THEN json_extract(NEW.metadata_json,'$.duration') END,0)
      OR COALESCE(CASE WHEN json_valid(OLD.metadata_json) THEN json_extract(OLD.metadata_json,'$.width') END,0) IS NOT COALESCE(CASE WHEN json_valid(NEW.metadata_json) THEN json_extract(NEW.metadata_json,'$.width') END,0)
      OR COALESCE(CASE WHEN json_valid(OLD.metadata_json) THEN json_extract(OLD.metadata_json,'$.height') END,0) IS NOT COALESCE(CASE WHEN json_valid(NEW.metadata_json) THEN json_extract(NEW.metadata_json,'$.height') END,0)
  ))
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,own_assets_revision)
  SELECT NEW.owner_id WHERE 1
  ON CONFLICT(teacher_id) DO UPDATE SET assets_revision=assets_revision+1,own_assets_revision=own_assets_revision+1;
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,own_assets_revision)
  SELECT OLD.owner_id WHERE OLD.owner_id IS NOT NEW.owner_id
  ON CONFLICT(teacher_id) DO UPDATE SET assets_revision=assets_revision+1,own_assets_revision=own_assets_revision+1;
  UPDATE class_blobs SET assets_revision=assets_revision+1
  WHERE class_id IN (SELECT source_id FROM media_references WHERE source_type='class' AND (asset_id=OLD.id OR asset_id=NEW.id));
END;

-- Only first/last blocking workflow transitions change availability.
CREATE TRIGGER teacher_sync_workflows_after_insert
AFTER INSERT ON media_workflows
WHEN 1 AND NEW.asset_id IS NOT NULL AND NEW.status<>'committed'
  AND (SELECT COUNT(*) FROM media_workflows WHERE asset_id=NEW.asset_id AND status<>'committed')=1
  AND EXISTS(SELECT 1 FROM assets WHERE id=NEW.asset_id AND archive_deleted_at IS NULL)
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,own_assets_revision)
  SELECT owner_id FROM assets WHERE id=NEW.asset_id AND archive_deleted_at IS NULL
  ON CONFLICT(teacher_id) DO UPDATE SET assets_revision=assets_revision+1,own_assets_revision=own_assets_revision+1;
  UPDATE class_blobs SET assets_revision=assets_revision+1
  WHERE class_id IN (SELECT source_id FROM media_references WHERE source_type='class' AND (asset_id=NEW.asset_id));
END;

CREATE TRIGGER teacher_sync_workflows_after_delete
AFTER DELETE ON media_workflows
WHEN 1 AND OLD.asset_id IS NOT NULL AND OLD.status<>'committed'
  AND NOT EXISTS(SELECT 1 FROM media_workflows WHERE asset_id=OLD.asset_id AND status<>'committed')
  AND EXISTS(SELECT 1 FROM assets WHERE id=OLD.asset_id AND archive_deleted_at IS NULL)
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,own_assets_revision)
  SELECT owner_id FROM assets WHERE id=OLD.asset_id AND archive_deleted_at IS NULL
  ON CONFLICT(teacher_id) DO UPDATE SET assets_revision=assets_revision+1,own_assets_revision=own_assets_revision+1;
  UPDATE class_blobs SET assets_revision=assets_revision+1
  WHERE class_id IN (SELECT source_id FROM media_references WHERE source_type='class' AND (asset_id=OLD.asset_id));
END;

CREATE TRIGGER student_asset_workflow_update_old
AFTER UPDATE OF status,asset_id ON media_workflows
WHEN (OLD.asset_id IS NOT NEW.asset_id OR NEW.status='committed') AND OLD.asset_id IS NOT NULL AND OLD.status<>'committed'
  AND NOT EXISTS(SELECT 1 FROM media_workflows WHERE asset_id=OLD.asset_id AND status<>'committed')
  AND EXISTS(SELECT 1 FROM assets WHERE id=OLD.asset_id AND archive_deleted_at IS NULL)
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,own_assets_revision)
  SELECT owner_id FROM assets WHERE id=OLD.asset_id AND archive_deleted_at IS NULL
  ON CONFLICT(teacher_id) DO UPDATE SET assets_revision=assets_revision+1,own_assets_revision=own_assets_revision+1;
  UPDATE class_blobs SET assets_revision=assets_revision+1
  WHERE class_id IN (SELECT source_id FROM media_references WHERE source_type='class' AND (asset_id=OLD.asset_id));
END;

CREATE TRIGGER student_asset_workflow_update_new
AFTER UPDATE OF status,asset_id ON media_workflows
WHEN (OLD.asset_id IS NOT NEW.asset_id OR OLD.status='committed') AND NEW.asset_id IS NOT NULL AND NEW.status<>'committed'
  AND (SELECT COUNT(*) FROM media_workflows WHERE asset_id=NEW.asset_id AND status<>'committed')=1
  AND EXISTS(SELECT 1 FROM assets WHERE id=NEW.asset_id AND archive_deleted_at IS NULL)
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,own_assets_revision)
  SELECT owner_id FROM assets WHERE id=NEW.asset_id AND archive_deleted_at IS NULL
  ON CONFLICT(teacher_id) DO UPDATE SET assets_revision=assets_revision+1,own_assets_revision=own_assets_revision+1;
  UPDATE class_blobs SET assets_revision=assets_revision+1
  WHERE class_id IN (SELECT source_id FROM media_references WHERE source_type='class' AND (asset_id=NEW.asset_id));
END;

