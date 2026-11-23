-- Standalone, reusable teaching libraries. These rows are durable R2 references,
-- independent of class/assignment deletion and independent of device caches.
CREATE TABLE IF NOT EXISTS teaching_library_entries (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  library_type TEXT NOT NULL CHECK (library_type IN ('unit', 'assignment')),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  title TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS teaching_library_owner_media
  ON teaching_library_entries(owner_id, library_type, asset_id);
CREATE INDEX IF NOT EXISTS teaching_library_owner_type
  ON teaching_library_entries(owner_id, library_type, updated_at DESC);
CREATE INDEX IF NOT EXISTS teaching_library_asset
  ON teaching_library_entries(asset_id);
