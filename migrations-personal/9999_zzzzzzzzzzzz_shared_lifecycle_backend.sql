-- Shared lifecycle final-graph validation; activation remains unchanged.
CREATE TABLE content_schedule_guards(class_id TEXT PRIMARY KEY REFERENCES classes(id),token TEXT NOT NULL UNIQUE);

DROP TRIGGER validate_class_schedule_descendants;

CREATE TRIGGER validate_class_schedule_descendants BEFORE UPDATE OF starts_at,ends_at ON classes
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=0 AND (NEW.starts_at IS NOT OLD.starts_at OR NEW.ends_at IS NOT OLD.ends_at )
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM units u WHERE u.class_id=NEW.id AND (u.starts_at IS NOT NULL AND (u.starts_at<COALESCE(NEW.starts_at,0) OR (NEW.ends_at IS NOT NULL AND u.starts_at>=NEW.ends_at))))
    OR EXISTS(SELECT 1 FROM unit_lessons l JOIN units u ON u.id=l.unit_id WHERE u.class_id=NEW.id AND l.archived_at IS NULL AND l.hidden=0 AND (l.starts_at IS NOT NULL AND (l.starts_at<COALESCE(NULLIF(MAX(COALESCE(NEW.starts_at,0),COALESCE(u.starts_at,0)),0),0) OR (NEW.ends_at IS NOT NULL AND l.starts_at>=NEW.ends_at))))
    OR EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id WHERE u.class_id=NEW.id AND a.archived_at IS NULL AND ((a.schedule_starts_at IS NOT NULL AND (a.schedule_starts_at<COALESCE(NULLIF(MAX(COALESCE(NEW.starts_at,0),COALESCE(u.starts_at,0)),0),0) OR (NEW.ends_at IS NOT NULL AND a.schedule_starts_at>=NEW.ends_at))) OR (a.closes_at IS NOT NULL AND (a.closes_at<=COALESCE(NULLIF(MAX(COALESCE(NEW.starts_at,0),COALESCE(u.starts_at,0)),0),0) OR (NEW.ends_at IS NOT NULL AND a.closes_at>NEW.ends_at))) OR (COALESCE(a.schedule_starts_at,NULLIF(MAX(COALESCE(NEW.starts_at,0),COALESCE(u.starts_at,0)),0)) IS NOT NULL AND COALESCE(a.closes_at,NEW.ends_at) IS NOT NULL AND COALESCE(a.schedule_starts_at,NULLIF(MAX(COALESCE(NEW.starts_at,0),COALESCE(u.starts_at,0)),0))>=COALESCE(a.closes_at,NEW.ends_at)) OR (a.release_at IS NOT NULL AND (a.release_at=-1 OR a.schedule_starts_at IS NOT NULL) AND (COALESCE(a.schedule_starts_at,NULLIF(MAX(COALESCE(NEW.starts_at,0),COALESCE(u.starts_at,0)),0)) IS NULL OR COALESCE(a.closes_at,NEW.ends_at) IS NULL))))
    THEN RAISE(ABORT,'Class schedule conflicts with a child schedule') END;
END;

DROP TRIGGER validate_unit_schedule_descendants;

CREATE TRIGGER validate_unit_schedule_descendants BEFORE UPDATE OF starts_at ON units
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=0 AND (NEW.starts_at IS NOT OLD.starts_at )
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM classes c WHERE c.id=NEW.class_id AND (NEW.starts_at IS NOT NULL AND (NEW.starts_at<COALESCE(c.starts_at,0) OR (c.ends_at IS NOT NULL AND NEW.starts_at>=c.ends_at))))
    OR EXISTS(SELECT 1 FROM unit_lessons l JOIN classes c ON c.id=NEW.class_id WHERE l.unit_id=NEW.id AND l.hidden=0 AND l.archived_at IS NULL AND (l.starts_at IS NOT NULL AND (l.starts_at<COALESCE(NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(NEW.starts_at,0)),0),0) OR (c.ends_at IS NOT NULL AND l.starts_at>=c.ends_at))))
    OR EXISTS(SELECT 1 FROM assignments a JOIN classes c ON c.id=NEW.class_id WHERE a.unit_id=NEW.id AND a.archived_at IS NULL AND ((a.schedule_starts_at IS NOT NULL AND (a.schedule_starts_at<COALESCE(NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(NEW.starts_at,0)),0),0) OR (c.ends_at IS NOT NULL AND a.schedule_starts_at>=c.ends_at))) OR (a.closes_at IS NOT NULL AND (a.closes_at<=COALESCE(NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(NEW.starts_at,0)),0),0) OR (c.ends_at IS NOT NULL AND a.closes_at>c.ends_at))) OR (COALESCE(a.schedule_starts_at,NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(NEW.starts_at,0)),0)) IS NOT NULL AND COALESCE(a.closes_at,c.ends_at) IS NOT NULL AND COALESCE(a.schedule_starts_at,NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(NEW.starts_at,0)),0))>=COALESCE(a.closes_at,c.ends_at)) OR (a.release_at IS NOT NULL AND (a.release_at=-1 OR a.schedule_starts_at IS NOT NULL) AND (COALESCE(a.schedule_starts_at,NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(NEW.starts_at,0)),0)) IS NULL OR COALESCE(a.closes_at,c.ends_at) IS NULL))))
    THEN RAISE(ABORT,'Unit schedule conflicts with its parent or a child schedule') END;
END;

DROP TRIGGER validate_lesson_schedule_update;

CREATE TRIGGER validate_lesson_schedule_update BEFORE UPDATE OF starts_at ON unit_lessons
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=0 AND (NEW.starts_at IS NOT OLD.starts_at )
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=NEW.unit_id AND (NEW.starts_at IS NOT NULL AND (NEW.starts_at<COALESCE(NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0)),0),0) OR (c.ends_at IS NOT NULL AND NEW.starts_at>=c.ends_at))))
    THEN RAISE(ABORT,'Lesson schedule is outside its parent schedule') END;
END;

DROP TRIGGER validate_lesson_schedule_insert;

CREATE TRIGGER validate_lesson_schedule_insert BEFORE INSERT ON unit_lessons
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=0 AND (NEW.starts_at IS NOT NULL )
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=NEW.unit_id AND (NEW.starts_at IS NOT NULL AND (NEW.starts_at<COALESCE(NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0)),0),0) OR (c.ends_at IS NOT NULL AND NEW.starts_at>=c.ends_at))))
    THEN RAISE(ABORT,'Lesson schedule is outside its parent schedule') END;
END;

DROP TRIGGER validate_assignment_schedule_update;

CREATE TRIGGER validate_assignment_schedule_update BEFORE UPDATE OF schedule_starts_at,closes_at,release_at ON assignments
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=0 AND (NEW.schedule_starts_at IS NOT OLD.schedule_starts_at OR NEW.closes_at IS NOT OLD.closes_at OR NEW.release_at IS NOT OLD.release_at )
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=NEW.unit_id AND ((NEW.schedule_starts_at IS NOT NULL AND (NEW.schedule_starts_at<COALESCE(NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0)),0),0) OR (c.ends_at IS NOT NULL AND NEW.schedule_starts_at>=c.ends_at))) OR (NEW.closes_at IS NOT NULL AND (NEW.closes_at<=COALESCE(NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0)),0),0) OR (c.ends_at IS NOT NULL AND NEW.closes_at>c.ends_at))) OR (COALESCE(NEW.schedule_starts_at,NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0)),0)) IS NOT NULL AND COALESCE(NEW.closes_at,c.ends_at) IS NOT NULL AND COALESCE(NEW.schedule_starts_at,NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0)),0))>=COALESCE(NEW.closes_at,c.ends_at)) OR (NEW.release_at IS NOT NULL AND (NEW.release_at=-1 OR NEW.schedule_starts_at IS NOT NULL) AND (COALESCE(NEW.schedule_starts_at,NULLIF(MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0)),0)) IS NULL OR COALESCE(NEW.closes_at,c.ends_at) IS NULL))))
    THEN RAISE(ABORT,'Assignment schedule is outside its parent schedule') END;
END;

CREATE VIEW content_schedule_nodes AS
SELECT id AS class_id,'class' AS kind,id,NULL AS parent_id,starts_at,ends_at,deleted_at,NULL AS archived_at,0 AS hidden FROM classes
UNION ALL SELECT class_id,'unit',id,class_id,starts_at,ends_at,deleted_at,NULL,0 FROM units
UNION ALL SELECT u.class_id,'lesson',l.id,l.unit_id,l.starts_at,l.ends_at,l.deleted_at,l.archived_at,l.hidden FROM unit_lessons l JOIN units u ON u.id=l.unit_id
UNION ALL SELECT u.class_id,'assignment',a.id,a.unit_id,a.schedule_starts_at,a.closes_at,a.deleted_at,a.archived_at,0 FROM assignments a JOIN units u ON u.id=a.unit_id;
CREATE VIEW content_schedule_conflicts AS
WITH RECURSIVE ancestry(class_id,kind,id,parent_id,starts_at,ends_at,ancestor_kind,ancestor_id,ancestor_parent,ancestor_start,ancestor_end) AS (
 SELECT n.class_id,n.kind,n.id,n.parent_id,n.starts_at,n.ends_at,p.kind,p.id,p.parent_id,p.starts_at,p.ends_at
 FROM content_schedule_nodes n JOIN content_schedule_nodes p ON p.class_id=n.class_id AND p.id=n.parent_id AND p.kind=CASE WHEN n.kind='unit' THEN 'class' ELSE 'unit' END
 WHERE n.deleted_at IS NULL AND n.archived_at IS NULL AND n.hidden=0
 UNION ALL
 SELECT a.class_id,a.kind,a.id,a.parent_id,a.starts_at,a.ends_at,p.kind,p.id,p.parent_id,p.starts_at,p.ends_at
 FROM ancestry a JOIN content_schedule_nodes p ON p.class_id=a.class_id AND p.kind='class' AND a.ancestor_kind='unit' AND p.id=a.ancestor_parent
)
SELECT class_id,kind,id FROM content_schedule_nodes WHERE deleted_at IS NULL AND archived_at IS NULL AND hidden=0 AND starts_at>=ends_at
UNION
SELECT class_id,kind,id FROM ancestry WHERE starts_at<ancestor_start OR starts_at>=ancestor_end OR ends_at<=ancestor_start;
CREATE TRIGGER content_schedule_guard_remove BEFORE DELETE ON content_schedule_guards BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_conflicts WHERE class_id=OLD.class_id);
END;

CREATE TRIGGER classes_final_schedule_insert AFTER INSERT ON classes
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=NEW.id) BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_conflicts WHERE class_id=NEW.id);
END;

CREATE TRIGGER classes_final_schedule_update AFTER UPDATE OF starts_at,ends_at,deleted_at ON classes
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=NEW.id) BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_conflicts WHERE class_id=NEW.id);
END;

CREATE TRIGGER units_final_schedule_insert AFTER INSERT ON units
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=NEW.class_id) BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_conflicts WHERE class_id=NEW.class_id);
END;

CREATE TRIGGER units_final_schedule_update AFTER UPDATE OF class_id,starts_at,ends_at,deleted_at ON units
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=NEW.class_id) BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_conflicts WHERE class_id=NEW.class_id);
END;

CREATE TRIGGER unit_lessons_final_schedule_insert AFTER INSERT ON unit_lessons
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=(SELECT class_id FROM units WHERE id=NEW.unit_id)) BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_conflicts WHERE class_id=(SELECT class_id FROM units WHERE id=NEW.unit_id));
END;

CREATE TRIGGER unit_lessons_final_schedule_update AFTER UPDATE OF unit_id,starts_at,ends_at,deleted_at,archived_at,hidden ON unit_lessons
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=(SELECT class_id FROM units WHERE id=NEW.unit_id)) BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_conflicts WHERE class_id=(SELECT class_id FROM units WHERE id=NEW.unit_id));
END;

CREATE TRIGGER assignments_final_schedule_insert AFTER INSERT ON assignments
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=(SELECT class_id FROM units WHERE id=NEW.unit_id)) BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_conflicts WHERE class_id=(SELECT class_id FROM units WHERE id=NEW.unit_id));
END;

CREATE TRIGGER assignments_final_schedule_update AFTER UPDATE OF unit_id,schedule_starts_at,closes_at,deleted_at,archived_at ON assignments
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=(SELECT class_id FROM units WHERE id=NEW.unit_id)) BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_conflicts WHERE class_id=(SELECT class_id FROM units WHERE id=NEW.unit_id));
END;

CREATE TRIGGER classes_timezone_hierarchy AFTER UPDATE OF schedule_timezone,submission_deadline_time ON classes
WHEN NEW.schedule_timezone IS NOT OLD.schedule_timezone OR NEW.submission_deadline_time IS NOT OLD.submission_deadline_time BEGIN
 UPDATE classes SET lifecycle_revision=lifecycle_revision+1,hierarchy_revision=hierarchy_revision+1 WHERE id=NEW.id;
END;

DROP TRIGGER response_evaluation_complete;

CREATE TRIGGER response_evaluation_complete BEFORE INSERT ON media_replacement_locks WHEN NEW.destination_key LIKE 'submission:%' BEGIN
 SELECT RAISE(ABORT,'MISSING_REQUIRED_RESPONSE') WHERE EXISTS(
 SELECT 1 FROM assignment_response_components p JOIN effective_assignments a ON a.id=p.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
 WHERE NEW.destination_key='submission:'||p.assignment_id||':'||p.student_id AND (p.text_complete=0 OR p.video_complete=0 OR p.quiz_complete=0)
 AND EXISTS(SELECT 1 FROM assignment_student_targets t WHERE t.assignment_id=p.assignment_id AND t.student_id=p.student_id)
 AND CASE WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 THEN COALESCE(a.closes_at,9223372036854775807) ELSE MIN(COALESCE(a.closes_at,9223372036854775807),COALESCE(c.ends_at,9223372036854775807)) END>CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER));
END;


CREATE TRIGGER classes_lifecycle_no_delete BEFORE DELETE ON classes WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN SELECT RAISE(ABORT,'Use the content lifecycle Delete action'); END;

CREATE TRIGGER units_lifecycle_no_delete BEFORE DELETE ON units WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN SELECT RAISE(ABORT,'Use the content lifecycle Delete action'); END;

CREATE TRIGGER unit_lessons_lifecycle_no_delete BEFORE DELETE ON unit_lessons WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN SELECT RAISE(ABORT,'Use the content lifecycle Delete action'); END;

CREATE TRIGGER assignments_lifecycle_no_delete BEFORE DELETE ON assignments WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN SELECT RAISE(ABORT,'Use the content lifecycle Delete action'); END;

CREATE TRIGGER classes_lifecycle_creation AFTER INSERT ON classes WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN UPDATE classes SET publication_state='draft' WHERE id=NEW.id; END;

CREATE TRIGGER units_lifecycle_creation AFTER INSERT ON units WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN UPDATE units SET publication_state='draft',ends_at=(SELECT ends_at FROM classes WHERE id=NEW.class_id) WHERE id=NEW.id; END;

CREATE TRIGGER unit_lessons_lifecycle_creation AFTER INSERT ON unit_lessons WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN UPDATE unit_lessons SET publication_state='draft',ends_at=(SELECT ends_at FROM units WHERE id=NEW.unit_id) WHERE id=NEW.id; END;

CREATE TRIGGER assignments_lifecycle_creation AFTER INSERT ON assignments WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN UPDATE assignments SET publication_state='draft',release_at=NULL WHERE id=NEW.id; END;

CREATE TRIGGER unit_lesson_comments_lifecycle_participation BEFORE INSERT ON unit_lesson_comments WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND 1 BEGIN SELECT RAISE(ABORT,'PARTICIPATION_CLOSED') WHERE NOT EXISTS(SELECT 1 FROM unit_lessons l JOIN units u ON u.id=l.unit_id JOIN classes c ON c.id=u.class_id
WHERE l.id=NEW.lesson_id AND (c.owner_id=NEW.author_id OR (
l.publication_state='published' AND u.publication_state='published' AND c.publication_state='published'
AND l.deleted_at IS NULL AND u.deleted_at IS NULL AND c.deleted_at IS NULL AND l.archived_at IS NULL AND l.hidden=0
AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=NEW.author_id)
AND MAX(COALESCE(l.starts_at,0),COALESCE(u.starts_at,0),COALESCE(c.starts_at,0))<=CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)
AND MIN(COALESCE(l.ends_at,9223372036854775807),COALESCE(u.ends_at,9223372036854775807),COALESCE(c.ends_at,9223372036854775807))>CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)))); END;

CREATE TRIGGER uploads_lifecycle_participation BEFORE INSERT ON uploads WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NEW.kind='unit_comment' BEGIN SELECT RAISE(ABORT,'PARTICIPATION_CLOSED') WHERE NOT EXISTS(SELECT 1 FROM unit_lessons l JOIN units u ON u.id=l.unit_id JOIN classes c ON c.id=u.class_id
WHERE l.id=substr(NEW.feedback_video_id,8) AND (c.owner_id=NEW.owner_id OR (
l.publication_state='published' AND u.publication_state='published' AND c.publication_state='published'
AND l.deleted_at IS NULL AND u.deleted_at IS NULL AND c.deleted_at IS NULL AND l.archived_at IS NULL AND l.hidden=0
AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=NEW.owner_id)
AND MAX(COALESCE(l.starts_at,0),COALESCE(u.starts_at,0),COALESCE(c.starts_at,0))<=CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)
AND MIN(COALESCE(l.ends_at,9223372036854775807),COALESCE(u.ends_at,9223372036854775807),COALESCE(c.ends_at,9223372036854775807))>CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)))); END;

CREATE TRIGGER media_workflows_lifecycle_participation BEFORE INSERT ON media_workflows WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NEW.kind='unit_comment' BEGIN SELECT RAISE(ABORT,'PARTICIPATION_CLOSED') WHERE NOT EXISTS(SELECT 1 FROM unit_lessons l JOIN units u ON u.id=l.unit_id JOIN classes c ON c.id=u.class_id
WHERE l.id=substr(json_extract(NEW.request_json,'$.feedback_video_id'),8) AND (c.owner_id=NEW.owner_id OR (
l.publication_state='published' AND u.publication_state='published' AND c.publication_state='published'
AND l.deleted_at IS NULL AND u.deleted_at IS NULL AND c.deleted_at IS NULL AND l.archived_at IS NULL AND l.hidden=0
AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=NEW.owner_id)
AND MAX(COALESCE(l.starts_at,0),COALESCE(u.starts_at,0),COALESCE(c.starts_at,0))<=CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)
AND MIN(COALESCE(l.ends_at,9223372036854775807),COALESCE(u.ends_at,9223372036854775807),COALESCE(c.ends_at,9223372036854775807))>CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)))); END;

DROP TRIGGER replacement_cutover;
CREATE TRIGGER replacement_cutover AFTER UPDATE OF release_at ON assignments WHEN NEW.replaces_assignment_id IS NOT NULL AND NEW.release_at IS NOT NULL AND OLD.release_at IS NULL AND (OLD.replacement_effective_at IS NULL OR (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=0) BEGIN
 SELECT RAISE(ABORT,'REPLACEMENT_POLICY_REQUIRED') WHERE NEW.replacement_policy IS NULL;
 UPDATE assignments SET replacement_effective_at=MAX(CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER),NEW.release_at,COALESCE((SELECT MAX(COALESCE(u.starts_at,0),COALESCE(c.starts_at,0)) FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=NEW.unit_id),0)) WHERE id=NEW.id;
 UPDATE assignment_groups SET revision=revision+1 WHERE id=NEW.replacement_group_id;
END;

DROP VIEW assignment_active_heads;
CREATE VIEW assignment_active_heads AS SELECT a.* FROM assignments a
WHERE a.release_at IS NOT NULL AND ((SELECT active FROM content_lifecycle_policy WHERE singleton=1)=0 OR (a.publication_state='published' AND a.deleted_at IS NULL AND a.archived_at IS NULL))
AND COALESCE(a.replacement_effective_at,a.release_at)<=CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)
AND NOT EXISTS(SELECT 1 FROM assignments n WHERE n.replacement_group_id=COALESCE(a.replacement_group_id,a.id) AND n.replacement_sequence>a.replacement_sequence AND n.release_at IS NOT NULL
AND ((SELECT active FROM content_lifecycle_policy WHERE singleton=1)=0 OR (n.publication_state='published' AND n.deleted_at IS NULL AND n.archived_at IS NULL))
AND n.replacement_effective_at<=CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER));
CREATE VIEW content_assignment_participation AS
SELECT a.id,a.unit_id,c.id AS class_id FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
WHERE a.publication_state='published' AND u.publication_state='published' AND c.publication_state='published'
AND a.deleted_at IS NULL AND u.deleted_at IS NULL AND c.deleted_at IS NULL AND a.archived_at IS NULL
AND MAX(COALESCE(a.schedule_starts_at,0),COALESCE(u.starts_at,0),COALESCE(c.starts_at,0))<=CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)
AND (a.closes_at IS NULL OR a.closes_at>CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER));

CREATE TRIGGER quiz_answers_content_window_insert BEFORE INSERT ON quiz_answers
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN
 SELECT RAISE(ABORT,'PARTICIPATION_CLOSED') WHERE NOT EXISTS(SELECT 1 FROM content_assignment_participation a JOIN class_memberships m ON m.class_id=a.class_id WHERE a.id=NEW.assignment_id AND m.user_id=NEW.participant_id);
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_student_closures s JOIN assignment_closures c ON c.id=s.closure_id WHERE c.assignment_id=NEW.assignment_id AND s.student_id=NEW.participant_id);
END;

CREATE TRIGGER quiz_answers_content_window_update BEFORE UPDATE ON quiz_answers
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN
 SELECT RAISE(ABORT,'PARTICIPATION_CLOSED') WHERE NOT EXISTS(SELECT 1 FROM content_assignment_participation a JOIN class_memberships m ON m.class_id=a.class_id WHERE a.id=NEW.assignment_id AND m.user_id=NEW.participant_id);
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_student_closures s JOIN assignment_closures c ON c.id=s.closure_id WHERE c.assignment_id=NEW.assignment_id AND s.student_id=NEW.participant_id);
END;

CREATE TRIGGER written_responses_content_window_insert BEFORE INSERT ON written_responses
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN
 SELECT RAISE(ABORT,'PARTICIPATION_CLOSED') WHERE NOT EXISTS(SELECT 1 FROM content_assignment_participation a JOIN class_memberships m ON m.class_id=a.class_id WHERE a.id=NEW.assignment_id AND m.user_id=NEW.student_id);
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_student_closures s JOIN assignment_closures c ON c.id=s.closure_id WHERE c.assignment_id=NEW.assignment_id AND s.student_id=NEW.student_id);
END;

CREATE TRIGGER written_responses_content_window_update BEFORE UPDATE ON written_responses
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN
 SELECT RAISE(ABORT,'PARTICIPATION_CLOSED') WHERE NOT EXISTS(SELECT 1 FROM content_assignment_participation a JOIN class_memberships m ON m.class_id=a.class_id WHERE a.id=NEW.assignment_id AND m.user_id=NEW.student_id);
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_student_closures s JOIN assignment_closures c ON c.id=s.closure_id WHERE c.assignment_id=NEW.assignment_id AND s.student_id=NEW.student_id);
END;

CREATE TRIGGER evaluation_attempts_content_window_insert BEFORE INSERT ON evaluation_attempts
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN
 SELECT RAISE(ABORT,'PARTICIPATION_CLOSED') WHERE NOT EXISTS(SELECT 1 FROM content_assignment_participation a JOIN class_memberships m ON m.class_id=a.class_id WHERE a.id=NEW.assignment_id AND m.user_id=NEW.participant_id);
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_student_closures s JOIN assignment_closures c ON c.id=s.closure_id WHERE c.assignment_id=NEW.assignment_id AND s.student_id=NEW.participant_id);
END;

CREATE TRIGGER submission_heads_frozen_insert BEFORE INSERT ON assignment_submission_heads
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_student_closures s JOIN assignment_closures c ON c.id=s.closure_id WHERE c.assignment_id=NEW.assignment_id AND s.student_id=NEW.student_id);
END;

CREATE TRIGGER submission_heads_frozen_update BEFORE UPDATE ON assignment_submission_heads
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_student_closures s JOIN assignment_closures c ON c.id=s.closure_id WHERE c.assignment_id=NEW.assignment_id AND s.student_id=NEW.student_id);
END;

DROP TRIGGER replacement_schedule_cutover;
CREATE TRIGGER replacement_schedule_cutover AFTER UPDATE OF schedule_starts_at ON assignments WHEN (NEW.schedule_starts_at IS NOT OLD.schedule_starts_at OR (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=0) AND NEW.replacement_effective_at>CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER) AND OLD.replacement_effective_at IS NOT NULL BEGIN
 UPDATE assignments SET replacement_effective_at=MAX(CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER),COALESCE(NEW.schedule_starts_at,0),COALESCE((SELECT MAX(COALESCE(u.starts_at,0),COALESCE(c.starts_at,0)) FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=NEW.unit_id),0)) WHERE id=NEW.id;
 UPDATE assignment_groups SET revision=revision+1 WHERE id=NEW.replacement_group_id;
END;

CREATE TRIGGER assignment_submission_heads_acceptance_window_insert BEFORE INSERT ON assignment_submission_heads
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN
 SELECT RAISE(ABORT,'PARTICIPATION_CLOSED') WHERE NOT EXISTS(SELECT 1 FROM content_assignment_participation a JOIN class_memberships m ON m.class_id=a.class_id WHERE a.id=NEW.assignment_id AND m.user_id=NEW.student_id);
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_student_closures s JOIN assignment_closures c ON c.id=s.closure_id WHERE c.assignment_id=NEW.assignment_id AND s.student_id=NEW.student_id);
END;

CREATE TRIGGER assignment_submission_heads_acceptance_window_update BEFORE UPDATE ON assignment_submission_heads
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN
 SELECT RAISE(ABORT,'PARTICIPATION_CLOSED') WHERE NOT EXISTS(SELECT 1 FROM content_assignment_participation a JOIN class_memberships m ON m.class_id=a.class_id WHERE a.id=NEW.assignment_id AND m.user_id=NEW.student_id);
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_student_closures s JOIN assignment_closures c ON c.id=s.closure_id WHERE c.assignment_id=NEW.assignment_id AND s.student_id=NEW.student_id);
END;

CREATE TRIGGER submission_intents_acceptance_window_insert BEFORE INSERT ON submission_intents
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN
 SELECT RAISE(ABORT,'PARTICIPATION_CLOSED') WHERE NOT EXISTS(SELECT 1 FROM content_assignment_participation a JOIN class_memberships m ON m.class_id=a.class_id WHERE a.id=NEW.assignment_id AND m.user_id=NEW.student_id);
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_student_closures s JOIN assignment_closures c ON c.id=s.closure_id WHERE c.assignment_id=NEW.assignment_id AND s.student_id=NEW.student_id);
END;

CREATE TRIGGER submission_intents_acceptance_window_update BEFORE UPDATE OF submitted_at ON submission_intents
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NEW.submitted_at IS NOT OLD.submitted_at BEGIN
 SELECT RAISE(ABORT,'PARTICIPATION_CLOSED') WHERE NOT EXISTS(SELECT 1 FROM content_assignment_participation a JOIN class_memberships m ON m.class_id=a.class_id WHERE a.id=NEW.assignment_id AND m.user_id=NEW.student_id);
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_student_closures s JOIN assignment_closures c ON c.id=s.closure_id WHERE c.assignment_id=NEW.assignment_id AND s.student_id=NEW.student_id);
END;
