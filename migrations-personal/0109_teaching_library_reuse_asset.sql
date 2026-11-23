-- Save New can create another uniquely titled lesson using the same R2 asset.
-- The owner/type/title unique index remains the authority on duplicate names.
-- Asset references are still counted individually for retention protection.
DROP INDEX IF EXISTS teaching_library_owner_media;
CREATE INDEX IF NOT EXISTS teaching_library_owner_media
  ON teaching_library_entries(owner_id, library_type, asset_id);
