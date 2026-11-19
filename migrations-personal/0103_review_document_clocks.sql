-- Review document clocks are independent of workspace metadata and media upload.
-- Epoch milliseconds are provided by the editing client when Done changes a
-- review; Save copies that timestamp to D1 without inventing a new edit time.
ALTER TABLE submissions ADD COLUMN review_updated_at_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assignment_inbox_reviews ADD COLUMN review_updated_at_ms INTEGER NOT NULL DEFAULT 0;

-- Existing reviews predate this field. Preserve a stable baseline timestamp.
UPDATE submissions SET review_updated_at_ms=created_at WHERE review_updated_at_ms=0;
UPDATE assignment_inbox_reviews SET review_updated_at_ms=created_at WHERE review_updated_at_ms=0;
