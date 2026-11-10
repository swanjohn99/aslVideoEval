-- Attach a single privately stored recording or upload to a unit-video comment.
ALTER TABLE uploads ADD COLUMN feedback_video_id TEXT;
ALTER TABLE unit_feedback_comments ADD COLUMN asset_id TEXT REFERENCES assets(id);
CREATE UNIQUE INDEX unit_feedback_comment_asset ON unit_feedback_comments(asset_id)
  WHERE asset_id IS NOT NULL;

CREATE TRIGGER unit_feedback_comment_media_cleanup AFTER DELETE ON unit_feedback_comments
WHEN OLD.asset_id IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO object_deletions(object_key,created_at)
    SELECT object_key,CAST(strftime('%s','now') AS INTEGER)*1000
    FROM assets WHERE id=OLD.asset_id;
END;
