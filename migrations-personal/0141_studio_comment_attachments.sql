-- The compressed discussion BLOB and its published attachment index are updated
-- in the same revision-guarded statement. No BLOB scan is needed for downloads.
ALTER TABLE lesson_teacher_comment_blobs ADD COLUMN published_attachment_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE lesson_student_comment_blobs ADD COLUMN student_attachment_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE lesson_student_comment_blobs ADD COLUMN reply_attachment_ids TEXT NOT NULL DEFAULT '[]';

CREATE TABLE lesson_comment_attachment_refs (
  asset_id TEXT NOT NULL,
  class_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('teacher','student','reply')),
  student_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(asset_id,class_id,lesson_id,scope,student_id)
);
CREATE INDEX lesson_comment_attachment_scope
  ON lesson_comment_attachment_refs(class_id,lesson_id,scope,student_id);

CREATE TRIGGER studio_attachment_teacher_insert AFTER INSERT ON lesson_teacher_comment_blobs
WHEN NEW.published_attachment_ids<>'[]'
BEGIN
  DELETE FROM lesson_comment_attachment_refs WHERE class_id=NEW.class_id AND lesson_id=NEW.lesson_id AND scope='teacher' AND student_id=''
    AND asset_id NOT IN (SELECT value FROM json_each(NEW.published_attachment_ids));
  INSERT OR IGNORE INTO lesson_comment_attachment_refs(asset_id,class_id,lesson_id,scope,student_id)
    SELECT value,NEW.class_id,NEW.lesson_id,'teacher',''
    FROM json_each(NEW.published_attachment_ids);
END;
CREATE TRIGGER studio_attachment_teacher_update AFTER UPDATE OF published_attachment_ids ON lesson_teacher_comment_blobs
WHEN NEW.published_attachment_ids IS NOT OLD.published_attachment_ids
BEGIN
  DELETE FROM lesson_comment_attachment_refs WHERE class_id=NEW.class_id AND lesson_id=NEW.lesson_id AND scope='teacher' AND student_id=''
    AND asset_id NOT IN (SELECT value FROM json_each(NEW.published_attachment_ids));
  INSERT OR IGNORE INTO lesson_comment_attachment_refs(asset_id,class_id,lesson_id,scope,student_id)
    SELECT value,NEW.class_id,NEW.lesson_id,'teacher',''
    FROM json_each(NEW.published_attachment_ids);
END;

CREATE TRIGGER studio_attachment_student_insert AFTER INSERT ON lesson_student_comment_blobs
WHEN NEW.student_attachment_ids<>'[]'
BEGIN
  DELETE FROM lesson_comment_attachment_refs WHERE class_id=NEW.class_id AND lesson_id=NEW.lesson_id AND scope='student' AND student_id=NEW.student_id
    AND asset_id NOT IN (SELECT value FROM json_each(NEW.student_attachment_ids));
  INSERT OR IGNORE INTO lesson_comment_attachment_refs(asset_id,class_id,lesson_id,scope,student_id)
    SELECT value,NEW.class_id,NEW.lesson_id,'student',NEW.student_id
    FROM json_each(NEW.student_attachment_ids);
END;
CREATE TRIGGER studio_attachment_student_update AFTER UPDATE OF student_attachment_ids ON lesson_student_comment_blobs
WHEN NEW.student_attachment_ids IS NOT OLD.student_attachment_ids
BEGIN
  DELETE FROM lesson_comment_attachment_refs WHERE class_id=NEW.class_id AND lesson_id=NEW.lesson_id AND scope='student' AND student_id=NEW.student_id
    AND asset_id NOT IN (SELECT value FROM json_each(NEW.student_attachment_ids));
  INSERT OR IGNORE INTO lesson_comment_attachment_refs(asset_id,class_id,lesson_id,scope,student_id)
    SELECT value,NEW.class_id,NEW.lesson_id,'student',NEW.student_id
    FROM json_each(NEW.student_attachment_ids);
END;

CREATE TRIGGER studio_attachment_reply_insert AFTER INSERT ON lesson_student_comment_blobs
WHEN NEW.reply_attachment_ids<>'[]'
BEGIN
  DELETE FROM lesson_comment_attachment_refs WHERE class_id=NEW.class_id AND lesson_id=NEW.lesson_id AND scope='reply' AND student_id=NEW.student_id
    AND asset_id NOT IN (SELECT value FROM json_each(NEW.reply_attachment_ids));
  INSERT OR IGNORE INTO lesson_comment_attachment_refs(asset_id,class_id,lesson_id,scope,student_id)
    SELECT value,NEW.class_id,NEW.lesson_id,'reply',NEW.student_id
    FROM json_each(NEW.reply_attachment_ids);
END;
CREATE TRIGGER studio_attachment_reply_update AFTER UPDATE OF reply_attachment_ids ON lesson_student_comment_blobs
WHEN NEW.reply_attachment_ids IS NOT OLD.reply_attachment_ids
BEGIN
  DELETE FROM lesson_comment_attachment_refs WHERE class_id=NEW.class_id AND lesson_id=NEW.lesson_id AND scope='reply' AND student_id=NEW.student_id
    AND asset_id NOT IN (SELECT value FROM json_each(NEW.reply_attachment_ids));
  INSERT OR IGNORE INTO lesson_comment_attachment_refs(asset_id,class_id,lesson_id,scope,student_id)
    SELECT value,NEW.class_id,NEW.lesson_id,'reply',NEW.student_id
    FROM json_each(NEW.reply_attachment_ids);
END;

CREATE TRIGGER studio_attachment_teacher_delete AFTER DELETE ON lesson_teacher_comment_blobs
BEGIN
  DELETE FROM lesson_comment_attachment_refs WHERE class_id=OLD.class_id AND lesson_id=OLD.lesson_id AND scope='teacher';
END;
CREATE TRIGGER studio_attachment_student_delete AFTER DELETE ON lesson_student_comment_blobs
BEGIN
  DELETE FROM lesson_comment_attachment_refs WHERE class_id=OLD.class_id AND lesson_id=OLD.lesson_id AND student_id=OLD.student_id AND scope IN ('student','reply');
END;
