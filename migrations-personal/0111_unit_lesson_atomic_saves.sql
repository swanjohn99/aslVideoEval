-- Extend the existing 0110 Unit Lessons schema without replacing or deleting lesson data.
ALTER TABLE units ADD COLUMN lesson_save_token TEXT;
ALTER TABLE unit_lessons ADD COLUMN committed_job_id TEXT;
