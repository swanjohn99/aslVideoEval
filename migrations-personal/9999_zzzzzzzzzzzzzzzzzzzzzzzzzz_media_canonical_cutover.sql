-- Clean-slate media rollout only. Refuse an existing populated media schema.
-- Do not apply this migration to a previously provisioned environment.
CREATE TABLE media_cutover_assertion (empty_target INTEGER NOT NULL CHECK(empty_target=1));
INSERT INTO media_cutover_assertion SELECT 0 WHERE EXISTS(SELECT 1 FROM assets)
  OR EXISTS(SELECT 1 FROM rich_text_attachments) OR EXISTS(SELECT 1 FROM uploads)
  OR EXISTS(SELECT 1 FROM media_workflows) OR EXISTS(SELECT 1 FROM media_objects);
DROP TABLE media_cutover_assertion;

DROP TRIGGER IF EXISTS unit_feedback_video_cleanup;
DROP TRIGGER IF EXISTS unit_feedback_comment_media_cleanup;
DROP TRIGGER IF EXISTS unit_lesson_comment_media_cleanup;
DROP TABLE object_deletions;

ALTER TABLE assets ADD COLUMN media_object_id TEXT NOT NULL REFERENCES media_objects(id);
ALTER TABLE assets DROP COLUMN object_key;
CREATE INDEX assets_media_object ON assets(media_object_id);
ALTER TABLE rich_text_attachments ADD COLUMN media_object_id TEXT NOT NULL REFERENCES media_objects(id);
ALTER TABLE rich_text_attachments DROP COLUMN object_key;
CREATE INDEX attachments_media_object ON rich_text_attachments(media_object_id);

-- Keep the existing workflow API's numeric protocol marker, but reject
-- all unmanifested writes at the persistence boundary as well.
CREATE TRIGGER media_workflow_verified_insert BEFORE INSERT ON media_workflows
WHEN NEW.protocol_version<>2 OR NEW.content_manifest_json IS NULL
BEGIN SELECT RAISE(ABORT,'Verified upload manifest required'); END;
CREATE TRIGGER media_workflow_verified_update BEFORE UPDATE OF protocol_version,content_manifest_json ON media_workflows
WHEN NEW.protocol_version<>2 OR NEW.content_manifest_json IS NULL
BEGIN SELECT RAISE(ABORT,'Verified upload manifest required'); END;

-- A frozen verified ETag/hash snapshot survives R2 success followed by D1 failure.
ALTER TABLE uploads ADD COLUMN finalization_snapshot TEXT;

-- Reserve immutable attachment identity separately from the completed logical row.
CREATE TABLE attachment_upload_generations (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id),
  filename TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size>0),
  digest TEXT NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  object_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);

-- Existing copy operations reuse logical IDs. New retained references must
-- clear the canonical marker without touching unchanged reference sets.
CREATE TRIGGER media_reference_keep_ready AFTER INSERT ON media_references
BEGIN
  UPDATE media_objects SET unreferenced_at=NULL
    WHERE unreferenced_at IS NOT NULL AND state='ready' AND id IN (
      SELECT media_object_id FROM assets WHERE id=NEW.asset_id
      UNION ALL SELECT media_object_id FROM rich_text_attachments WHERE id=NEW.asset_id);
END;
CREATE TRIGGER media_asset_ready_insert BEFORE INSERT ON assets
WHEN NOT EXISTS(SELECT 1 FROM media_objects WHERE id=NEW.media_object_id AND state='ready' AND size=NEW.size)
BEGIN SELECT RAISE(ABORT,'Ready verified media object required'); END;
CREATE TRIGGER media_attachment_ready_insert BEFORE INSERT ON rich_text_attachments
WHEN NEW.ready<>1 OR NOT EXISTS(SELECT 1 FROM media_objects WHERE id=NEW.media_object_id AND state='ready' AND size=NEW.size)
BEGIN SELECT RAISE(ABORT,'Ready verified attachment object required'); END;
CREATE TRIGGER media_asset_pointer_immutable BEFORE UPDATE OF media_object_id,size ON assets
WHEN NEW.media_object_id IS NOT OLD.media_object_id OR NEW.size IS NOT OLD.size
BEGIN SELECT RAISE(ABORT,'Immutable media pointer'); END;
CREATE TRIGGER media_attachment_pointer_immutable BEFORE UPDATE OF media_object_id,size ON rich_text_attachments
WHEN NEW.media_object_id IS NOT OLD.media_object_id OR NEW.size IS NOT OLD.size
BEGIN SELECT RAISE(ABORT,'Immutable attachment pointer'); END;
