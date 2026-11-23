-- Ordered unit lessons refer to existing media; metadata overrides never mutate a Library entry.
-- A pending job is valid unit content while its IndexedDB-first upload syncs to R2.
ALTER TABLE units ADD COLUMN lesson_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE units ADD COLUMN lesson_update_token TEXT;
CREATE TABLE unit_lessons (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  library_entry_id TEXT REFERENCES teaching_library_entries(id) ON DELETE SET NULL,
  source_title TEXT NOT NULL,
  source_description_json TEXT NOT NULL DEFAULT '[]',
  source_asset_id TEXT REFERENCES assets(id),
  title_override TEXT,
  description_override_json TEXT,
  asset_override_id TEXT REFERENCES assets(id),
  video_removed INTEGER NOT NULL DEFAULT 0 CHECK(video_removed IN (0,1)),
  pending_job_id TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX unit_lessons_order ON unit_lessons(unit_id,position,id);
CREATE INDEX unit_lessons_source_asset ON unit_lessons(source_asset_id);
CREATE INDEX unit_lessons_override_asset ON unit_lessons(asset_override_id);
-- Preserve all existing posted teacher videos, in their original order.
-- The original discussion posts and any feedback remain intact.
INSERT INTO unit_lessons
  (id,unit_id,source_title,source_asset_id,position,created_at,updated_at)
SELECT 'legacy:' || f.id,f.unit_id,COALESCE(NULLIF(trim(f.title),''),'Unit video'),
  f.asset_id,
  (SELECT COUNT(*) FROM unit_feedback_videos older WHERE older.unit_id=f.unit_id
    AND (older.created_at<f.created_at OR
      (older.created_at=f.created_at AND older.id<f.id))),
  f.created_at,f.created_at
FROM unit_feedback_videos f WHERE f.asset_id IS NOT NULL;
