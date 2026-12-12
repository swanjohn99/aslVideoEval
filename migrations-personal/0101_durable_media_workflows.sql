-- PR1: Durable, opt-in server media workflows. Legacy uploads remain unchanged.
CREATE TABLE IF NOT EXISTS media_workflows (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  client_request_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  assignment_id TEXT,
  destination_key TEXT NOT NULL,
  request_json TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved','uploading','ready','committed','discarded','superseded','expired')),
  generation INTEGER NOT NULL DEFAULT 0,
  expected_asset_id TEXT,
  current_upload_id TEXT,
  asset_id TEXT,
  result_json TEXT,
  commit_token TEXT,
  lease_token TEXT,
  lease_until INTEGER,
  released_at INTEGER,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(owner_id, client_request_id)
);
CREATE INDEX IF NOT EXISTS media_workflows_destination_status
  ON media_workflows(destination_key, status, created_at);
CREATE INDEX IF NOT EXISTS media_workflows_expiry
  ON media_workflows(status, expires_at);
CREATE INDEX IF NOT EXISTS media_workflows_current_upload
  ON media_workflows(current_upload_id);
CREATE TABLE IF NOT EXISTS media_destination_heads (
  destination_key TEXT PRIMARY KEY,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  latest_workflow_id TEXT NOT NULL,
  committed_workflow_id TEXT,
  committed_asset_id TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS media_workflow_sessions (
  upload_id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(workflow_id, upload_id)
);
CREATE INDEX IF NOT EXISTS media_workflow_sessions_workflow
  ON media_workflow_sessions(workflow_id, created_at DESC);
CREATE TABLE IF NOT EXISTS media_workflow_grants (
  workflow_id TEXT NOT NULL,
  grantee_id TEXT NOT NULL,
  relationship TEXT NOT NULL CHECK(relationship IN ('owner','teacher')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(workflow_id, grantee_id)
);
CREATE INDEX IF NOT EXISTS media_workflow_grants_grantee
  ON media_workflow_grants(grantee_id, workflow_id);
