-- Record the student-visible activity time independently from review edits.
ALTER TABLE submissions ADD COLUMN published_at INTEGER;

-- Historical publications use the delivered asset time when available.
UPDATE submissions
SET published_at=COALESCE(
  (SELECT created_at FROM assets WHERE assets.id=submissions.published_asset_id),
  created_at
)
WHERE published=1 AND published_at IS NULL;
