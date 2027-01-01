-- SQLite revalidates all views on rename. This retired view still references the dropped quiz_questions table.
DROP VIEW IF EXISTS effective_library_entries;
-- Keep the revision map and its existing source IDs intact.
ALTER TABLE assignment_response_blobs RENAME COLUMN library2_links TO feedback_library_links;
DROP INDEX IF EXISTS response_library2_linked;
CREATE INDEX response_feedback_linked ON assignment_response_blobs(class_id)
  WHERE feedback_library_links IS NOT NULL;
