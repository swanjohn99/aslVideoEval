-- Keep review text/timestamps when the backing R2 video is purged.
ALTER TABLE classes ADD COLUMN video_retention_days INTEGER NOT NULL DEFAULT 60
  CHECK(video_retention_days IN (60,90,180,365,730));
ALTER TABLE assets ADD COLUMN updated_at INTEGER;
ALTER TABLE assets ADD COLUMN retention_deleted_at INTEGER;
UPDATE assets SET updated_at=created_at WHERE updated_at IS NULL;
CREATE INDEX IF NOT EXISTS assets_retention_due ON assets(retention_deleted_at,updated_at);
