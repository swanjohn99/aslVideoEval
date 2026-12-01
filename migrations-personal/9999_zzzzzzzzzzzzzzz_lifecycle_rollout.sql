-- No activation on migration. One audited switch couples both contracts.
CREATE TABLE lifecycle_rollout (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  stage TEXT NOT NULL DEFAULT 'inactive' CHECK(stage IN ('inactive','preview','active')),
  release_id TEXT,
  schema_fingerprint TEXT,
  acceptance_sha256 TEXT,
  updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO lifecycle_rollout(singleton) VALUES(1);
UPDATE lifecycle_policy SET writes_available=0 WHERE singleton=1;
CREATE TRIGGER lifecycle_rollout_maintenance BEFORE UPDATE ON lifecycle_rollout BEGIN
  SELECT RAISE(ABORT,'Rollout requires maintenance') WHERE (SELECT writes_available FROM lifecycle_policy WHERE singleton=1)<>0;
  SELECT RAISE(ABORT,'Content lifecycle rollback forbidden') WHERE OLD.stage<>'inactive' AND NEW.stage='inactive';
  SELECT RAISE(ABORT,'Release identity required') WHERE NEW.stage<>'inactive' AND (length(COALESCE(NEW.release_id,''))<>64 OR length(COALESCE(NEW.schema_fingerprint,''))<>24);
  SELECT RAISE(ABORT,'Owner acceptance required') WHERE NEW.stage='active' AND length(COALESCE(NEW.acceptance_sha256,''))<>64;
END;
CREATE TRIGGER lifecycle_rollout_activate AFTER UPDATE ON lifecycle_rollout WHEN NEW.stage<>'inactive' BEGIN
  UPDATE content_lifecycle_policy SET active=1 WHERE singleton=1;
  UPDATE ordinary_submission_policy SET active=1 WHERE singleton=1;
END;
CREATE TRIGGER content_lifecycle_activation_guard BEFORE UPDATE OF active ON content_lifecycle_policy WHEN NEW.active<>OLD.active BEGIN
  SELECT RAISE(ABORT,'Use coordinated lifecycle rollout') WHERE NEW.active=0 OR (SELECT stage FROM lifecycle_rollout WHERE singleton=1)='inactive' OR (SELECT writes_available FROM lifecycle_policy WHERE singleton=1)<>0;
END;
CREATE TRIGGER ordinary_submission_activation_guard BEFORE UPDATE OF active ON ordinary_submission_policy WHEN NEW.active<>OLD.active BEGIN
  SELECT RAISE(ABORT,'Use coordinated lifecycle rollout') WHERE NEW.active=0 OR (SELECT stage FROM lifecycle_rollout WHERE singleton=1)='inactive' OR (SELECT writes_available FROM lifecycle_policy WHERE singleton=1)<>0;
END;

-- Fence in-flight acceptance/reset transactions as maintenance begins. Byte
-- readiness updates and already-acknowledged publication recovery stay usable.
CREATE TRIGGER lifecycle_acceptance_maintenance BEFORE INSERT ON assignment_submission_revisions BEGIN
  SELECT RAISE(ABORT,'LIFECYCLE_MAINTENANCE') WHERE (SELECT writes_available FROM lifecycle_policy WHERE singleton=1)=0;
END;
CREATE TRIGGER lifecycle_intent_maintenance BEFORE INSERT ON submission_intents BEGIN
  SELECT RAISE(ABORT,'LIFECYCLE_MAINTENANCE') WHERE (SELECT writes_available FROM lifecycle_policy WHERE singleton=1)=0;
END;
CREATE TRIGGER lifecycle_reset_maintenance BEFORE INSERT ON assignment_timed_reset_history BEGIN
  SELECT RAISE(ABORT,'LIFECYCLE_MAINTENANCE') WHERE (SELECT writes_available FROM lifecycle_policy WHERE singleton=1)=0;
END;
