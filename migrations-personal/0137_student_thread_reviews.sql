-- Student-thread review is teacher-owned metadata, independent of feedback and grading.
-- NULL published count means a pre-migration compressed thread has not been inspected yet.
ALTER TABLE lesson_student_comment_blobs ADD COLUMN published_comment_count INTEGER;
ALTER TABLE lesson_student_comment_blobs ADD COLUMN published_comment_signature TEXT;
ALTER TABLE lesson_student_comment_blobs ADD COLUMN reviewed_at INTEGER;

CREATE TABLE class_comment_review_activity (
  class_id TEXT PRIMARY KEY,
  activity_json TEXT NOT NULL DEFAULT '{}'
);
-- [pending, reviewed, unknown legacy threads]; no decompression or BLOB reads during list sync.
INSERT INTO class_comment_review_activity(class_id,activity_json)
SELECT class_id,json_group_object(lesson_id,json_array(0,0,thread_count))
FROM (SELECT class_id,lesson_id,COUNT(*) AS thread_count FROM lesson_student_comment_blobs GROUP BY class_id,lesson_id)
GROUP BY class_id;

CREATE TRIGGER comment_review_activity_insert
AFTER INSERT ON lesson_student_comment_blobs
BEGIN
  INSERT INTO class_comment_review_activity(class_id,activity_json)
  VALUES(NEW.class_id,json_object(NEW.lesson_id,json_array(CASE WHEN NEW.published_comment_count>0 AND NEW.reviewed_at IS NULL THEN 1 ELSE 0 END,CASE WHEN NEW.published_comment_count>0 AND NEW.reviewed_at IS NOT NULL THEN 1 ELSE 0 END,CASE WHEN NEW.published_comment_count IS NULL THEN 1 ELSE 0 END)))
  ON CONFLICT(class_id) DO UPDATE SET activity_json=json_set(class_comment_review_activity.activity_json,'$.' || json_quote(NEW.lesson_id),json_array(MAX(0,COALESCE(json_extract(class_comment_review_activity.activity_json,('$.' || json_quote(NEW.lesson_id)) || '[0]'),0) + (CASE WHEN NEW.published_comment_count>0 AND NEW.reviewed_at IS NULL THEN 1 ELSE 0 END)),
    MAX(0,COALESCE(json_extract(class_comment_review_activity.activity_json,('$.' || json_quote(NEW.lesson_id)) || '[1]'),0) + (CASE WHEN NEW.published_comment_count>0 AND NEW.reviewed_at IS NOT NULL THEN 1 ELSE 0 END)),
    MAX(0,COALESCE(json_extract(class_comment_review_activity.activity_json,('$.' || json_quote(NEW.lesson_id)) || '[2]'),0) + (CASE WHEN NEW.published_comment_count IS NULL THEN 1 ELSE 0 END))));
END;

CREATE TRIGGER comment_review_activity_update
AFTER UPDATE OF published_comment_count,reviewed_at ON lesson_student_comment_blobs
WHEN OLD.published_comment_count IS NOT NEW.published_comment_count OR (OLD.reviewed_at IS NULL) <> (NEW.reviewed_at IS NULL)
BEGIN
  INSERT INTO class_comment_review_activity(class_id,activity_json)
  VALUES(NEW.class_id,json_object(NEW.lesson_id,json_array(CASE WHEN NEW.published_comment_count>0 AND NEW.reviewed_at IS NULL THEN 1 ELSE 0 END,CASE WHEN NEW.published_comment_count>0 AND NEW.reviewed_at IS NOT NULL THEN 1 ELSE 0 END,CASE WHEN NEW.published_comment_count IS NULL THEN 1 ELSE 0 END)))
  ON CONFLICT(class_id) DO UPDATE SET activity_json=json_set(class_comment_review_activity.activity_json,'$.' || json_quote(NEW.lesson_id),json_array(MAX(0,COALESCE(json_extract(class_comment_review_activity.activity_json,('$.' || json_quote(NEW.lesson_id)) || '[0]'),0) + (CASE WHEN NEW.published_comment_count>0 AND NEW.reviewed_at IS NULL THEN 1 ELSE 0 END) - (CASE WHEN OLD.published_comment_count>0 AND OLD.reviewed_at IS NULL THEN 1 ELSE 0 END)),
    MAX(0,COALESCE(json_extract(class_comment_review_activity.activity_json,('$.' || json_quote(NEW.lesson_id)) || '[1]'),0) + (CASE WHEN NEW.published_comment_count>0 AND NEW.reviewed_at IS NOT NULL THEN 1 ELSE 0 END) - (CASE WHEN OLD.published_comment_count>0 AND OLD.reviewed_at IS NOT NULL THEN 1 ELSE 0 END)),
    MAX(0,COALESCE(json_extract(class_comment_review_activity.activity_json,('$.' || json_quote(NEW.lesson_id)) || '[2]'),0) + (CASE WHEN NEW.published_comment_count IS NULL THEN 1 ELSE 0 END) - (CASE WHEN OLD.published_comment_count IS NULL THEN 1 ELSE 0 END))));
END;

CREATE TRIGGER comment_review_activity_delete
AFTER DELETE ON lesson_student_comment_blobs
BEGIN
  INSERT INTO class_comment_review_activity(class_id,activity_json)
  VALUES(OLD.class_id,json_object(OLD.lesson_id,json_array(0,0,0)))
  ON CONFLICT(class_id) DO UPDATE SET activity_json=json_set(class_comment_review_activity.activity_json,'$.' || json_quote(OLD.lesson_id),json_array(MAX(0,COALESCE(json_extract(class_comment_review_activity.activity_json,('$.' || json_quote(OLD.lesson_id)) || '[0]'),0) - (CASE WHEN OLD.published_comment_count>0 AND OLD.reviewed_at IS NULL THEN 1 ELSE 0 END)),
    MAX(0,COALESCE(json_extract(class_comment_review_activity.activity_json,('$.' || json_quote(OLD.lesson_id)) || '[1]'),0) - (CASE WHEN OLD.published_comment_count>0 AND OLD.reviewed_at IS NOT NULL THEN 1 ELSE 0 END)),
    MAX(0,COALESCE(json_extract(class_comment_review_activity.activity_json,('$.' || json_quote(OLD.lesson_id)) || '[2]'),0) - (CASE WHEN OLD.published_comment_count IS NULL THEN 1 ELSE 0 END))));
END;

-- Same revision contract as archived assignment activity.
CREATE TABLE IF NOT EXISTS teacher_sync_revisions (
  teacher_id TEXT PRIMARY KEY,
  assets_revision INTEGER NOT NULL DEFAULT 0,
  inactive_classes_revision INTEGER NOT NULL DEFAULT 0
);
CREATE TRIGGER comment_review_inactive_insert AFTER INSERT ON class_comment_review_activity
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,inactive_classes_revision)
  SELECT teacher_id,0,1 FROM class_blobs WHERE class_id=NEW.class_id AND active=0
  ON CONFLICT(teacher_id) DO UPDATE SET inactive_classes_revision=inactive_classes_revision+1;
END;
CREATE TRIGGER comment_review_inactive_update AFTER UPDATE ON class_comment_review_activity
WHEN OLD.activity_json IS NOT NEW.activity_json
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,inactive_classes_revision)
  SELECT teacher_id,0,1 FROM class_blobs WHERE class_id=NEW.class_id AND active=0
  ON CONFLICT(teacher_id) DO UPDATE SET inactive_classes_revision=inactive_classes_revision+1;
END;
INSERT INTO teacher_sync_revisions(teacher_id,assets_revision,inactive_classes_revision)
SELECT DISTINCT b.teacher_id,0,1 FROM class_blobs b JOIN class_comment_review_activity a ON a.class_id=b.class_id WHERE b.active=0
ON CONFLICT(teacher_id) DO UPDATE SET inactive_classes_revision=inactive_classes_revision+1;
