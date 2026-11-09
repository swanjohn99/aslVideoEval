ALTER TABLE uploads ADD COLUMN unit_id TEXT;
ALTER TABLE uploads ADD COLUMN video_title TEXT;

CREATE TABLE unit_feedback_videos (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL UNIQUE REFERENCES assets(id),
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX unit_feedback_unit ON unit_feedback_videos(unit_id,created_at);

CREATE TABLE unit_feedback_comments (
  id TEXT PRIMARY KEY,
  video_id TEXT NOT NULL REFERENCES unit_feedback_videos(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id),
  timestamp REAL NOT NULL CHECK(timestamp >= 0),
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 5000),
  created_at INTEGER NOT NULL
);
CREATE INDEX unit_feedback_comment_timeline ON unit_feedback_comments(video_id,timestamp,created_at);

CREATE TRIGGER unit_feedback_video_cleanup AFTER DELETE ON unit_feedback_videos
BEGIN
  INSERT OR IGNORE INTO object_deletions(object_key,created_at)
    SELECT object_key,CAST(strftime('%s','now') AS INTEGER)*1000 FROM assets WHERE id=OLD.asset_id;
END;
