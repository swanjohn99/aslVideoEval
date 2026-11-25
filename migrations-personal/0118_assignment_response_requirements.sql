ALTER TABLE assignments ADD COLUMN text_response_required INTEGER NOT NULL DEFAULT 0
  CHECK(text_response_required IN (0,1));
ALTER TABLE assignments ADD COLUMN video_response_required INTEGER NOT NULL DEFAULT 1
  CHECK(video_response_required IN (0,1));
ALTER TABLE assignments ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 0
  CHECK(content_revision >= 0);

-- Existing timed assignments already require a recorded student response.
UPDATE assignments SET video_response_required=1 WHERE extra_time_seconds IS NOT NULL AND archived_at IS NULL;
