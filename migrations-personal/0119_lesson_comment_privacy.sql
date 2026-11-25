-- Public class discussions remain the default for existing and new lessons.
ALTER TABLE unit_lessons ADD COLUMN comments_private INTEGER NOT NULL DEFAULT 0
  CHECK(comments_private IN (0,1));
