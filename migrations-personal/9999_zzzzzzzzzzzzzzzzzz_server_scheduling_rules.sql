-- A Publish action records an instant, whereas explicit scheduling records
-- calendar dates. Keep the distinction so historical descendant starts and
-- future ancestor gates can coexist without disabling the schedule fence.
ALTER TABLE classes ADD COLUMN start_origin TEXT NOT NULL DEFAULT 'schedule' CHECK(start_origin IN ('schedule','publish'));
ALTER TABLE units ADD COLUMN start_origin TEXT NOT NULL DEFAULT 'schedule' CHECK(start_origin IN ('schedule','publish'));
ALTER TABLE unit_lessons ADD COLUMN start_origin TEXT NOT NULL DEFAULT 'schedule' CHECK(start_origin IN ('schedule','publish'));
ALTER TABLE assignments ADD COLUMN start_origin TEXT NOT NULL DEFAULT 'schedule' CHECK(start_origin IN ('schedule','publish'));

DROP VIEW content_schedule_conflicts;
DROP VIEW content_schedule_nodes;
CREATE VIEW content_schedule_nodes AS
SELECT id AS class_id,'class' AS kind,id,NULL AS parent_id,starts_at,ends_at,deleted_at,NULL AS archived_at,0 AS hidden,start_origin,end_origin FROM classes
UNION ALL SELECT class_id,'unit',id,class_id,starts_at,ends_at,deleted_at,NULL,0,start_origin,end_origin FROM units
UNION ALL SELECT u.class_id,'lesson',l.id,l.unit_id,l.starts_at,l.ends_at,l.deleted_at,l.archived_at,l.hidden,l.start_origin,l.end_origin FROM unit_lessons l JOIN units u ON u.id=l.unit_id
UNION ALL SELECT u.class_id,'assignment',a.id,a.unit_id,a.schedule_starts_at,a.closes_at,a.deleted_at,a.archived_at,0,a.start_origin,a.end_origin FROM assignments a JOIN units u ON u.id=a.unit_id;
CREATE VIEW content_schedule_conflicts AS
WITH RECURSIVE ancestry(class_id,kind,id,parent_id,starts_at,ends_at,start_origin,end_origin,ancestor_kind,ancestor_id,ancestor_parent,ancestor_start,ancestor_end,ancestor_start_origin,ancestor_end_origin) AS (
 SELECT n.class_id,n.kind,n.id,n.parent_id,n.starts_at,n.ends_at,n.start_origin,n.end_origin,p.kind,p.id,p.parent_id,p.starts_at,p.ends_at,p.start_origin,p.end_origin
 FROM content_schedule_nodes n JOIN content_schedule_nodes p ON p.class_id=n.class_id AND p.id=n.parent_id AND p.kind=CASE WHEN n.kind='unit' THEN 'class' ELSE 'unit' END
 WHERE n.deleted_at IS NULL AND n.archived_at IS NULL AND n.hidden=0
 UNION ALL
 SELECT a.class_id,a.kind,a.id,a.parent_id,a.starts_at,a.ends_at,a.start_origin,a.end_origin,p.kind,p.id,p.parent_id,p.starts_at,p.ends_at,p.start_origin,p.end_origin
 FROM ancestry a JOIN content_schedule_nodes p ON p.class_id=a.class_id AND p.kind='class' AND a.ancestor_kind='unit' AND p.id=a.ancestor_parent
)
SELECT class_id,kind,id FROM content_schedule_nodes
 WHERE deleted_at IS NULL AND archived_at IS NULL AND hidden=0 AND starts_at>=ends_at AND end_origin<>'manual_close'
UNION
SELECT class_id,kind,id FROM ancestry
 WHERE (start_origin<>'publish' AND ancestor_start_origin<>'publish' AND starts_at<ancestor_start)
 OR (ancestor_end_origin<>'manual_close' AND starts_at>=ancestor_end)
 OR (end_origin<>'manual_close' AND ancestor_start_origin<>'publish' AND ends_at<=ancestor_start)
 OR (kind='unit' AND end_origin<>'manual_close' AND ancestor_end_origin<>'manual_close' AND ends_at>ancestor_end);

-- Creation is one statement. Explicit values must fit the current class
-- even if lifecycle activation has not yet occurred. A missing end still
-- uses the existing default on the active lifecycle path.
CREATE TRIGGER units_explicit_schedule_insert BEFORE INSERT ON units
WHEN NEW.starts_at IS NOT NULL OR NEW.ends_at IS NOT NULL
BEGIN
 SELECT RAISE(ABORT,'INVALID_SCHEDULE') WHERE EXISTS(
  SELECT 1 FROM classes c WHERE c.id=NEW.class_id AND (
   (NEW.starts_at IS NOT NULL AND c.starts_at IS NOT NULL AND NEW.starts_at<c.starts_at)
   OR (NEW.starts_at IS NOT NULL AND c.ends_at IS NOT NULL AND NEW.starts_at>=c.ends_at)
   OR (NEW.ends_at IS NOT NULL AND c.ends_at IS NOT NULL AND NEW.ends_at>c.ends_at)
   OR (NEW.ends_at IS NOT NULL AND NEW.ends_at<=COALESCE(NEW.starts_at,c.starts_at))
  )
 );
END;
DROP TRIGGER units_lifecycle_creation;
CREATE TRIGGER units_lifecycle_creation AFTER INSERT ON units
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
BEGIN
 UPDATE units SET publication_state='draft',
  ends_at=COALESCE(NEW.ends_at,(SELECT ends_at FROM classes WHERE id=NEW.class_id))
 WHERE id=NEW.id;
END;
