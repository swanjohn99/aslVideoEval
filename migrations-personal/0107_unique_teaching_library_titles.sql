-- Protect each teacher's Unit Lesson and Assignment Library from duplicate titles.
-- Match titles ignoring leading/trailing whitespace and ASCII letter case.
-- Existing duplicates are renamed deterministically before the unique index is installed.
WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (
    PARTITION BY owner_id, library_type, lower(trim(title))
    ORDER BY created_at ASC, id ASC
  ) AS title_rank
  FROM teaching_library_entries
)
UPDATE teaching_library_entries
SET title=substr(trim(title),1,135) || ' [' || id || ']'
WHERE id IN (SELECT id FROM ranked WHERE title_rank > 1);

CREATE UNIQUE INDEX IF NOT EXISTS teaching_library_owner_type_title
  ON teaching_library_entries(owner_id,library_type,lower(trim(title)));
