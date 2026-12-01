-- PRD 4 runtime contracts. No activation: content/ordinary policies stay off.
ALTER TABLE assignment_submission_revisions ADD COLUMN window_generation INTEGER NOT NULL DEFAULT 1;
ALTER TABLE assignment_submission_revisions ADD COLUMN quiz_answers_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(quiz_answers_json));
CREATE TABLE assignment_acceptance_generations(
  assignment_id TEXT NOT NULL REFERENCES assignments(id),student_id TEXT NOT NULL REFERENCES users(id),
  generation INTEGER NOT NULL CHECK(generation>=1),PRIMARY KEY(assignment_id,student_id)
);
CREATE TABLE assignment_timed_reset_history(
  id TEXT PRIMARY KEY,assignment_id TEXT NOT NULL REFERENCES assignments(id),student_id TEXT NOT NULL REFERENCES users(id),
  generation INTEGER NOT NULL,teacher_id TEXT NOT NULL REFERENCES users(id),reset_at INTEGER NOT NULL,
  attempt_json TEXT NOT NULL,takes_json TEXT NOT NULL,intent_json TEXT,review_json TEXT,
  UNIQUE(assignment_id,student_id,generation)
);
CREATE TRIGGER immutable_timed_reset_update BEFORE UPDATE ON assignment_timed_reset_history BEGIN SELECT RAISE(ABORT,'Reset history is immutable'); END;
CREATE TRIGGER immutable_timed_reset_delete BEFORE DELETE ON assignment_timed_reset_history BEGIN SELECT RAISE(ABORT,'Reset history is immutable'); END;
ALTER TABLE evaluation_attempts ADD COLUMN content_revision_id TEXT REFERENCES authored_revisions(id);
ALTER TABLE evaluation_attempts ADD COLUMN acceptance_generation INTEGER NOT NULL DEFAULT 1;

CREATE TRIGGER prd4_bundle_acceptance BEFORE INSERT ON assignment_submission_revisions
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN
 SELECT RAISE(ABORT,'PARTICIPATION_CLOSED') WHERE NOT EXISTS(
   SELECT 1 FROM content_assignment_participation a JOIN class_memberships m ON m.class_id=a.class_id WHERE a.id=NEW.assignment_id AND m.user_id=NEW.student_id);
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key='submission:'||NEW.assignment_id||':'||NEW.student_id)
   OR EXISTS(SELECT 1 FROM assignment_frozen_submissions WHERE assignment_id=NEW.assignment_id AND student_id=NEW.student_id);
 SELECT RAISE(ABORT,'STALE_ACCEPTANCE_GENERATION') WHERE NEW.generation<>COALESCE((SELECT generation FROM assignment_acceptance_generations WHERE assignment_id=NEW.assignment_id AND student_id=NEW.student_id),1);
 SELECT RAISE(ABORT,'STALE_PARTICIPATION_WINDOW') WHERE NEW.window_generation<>(SELECT window_generation FROM assignments WHERE id=NEW.assignment_id);
 SELECT RAISE(ABORT,'ASSIGNMENT_REPLACED') WHERE NOT EXISTS(SELECT 1 FROM assignment_student_targets WHERE assignment_id=NEW.assignment_id AND student_id=NEW.student_id);
END;

-- A final timed Submit freezes the selected take atomically with its intent.
-- No intent FK: reset may remove the live tile, while this revision retains the
-- workflow/generation and the reset journal retains the original intent receipt.
CREATE TRIGGER prd4_timed_bundle AFTER INSERT ON submission_intents
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NEW.timed_attempt_id IS NOT NULL BEGIN
 INSERT INTO assignment_submission_revisions(id,assignment_id,student_id,generation,revision,content_revision_id,
   workflow_id,workflow_generation,source_asset_id,accepted_at,window_generation)
 SELECT 'timed:'||NEW.id,NEW.assignment_id,NEW.student_id,e.acceptance_generation,1,e.content_revision_id,
   NEW.workflow_id,NEW.workflow_generation,NEW.selected_asset_id,
   CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER),a.window_generation
 FROM evaluation_attempts e JOIN assignments a ON a.id=e.assignment_id WHERE e.id=NEW.timed_attempt_id;
 INSERT INTO assignment_submission_heads SELECT assignment_id,student_id,generation,revision FROM assignment_submission_revisions WHERE id='timed:'||NEW.id;
END;

CREATE TRIGGER prd4_attempt_definition AFTER INSERT ON evaluation_attempts
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN
 UPDATE evaluation_attempts SET content_revision_id=(SELECT content_revision_id FROM effective_assignments WHERE id=NEW.assignment_id),
   acceptance_generation=COALESCE((SELECT generation FROM assignment_acceptance_generations WHERE assignment_id=NEW.assignment_id AND student_id=NEW.participant_id),1)
 WHERE id=NEW.id;
END;

CREATE TRIGGER prd4_timed_restart_window BEFORE UPDATE OF attempt_count ON evaluation_attempts
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 AND NEW.attempt_count>OLD.attempt_count BEGIN
 SELECT RAISE(ABORT,'PARTICIPATION_CLOSED') WHERE NOT EXISTS(SELECT 1 FROM content_assignment_participation WHERE id=NEW.assignment_id);
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM assignment_frozen_submissions WHERE assignment_id=NEW.assignment_id AND student_id=NEW.participant_id);
END;

CREATE TRIGGER prd4_timed_reset_boundary BEFORE INSERT ON assignment_timed_reset_history BEGIN
 SELECT RAISE(ABORT,'VERSIONED_REPLACEMENT_REQUIRED') WHERE EXISTS(SELECT 1 FROM assignment_frozen_submissions WHERE assignment_id=NEW.assignment_id AND student_id=NEW.student_id);
 SELECT RAISE(ABORT,'VERSIONED_REPLACEMENT_REQUIRED') WHERE EXISTS(SELECT 1 FROM assignments WHERE id=NEW.assignment_id AND closes_at<=CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER));
 SELECT RAISE(ABORT,'VERSIONED_REPLACEMENT_REQUIRED') WHERE EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key='submission:'||NEW.assignment_id||':'||NEW.student_id);
END;

-- A writing-only resubmission also advances a head; every head writer observes
-- the same permanent evaluation lock, even if it bypasses an HTTP service.
CREATE TRIGGER prd4_head_evaluation_insert BEFORE INSERT ON assignment_submission_heads
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key='submission:'||NEW.assignment_id||':'||NEW.student_id);
END;
CREATE TRIGGER prd4_head_evaluation_update BEFORE UPDATE ON assignment_submission_heads
WHEN (SELECT active FROM content_lifecycle_policy WHERE singleton=1)=1 BEGIN
 SELECT RAISE(ABORT,'SUBMISSION_LOCKED') WHERE EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key='submission:'||NEW.assignment_id||':'||NEW.student_id);
END;
