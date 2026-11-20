-- A lock belongs to the logical video destination, never to a disposable R2 asset.
CREATE TABLE IF NOT EXISTS media_replacement_locks (
  destination_key TEXT PRIMARY KEY,
  locked_at INTEGER NOT NULL,
  trigger_kind TEXT NOT NULL,
  triggered_by TEXT
);
-- Refuse both unlocking and rewriting a previously recorded lock.
CREATE TRIGGER IF NOT EXISTS media_replacement_locks_no_delete
BEFORE DELETE ON media_replacement_locks BEGIN
  SELECT RAISE(ABORT, 'PERMANENT_REPLACEMENT_LOCK');
END;
CREATE TRIGGER IF NOT EXISTS media_replacement_locks_no_update
BEFORE UPDATE ON media_replacement_locks BEGIN
  SELECT RAISE(ABORT, 'PERMANENT_REPLACEMENT_LOCK');
END;
-- Preserve existing student review locks from deployments predating this table.
INSERT OR IGNORE INTO media_replacement_locks(destination_key,locked_at,trigger_kind,triggered_by)
SELECT 'submission:' || assignment_id || ':' || participant_id,
       COALESCE(published_at,created_at), 'legacy_review_lock', NULL
FROM submissions
WHERE in_progress_locked=1 OR submission_locked=1 OR published=1;

-- Installations may already have students who started/submitted recordings.
-- A pending, completed or superseded accepted student upload is sufficient:
-- R2 readiness is NOT a prerequisite for the instructional-video lock.
INSERT OR IGNORE INTO media_replacement_locks(destination_key,locked_at,trigger_kind,triggered_by)
SELECT 'assignment:' || activity.assignment_id, MIN(activity.started_at),
       'existing_student_upload', NULL
FROM (
  SELECT assignment_id, created_at AS started_at
  FROM media_workflows WHERE kind='submission' AND generation>0
  UNION ALL
  SELECT assignment_id, created_at AS started_at FROM submission_intents
  UNION ALL
  SELECT assignment_id, created_at AS started_at FROM submissions
) activity
JOIN assignments a ON a.id=activity.assignment_id
GROUP BY activity.assignment_id;
