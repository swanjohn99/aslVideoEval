-- Additive schema for shared Library blobs, browser-piggybacked sync revision,
-- class end timestamps for hourly inactivation, and reused Library media retention.

CREATE TABLE library_blobs (
    entry_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    library_type TEXT NOT NULL CHECK (library_type IN ('class','unit','assignment','lesson')),
    revision INTEGER NOT NULL,
    last_save_id TEXT,
    data BLOB NOT NULL,
    updated_at INTEGER NOT NULL,
    asset_set_signature BLOB,
    asset_set_pending_ids TEXT
);

CREATE INDEX idx_library_blobs_owner_type
    ON library_blobs (owner_id, library_type, entry_id);

CREATE TRIGGER library_blobs_first_revision
BEFORE INSERT ON library_blobs
WHEN NEW.revision <> 1
BEGIN
    SELECT RAISE(ABORT, 'WORKSPACE_CHANGED');
END;

CREATE TRIGGER library_blobs_next_revision
BEFORE UPDATE OF revision, last_save_id, data, updated_at ON library_blobs
WHEN NEW.revision <> OLD.revision + 1
  OR (OLD.last_save_id IS NOT NULL AND NEW.last_save_id = OLD.last_save_id)
BEGIN
    SELECT RAISE(ABORT, 'WORKSPACE_CHANGED');
END;

-- Use source_type = 'library_blob' so backfilled entries keeping legacy IDs
-- never collide with teaching_library_entries ('library') reference rows.
CREATE TRIGGER media_ref_library_blob_insert AFTER INSERT ON library_blobs
WHEN NEW.asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='library_blob' AND source_id=NEW.entry_id
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.owner_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.owner_id) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'library_blob',NEW.entry_id,j.value FROM json_each(NEW.asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.owner_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.owner_id) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='library_blob' AND source_id=NEW.entry_id AND asset_id=j.value);
  UPDATE library_blobs SET asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='library_blob' AND source_id=NEW.entry_id)=json_array_length(NEW.asset_set_pending_ids)
    THEN NEW.asset_set_signature ELSE NULL END, asset_set_pending_ids=NULL WHERE entry_id=NEW.entry_id;
END;

CREATE TRIGGER media_ref_library_blob_update AFTER UPDATE OF asset_set_pending_ids ON library_blobs
WHEN NEW.asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='library_blob' AND source_id=NEW.entry_id
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.owner_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.owner_id) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'library_blob',NEW.entry_id,j.value FROM json_each(NEW.asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.owner_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.owner_id) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='library_blob' AND source_id=NEW.entry_id AND asset_id=j.value);
  UPDATE library_blobs SET asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='library_blob' AND source_id=NEW.entry_id)=json_array_length(NEW.asset_set_pending_ids)
    THEN NEW.asset_set_signature ELSE NULL END, asset_set_pending_ids=NULL WHERE entry_id=NEW.entry_id;
END;

CREATE TRIGGER media_ref_library_blob_delete AFTER DELETE ON library_blobs
BEGIN
  DELETE FROM media_references WHERE source_type='library_blob' AND source_id=OLD.entry_id;
END;

CREATE TRIGGER media_ref_library_blob_assets_delete
AFTER DELETE ON assets
WHEN substr(OLD.id,1,11)<>'attachment:'
BEGIN
  UPDATE library_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND entry_id IN
    (SELECT source_id FROM media_references WHERE source_type='library_blob' AND asset_id=OLD.id);
  DELETE FROM media_references WHERE asset_id=OLD.id AND source_type='library_blob';
END;

CREATE TRIGGER media_ref_library_blob_assets_identity_update
AFTER UPDATE OF id,owner_id ON assets
WHEN (OLD.id IS NOT NEW.id OR OLD.owner_id IS NOT NEW.owner_id) AND substr(OLD.id,1,11)<>'attachment:'
BEGIN
  UPDATE library_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND entry_id IN
    (SELECT source_id FROM media_references WHERE source_type='library_blob' AND asset_id=OLD.id);
  DELETE FROM media_references WHERE asset_id=OLD.id AND source_type='library_blob';
END;

CREATE TRIGGER media_ref_library_blob_attachments_delete
AFTER DELETE ON rich_text_attachments
WHEN substr(OLD.id,1,11)='attachment:'
BEGIN
  UPDATE library_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND entry_id IN
    (SELECT source_id FROM media_references WHERE source_type='library_blob' AND asset_id=OLD.id);
  DELETE FROM media_references WHERE asset_id=OLD.id AND source_type='library_blob';
END;

CREATE TRIGGER media_ref_library_blob_attachments_identity_update
AFTER UPDATE OF id,owner_id ON rich_text_attachments
WHEN (OLD.id IS NOT NEW.id OR OLD.owner_id IS NOT NEW.owner_id) AND substr(OLD.id,1,11)='attachment:'
BEGIN
  UPDATE library_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND entry_id IN
    (SELECT source_id FROM media_references WHERE source_type='library_blob' AND asset_id=OLD.id);
  DELETE FROM media_references WHERE asset_id=OLD.id AND source_type='library_blob';
END;

-- Piggybacked teacher Library sync counter (0 extra D1 row reads on studio/sync & classes/revisions).
ALTER TABLE teacher_sync_revisions ADD COLUMN library_revision INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER teacher_sync_library_after_insert
AFTER INSERT ON library_blobs
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,inactive_classes_revision,library_revision)
  VALUES (NEW.owner_id,0,0,1)
  ON CONFLICT(teacher_id) DO UPDATE SET library_revision=library_revision+1;
END;

CREATE TRIGGER teacher_sync_library_after_update
AFTER UPDATE OF revision ON library_blobs
WHEN NEW.revision<>OLD.revision
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,inactive_classes_revision,library_revision)
  VALUES (NEW.owner_id,0,0,1)
  ON CONFLICT(teacher_id) DO UPDATE SET library_revision=library_revision+1;
END;

CREATE TRIGGER teacher_sync_library_after_delete
AFTER DELETE ON library_blobs
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,inactive_classes_revision,library_revision)
  VALUES (OLD.owner_id,0,0,1)
  ON CONFLICT(teacher_id) DO UPDATE SET library_revision=library_revision+1;
END;

-- Indexed class end timestamp for hourly inactivation & snapshot freeze.
ALTER TABLE class_blobs ADD COLUMN ends_at INTEGER;
CREATE INDEX idx_class_blobs_active_ends_at
    ON class_blobs (ends_at)
    WHERE active = 1 AND marked_for_deletion = 0 AND ends_at IS NOT NULL;

-- Anchor class-side retention expiry to reuse time when a live Library reference exists,
-- while preserving exact legacy asset-creation anchoring for non-Library assets.
DROP TRIGGER IF EXISTS media_reference_deadline;
CREATE TRIGGER media_reference_deadline AFTER INSERT ON media_references BEGIN
 UPDATE media_references SET expires_at=CASE WHEN NEW.source_type='media_workflow' THEN (SELECT expires_at FROM media_workflows WHERE id=NEW.source_id) ELSE (SELECT (CASE WHEN c.source_type IN ('class','class_teacher') AND EXISTS(SELECT 1 FROM media_references lib WHERE lib.asset_id=NEW.asset_id AND lib.source_type IN ('library','library_blob') AND lib.retired_at IS NULL) THEN MAX(a.media_updated_at,CAST(unixepoch('subsec')*1000 AS INTEGER)) ELSE a.media_updated_at END)+b.video_retention_days*86400000
 FROM media_usage_classes c JOIN class_blobs b ON b.class_id=c.class_id JOIN media_logical_objects a ON a.id=c.asset_id
 WHERE c.source_type=NEW.source_type AND c.source_id=NEW.source_id AND c.asset_id=NEW.asset_id) END
 WHERE source_type=NEW.source_type AND source_id=NEW.source_id AND asset_id=NEW.asset_id;
 UPDATE media_workflows SET released_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
 WHERE asset_id=NEW.asset_id AND released_at IS NULL AND NEW.source_type<>'media_workflow';
 UPDATE attachment_upload_generations SET released_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
 WHERE id=NEW.asset_id AND released_at IS NULL AND NEW.source_type<>'media_workflow';
END;

DROP TRIGGER IF EXISTS media_class_retention_policy;
CREATE TRIGGER media_class_retention_policy AFTER UPDATE OF video_retention_days ON class_blobs
WHEN OLD.video_retention_days<>NEW.video_retention_days BEGIN
 UPDATE media_references SET expires_at=(SELECT (CASE WHEN EXISTS(SELECT 1 FROM media_references lib WHERE lib.asset_id=media_references.asset_id AND lib.source_type IN ('library','library_blob') AND lib.retired_at IS NULL) THEN MAX(a.media_updated_at,NEW.updated_at) ELSE a.media_updated_at END)+NEW.video_retention_days*86400000 FROM media_logical_objects a WHERE a.id=media_references.asset_id),
 retired_at=CASE WHEN EXISTS(SELECT 1 FROM media_logical_objects a JOIN media_objects o ON o.id=a.media_object_id
 WHERE a.id=media_references.asset_id AND a.media_retired_at IS NULL AND o.state='ready'
 AND (CASE WHEN EXISTS(SELECT 1 FROM media_references lib WHERE lib.asset_id=media_references.asset_id AND lib.source_type IN ('library','library_blob') AND lib.retired_at IS NULL) THEN MAX(a.media_updated_at,NEW.updated_at) ELSE a.media_updated_at END)+NEW.video_retention_days*86400000>CAST(unixepoch('subsec')*1000 AS INTEGER)) THEN NULL ELSE retired_at END
 WHERE (source_type,source_id,asset_id) IN (SELECT source_type,source_id,asset_id FROM media_usage_classes WHERE class_id=NEW.class_id);
END;
