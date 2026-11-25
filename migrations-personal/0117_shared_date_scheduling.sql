-- Keep publication separate from draft scheduling. release_at remains the
-- legacy publication gate: 1 means published with an inherited start.
ALTER TABLE assignments ADD COLUMN schedule_starts_at INTEGER;
UPDATE assignments SET schedule_starts_at=release_at WHERE release_at IS NOT NULL;
