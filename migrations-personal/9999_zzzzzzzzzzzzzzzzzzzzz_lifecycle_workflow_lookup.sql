-- Support indexed pending assignment-media checks during publication.
CREATE INDEX IF NOT EXISTS media_workflows_pending_assignment
  ON media_workflows(owner_id, assignment_id, expires_at)
  WHERE kind='assignment' AND status IN ('reserved','uploading','ready');
