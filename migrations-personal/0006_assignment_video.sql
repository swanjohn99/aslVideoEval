ALTER TABLE assignments ADD COLUMN video_asset_id TEXT REFERENCES assets(id);
CREATE INDEX assignment_video_asset ON assignments(video_asset_id);
