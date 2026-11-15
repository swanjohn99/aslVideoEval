-- Review progress survives feedback deletion, browser refreshes, and replacement attempts.
ALTER TABLE submissions ADD COLUMN in_progress_locked INTEGER NOT NULL DEFAULT 0 CHECK(in_progress_locked IN (0,1));
CREATE INDEX IF NOT EXISTS idx_submissions_student_review_lock ON submissions(participant_id,in_progress_locked);
CREATE TRIGGER IF NOT EXISTS submissions_review_lock_one_way
BEFORE UPDATE OF in_progress_locked ON submissions
FOR EACH ROW WHEN OLD.in_progress_locked=1 AND NEW.in_progress_locked<>1
BEGIN
  SELECT RAISE(ABORT, 'Review in progress cannot be reversed');
END;
