-- Library entries may be rich-text lessons without a video.
-- Keep videos protected through their existing asset references.
ALTER TABLE teaching_library_entries ADD COLUMN description_json TEXT NOT NULL DEFAULT '[]';
-- Rebuild to make asset_id nullable, retaining the existing rows and indexes.
CREATE TABLE teaching_library_entries_v2 (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  library_type TEXT NOT NULL CHECK (library_type IN ('unit','assignment')),
  asset_id TEXT REFERENCES assets(id),
  title TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  description_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (asset_id IS NOT NULL OR length(description_json) > 2)
);
INSERT INTO teaching_library_entries_v2
 (id,owner_id,library_type,asset_id,title,tags_json,description_json,created_at,updated_at)
SELECT id,owner_id,library_type,asset_id,title,tags_json,description_json,created_at,updated_at
FROM teaching_library_entries;
DROP TABLE teaching_library_entries;
ALTER TABLE teaching_library_entries_v2 RENAME TO teaching_library_entries;
CREATE UNIQUE INDEX teaching_library_owner_media ON teaching_library_entries(owner_id,library_type,asset_id);
CREATE INDEX teaching_library_owner_type ON teaching_library_entries(owner_id,library_type,updated_at DESC);
CREATE INDEX teaching_library_asset ON teaching_library_entries(asset_id);
CREATE UNIQUE INDEX teaching_library_owner_type_title
  ON teaching_library_entries(owner_id,library_type,lower(trim(title)));
