-- Partial index for fast NOT EXISTS checks excluding uncommitted media workflows by asset_id.
-- Avoids full table scans on media_workflows during student/teacher asset metadata queries.
CREATE INDEX IF NOT EXISTS idx_media_workflows_uncommitted_asset
    ON media_workflows (asset_id)
    WHERE asset_id IS NOT NULL AND status <> 'committed';
