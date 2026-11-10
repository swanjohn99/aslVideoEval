PRAGMA foreign_keys=OFF;
CREATE TABLE unit_feedback_videos_new (id TEXT PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES units(id) ON DELETE CASCADE, asset_id TEXT REFERENCES assets(id), youtube_video_id TEXT, title TEXT NOT NULL, created_at INTEGER NOT NULL, CHECK ((asset_id IS NOT NULL) != (youtube_video_id IS NOT NULL)));
INSERT INTO unit_feedback_videos_new(id,unit_id,asset_id,title,created_at) SELECT id,unit_id,asset_id,title,created_at FROM unit_feedback_videos;
DROP TABLE unit_feedback_videos;
ALTER TABLE unit_feedback_videos_new RENAME TO unit_feedback_videos;
CREATE UNIQUE INDEX unit_feedback_asset ON unit_feedback_videos(asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX unit_feedback_unit ON unit_feedback_videos(unit_id,created_at);
CREATE TRIGGER unit_feedback_video_cleanup AFTER DELETE ON unit_feedback_videos WHEN OLD.asset_id IS NOT NULL BEGIN INSERT OR IGNORE INTO object_deletions(object_key,created_at) SELECT object_key,CAST(strftime('%s','now') AS INTEGER)*1000 FROM assets WHERE id=OLD.asset_id; END;
