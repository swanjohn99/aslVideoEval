-- Allow 'response' (Teacher Feedback Library) entries in shared library_blobs.
CREATE TABLE library_blobs_new (
    entry_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    library_type TEXT NOT NULL CHECK (library_type IN ('class','unit','assignment','lesson','response')),
    revision INTEGER NOT NULL,
    last_save_id TEXT,
    data BLOB NOT NULL,
    updated_at INTEGER NOT NULL,
    asset_set_signature BLOB,
    asset_set_pending_ids TEXT
);

INSERT INTO library_blobs_new(entry_id,owner_id,library_type,revision,last_save_id,data,updated_at,asset_set_signature,asset_set_pending_ids)
SELECT entry_id,owner_id,library_type,revision,last_save_id,data,updated_at,asset_set_signature,asset_set_pending_ids
FROM library_blobs;

DROP TRIGGER IF EXISTS media_ref_library_blob_assets_delete;
DROP TRIGGER IF EXISTS media_ref_library_blob_assets_identity_update;
DROP TRIGGER IF EXISTS media_ref_library_blob_attachments_delete;
DROP TRIGGER IF EXISTS media_ref_library_blob_attachments_identity_update;

DROP TABLE library_blobs;
ALTER TABLE library_blobs_new RENAME TO library_blobs;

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

CREATE TRIGGER library_rollout_record_delete AFTER DELETE ON library_blobs
WHEN EXISTS(SELECT 1 FROM users WHERE id=OLD.owner_id)
  AND (EXISTS(SELECT 1 FROM teaching_library_entries WHERE id=OLD.entry_id AND owner_id=OLD.owner_id)
    OR EXISTS(SELECT 1 FROM unit_library_entries WHERE id=OLD.entry_id AND owner_id=OLD.owner_id))
BEGIN
  INSERT OR IGNORE INTO library_rollout_deleted(owner_id,entry_id) VALUES(OLD.owner_id,OLD.entry_id);
END;

CREATE TRIGGER library_blobs_record_delete AFTER DELETE ON library_blobs
WHEN EXISTS(SELECT 1 FROM users WHERE id = OLD.owner_id)
BEGIN
  INSERT OR IGNORE INTO library_deleted_entries(entry_id, owner_id, deleted_at)
  VALUES(OLD.entry_id, OLD.owner_id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

CREATE TRIGGER library_blobs_reject_resurrect BEFORE INSERT ON library_blobs
WHEN EXISTS(SELECT 1 FROM library_deleted_entries WHERE entry_id = NEW.entry_id)
BEGIN
  SELECT RAISE(ABORT, 'WORKSPACE_CHANGED');
END;
