PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  email_verified_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE email_tokens (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  purpose TEXT NOT NULL CHECK(purpose IN ('verify','reset')),
  display_name TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE rate_limits (
  scope TEXT NOT NULL,
  subject TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY(scope,subject,window_start)
);

CREATE TABLE classes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE class_memberships (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  user_id TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL,
  UNIQUE(class_id,email)
);

CREATE TABLE units (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE assignments (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE workspace_states (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  revision INTEGER NOT NULL DEFAULT 0,
  library_json TEXT NOT NULL DEFAULT '[]',
  session_json TEXT NOT NULL DEFAULT '{}',
  write_token TEXT NOT NULL DEFAULT ''
);

CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  object_key TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  archived_at INTEGER,
  archive_expires_at INTEGER,
  archive_deleted_at INTEGER
);

CREATE TABLE submissions (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES assignments(id),
  participant_id TEXT NOT NULL REFERENCES users(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  review_json TEXT NOT NULL DEFAULT '{}',
  render_key TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  published INTEGER NOT NULL DEFAULT 0,
  published_asset_id TEXT REFERENCES assets(id),
  evaluated_asset_id TEXT REFERENCES assets(id),
  submission_locked INTEGER NOT NULL DEFAULT 0,
  publish_id TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  UNIQUE(assignment_id,participant_id)
);

CREATE TABLE uploads (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  assignment_id TEXT,
  submission_id TEXT,
  asset_id TEXT NOT NULL,
  object_key TEXT NOT NULL,
  multipart_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  metadata_json TEXT NOT NULL,
  render_key TEXT,
  source_asset_id TEXT,
  expected_version INTEGER,
  state TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL
);

CREATE TABLE upload_parts (
  upload_id TEXT NOT NULL REFERENCES uploads(id) ON DELETE CASCADE,
  part_number INTEGER NOT NULL,
  etag TEXT NOT NULL,
  size INTEGER NOT NULL,
  PRIMARY KEY(upload_id,part_number)
);

CREATE TABLE object_deletions (
  object_key TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX email_tokens_email ON email_tokens(email,purpose);
CREATE INDEX email_tokens_expiry ON email_tokens(expires_at);
CREATE INDEX rate_limits_window ON rate_limits(window_start);
CREATE INDEX classes_owner ON classes(owner_id);
CREATE INDEX memberships_user ON class_memberships(user_id);
CREATE INDEX memberships_email ON class_memberships(email);
CREATE INDEX units_class ON units(class_id);
CREATE INDEX assignments_unit ON assignments(unit_id);
CREATE INDEX submissions_participant ON submissions(participant_id);
CREATE INDEX assets_owner ON assets(owner_id);
CREATE INDEX assets_expiry ON assets(archive_expires_at);
CREATE INDEX uploads_expiry ON uploads(state,created_at);
