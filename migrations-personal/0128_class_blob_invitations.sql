-- Unique invitation codes, student memberships, and removal blocks for Classes 2 (class_blobs).
CREATE TABLE class_blob_invitations (
  class_id TEXT PRIMARY KEY NOT NULL REFERENCES class_blobs(class_id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16))))
);

INSERT OR IGNORE INTO class_blob_invitations (class_id)
SELECT class_id FROM class_blobs;

CREATE TRIGGER class_blob_invitations_create_after_insert
AFTER INSERT ON class_blobs
BEGIN
  INSERT INTO class_blob_invitations (class_id) VALUES (NEW.class_id);
END;

CREATE TABLE class_blob_memberships (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL REFERENCES class_blobs(class_id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(class_id, user_id),
  UNIQUE(class_id, email)
);

CREATE INDEX idx_class_blob_memberships_class ON class_blob_memberships (class_id);
CREATE INDEX idx_class_blob_memberships_user ON class_blob_memberships (user_id);

CREATE TABLE class_blob_invitation_removals (
  class_id TEXT NOT NULL REFERENCES class_blobs(class_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  PRIMARY KEY (class_id, user_id)
);
