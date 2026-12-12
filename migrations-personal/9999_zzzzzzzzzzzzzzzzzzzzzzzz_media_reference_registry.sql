-- Fresh-schema response library and active workflow retention scopes.
ALTER TABLE workspace_states ADD COLUMN asset_set_signature BLOB;
ALTER TABLE workspace_states ADD COLUMN asset_set_pending_ids TEXT;
CREATE TRIGGER media_ref_response_library_insert AFTER INSERT ON workspace_states
WHEN NEW.asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='response_library' AND source_id=NEW.user_id
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.user_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.user_id) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'response_library',NEW.user_id,j.value FROM json_each(NEW.asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.user_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.user_id) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='response_library' AND source_id=NEW.user_id AND asset_id=j.value);
  UPDATE workspace_states SET asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='response_library' AND source_id=NEW.user_id)=json_array_length(NEW.asset_set_pending_ids)
    THEN NEW.asset_set_signature ELSE NULL END, asset_set_pending_ids=NULL WHERE user_id=NEW.user_id;
END;
CREATE TRIGGER media_ref_response_library_update AFTER UPDATE OF asset_set_pending_ids ON workspace_states
WHEN NEW.asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='response_library' AND source_id=NEW.user_id
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.user_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.user_id) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'response_library',NEW.user_id,j.value FROM json_each(NEW.asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.user_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.user_id) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='response_library' AND source_id=NEW.user_id AND asset_id=j.value);
  UPDATE workspace_states SET asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='response_library' AND source_id=NEW.user_id)=json_array_length(NEW.asset_set_pending_ids)
    THEN NEW.asset_set_signature ELSE NULL END, asset_set_pending_ids=NULL WHERE user_id=NEW.user_id;
END;
CREATE TRIGGER media_ref_response_library_delete AFTER DELETE ON workspace_states
BEGIN
  DELETE FROM media_references WHERE source_type='response_library' AND source_id=OLD.user_id;
END;

CREATE TRIGGER media_ref_workflow_insert AFTER INSERT ON media_workflows
WHEN NEW.released_at IS NULL AND NEW.status IN ('reserved','uploading','ready','committed') BEGIN
  DELETE FROM media_references WHERE source_type='media_workflow' AND source_id=NEW.id
    AND (NEW.released_at IS NOT NULL OR NEW.status NOT IN ('reserved','uploading','ready','committed') OR (asset_id IS NOT NEW.asset_id AND asset_id IS NOT NEW.expected_asset_id));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'media_workflow',NEW.id,a.id FROM assets a
    WHERE NEW.released_at IS NULL AND NEW.status IN ('reserved','uploading','ready','committed') AND a.owner_id=NEW.owner_id
      AND (a.id=NEW.asset_id OR a.id=NEW.expected_asset_id)
      AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='media_workflow' AND source_id=NEW.id AND asset_id=a.id);
END;
CREATE TRIGGER media_ref_workflow_update AFTER UPDATE OF status,asset_id,expected_asset_id,released_at ON media_workflows
WHEN OLD.released_at IS NOT NEW.released_at OR OLD.status IS NOT NEW.status OR OLD.asset_id IS NOT NEW.asset_id OR OLD.expected_asset_id IS NOT NEW.expected_asset_id BEGIN
  DELETE FROM media_references WHERE source_type='media_workflow' AND source_id=NEW.id
    AND (NEW.released_at IS NOT NULL OR NEW.status NOT IN ('reserved','uploading','ready','committed') OR (asset_id IS NOT NEW.asset_id AND asset_id IS NOT NEW.expected_asset_id));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'media_workflow',NEW.id,a.id FROM assets a
    WHERE NEW.released_at IS NULL AND NEW.status IN ('reserved','uploading','ready','committed') AND a.owner_id=NEW.owner_id
      AND (a.id=NEW.asset_id OR a.id=NEW.expected_asset_id)
      AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='media_workflow' AND source_id=NEW.id AND asset_id=a.id);
END;
CREATE TRIGGER media_ref_workflow_delete AFTER DELETE ON media_workflows BEGIN
  DELETE FROM media_references WHERE source_type='media_workflow' AND source_id=OLD.id;
END;

-- The published class scope has its own existing identity invalidation.
-- Invalidate all other signed source sets before removing an invalid link.
CREATE TRIGGER media_ref_assets_delete
AFTER DELETE ON assets
WHEN 1 AND substr(OLD.id,1,11)<>'attachment:'
BEGIN
  UPDATE class_blobs SET teacher_asset_set_signature=NULL WHERE teacher_asset_set_signature IS NOT NULL AND class_id IN
    (SELECT source_id FROM media_references WHERE source_type='class_teacher' AND asset_id=OLD.id);
  UPDATE assignment_response_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND (assignment_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='assignment_response' AND asset_id=OLD.id);
  UPDATE assignment_response_blobs SET teacher_asset_set_signature=NULL WHERE teacher_asset_set_signature IS NOT NULL AND (assignment_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='assignment_teacher_feedback' AND asset_id=OLD.id);
  UPDATE assignment_response_blobs SET published_asset_set_signature=NULL WHERE published_asset_set_signature IS NOT NULL AND (assignment_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='assignment_published_feedback' AND asset_id=OLD.id);
  UPDATE lesson_teacher_comment_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND lesson_id IN
    (SELECT source_id FROM media_references WHERE source_type='lesson_teacher_comment' AND asset_id=OLD.id);
  UPDATE lesson_student_comment_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND (lesson_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='lesson_student_comment' AND asset_id=OLD.id);
  UPDATE lesson_student_comment_blobs SET teacher_asset_set_signature=NULL WHERE teacher_asset_set_signature IS NOT NULL AND (lesson_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='lesson_teacher_reply' AND asset_id=OLD.id);
  UPDATE teaching_library_entries SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND id IN
    (SELECT source_id FROM media_references WHERE source_type='library' AND asset_id=OLD.id);
  UPDATE workspace_states SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND user_id IN
    (SELECT source_id FROM media_references WHERE source_type='response_library' AND asset_id=OLD.id);
  DELETE FROM media_references WHERE asset_id=OLD.id AND source_type IN ('class_teacher','assignment_response','assignment_teacher_feedback','assignment_published_feedback','lesson_teacher_comment','lesson_student_comment','lesson_teacher_reply','library','response_library','media_workflow');
END;

CREATE TRIGGER media_ref_assets_identity_update
AFTER UPDATE OF id,owner_id ON assets
WHEN (OLD.id IS NOT NEW.id OR OLD.owner_id IS NOT NEW.owner_id) AND substr(OLD.id,1,11)<>'attachment:'
BEGIN
  UPDATE class_blobs SET teacher_asset_set_signature=NULL WHERE teacher_asset_set_signature IS NOT NULL AND class_id IN
    (SELECT source_id FROM media_references WHERE source_type='class_teacher' AND asset_id=OLD.id);
  UPDATE assignment_response_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND (assignment_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='assignment_response' AND asset_id=OLD.id);
  UPDATE assignment_response_blobs SET teacher_asset_set_signature=NULL WHERE teacher_asset_set_signature IS NOT NULL AND (assignment_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='assignment_teacher_feedback' AND asset_id=OLD.id);
  UPDATE assignment_response_blobs SET published_asset_set_signature=NULL WHERE published_asset_set_signature IS NOT NULL AND (assignment_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='assignment_published_feedback' AND asset_id=OLD.id);
  UPDATE lesson_teacher_comment_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND lesson_id IN
    (SELECT source_id FROM media_references WHERE source_type='lesson_teacher_comment' AND asset_id=OLD.id);
  UPDATE lesson_student_comment_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND (lesson_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='lesson_student_comment' AND asset_id=OLD.id);
  UPDATE lesson_student_comment_blobs SET teacher_asset_set_signature=NULL WHERE teacher_asset_set_signature IS NOT NULL AND (lesson_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='lesson_teacher_reply' AND asset_id=OLD.id);
  UPDATE teaching_library_entries SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND id IN
    (SELECT source_id FROM media_references WHERE source_type='library' AND asset_id=OLD.id);
  UPDATE workspace_states SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND user_id IN
    (SELECT source_id FROM media_references WHERE source_type='response_library' AND asset_id=OLD.id);
  DELETE FROM media_references WHERE asset_id=OLD.id AND source_type IN ('class_teacher','assignment_response','assignment_teacher_feedback','assignment_published_feedback','lesson_teacher_comment','lesson_student_comment','lesson_teacher_reply','library','response_library','media_workflow');
END;

CREATE TRIGGER media_ref_rich_text_attachments_delete
AFTER DELETE ON rich_text_attachments
WHEN 1 AND substr(OLD.id,1,11)='attachment:'
BEGIN
  UPDATE class_blobs SET teacher_asset_set_signature=NULL WHERE teacher_asset_set_signature IS NOT NULL AND class_id IN
    (SELECT source_id FROM media_references WHERE source_type='class_teacher' AND asset_id=OLD.id);
  UPDATE assignment_response_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND (assignment_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='assignment_response' AND asset_id=OLD.id);
  UPDATE assignment_response_blobs SET teacher_asset_set_signature=NULL WHERE teacher_asset_set_signature IS NOT NULL AND (assignment_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='assignment_teacher_feedback' AND asset_id=OLD.id);
  UPDATE assignment_response_blobs SET published_asset_set_signature=NULL WHERE published_asset_set_signature IS NOT NULL AND (assignment_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='assignment_published_feedback' AND asset_id=OLD.id);
  UPDATE lesson_teacher_comment_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND lesson_id IN
    (SELECT source_id FROM media_references WHERE source_type='lesson_teacher_comment' AND asset_id=OLD.id);
  UPDATE lesson_student_comment_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND (lesson_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='lesson_student_comment' AND asset_id=OLD.id);
  UPDATE lesson_student_comment_blobs SET teacher_asset_set_signature=NULL WHERE teacher_asset_set_signature IS NOT NULL AND (lesson_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='lesson_teacher_reply' AND asset_id=OLD.id);
  UPDATE teaching_library_entries SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND id IN
    (SELECT source_id FROM media_references WHERE source_type='library' AND asset_id=OLD.id);
  UPDATE workspace_states SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND user_id IN
    (SELECT source_id FROM media_references WHERE source_type='response_library' AND asset_id=OLD.id);
  DELETE FROM media_references WHERE asset_id=OLD.id AND source_type IN ('class_teacher','assignment_response','assignment_teacher_feedback','assignment_published_feedback','lesson_teacher_comment','lesson_student_comment','lesson_teacher_reply','library','response_library','media_workflow');
END;

CREATE TRIGGER media_ref_rich_text_attachments_identity_update
AFTER UPDATE OF id,owner_id ON rich_text_attachments
WHEN (OLD.id IS NOT NEW.id OR OLD.owner_id IS NOT NEW.owner_id) AND substr(OLD.id,1,11)='attachment:'
BEGIN
  UPDATE class_blobs SET teacher_asset_set_signature=NULL WHERE teacher_asset_set_signature IS NOT NULL AND class_id IN
    (SELECT source_id FROM media_references WHERE source_type='class_teacher' AND asset_id=OLD.id);
  UPDATE assignment_response_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND (assignment_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='assignment_response' AND asset_id=OLD.id);
  UPDATE assignment_response_blobs SET teacher_asset_set_signature=NULL WHERE teacher_asset_set_signature IS NOT NULL AND (assignment_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='assignment_teacher_feedback' AND asset_id=OLD.id);
  UPDATE assignment_response_blobs SET published_asset_set_signature=NULL WHERE published_asset_set_signature IS NOT NULL AND (assignment_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='assignment_published_feedback' AND asset_id=OLD.id);
  UPDATE lesson_teacher_comment_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND lesson_id IN
    (SELECT source_id FROM media_references WHERE source_type='lesson_teacher_comment' AND asset_id=OLD.id);
  UPDATE lesson_student_comment_blobs SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND (lesson_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='lesson_student_comment' AND asset_id=OLD.id);
  UPDATE lesson_student_comment_blobs SET teacher_asset_set_signature=NULL WHERE teacher_asset_set_signature IS NOT NULL AND (lesson_id,student_id) IN
    (SELECT json_extract(source_id,'$[0]'),json_extract(source_id,'$[1]') FROM media_references WHERE source_type='lesson_teacher_reply' AND asset_id=OLD.id);
  UPDATE teaching_library_entries SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND id IN
    (SELECT source_id FROM media_references WHERE source_type='library' AND asset_id=OLD.id);
  UPDATE workspace_states SET asset_set_signature=NULL WHERE asset_set_signature IS NOT NULL AND user_id IN
    (SELECT source_id FROM media_references WHERE source_type='response_library' AND asset_id=OLD.id);
  DELETE FROM media_references WHERE asset_id=OLD.id AND source_type IN ('class_teacher','assignment_response','assignment_teacher_feedback','assignment_published_feedback','lesson_teacher_comment','lesson_student_comment','lesson_teacher_reply','library','response_library','media_workflow');
END;
