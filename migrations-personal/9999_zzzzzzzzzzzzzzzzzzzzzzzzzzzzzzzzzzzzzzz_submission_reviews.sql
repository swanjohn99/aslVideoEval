-- 0137 already counts students with published discussion comments. The
-- complementary set consists of submitted responses without such a thread.
-- A legacy NULL count stays in 0137's unknown bucket until first inspection.
CREATE VIEW submission_only_reviews AS
SELECT r.class_id,r.assignment_id,r.student_id,t.reviewed_at
FROM assignment_response_blobs r
LEFT JOIN lesson_student_comment_blobs t ON t.lesson_id=r.assignment_id
  AND t.class_id=r.class_id AND t.student_id=r.student_id
WHERE r.submitted_at IS NOT NULL AND (t.student_id IS NULL OR t.published_comment_count=0);

-- Share the existing [pending, reviewed, unknown] tuple. This write-only
-- interface applies deltas without scanning a roster for each review.
CREATE VIEW submission_review_delta(class_id,item,pending,reviewed) AS SELECT NULL,NULL,0,0 WHERE 0;
CREATE TRIGGER apply_submission_review_delta INSTEAD OF INSERT ON submission_review_delta
WHEN NEW.pending<>0 OR NEW.reviewed<>0
BEGIN
  INSERT INTO class_comment_review_activity(class_id,activity_json)
  VALUES(NEW.class_id,json_object(NEW.item,json_array(NEW.pending,NEW.reviewed,0)))
  ON CONFLICT(class_id) DO UPDATE SET activity_json=json_set(activity_json,'$.'||json_quote(NEW.item),
    json_array(coalesce(json_extract(activity_json,'$.'||json_quote(NEW.item)||'[0]'),0)+NEW.pending,
               coalesce(json_extract(activity_json,'$.'||json_quote(NEW.item)||'[1]'),0)+NEW.reviewed,
               coalesce(json_extract(activity_json,'$.'||json_quote(NEW.item)||'[2]'),0)));
END;

INSERT INTO submission_review_delta
SELECT class_id,assignment_id,count(*)-count(reviewed_at),count(reviewed_at)
FROM submission_only_reviews GROUP BY class_id,assignment_id;

-- Move a submission between the two sets as a discussion appears, changes
-- visibility or is removed. A missing thread has no review timestamp.
CREATE TRIGGER submission_thread_insert AFTER INSERT ON lesson_student_comment_blobs
WHEN EXISTS (SELECT 1 FROM assignment_response_blobs WHERE assignment_id=NEW.lesson_id
  AND student_id=NEW.student_id AND class_id=NEW.class_id AND submitted_at IS NOT NULL)
BEGIN
  INSERT INTO submission_review_delta VALUES(NEW.class_id,NEW.lesson_id,
    (NEW.published_comment_count IS 0 AND NEW.reviewed_at IS NULL)-1,
    NEW.published_comment_count IS 0 AND NEW.reviewed_at IS NOT NULL);
END;
CREATE TRIGGER submission_thread_update AFTER UPDATE OF published_comment_count,reviewed_at ON lesson_student_comment_blobs
WHEN (OLD.published_comment_count IS 0 OR NEW.published_comment_count IS 0)
  AND EXISTS (SELECT 1 FROM assignment_response_blobs WHERE assignment_id=NEW.lesson_id
    AND student_id=NEW.student_id AND class_id=NEW.class_id AND submitted_at IS NOT NULL)
BEGIN
  INSERT INTO submission_review_delta VALUES(NEW.class_id,NEW.lesson_id,
    (NEW.published_comment_count IS 0 AND NEW.reviewed_at IS NULL)-(OLD.published_comment_count IS 0 AND OLD.reviewed_at IS NULL),
    (NEW.published_comment_count IS 0 AND NEW.reviewed_at IS NOT NULL)-(OLD.published_comment_count IS 0 AND OLD.reviewed_at IS NOT NULL));
END;
CREATE TRIGGER submission_thread_delete AFTER DELETE ON lesson_student_comment_blobs
WHEN EXISTS (SELECT 1 FROM assignment_response_blobs WHERE assignment_id=OLD.lesson_id
  AND student_id=OLD.student_id AND class_id=OLD.class_id AND submitted_at IS NOT NULL)
BEGIN
  INSERT INTO submission_review_delta VALUES(OLD.class_id,OLD.lesson_id,
    1-(OLD.published_comment_count IS 0 AND OLD.reviewed_at IS NULL),
    -(OLD.published_comment_count IS 0 AND OLD.reviewed_at IS NOT NULL));
END;

CREATE TRIGGER submission_review_insert AFTER INSERT ON assignment_response_blobs
WHEN NEW.submitted_at IS NOT NULL
BEGIN
  INSERT INTO submission_review_delta
    SELECT class_id,assignment_id,reviewed_at IS NULL,reviewed_at IS NOT NULL
    FROM submission_only_reviews WHERE assignment_id=NEW.assignment_id AND student_id=NEW.student_id;
  UPDATE lesson_student_comment_blobs SET reviewed_at=NULL
    WHERE lesson_id=NEW.assignment_id AND student_id=NEW.student_id AND class_id=NEW.class_id AND reviewed_at<=NEW.submitted_at;
END;
CREATE TRIGGER submission_review_update AFTER UPDATE OF submitted_at,student_revision ON assignment_response_blobs
WHEN NEW.submitted_at IS NOT NULL AND (OLD.submitted_at IS NOT NEW.submitted_at OR OLD.student_revision<>NEW.student_revision)
BEGIN
  INSERT INTO submission_review_delta
    SELECT class_id,assignment_id,reviewed_at IS NULL,reviewed_at IS NOT NULL
    FROM submission_only_reviews WHERE OLD.submitted_at IS NULL AND assignment_id=NEW.assignment_id AND student_id=NEW.student_id;
  UPDATE lesson_student_comment_blobs SET reviewed_at=NULL
    WHERE lesson_id=NEW.assignment_id AND student_id=NEW.student_id AND class_id=NEW.class_id AND reviewed_at<=NEW.submitted_at;
END;
CREATE TRIGGER submission_review_delete AFTER DELETE ON assignment_response_blobs
WHEN OLD.submitted_at IS NOT NULL
BEGIN
  INSERT INTO submission_review_delta
    SELECT OLD.class_id,OLD.assignment_id,-(t.reviewed_at IS NULL),-(t.reviewed_at IS NOT NULL)
    FROM (SELECT 1) LEFT JOIN lesson_student_comment_blobs t ON t.lesson_id=OLD.assignment_id
      AND t.student_id=OLD.student_id AND t.class_id=OLD.class_id
    WHERE t.student_id IS NULL OR t.published_comment_count=0;
END;
