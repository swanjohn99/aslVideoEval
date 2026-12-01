-- PRD 4: atomic closure cohorts. Dormant while content lifecycle is inactive.
-- SQLite's statement clock, not a Worker preflight timestamp, arbitrates cutoff.
CREATE TABLE assignment_closure_capture_guards(
  closure_id TEXT PRIMARY KEY REFERENCES assignment_closures(id)
);
CREATE INDEX assignment_closure_student_lookup ON assignment_student_closures(student_id,submission_revision_id);

-- A closure is created only for the assignment's current, elapsed own cutoff.
CREATE TRIGGER prd4_closure_insert_guard BEFORE INSERT ON assignment_closures
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
BEGIN
  SELECT RAISE(ABORT,'INVALID_CLOSURE') WHERE NOT EXISTS(
    SELECT 1 FROM assignments a WHERE a.id=NEW.assignment_id
      AND a.window_generation=NEW.window_generation AND a.closes_at=NEW.scheduled_end
      AND a.closes_at<=CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
  );
END;

-- Only the transaction creating a closure can add members to that cohort.
CREATE TRIGGER prd4_sealed_cohort BEFORE INSERT ON assignment_student_closures
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
BEGIN
  SELECT RAISE(ABORT,'CLOSURE_COHORT_SEALED') WHERE NOT EXISTS(
    SELECT 1 FROM assignment_closure_capture_guards WHERE closure_id=NEW.closure_id
  );
END;

CREATE TRIGGER prd4_capture_cohort AFTER INSERT ON assignment_closures
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
BEGIN
  INSERT INTO assignment_closure_capture_guards VALUES(NEW.id);
  INSERT INTO assignment_student_closures(closure_id,submission_revision_id,student_id)
  SELECT NEW.id,r.id,h.student_id
  FROM assignment_submission_heads h JOIN assignment_submission_revisions r
    ON r.assignment_id=h.assignment_id AND r.student_id=h.student_id
    AND r.generation=h.generation AND r.revision=h.revision
  WHERE h.assignment_id=NEW.assignment_id
    AND NOT EXISTS(SELECT 1 FROM assignment_student_closures sc
      JOIN assignment_closures c ON c.id=sc.closure_id
      WHERE c.assignment_id=h.assignment_id AND sc.student_id=h.student_id);
  DELETE FROM assignment_closure_capture_guards WHERE closure_id=NEW.id;
END;

-- Every cutoff writer, including legacy SQL and rebases, must reconcile the old
-- window before replacing its dates. Parent end-only changes do not touch this.
CREATE TRIGGER prd4_reconcile_old_cutoff BEFORE UPDATE OF closes_at ON assignments
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
 AND NEW.closes_at IS NOT OLD.closes_at
 AND OLD.closes_at<=CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
BEGIN
  INSERT INTO assignment_closures(id,assignment_id,window_generation,scheduled_end,closed_at,reason)
  SELECT OLD.id||':'||OLD.window_generation,OLD.id,OLD.window_generation,OLD.closes_at,
    CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER),'scheduled'
  WHERE NOT EXISTS(SELECT 1 FROM assignment_closures WHERE assignment_id=OLD.id AND window_generation=OLD.window_generation);
END;

CREATE TRIGGER prd4_window_generation_guard BEFORE UPDATE OF window_generation ON assignments
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NEW.window_generation<>OLD.window_generation
BEGIN
  SELECT RAISE(ABORT,'INVALID_PARTICIPATION_WINDOW') WHERE NEW.window_generation<>OLD.window_generation+1
    OR NEW.closes_at<=CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
    OR NOT EXISTS(SELECT 1 FROM assignment_closures WHERE assignment_id=OLD.id AND window_generation=OLD.window_generation);
END;

CREATE TRIGGER prd4_reconcile_new_cutoff AFTER UPDATE OF closes_at ON assignments
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NEW.closes_at IS NOT OLD.closes_at
BEGIN
  UPDATE assignments SET window_generation=OLD.window_generation+1
  WHERE id=NEW.id AND window_generation=OLD.window_generation
    AND (NEW.closes_at IS NULL OR NEW.closes_at>CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
    AND EXISTS(SELECT 1 FROM assignment_closures WHERE assignment_id=OLD.id AND window_generation=OLD.window_generation);
  INSERT INTO assignment_closures(id,assignment_id,window_generation,scheduled_end,closed_at,reason)
  SELECT a.id||':'||a.window_generation,a.id,a.window_generation,a.closes_at,
    CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER),
    CASE WHEN a.end_origin='manual_close' THEN 'manual_close' ELSE 'schedule_edit' END
  FROM assignments a WHERE a.id=NEW.id
    AND a.closes_at<=CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
    AND NOT EXISTS(SELECT 1 FROM assignment_closures c WHERE c.assignment_id=a.id AND c.window_generation=a.window_generation);
END;

-- Internal read model: materialized cohorts and elapsed, not-yet-materialized
-- accepted heads. No student API may expose it without actor/assignment scoping.
CREATE VIEW assignment_frozen_submissions AS
SELECT c.assignment_id,sc.student_id,sc.submission_revision_id,c.window_generation,c.id AS closure_id,
  c.scheduled_end,c.closed_at,c.reason
FROM assignment_student_closures sc JOIN assignment_closures c ON c.id=sc.closure_id
UNION ALL
SELECT h.assignment_id,h.student_id,r.id,a.window_generation,NULL,a.closes_at,NULL,'elapsed_unmaterialized'
FROM assignment_submission_heads h JOIN assignments a ON a.id=h.assignment_id
JOIN assignment_submission_revisions r ON r.assignment_id=h.assignment_id AND r.student_id=h.student_id
  AND r.generation=h.generation AND r.revision=h.revision
WHERE a.closes_at<=CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
  AND NOT EXISTS(SELECT 1 FROM assignment_student_closures sc JOIN assignment_closures c ON c.id=sc.closure_id
    WHERE c.assignment_id=h.assignment_id AND sc.student_id=h.student_id);

-- Accepted head changes and reset deletion cannot cross the closure boundary.
-- A byte-attachment operation does not advance this head and is unaffected.
CREATE TRIGGER prd4_head_insert_guard BEFORE INSERT ON assignment_submission_heads
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
BEGIN
  SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_frozen_submissions f
    WHERE f.assignment_id=NEW.assignment_id AND f.student_id=NEW.student_id);
  SELECT RAISE(ABORT,'ASSIGNMENT_CLOSED') WHERE EXISTS(SELECT 1 FROM assignments a WHERE a.id=NEW.assignment_id
    AND a.closes_at<=CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER));
END;
CREATE TRIGGER prd4_head_update_guard BEFORE UPDATE ON assignment_submission_heads
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
 AND (NEW.assignment_id<>OLD.assignment_id OR NEW.student_id<>OLD.student_id OR NEW.generation<>OLD.generation OR NEW.revision<>OLD.revision)
BEGIN
  SELECT RAISE(ABORT,'INVALID_SUBMISSION_HEAD') WHERE NEW.assignment_id<>OLD.assignment_id OR NEW.student_id<>OLD.student_id;
  SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_frozen_submissions f
    WHERE f.assignment_id=OLD.assignment_id AND f.student_id=OLD.student_id);
END;
CREATE TRIGGER prd4_head_delete_guard BEFORE DELETE ON assignment_submission_heads
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1
BEGIN
  SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_frozen_submissions f
    WHERE f.assignment_id=OLD.assignment_id AND f.student_id=OLD.student_id);
END;
