-- Only teacher feedback with live links participates in source refresh.
-- The revision map is committed with the feedback blob under the same CAS.
ALTER TABLE assignment_response_blobs ADD COLUMN library2_links TEXT;
CREATE INDEX IF NOT EXISTS response_library2_linked ON assignment_response_blobs(class_id)
  WHERE library2_links IS NOT NULL;
