-- Immutable, private arbitrary-file objects; descriptions reference their IDs.
CREATE TABLE IF NOT EXISTS rich_text_attachments (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  object_key TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size>0 AND size<=52428800),
  created_at INTEGER NOT NULL,
  ready INTEGER NOT NULL DEFAULT 0 CHECK(ready IN (0,1))
);
CREATE INDEX IF NOT EXISTS rich_text_attachments_owner ON rich_text_attachments(owner_id);
