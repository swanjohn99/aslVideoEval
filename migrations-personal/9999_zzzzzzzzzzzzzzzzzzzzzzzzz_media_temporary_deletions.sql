-- PR 2 canonical resolver: only verified, redundant generation keys enter this
-- queue. Keep the row as a promotion fence until its generation is permanently
-- non-retryable; do not remove it merely because R2 deletion succeeded.
CREATE TABLE media_temporary_deletions (
  object_key TEXT PRIMARY KEY NOT NULL CHECK(object_key LIKE 'objects/%'),
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
