-- Preserve existing calendar timestamps. Legacy UTC/midnight placeholders
-- cannot be distinguished from intentional UTC/midnight choices.
ALTER TABLE classes ADD COLUMN submission_settings_configured INTEGER NOT NULL DEFAULT 1 CHECK(submission_settings_configured IN (0,1));
UPDATE classes SET submission_settings_configured=0 WHERE schedule_timezone='UTC' AND submission_deadline_time='00:00';
