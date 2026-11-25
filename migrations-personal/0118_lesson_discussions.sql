-- Discussions belong to a lesson, independently of its teaching media.
CREATE TABLE unit_lesson_comments (
  id TEXT PRIMARY KEY,
  lesson_id TEXT NOT NULL REFERENCES unit_lessons(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id),
  timestamp REAL CHECK(timestamp IS NULL OR timestamp>=0),
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 5000),
  created_at INTEGER NOT NULL,
  asset_id TEXT REFERENCES assets(id)
);
CREATE INDEX unit_lesson_comments_timeline ON unit_lesson_comments(lesson_id,timestamp,created_at);
CREATE UNIQUE INDEX unit_lesson_comments_asset ON unit_lesson_comments(asset_id) WHERE asset_id IS NOT NULL;
CREATE TRIGGER unit_lesson_comment_media_cleanup AFTER DELETE ON unit_lesson_comments
WHEN OLD.asset_id IS NOT NULL BEGIN
  INSERT OR IGNORE INTO object_deletions(object_key,created_at)
    SELECT object_key,CAST(strftime('%s','now') AS INTEGER)*1000 FROM assets WHERE id=OLD.asset_id;
END;

-- Transfer only active mapped legacy discussions; leave archived history intact.
-- Do not enqueue the moved video attachments for deletion.
DROP TRIGGER unit_feedback_comment_media_cleanup;
INSERT INTO unit_lesson_comments(id,lesson_id,author_id,timestamp,body,created_at,asset_id)
SELECT cm.id,l.id,cm.author_id,cm.timestamp,cm.body,cm.created_at,cm.asset_id
FROM unit_feedback_comments cm JOIN unit_feedback_videos f ON f.id=cm.video_id
JOIN unit_lessons l ON l.source_feedback_id=f.id AND l.unit_id=f.unit_id
WHERE l.hidden=0 AND l.archived_at IS NULL AND f.archived_at IS NULL;
DELETE FROM unit_feedback_comments WHERE id IN (SELECT id FROM unit_lesson_comments);
CREATE TRIGGER unit_feedback_comment_media_cleanup AFTER DELETE ON unit_feedback_comments
WHEN OLD.asset_id IS NOT NULL BEGIN
  INSERT OR IGNORE INTO object_deletions(object_key,created_at)
    SELECT object_key,CAST(strftime('%s','now') AS INTEGER)*1000 FROM assets WHERE id=OLD.asset_id;
END;
