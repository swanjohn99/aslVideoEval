-- Versioned, non-destructive source association for timed student recordings.
-- NULL preserves existing combined submissions without any conversion.
ALTER TABLE uploads ADD COLUMN evaluation_manifest_json TEXT;
ALTER TABLE submissions ADD COLUMN timed_playback_json TEXT;
