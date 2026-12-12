-- Indexed lifecycle metadata is required for scheduled, document-free expiry.
ALTER TABLE media_references ADD COLUMN expires_at INTEGER;
ALTER TABLE media_references ADD COLUMN retired_at INTEGER;
CREATE INDEX media_references_due ON media_references(expires_at) WHERE retired_at IS NULL AND expires_at IS NOT NULL;
ALTER TABLE attachment_upload_generations ADD COLUMN expires_at INTEGER;
ALTER TABLE attachment_upload_generations ADD COLUMN fenced_at INTEGER;
ALTER TABLE attachment_upload_generations ADD COLUMN released_at INTEGER;
CREATE INDEX attachment_generations_due ON attachment_upload_generations(expires_at) WHERE fenced_at IS NULL AND released_at IS NULL;

CREATE VIEW media_logical_objects AS
SELECT id,media_object_id,media_retired_at,COALESCE(updated_at,created_at) AS media_updated_at FROM assets
UNION ALL SELECT id,media_object_id,media_retired_at,created_at FROM rich_text_attachments;

CREATE VIEW media_usage_classes AS
SELECT source_type,source_id,asset_id,source_id AS class_id FROM media_references WHERE source_type IN ('class','class_teacher')
UNION ALL SELECT r.source_type,r.source_id,r.asset_id,b.class_id FROM media_references r
JOIN assignment_response_blobs b ON b.assignment_id=json_extract(CASE WHEN json_valid(r.source_id) THEN r.source_id ELSE '[]' END,'$[0]') AND b.student_id=json_extract(CASE WHEN json_valid(r.source_id) THEN r.source_id ELSE '[]' END,'$[1]')
WHERE r.source_type IN ('assignment_response','assignment_teacher_feedback','assignment_published_feedback')
UNION ALL SELECT r.source_type,r.source_id,r.asset_id,b.class_id FROM media_references r
JOIN lesson_teacher_comment_blobs b ON b.lesson_id=r.source_id WHERE r.source_type='lesson_teacher_comment'
UNION ALL SELECT r.source_type,r.source_id,r.asset_id,b.class_id FROM media_references r
JOIN lesson_student_comment_blobs b ON b.lesson_id=json_extract(CASE WHEN json_valid(r.source_id) THEN r.source_id ELSE '[]' END,'$[0]') AND b.student_id=json_extract(CASE WHEN json_valid(r.source_id) THEN r.source_id ELSE '[]' END,'$[1]')
WHERE r.source_type IN ('lesson_student_comment','lesson_teacher_reply');

CREATE TRIGGER media_reference_ready_guard BEFORE INSERT ON media_references
WHEN NOT EXISTS(SELECT 1 FROM media_logical_objects a JOIN media_objects o ON o.id=a.media_object_id
 WHERE a.id=NEW.asset_id AND a.media_retired_at IS NULL AND o.state='ready')
BEGIN SELECT RAISE(ABORT,'Ready non-retired media required'); END;

CREATE TRIGGER media_reference_deadline AFTER INSERT ON media_references BEGIN
 UPDATE media_references SET expires_at=CASE WHEN NEW.source_type='media_workflow' THEN (SELECT expires_at FROM media_workflows WHERE id=NEW.source_id) ELSE (SELECT a.media_updated_at+b.video_retention_days*86400000
 FROM media_usage_classes c JOIN class_blobs b ON b.class_id=c.class_id JOIN media_logical_objects a ON a.id=c.asset_id
 WHERE c.source_type=NEW.source_type AND c.source_id=NEW.source_id AND c.asset_id=NEW.asset_id) END
 WHERE source_type=NEW.source_type AND source_id=NEW.source_id AND asset_id=NEW.asset_id;
 UPDATE media_workflows SET released_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
 WHERE asset_id=NEW.asset_id AND released_at IS NULL AND NEW.source_type<>'media_workflow';
 UPDATE attachment_upload_generations SET released_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
 WHERE id=NEW.asset_id AND released_at IS NULL AND NEW.source_type<>'media_workflow';
END;

CREATE TRIGGER media_reference_reactivation_guard BEFORE UPDATE OF retired_at ON media_references
WHEN OLD.retired_at IS NOT NULL AND NEW.retired_at IS NULL AND NOT EXISTS(
 SELECT 1 FROM media_logical_objects a JOIN media_objects o ON o.id=a.media_object_id
 WHERE a.id=NEW.asset_id AND a.media_retired_at IS NULL AND o.state='ready')
BEGIN SELECT RAISE(ABORT,'Ready non-retired media required'); END;

CREATE TRIGGER media_class_retention_policy AFTER UPDATE OF video_retention_days ON class_blobs
WHEN OLD.video_retention_days<>NEW.video_retention_days BEGIN
 UPDATE media_references SET expires_at=(SELECT a.media_updated_at+NEW.video_retention_days*86400000 FROM media_logical_objects a WHERE a.id=media_references.asset_id),
 retired_at=CASE WHEN EXISTS(SELECT 1 FROM media_logical_objects a JOIN media_objects o ON o.id=a.media_object_id
 WHERE a.id=media_references.asset_id AND a.media_retired_at IS NULL AND o.state='ready'
 AND a.media_updated_at+NEW.video_retention_days*86400000>CAST(unixepoch('subsec')*1000 AS INTEGER)) THEN NULL ELSE retired_at END
 WHERE (source_type,source_id,asset_id) IN (SELECT source_type,source_id,asset_id FROM media_usage_classes WHERE class_id=NEW.class_id);
END;

CREATE TRIGGER assets_terminal_pointer BEFORE UPDATE OF media_object_id,media_retired_at,size ON assets
WHEN NEW.size IS NOT OLD.size OR NOT (
 (NEW.media_object_id IS OLD.media_object_id AND NEW.media_retired_at IS OLD.media_retired_at) OR
 (OLD.media_retired_at IS NULL AND NEW.media_retired_at IS NOT NULL AND NEW.media_object_id IS NULL
 AND EXISTS(SELECT 1 FROM media_objects WHERE id=OLD.media_object_id AND state='deleting' AND NOT EXISTS(SELECT 1 FROM media_logical_objects a JOIN media_references r ON r.asset_id=a.id WHERE a.media_object_id=media_objects.id AND r.retired_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM rich_text_attachments a JOIN attachment_upload_generations g ON g.id=a.id WHERE a.media_object_id=media_objects.id AND g.released_at IS NULL AND g.fenced_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM assets a JOIN media_workflows w ON w.asset_id=a.id OR w.expected_asset_id=a.id WHERE a.media_object_id=media_objects.id AND (w.status IN ('reserved','uploading','ready') OR (w.status='committed' AND w.released_at IS NULL))))))
BEGIN SELECT RAISE(ABORT,'Immutable media pointer'); END;

CREATE TRIGGER rich_text_attachments_terminal_pointer BEFORE UPDATE OF media_object_id,media_retired_at,size ON rich_text_attachments
WHEN NEW.size IS NOT OLD.size OR NOT (
 (NEW.media_object_id IS OLD.media_object_id AND NEW.media_retired_at IS OLD.media_retired_at) OR
 (OLD.media_retired_at IS NULL AND NEW.media_retired_at IS NOT NULL AND NEW.media_object_id IS NULL
 AND EXISTS(SELECT 1 FROM media_objects WHERE id=OLD.media_object_id AND state='deleting' AND NOT EXISTS(SELECT 1 FROM media_logical_objects a JOIN media_references r ON r.asset_id=a.id WHERE a.media_object_id=media_objects.id AND r.retired_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM rich_text_attachments a JOIN attachment_upload_generations g ON g.id=a.id WHERE a.media_object_id=media_objects.id AND g.released_at IS NULL AND g.fenced_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM assets a JOIN media_workflows w ON w.asset_id=a.id OR w.expected_asset_id=a.id WHERE a.media_object_id=media_objects.id AND (w.status IN ('reserved','uploading','ready') OR (w.status='committed' AND w.released_at IS NULL))))))
BEGIN SELECT RAISE(ABORT,'Immutable media pointer'); END;

CREATE TRIGGER media_reference_remove_marker AFTER DELETE ON media_references BEGIN
 UPDATE media_objects SET unreferenced_at=CASE WHEN NOT EXISTS(SELECT 1 FROM media_logical_objects a JOIN media_references r ON r.asset_id=a.id WHERE a.media_object_id=media_objects.id AND r.retired_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM rich_text_attachments a JOIN attachment_upload_generations g ON g.id=a.id WHERE a.media_object_id=media_objects.id AND g.released_at IS NULL AND g.fenced_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM assets a JOIN media_workflows w ON w.asset_id=a.id OR w.expected_asset_id=a.id WHERE a.media_object_id=media_objects.id AND (w.status IN ('reserved','uploading','ready') OR (w.status='committed' AND w.released_at IS NULL))) THEN COALESCE(unreferenced_at,CAST(unixepoch('subsec')*1000 AS INTEGER)) ELSE NULL END
 WHERE id IN (SELECT media_object_id FROM media_logical_objects WHERE id=OLD.asset_id);
END;

CREATE TRIGGER media_reference_retire_marker AFTER UPDATE OF retired_at ON media_references BEGIN
 UPDATE media_objects SET unreferenced_at=CASE WHEN NOT EXISTS(SELECT 1 FROM media_logical_objects a JOIN media_references r ON r.asset_id=a.id WHERE a.media_object_id=media_objects.id AND r.retired_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM rich_text_attachments a JOIN attachment_upload_generations g ON g.id=a.id WHERE a.media_object_id=media_objects.id AND g.released_at IS NULL AND g.fenced_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM assets a JOIN media_workflows w ON w.asset_id=a.id OR w.expected_asset_id=a.id WHERE a.media_object_id=media_objects.id AND (w.status IN ('reserved','uploading','ready') OR (w.status='committed' AND w.released_at IS NULL))) THEN COALESCE(unreferenced_at,CAST(unixepoch('subsec')*1000 AS INTEGER)) ELSE NULL END
 WHERE id IN (SELECT media_object_id FROM media_logical_objects WHERE id=NEW.asset_id);
END;
CREATE TRIGGER media_attachment_reservation_expiry AFTER INSERT ON attachment_upload_generations BEGIN
 UPDATE attachment_upload_generations SET expires_at=NEW.created_at+2592000000 WHERE id=NEW.id;
END;
CREATE TRIGGER media_object_no_revival BEFORE UPDATE OF state ON media_objects
WHEN OLD.state='deleting' AND NEW.state<>'deleting'
BEGIN SELECT RAISE(ABORT,'Deletion is terminal'); END;

CREATE TRIGGER media_object_initial_marker AFTER INSERT ON media_objects BEGIN
 UPDATE media_objects SET unreferenced_at=NEW.created_at WHERE id=NEW.id AND unreferenced_at IS NULL;
END;
CREATE TRIGGER media_reservation_release_marker AFTER UPDATE OF released_at,fenced_at ON attachment_upload_generations BEGIN
 UPDATE media_objects SET unreferenced_at=COALESCE(unreferenced_at,CAST(unixepoch('subsec')*1000 AS INTEGER))
 WHERE id IN (SELECT media_object_id FROM rich_text_attachments WHERE id=NEW.id)
 AND NOT EXISTS(SELECT 1 FROM media_logical_objects a JOIN media_references r ON r.asset_id=a.id WHERE a.media_object_id=media_objects.id AND r.retired_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM rich_text_attachments a JOIN attachment_upload_generations g ON g.id=a.id WHERE a.media_object_id=media_objects.id AND g.released_at IS NULL AND g.fenced_at IS NULL);
END;

CREATE INDEX media_workflows_expected_asset ON media_workflows(expected_asset_id);
CREATE INDEX media_temporary_deletion_retry ON media_temporary_deletions(COALESCE(deleted_at,created_at));
CREATE TRIGGER media_reference_pointer_guard BEFORE UPDATE OF asset_id ON media_references
WHEN NEW.asset_id IS NOT OLD.asset_id AND NOT EXISTS(
 SELECT 1 FROM media_logical_objects a JOIN media_objects o ON o.id=a.media_object_id
 WHERE a.id=NEW.asset_id AND a.media_retired_at IS NULL AND o.state='ready')
BEGIN SELECT RAISE(ABORT,'Ready non-retired media required'); END;

CREATE TRIGGER media_workflow_ready_guard_insert BEFORE INSERT ON media_workflows
WHEN NEW.status IN ('reserved','uploading','ready') AND (
 (NEW.asset_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM media_logical_objects a JOIN media_objects o ON o.id=a.media_object_id WHERE a.id=NEW.asset_id AND a.media_retired_at IS NULL AND o.state='ready')) OR
 (NEW.expected_asset_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM media_logical_objects a JOIN media_objects o ON o.id=a.media_object_id WHERE a.id=NEW.expected_asset_id AND a.media_retired_at IS NULL AND o.state='ready')))
BEGIN SELECT RAISE(ABORT,'Ready workflow media required'); END;
CREATE TRIGGER media_workflow_ready_guard_update BEFORE UPDATE OF status,asset_id,expected_asset_id ON media_workflows
WHEN NEW.status IN ('reserved','uploading','ready') AND (
 (NEW.asset_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM media_logical_objects a JOIN media_objects o ON o.id=a.media_object_id WHERE a.id=NEW.asset_id AND a.media_retired_at IS NULL AND o.state='ready')) OR
 (NEW.expected_asset_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM media_logical_objects a JOIN media_objects o ON o.id=a.media_object_id WHERE a.id=NEW.expected_asset_id AND a.media_retired_at IS NULL AND o.state='ready')))
BEGIN SELECT RAISE(ABORT,'Ready workflow media required'); END;
