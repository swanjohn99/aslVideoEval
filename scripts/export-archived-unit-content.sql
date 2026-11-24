-- Read-only recovery export. Run:
-- npx wrangler d1 execute clipresponse-personal --remote --file scripts/export-archived-unit-content.sql --json
-- Store output securely: it includes student submissions and reviews.
SELECT * FROM content_reset_batches WHERE id='unit-content-reset-v1';
SELECT * FROM assignments WHERE archived_at IS NOT NULL;
SELECT * FROM unit_lessons WHERE archived_at IS NOT NULL;
SELECT * FROM unit_feedback_videos WHERE archived_at IS NOT NULL;
SELECT s.* FROM submissions s JOIN assignments a ON a.id=s.assignment_id WHERE a.archived_at IS NOT NULL;
SELECT e.* FROM evaluation_attempts e JOIN assignments a ON a.id=e.assignment_id WHERE a.archived_at IS NOT NULL;
SELECT q.* FROM quiz_questions q JOIN assignments a ON a.id=q.assignment_id WHERE a.archived_at IS NOT NULL;
SELECT qa.* FROM quiz_answers qa JOIN quiz_questions q ON q.id=qa.question_id
  JOIN assignments a ON a.id=q.assignment_id WHERE a.archived_at IS NOT NULL;
SELECT r.* FROM assignment_inbox_reviews r JOIN assignments a ON a.id=r.assignment_id WHERE a.archived_at IS NOT NULL;
SELECT c.* FROM unit_feedback_comments c JOIN unit_feedback_videos v ON v.id=c.video_id WHERE v.archived_at IS NOT NULL;
