-- Preserve accounts and previously published evaluations.
ALTER TABLE submissions ADD COLUMN evaluated_asset_id TEXT REFERENCES assets(id);
ALTER TABLE submissions ADD COLUMN submission_locked INTEGER NOT NULL DEFAULT 0;
UPDATE submissions SET evaluated_asset_id=published_asset_id, submission_locked=published;
