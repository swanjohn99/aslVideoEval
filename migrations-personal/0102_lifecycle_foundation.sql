-- Lifecycle protocol v2 foundation. Additive only; activation remains protocol 1.
-- 9999_microsoft_auth.sql remains the last alphabetical migration.
CREATE TABLE IF NOT EXISTS submission_intents (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES assignments(id),
  student_id TEXT NOT NULL REFERENCES users(id),
  client_request_id TEXT NOT NULL,
  workflow_id TEXT REFERENCES media_workflows(id),
  workflow_generation INTEGER CHECK(workflow_generation IS NULL OR workflow_generation >= 1),
  timed_attempt_id TEXT REFERENCES evaluation_attempts(id),
  selected_asset_id TEXT REFERENCES assets(id),
  source TEXT NOT NULL CHECK(source IN ('manual','last_attempt','legacy')),
  status TEXT NOT NULL CHECK(status IN ('pending_media','ready','media_failed')),
  failure_code TEXT,
  submitted_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(assignment_id,student_id),
  UNIQUE(student_id,client_request_id),
  CHECK ((workflow_id IS NULL) = (workflow_generation IS NULL)),
  CHECK (workflow_id IS NOT NULL OR selected_asset_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS submission_intents_workflow ON submission_intents(workflow_id,status);
CREATE INDEX IF NOT EXISTS submission_intents_assignment ON submission_intents(assignment_id,status);

-- Legacy submissions are final. Never infer that an autosaved review means Done.
-- The intent ID is also the eventual submissions.id, including for pending intents.
INSERT OR IGNORE INTO submission_intents(
  id,assignment_id,student_id,client_request_id,selected_asset_id,
  source,status,submitted_at,created_at,updated_at)
SELECT id,assignment_id,participant_id,'legacy:' || id,asset_id,
  'legacy','ready',created_at,created_at,created_at
FROM submissions;

ALTER TABLE submissions ADD COLUMN review_edit_revision INTEGER NOT NULL DEFAULT 0
  CHECK(review_edit_revision >= 0);
ALTER TABLE submissions ADD COLUMN review_write_token TEXT NOT NULL DEFAULT '';
ALTER TABLE assignment_inbox_reviews ADD COLUMN review_edit_revision INTEGER NOT NULL DEFAULT 0
  CHECK(review_edit_revision >= 0);
ALTER TABLE assignment_inbox_reviews ADD COLUMN review_write_token TEXT NOT NULL DEFAULT '';

-- A binding points to an asset OR to a durable workflow. A browser job ID is invalid.
CREATE TABLE IF NOT EXISTS review_media_bindings (
  id TEXT PRIMARY KEY,
  review_kind TEXT NOT NULL CHECK(review_kind IN ('submission','inbox')),
  review_id TEXT NOT NULL,
  reference_key TEXT NOT NULL,
  attachment_token TEXT NOT NULL,
  workflow_id TEXT REFERENCES media_workflows(id),
  workflow_generation INTEGER,
  asset_id TEXT REFERENCES assets(id),
  readiness TEXT NOT NULL CHECK(readiness IN ('pending','ready','failed')),
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(review_kind,review_id,reference_key),
  CHECK ((workflow_id IS NOT NULL AND asset_id IS NULL AND workflow_generation >= 1)
      OR (workflow_id IS NULL AND workflow_generation IS NULL AND asset_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS review_media_bindings_workflow ON review_media_bindings(workflow_id,readiness);
CREATE INDEX IF NOT EXISTS review_media_bindings_review ON review_media_bindings(review_kind,review_id);

CREATE TABLE IF NOT EXISTS review_publications (
  id TEXT PRIMARY KEY,
  review_kind TEXT NOT NULL CHECK(review_kind IN ('submission','inbox')),
  review_id TEXT NOT NULL,
  client_request_id TEXT NOT NULL,
  source_asset_id TEXT NOT NULL REFERENCES assets(id),
  review_edit_revision INTEGER NOT NULL CHECK(review_edit_revision >= 0),
  frozen_snapshot_json TEXT NOT NULL,
  required_bindings_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK(status IN ('pending','blocked','published','cancelled')),
  failure_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER,
  cancelled_at INTEGER,
  UNIQUE(review_kind,review_id,client_request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS review_publications_one_waiting
  ON review_publications(review_kind,review_id)
  WHERE status IN ('pending','blocked');
CREATE INDEX IF NOT EXISTS review_publications_status ON review_publications(status,updated_at);

-- Published legacy reviews remain published; private notes and autosaved drafts
-- do NOT get Done revisions or synthetic pending publications.
INSERT OR IGNORE INTO review_publications(
  id,review_kind,review_id,client_request_id,source_asset_id,review_edit_revision,
  frozen_snapshot_json,status,created_at,updated_at,published_at)
SELECT 'legacy:submission:' || id,'submission',id,'legacy:' || id,
  asset_id,0,review_json,'published',created_at,
  COALESCE(published_at,created_at),COALESCE(published_at,created_at)
FROM submissions WHERE published=1;
INSERT OR IGNORE INTO review_publications(
  id,review_kind,review_id,client_request_id,source_asset_id,review_edit_revision,
  frozen_snapshot_json,status,created_at,updated_at,published_at)
SELECT 'legacy:inbox:' || id,'inbox',id,'legacy:' || id,
  asset_id,0,review_json,'published',created_at,
  COALESCE(published_at,created_at),COALESCE(published_at,created_at)
FROM assignment_inbox_reviews WHERE published=1;

-- Receipts live as long as their target; never expire ordinary retries by TTL.
CREATE TABLE IF NOT EXISTS lifecycle_operations (
  actor_id TEXT NOT NULL REFERENCES users(id),
  client_request_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  canonical_request_sha256 TEXT NOT NULL
    CHECK(length(canonical_request_sha256)=64
      AND canonical_request_sha256 NOT GLOB '*[^0-9a-f]*'),
  acknowledgement_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(actor_id,client_request_id)
);
CREATE INDEX IF NOT EXISTS lifecycle_operations_target
  ON lifecycle_operations(target_kind,target_id);

-- Retake history supplements the existing single evaluation_attempts session.
-- No new server-side table for private ordinary recording drafts.
CREATE TABLE IF NOT EXISTS timed_attempt_takes (
  id TEXT PRIMARY KEY,
  evaluation_attempt_id TEXT NOT NULL REFERENCES evaluation_attempts(id),
  attempt_number INTEGER NOT NULL CHECK(attempt_number >= 1),
  teacher_asset_id TEXT NOT NULL REFERENCES assets(id),
  workflow_id TEXT REFERENCES media_workflows(id),
  workflow_generation INTEGER,
  recording_asset_id TEXT REFERENCES assets(id),
  status TEXT NOT NULL CHECK(status IN ('recording','completed','abandoned','submitted')),
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  timer_deadline_at INTEGER,
  UNIQUE(evaluation_attempt_id,attempt_number),
  CHECK ((workflow_id IS NULL) = (workflow_generation IS NULL))
);
CREATE INDEX IF NOT EXISTS timed_attempt_takes_status
  ON timed_attempt_takes(evaluation_attempt_id,status,attempt_number);

-- Preserve the known take number and teacher source without inventing older takes.
INSERT OR IGNORE INTO timed_attempt_takes(
  id,evaluation_attempt_id,attempt_number,teacher_asset_id,status,started_at,completed_at)
SELECT 'legacy:' || id,id,attempt_count,teacher_asset_id,
  CASE WHEN status='submitted' THEN 'completed' ELSE 'recording' END,
  started_at,submitted_at
FROM evaluation_attempts;

ALTER TABLE media_workflows ADD COLUMN protocol_version INTEGER NOT NULL DEFAULT 1
  CHECK(protocol_version IN (1,2));
ALTER TABLE media_workflows ADD COLUMN content_manifest_json TEXT;
ALTER TABLE upload_parts ADD COLUMN verified_sha256 TEXT
  CHECK(verified_sha256 IS NULL OR (length(verified_sha256)=64
    AND verified_sha256 NOT GLOB '*[^0-9a-f]*'));
ALTER TABLE upload_parts ADD COLUMN verified_at INTEGER;
CREATE TRIGGER IF NOT EXISTS lifecycle_v2_immutable_workflow_intent
BEFORE UPDATE OF request_json,request_fingerprint,content_manifest_json,protocol_version
ON media_workflows
WHEN OLD.protocol_version=2 AND (
  NEW.request_json IS NOT OLD.request_json
  OR NEW.request_fingerprint IS NOT OLD.request_fingerprint
  OR NEW.content_manifest_json IS NOT OLD.content_manifest_json
  OR NEW.protocol_version IS NOT OLD.protocol_version)
BEGIN
  SELECT RAISE(ABORT,'Immutable v2 workflow manifest or intent');
END;
CREATE TRIGGER IF NOT EXISTS lifecycle_immutable_verified_part
BEFORE UPDATE OF verified_sha256 ON upload_parts
WHEN OLD.verified_sha256 IS NOT NULL
 AND NEW.verified_sha256 IS NOT OLD.verified_sha256
BEGIN
  SELECT RAISE(ABORT,'Verified part digest cannot change');
END;

-- Only PR9 may turn this on. Future server versions must refuse obsolete writes
-- rather than interpreting a rollback as permission to reopen legacy endpoints.
CREATE TABLE IF NOT EXISTS lifecycle_policy (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  active_protocol INTEGER NOT NULL DEFAULT 1 CHECK(active_protocol IN (1,2)),
  writes_available INTEGER NOT NULL DEFAULT 1 CHECK(writes_available IN (0,1)),
  activated_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK(active_protocol<>2 OR activated_at IS NOT NULL)
);
INSERT OR IGNORE INTO lifecycle_policy(singleton,active_protocol,writes_available,created_at,updated_at)
VALUES(1,1,1,CAST(strftime('%s','now') AS INTEGER)*1000,CAST(strftime('%s','now') AS INTEGER)*1000);
CREATE TRIGGER IF NOT EXISTS lifecycle_no_protocol_rollback
BEFORE UPDATE OF active_protocol ON lifecycle_policy
WHEN OLD.active_protocol=2 AND NEW.active_protocol<>2
BEGIN
  SELECT RAISE(ABORT,'Lifecycle protocol rollback forbidden');
END;
