-- Unit-specific lessons link existing reusable media rather than copying R2 objects.
ALTER TABLE units ADD COLUMN lessons_revision INTEGER NOT NULL DEFAULT 0;
CREATE TABLE unit_lessons (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  source_library_id TEXT,
  source_feedback_id TEXT,
  base_title TEXT NOT NULL,
  base_description_json TEXT NOT NULL DEFAULT '[]',
  base_asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
  title_override TEXT,
  description_override_json TEXT,
  video_mode TEXT NOT NULL DEFAULT 'inherit'
    CHECK(video_mode IN ('inherit','replace','remove')),
  asset_override_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
  pending_job_id TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX unit_lessons_unit_order ON unit_lessons(unit_id,position,id);
CREATE INDEX unit_lessons_base_media ON unit_lessons(base_asset_id);
CREATE INDEX unit_lessons_override_media ON unit_lessons(asset_override_id);
CREATE UNIQUE INDEX unit_lessons_feedback ON unit_lessons(unit_id,source_feedback_id)
  WHERE source_feedback_id IS NOT NULL;
-- Multiple library records may reuse one media asset with different unique titles.
DROP INDEX IF EXISTS teaching_library_owner_media;
CREATE INDEX teaching_library_owner_media ON teaching_library_entries(owner_id,library_type,asset_id);
