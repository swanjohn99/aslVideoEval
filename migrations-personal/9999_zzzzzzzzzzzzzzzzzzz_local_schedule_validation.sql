-- Forward migration: replace the recursive whole-hierarchy schedule fence.
-- A leaf has at most one unit and one class. Use indexed joins to preserve
-- both ancestor constraints, including nullable inherited schedules and the
-- publish/manual-close exceptions. Do not impose new child end-date limits.
-- The diagnostic view retains its existing (class_id,kind,id) contract.
CREATE VIEW content_schedule_class_conflicts AS
SELECT c.id AS class_id,c.id FROM classes c
WHERE c.deleted_at IS NULL AND (c.starts_at>=c.ends_at AND c.end_origin<>'manual_close');

CREATE VIEW content_schedule_unit_conflicts AS
SELECT u.class_id,u.id FROM units u JOIN classes c ON c.id=u.class_id
WHERE u.deleted_at IS NULL AND ((u.starts_at>=u.ends_at AND u.end_origin<>'manual_close') OR ((u.start_origin<>'publish' AND c.start_origin<>'publish' AND u.starts_at<c.starts_at)
 OR (c.end_origin<>'manual_close' AND u.starts_at>=c.ends_at)
 OR (u.end_origin<>'manual_close' AND c.start_origin<>'publish' AND u.ends_at<=c.starts_at)
 OR (u.end_origin<>'manual_close' AND c.end_origin<>'manual_close' AND u.ends_at>c.ends_at)));

CREATE VIEW content_schedule_lesson_conflicts AS
SELECT u.class_id,l.unit_id,l.id FROM unit_lessons l
JOIN units u ON u.id=l.unit_id JOIN classes c ON c.id=u.class_id
WHERE l.deleted_at IS NULL AND l.archived_at IS NULL AND l.hidden=0
 AND ((l.starts_at>=l.ends_at AND l.end_origin<>'manual_close') OR ((l.start_origin<>'publish' AND u.start_origin<>'publish' AND l.starts_at<u.starts_at)
 OR (u.end_origin<>'manual_close' AND l.starts_at>=u.ends_at)
 OR (l.end_origin<>'manual_close' AND u.start_origin<>'publish' AND l.ends_at<=u.starts_at)) OR ((l.start_origin<>'publish' AND c.start_origin<>'publish' AND l.starts_at<c.starts_at)
 OR (c.end_origin<>'manual_close' AND l.starts_at>=c.ends_at)
 OR (l.end_origin<>'manual_close' AND c.start_origin<>'publish' AND l.ends_at<=c.starts_at)));

CREATE VIEW content_schedule_assignment_conflicts AS
SELECT u.class_id,a.unit_id,a.id FROM assignments a
JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
WHERE a.deleted_at IS NULL AND a.archived_at IS NULL
 AND ((a.schedule_starts_at>=a.closes_at AND a.end_origin<>'manual_close') OR ((a.start_origin<>'publish' AND u.start_origin<>'publish' AND a.schedule_starts_at<u.starts_at)
 OR (u.end_origin<>'manual_close' AND a.schedule_starts_at>=u.ends_at)
 OR (a.end_origin<>'manual_close' AND u.start_origin<>'publish' AND a.closes_at<=u.starts_at)) OR ((a.start_origin<>'publish' AND c.start_origin<>'publish' AND a.schedule_starts_at<c.starts_at)
 OR (c.end_origin<>'manual_close' AND a.schedule_starts_at>=c.ends_at)
 OR (a.end_origin<>'manual_close' AND c.start_origin<>'publish' AND a.closes_at<=c.starts_at)));

DROP VIEW content_schedule_conflicts;
CREATE VIEW content_schedule_conflicts AS
SELECT class_id,'class' AS kind,id FROM content_schedule_class_conflicts
UNION ALL SELECT class_id,'unit',id FROM content_schedule_unit_conflicts
UNION ALL SELECT class_id,'lesson',id FROM content_schedule_lesson_conflicts
UNION ALL SELECT class_id,'assignment',id FROM content_schedule_assignment_conflicts;

-- On an ordinary insert only the new node can introduce a conflict.
-- On a parent update check its affected branch, not unrelated units/classes.
-- Multi-row schedule commands retain their existing guard and final class
-- validation. The guard removal uses indexed, nonrecursive class branches.

DROP TRIGGER classes_final_schedule_insert;
CREATE TRIGGER classes_final_schedule_insert AFTER INSERT ON classes
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=NEW.id)
BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_class_conflicts WHERE id=NEW.id);
END;

DROP TRIGGER classes_final_schedule_update;
CREATE TRIGGER classes_final_schedule_update AFTER UPDATE OF starts_at,ends_at,deleted_at,start_origin,end_origin ON classes
WHEN (NEW.starts_at IS NOT OLD.starts_at OR NEW.ends_at IS NOT OLD.ends_at OR NEW.deleted_at IS NOT OLD.deleted_at OR NEW.start_origin IS NOT OLD.start_origin OR NEW.end_origin IS NOT OLD.end_origin)
 AND (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=NEW.id)
BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_conflicts WHERE class_id=NEW.id);
END;

DROP TRIGGER units_final_schedule_insert;
CREATE TRIGGER units_final_schedule_insert AFTER INSERT ON units
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=NEW.class_id)
BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_unit_conflicts WHERE id=NEW.id);
END;

DROP TRIGGER units_final_schedule_update;
CREATE TRIGGER units_final_schedule_update AFTER UPDATE OF class_id,starts_at,ends_at,deleted_at,start_origin,end_origin ON units
WHEN (NEW.class_id IS NOT OLD.class_id OR NEW.starts_at IS NOT OLD.starts_at OR NEW.ends_at IS NOT OLD.ends_at OR NEW.deleted_at IS NOT OLD.deleted_at OR NEW.start_origin IS NOT OLD.start_origin OR NEW.end_origin IS NOT OLD.end_origin)
 AND (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=NEW.class_id)
BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_unit_conflicts WHERE id=NEW.id);
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_lesson_conflicts WHERE unit_id=NEW.id);
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_assignment_conflicts WHERE unit_id=NEW.id);
END;

DROP TRIGGER unit_lessons_final_schedule_insert;
CREATE TRIGGER unit_lessons_final_schedule_insert AFTER INSERT ON unit_lessons
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=(SELECT class_id FROM units WHERE id=NEW.unit_id))
BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_lesson_conflicts WHERE id=NEW.id);
END;

DROP TRIGGER unit_lessons_final_schedule_update;
CREATE TRIGGER unit_lessons_final_schedule_update AFTER UPDATE OF unit_id,starts_at,ends_at,deleted_at,archived_at,hidden,start_origin,end_origin ON unit_lessons
WHEN (NEW.unit_id IS NOT OLD.unit_id OR NEW.starts_at IS NOT OLD.starts_at OR NEW.ends_at IS NOT OLD.ends_at OR NEW.deleted_at IS NOT OLD.deleted_at OR NEW.archived_at IS NOT OLD.archived_at OR NEW.hidden IS NOT OLD.hidden OR NEW.start_origin IS NOT OLD.start_origin OR NEW.end_origin IS NOT OLD.end_origin)
 AND (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=(SELECT class_id FROM units WHERE id=NEW.unit_id))
BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_lesson_conflicts WHERE id=NEW.id);
END;

DROP TRIGGER assignments_final_schedule_insert;
CREATE TRIGGER assignments_final_schedule_insert AFTER INSERT ON assignments
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=(SELECT class_id FROM units WHERE id=NEW.unit_id))
BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_assignment_conflicts WHERE id=NEW.id);
END;

DROP TRIGGER assignments_final_schedule_update;
CREATE TRIGGER assignments_final_schedule_update AFTER UPDATE OF unit_id,schedule_starts_at,closes_at,deleted_at,archived_at,start_origin,end_origin ON assignments
WHEN (NEW.unit_id IS NOT OLD.unit_id OR NEW.schedule_starts_at IS NOT OLD.schedule_starts_at OR NEW.closes_at IS NOT OLD.closes_at OR NEW.deleted_at IS NOT OLD.deleted_at OR NEW.archived_at IS NOT OLD.archived_at OR NEW.start_origin IS NOT OLD.start_origin OR NEW.end_origin IS NOT OLD.end_origin)
 AND (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
 AND NOT EXISTS(SELECT 1 FROM content_schedule_guards WHERE class_id=(SELECT class_id FROM units WHERE id=NEW.unit_id))
BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_assignment_conflicts WHERE id=NEW.id);
END;

-- Keep the atomic class fence for coordinated updates, even if a caller
-- writes multiple records in arbitrary order before deleting the guard.
DROP TRIGGER content_schedule_guard_remove;
CREATE TRIGGER content_schedule_guard_remove BEFORE DELETE ON content_schedule_guards
BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_class_conflicts WHERE class_id=OLD.class_id);
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_unit_conflicts WHERE class_id=OLD.class_id);
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_lesson_conflicts WHERE class_id=OLD.class_id);
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(SELECT 1 FROM content_schedule_assignment_conflicts WHERE class_id=OLD.class_id);
END;
