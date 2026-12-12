-- Strictly single-writer per-participant compressed blob tables for student
-- assignment responses, teacher feedback, and lesson comments.
-- See docs/student-response-and-lesson-comment-blobs.md.

CREATE TABLE assignment_response_blobs (
    assignment_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    class_id TEXT NOT NULL,
    assignment_version TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    submitted_at INTEGER,
    student_revision INTEGER NOT NULL DEFAULT 0,
    teacher_revision INTEGER NOT NULL DEFAULT 0,
    last_student_request_id TEXT,
    last_teacher_request_id TEXT,
    published_at INTEGER,
    locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
    submitted_data BLOB,
    teacher_feedback_data BLOB,
    published_feedback_data BLOB,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (assignment_id, student_id)
);

CREATE INDEX idx_assignment_response_blobs_class_student
    ON assignment_response_blobs (class_id, student_id);

CREATE INDEX idx_assignment_response_blobs_assignment_submitted
    ON assignment_response_blobs (assignment_id, submitted_at);

CREATE TABLE lesson_teacher_comment_blobs (
    lesson_id TEXT PRIMARY KEY,
    class_id TEXT NOT NULL,
    teacher_id TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    last_request_id TEXT,
    comments_private INTEGER NOT NULL DEFAULT 0 CHECK (comments_private IN (0, 1)),
    teacher_comments_data BLOB NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX idx_lesson_teacher_comment_blobs_class
    ON lesson_teacher_comment_blobs (class_id);

CREATE TABLE lesson_student_comment_blobs (
    lesson_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    class_id TEXT NOT NULL,
    student_revision INTEGER NOT NULL DEFAULT 0,
    teacher_revision INTEGER NOT NULL DEFAULT 0,
    last_student_request_id TEXT,
    last_teacher_request_id TEXT,
    student_comments_data BLOB,
    teacher_replies_data BLOB,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (lesson_id, student_id)
);

CREATE INDEX idx_lesson_student_comment_blobs_lesson
    ON lesson_student_comment_blobs (lesson_id);

CREATE INDEX idx_lesson_student_comment_blobs_class_student
    ON lesson_student_comment_blobs (class_id, student_id);

-- assignment_response: separately versioned document reference set; no writes when unchanged.
ALTER TABLE assignment_response_blobs ADD COLUMN asset_set_signature BLOB;
ALTER TABLE assignment_response_blobs ADD COLUMN asset_set_pending_ids TEXT;
CREATE TRIGGER media_ref_assignment_response_insert AFTER INSERT ON assignment_response_blobs
WHEN NEW.asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='assignment_response' AND source_id=json_array(NEW.assignment_id,NEW.student_id)
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.student_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.student_id) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'assignment_response',json_array(NEW.assignment_id,NEW.student_id),j.value FROM json_each(NEW.asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.student_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.student_id) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='assignment_response' AND source_id=json_array(NEW.assignment_id,NEW.student_id) AND asset_id=j.value);
  UPDATE assignment_response_blobs SET asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='assignment_response' AND source_id=json_array(NEW.assignment_id,NEW.student_id))=json_array_length(NEW.asset_set_pending_ids)
    THEN NEW.asset_set_signature ELSE NULL END, asset_set_pending_ids=NULL WHERE assignment_id=NEW.assignment_id AND student_id=NEW.student_id;
END;
CREATE TRIGGER media_ref_assignment_response_update AFTER UPDATE OF asset_set_pending_ids ON assignment_response_blobs
WHEN NEW.asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='assignment_response' AND source_id=json_array(NEW.assignment_id,NEW.student_id)
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.student_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.student_id) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'assignment_response',json_array(NEW.assignment_id,NEW.student_id),j.value FROM json_each(NEW.asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.student_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.student_id) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='assignment_response' AND source_id=json_array(NEW.assignment_id,NEW.student_id) AND asset_id=j.value);
  UPDATE assignment_response_blobs SET asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='assignment_response' AND source_id=json_array(NEW.assignment_id,NEW.student_id))=json_array_length(NEW.asset_set_pending_ids)
    THEN NEW.asset_set_signature ELSE NULL END, asset_set_pending_ids=NULL WHERE assignment_id=NEW.assignment_id AND student_id=NEW.student_id;
END;
CREATE TRIGGER media_ref_assignment_response_delete AFTER DELETE ON assignment_response_blobs
BEGIN
  DELETE FROM media_references WHERE source_type='assignment_response' AND source_id=json_array(OLD.assignment_id,OLD.student_id);
END;

-- assignment_teacher_feedback: separately versioned document reference set; no writes when unchanged.
ALTER TABLE assignment_response_blobs ADD COLUMN teacher_asset_set_signature BLOB;
ALTER TABLE assignment_response_blobs ADD COLUMN teacher_asset_set_pending_ids TEXT;
CREATE TRIGGER media_ref_assignment_teacher_feedback_insert AFTER INSERT ON assignment_response_blobs
WHEN NEW.teacher_asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='assignment_teacher_feedback' AND source_id=json_array(NEW.assignment_id,NEW.student_id)
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.teacher_asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'assignment_teacher_feedback',json_array(NEW.assignment_id,NEW.student_id),j.value FROM json_each(NEW.teacher_asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='assignment_teacher_feedback' AND source_id=json_array(NEW.assignment_id,NEW.student_id) AND asset_id=j.value);
  UPDATE assignment_response_blobs SET teacher_asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='assignment_teacher_feedback' AND source_id=json_array(NEW.assignment_id,NEW.student_id))=json_array_length(NEW.teacher_asset_set_pending_ids)
    THEN NEW.teacher_asset_set_signature ELSE NULL END, teacher_asset_set_pending_ids=NULL WHERE assignment_id=NEW.assignment_id AND student_id=NEW.student_id;
END;
CREATE TRIGGER media_ref_assignment_teacher_feedback_update AFTER UPDATE OF teacher_asset_set_pending_ids ON assignment_response_blobs
WHEN NEW.teacher_asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='assignment_teacher_feedback' AND source_id=json_array(NEW.assignment_id,NEW.student_id)
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.teacher_asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'assignment_teacher_feedback',json_array(NEW.assignment_id,NEW.student_id),j.value FROM json_each(NEW.teacher_asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='assignment_teacher_feedback' AND source_id=json_array(NEW.assignment_id,NEW.student_id) AND asset_id=j.value);
  UPDATE assignment_response_blobs SET teacher_asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='assignment_teacher_feedback' AND source_id=json_array(NEW.assignment_id,NEW.student_id))=json_array_length(NEW.teacher_asset_set_pending_ids)
    THEN NEW.teacher_asset_set_signature ELSE NULL END, teacher_asset_set_pending_ids=NULL WHERE assignment_id=NEW.assignment_id AND student_id=NEW.student_id;
END;
CREATE TRIGGER media_ref_assignment_teacher_feedback_delete AFTER DELETE ON assignment_response_blobs
BEGIN
  DELETE FROM media_references WHERE source_type='assignment_teacher_feedback' AND source_id=json_array(OLD.assignment_id,OLD.student_id);
END;

-- assignment_published_feedback: separately versioned document reference set; no writes when unchanged.
ALTER TABLE assignment_response_blobs ADD COLUMN published_asset_set_signature BLOB;
ALTER TABLE assignment_response_blobs ADD COLUMN published_asset_set_pending_ids TEXT;
CREATE TRIGGER media_ref_assignment_published_feedback_insert AFTER INSERT ON assignment_response_blobs
WHEN NEW.published_asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='assignment_published_feedback' AND source_id=json_array(NEW.assignment_id,NEW.student_id)
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.published_asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'assignment_published_feedback',json_array(NEW.assignment_id,NEW.student_id),j.value FROM json_each(NEW.published_asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='assignment_published_feedback' AND source_id=json_array(NEW.assignment_id,NEW.student_id) AND asset_id=j.value);
  UPDATE assignment_response_blobs SET published_asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='assignment_published_feedback' AND source_id=json_array(NEW.assignment_id,NEW.student_id))=json_array_length(NEW.published_asset_set_pending_ids)
    THEN NEW.published_asset_set_signature ELSE NULL END, published_asset_set_pending_ids=NULL WHERE assignment_id=NEW.assignment_id AND student_id=NEW.student_id;
END;
CREATE TRIGGER media_ref_assignment_published_feedback_update AFTER UPDATE OF published_asset_set_pending_ids ON assignment_response_blobs
WHEN NEW.published_asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='assignment_published_feedback' AND source_id=json_array(NEW.assignment_id,NEW.student_id)
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.published_asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'assignment_published_feedback',json_array(NEW.assignment_id,NEW.student_id),j.value FROM json_each(NEW.published_asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='assignment_published_feedback' AND source_id=json_array(NEW.assignment_id,NEW.student_id) AND asset_id=j.value);
  UPDATE assignment_response_blobs SET published_asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='assignment_published_feedback' AND source_id=json_array(NEW.assignment_id,NEW.student_id))=json_array_length(NEW.published_asset_set_pending_ids)
    THEN NEW.published_asset_set_signature ELSE NULL END, published_asset_set_pending_ids=NULL WHERE assignment_id=NEW.assignment_id AND student_id=NEW.student_id;
END;
CREATE TRIGGER media_ref_assignment_published_feedback_delete AFTER DELETE ON assignment_response_blobs
BEGIN
  DELETE FROM media_references WHERE source_type='assignment_published_feedback' AND source_id=json_array(OLD.assignment_id,OLD.student_id);
END;

-- lesson_teacher_comment: separately versioned document reference set; no writes when unchanged.
ALTER TABLE lesson_teacher_comment_blobs ADD COLUMN asset_set_signature BLOB;
ALTER TABLE lesson_teacher_comment_blobs ADD COLUMN asset_set_pending_ids TEXT;
CREATE TRIGGER media_ref_lesson_teacher_comment_insert AFTER INSERT ON lesson_teacher_comment_blobs
WHEN NEW.asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='lesson_teacher_comment' AND source_id=NEW.lesson_id
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.teacher_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.teacher_id) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'lesson_teacher_comment',NEW.lesson_id,j.value FROM json_each(NEW.asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.teacher_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.teacher_id) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='lesson_teacher_comment' AND source_id=NEW.lesson_id AND asset_id=j.value);
  UPDATE lesson_teacher_comment_blobs SET asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='lesson_teacher_comment' AND source_id=NEW.lesson_id)=json_array_length(NEW.asset_set_pending_ids)
    THEN NEW.asset_set_signature ELSE NULL END, asset_set_pending_ids=NULL WHERE lesson_id=NEW.lesson_id;
END;
CREATE TRIGGER media_ref_lesson_teacher_comment_update AFTER UPDATE OF asset_set_pending_ids ON lesson_teacher_comment_blobs
WHEN NEW.asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='lesson_teacher_comment' AND source_id=NEW.lesson_id
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.teacher_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.teacher_id) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'lesson_teacher_comment',NEW.lesson_id,j.value FROM json_each(NEW.asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.teacher_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.teacher_id) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='lesson_teacher_comment' AND source_id=NEW.lesson_id AND asset_id=j.value);
  UPDATE lesson_teacher_comment_blobs SET asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='lesson_teacher_comment' AND source_id=NEW.lesson_id)=json_array_length(NEW.asset_set_pending_ids)
    THEN NEW.asset_set_signature ELSE NULL END, asset_set_pending_ids=NULL WHERE lesson_id=NEW.lesson_id;
END;
CREATE TRIGGER media_ref_lesson_teacher_comment_delete AFTER DELETE ON lesson_teacher_comment_blobs
BEGIN
  DELETE FROM media_references WHERE source_type='lesson_teacher_comment' AND source_id=OLD.lesson_id;
END;

-- lesson_student_comment: separately versioned document reference set; no writes when unchanged.
ALTER TABLE lesson_student_comment_blobs ADD COLUMN asset_set_signature BLOB;
ALTER TABLE lesson_student_comment_blobs ADD COLUMN asset_set_pending_ids TEXT;
CREATE TRIGGER media_ref_lesson_student_comment_insert AFTER INSERT ON lesson_student_comment_blobs
WHEN NEW.asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='lesson_student_comment' AND source_id=json_array(NEW.lesson_id,NEW.student_id)
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.student_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.student_id) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'lesson_student_comment',json_array(NEW.lesson_id,NEW.student_id),j.value FROM json_each(NEW.asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.student_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.student_id) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='lesson_student_comment' AND source_id=json_array(NEW.lesson_id,NEW.student_id) AND asset_id=j.value);
  UPDATE lesson_student_comment_blobs SET asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='lesson_student_comment' AND source_id=json_array(NEW.lesson_id,NEW.student_id))=json_array_length(NEW.asset_set_pending_ids)
    THEN NEW.asset_set_signature ELSE NULL END, asset_set_pending_ids=NULL WHERE lesson_id=NEW.lesson_id AND student_id=NEW.student_id;
END;
CREATE TRIGGER media_ref_lesson_student_comment_update AFTER UPDATE OF asset_set_pending_ids ON lesson_student_comment_blobs
WHEN NEW.asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='lesson_student_comment' AND source_id=json_array(NEW.lesson_id,NEW.student_id)
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.student_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.student_id) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'lesson_student_comment',json_array(NEW.lesson_id,NEW.student_id),j.value FROM json_each(NEW.asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.student_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.student_id) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='lesson_student_comment' AND source_id=json_array(NEW.lesson_id,NEW.student_id) AND asset_id=j.value);
  UPDATE lesson_student_comment_blobs SET asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='lesson_student_comment' AND source_id=json_array(NEW.lesson_id,NEW.student_id))=json_array_length(NEW.asset_set_pending_ids)
    THEN NEW.asset_set_signature ELSE NULL END, asset_set_pending_ids=NULL WHERE lesson_id=NEW.lesson_id AND student_id=NEW.student_id;
END;
CREATE TRIGGER media_ref_lesson_student_comment_delete AFTER DELETE ON lesson_student_comment_blobs
BEGIN
  DELETE FROM media_references WHERE source_type='lesson_student_comment' AND source_id=json_array(OLD.lesson_id,OLD.student_id);
END;

-- lesson_teacher_reply: separately versioned document reference set; no writes when unchanged.
ALTER TABLE lesson_student_comment_blobs ADD COLUMN teacher_asset_set_signature BLOB;
ALTER TABLE lesson_student_comment_blobs ADD COLUMN teacher_asset_set_pending_ids TEXT;
CREATE TRIGGER media_ref_lesson_teacher_reply_insert AFTER INSERT ON lesson_student_comment_blobs
WHEN NEW.teacher_asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='lesson_teacher_reply' AND source_id=json_array(NEW.lesson_id,NEW.student_id)
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.teacher_asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'lesson_teacher_reply',json_array(NEW.lesson_id,NEW.student_id),j.value FROM json_each(NEW.teacher_asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='lesson_teacher_reply' AND source_id=json_array(NEW.lesson_id,NEW.student_id) AND asset_id=j.value);
  UPDATE lesson_student_comment_blobs SET teacher_asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='lesson_teacher_reply' AND source_id=json_array(NEW.lesson_id,NEW.student_id))=json_array_length(NEW.teacher_asset_set_pending_ids)
    THEN NEW.teacher_asset_set_signature ELSE NULL END, teacher_asset_set_pending_ids=NULL WHERE lesson_id=NEW.lesson_id AND student_id=NEW.student_id;
END;
CREATE TRIGGER media_ref_lesson_teacher_reply_update AFTER UPDATE OF teacher_asset_set_pending_ids ON lesson_student_comment_blobs
WHEN NEW.teacher_asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='lesson_teacher_reply' AND source_id=json_array(NEW.lesson_id,NEW.student_id)
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.teacher_asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'lesson_teacher_reply',json_array(NEW.lesson_id,NEW.student_id),j.value FROM json_each(NEW.teacher_asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=(SELECT teacher_id FROM class_blobs WHERE class_id=NEW.class_id)) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='lesson_teacher_reply' AND source_id=json_array(NEW.lesson_id,NEW.student_id) AND asset_id=j.value);
  UPDATE lesson_student_comment_blobs SET teacher_asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='lesson_teacher_reply' AND source_id=json_array(NEW.lesson_id,NEW.student_id))=json_array_length(NEW.teacher_asset_set_pending_ids)
    THEN NEW.teacher_asset_set_signature ELSE NULL END, teacher_asset_set_pending_ids=NULL WHERE lesson_id=NEW.lesson_id AND student_id=NEW.student_id;
END;
CREATE TRIGGER media_ref_lesson_teacher_reply_delete AFTER DELETE ON lesson_student_comment_blobs
BEGIN
  DELETE FROM media_references WHERE source_type='lesson_teacher_reply' AND source_id=json_array(OLD.lesson_id,OLD.student_id);
END;
