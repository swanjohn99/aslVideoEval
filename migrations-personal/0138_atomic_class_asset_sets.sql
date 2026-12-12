-- The browser computes SHA-256 over canonical sorted IDs; the server verifies
-- the digest before this write. Only the raw 32-byte digest persists.
-- NULL means unverified (including all pre-migration rows). Existing links are
-- retained until the next successful save; no bulk class/BLOB scan is required.
ALTER TABLE class_blobs ADD COLUMN asset_set_signature BLOB;
-- Transient SQL trigger input, NULL in every committed class row. On an
-- unchanged signature the save does not stage IDs at all.
ALTER TABLE class_blobs ADD COLUMN asset_set_pending_ids TEXT;

-- Run in the same SQLite statement/transaction as the revision-guarded class
-- write. An error anywhere in reconciliation rolls back the document as well.
CREATE TRIGGER class_blob_asset_set_insert
AFTER INSERT ON class_blobs
WHEN NEW.asset_set_pending_ids IS NOT NULL
BEGIN

    -- Remove only obsolete or no-longer-owned associations.
    DELETE FROM media_references
    WHERE source_type='class' AND source_id=NEW.class_id AND (
      asset_id NOT IN (SELECT value FROM json_each(NEW.asset_set_pending_ids))
      OR NOT (CASE WHEN substr(asset_id,1,11)='attachment:'
        THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.teacher_id)
        ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.teacher_id)
      END)
    );

    -- Insert only genuinely missing, teacher-owned references.
    INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'class',NEW.class_id,j.value
    FROM json_each(NEW.asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:'
      THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.teacher_id)
      ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.teacher_id)
    END)
    AND NOT EXISTS(SELECT 1 FROM media_references ba WHERE ba.source_type='class' AND ba.source_id=NEW.class_id AND ba.asset_id=j.value);

    -- Unknown or foreign IDs are still silently excluded, as before. Do not
    -- cache an incomplete verification: a later upload might make them valid.
    UPDATE class_blobs
    SET asset_set_signature=CASE
          WHEN (SELECT COUNT(*) FROM media_references WHERE source_type='class' AND source_id=NEW.class_id)
               = json_array_length(NEW.asset_set_pending_ids)
          THEN NEW.asset_set_signature ELSE NULL END,
        asset_set_pending_ids=NULL
    WHERE class_id=NEW.class_id;
END;

CREATE TRIGGER class_blob_asset_set_update
AFTER UPDATE OF asset_set_pending_ids ON class_blobs
WHEN NEW.asset_set_pending_ids IS NOT NULL
 AND NEW.asset_set_signature IS NOT OLD.asset_set_signature
BEGIN

    -- Remove only obsolete or no-longer-owned associations.
    DELETE FROM media_references
    WHERE source_type='class' AND source_id=NEW.class_id AND (
      asset_id NOT IN (SELECT value FROM json_each(NEW.asset_set_pending_ids))
      OR NOT (CASE WHEN substr(asset_id,1,11)='attachment:'
        THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.teacher_id)
        ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.teacher_id)
      END)
    );

    -- Insert only genuinely missing, teacher-owned references.
    INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'class',NEW.class_id,j.value
    FROM json_each(NEW.asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:'
      THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.teacher_id)
      ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.teacher_id)
    END)
    AND NOT EXISTS(SELECT 1 FROM media_references ba WHERE ba.source_type='class' AND ba.source_id=NEW.class_id AND ba.asset_id=j.value);

    -- Unknown or foreign IDs are still silently excluded, as before. Do not
    -- cache an incomplete verification: a later upload might make them valid.
    UPDATE class_blobs
    SET asset_set_signature=CASE
          WHEN (SELECT COUNT(*) FROM media_references WHERE source_type='class' AND source_id=NEW.class_id)
               = json_array_length(NEW.asset_set_pending_ids)
          THEN NEW.asset_set_signature ELSE NULL END,
        asset_set_pending_ids=NULL
    WHERE class_id=NEW.class_id;
END;

-- Asset identity/ownership changes invalidate the signature and revoke affected
-- links in the same transaction. Ordinary metadata updates do not invalidate it.
-- Missing IDs were never cached, so later uploads are rechecked on the next save.
CREATE TRIGGER class_asset_set_video_delete
AFTER DELETE ON assets
WHEN substr(OLD.id,1,11)<>'attachment:'
BEGIN
    UPDATE class_blobs SET asset_set_signature=NULL
    WHERE asset_set_signature IS NOT NULL AND class_id IN (
      SELECT source_id FROM media_references WHERE source_type='class' AND asset_id=OLD.id
    );
    DELETE FROM media_references WHERE source_type='class' AND asset_id=OLD.id;
END;

CREATE TRIGGER class_asset_set_video_identity_update
AFTER UPDATE OF id,owner_id ON assets
WHEN (OLD.id IS NOT NEW.id OR OLD.owner_id IS NOT NEW.owner_id)
 AND substr(OLD.id,1,11)<>'attachment:'
BEGIN
    UPDATE class_blobs SET asset_set_signature=NULL
    WHERE asset_set_signature IS NOT NULL AND class_id IN (
      SELECT source_id FROM media_references WHERE source_type='class' AND asset_id=OLD.id
    );
    DELETE FROM media_references WHERE source_type='class' AND asset_id=OLD.id;
END;

CREATE TRIGGER class_asset_set_attachment_delete
AFTER DELETE ON rich_text_attachments
WHEN substr(OLD.id,1,11)='attachment:'
BEGIN
    UPDATE class_blobs SET asset_set_signature=NULL
    WHERE asset_set_signature IS NOT NULL AND class_id IN (
      SELECT source_id FROM media_references WHERE source_type='class' AND asset_id=OLD.id
    );
    DELETE FROM media_references WHERE source_type='class' AND asset_id=OLD.id;
END;

CREATE TRIGGER class_asset_set_attachment_identity_update
AFTER UPDATE OF id,owner_id ON rich_text_attachments
WHEN (OLD.id IS NOT NEW.id OR OLD.owner_id IS NOT NEW.owner_id)
 AND substr(OLD.id,1,11)='attachment:'
BEGIN
    UPDATE class_blobs SET asset_set_signature=NULL
    WHERE asset_set_signature IS NOT NULL AND class_id IN (
      SELECT source_id FROM media_references WHERE source_type='class' AND asset_id=OLD.id
    );
    DELETE FROM media_references WHERE source_type='class' AND asset_id=OLD.id;
END;

-- class_teacher: separately versioned document reference set; no writes when unchanged.
ALTER TABLE class_blobs ADD COLUMN teacher_asset_set_signature BLOB;
ALTER TABLE class_blobs ADD COLUMN teacher_asset_set_pending_ids TEXT;
CREATE TRIGGER media_ref_class_teacher_insert AFTER INSERT ON class_blobs
WHEN NEW.teacher_asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='class_teacher' AND source_id=NEW.class_id
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.teacher_asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.teacher_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.teacher_id) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'class_teacher',NEW.class_id,j.value FROM json_each(NEW.teacher_asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.teacher_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.teacher_id) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='class_teacher' AND source_id=NEW.class_id AND asset_id=j.value);
  UPDATE class_blobs SET teacher_asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='class_teacher' AND source_id=NEW.class_id)=json_array_length(NEW.teacher_asset_set_pending_ids)
    THEN NEW.teacher_asset_set_signature ELSE NULL END, teacher_asset_set_pending_ids=NULL WHERE class_id=NEW.class_id;
END;
CREATE TRIGGER media_ref_class_teacher_update AFTER UPDATE OF teacher_asset_set_pending_ids ON class_blobs
WHEN NEW.teacher_asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='class_teacher' AND source_id=NEW.class_id
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.teacher_asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.teacher_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.teacher_id) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'class_teacher',NEW.class_id,j.value FROM json_each(NEW.teacher_asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.teacher_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.teacher_id) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='class_teacher' AND source_id=NEW.class_id AND asset_id=j.value);
  UPDATE class_blobs SET teacher_asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='class_teacher' AND source_id=NEW.class_id)=json_array_length(NEW.teacher_asset_set_pending_ids)
    THEN NEW.teacher_asset_set_signature ELSE NULL END, teacher_asset_set_pending_ids=NULL WHERE class_id=NEW.class_id;
END;
CREATE TRIGGER media_ref_class_teacher_delete AFTER DELETE ON class_blobs
BEGIN
  DELETE FROM media_references WHERE source_type='class_teacher' AND source_id=OLD.class_id;
END;
