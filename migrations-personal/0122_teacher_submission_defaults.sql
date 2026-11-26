-- Account-level defaults are copied into new classes.
ALTER TABLE users ADD COLUMN default_schedule_timezone TEXT;
ALTER TABLE users ADD COLUMN default_submission_deadline_time TEXT
  CHECK(default_submission_deadline_time IS NULL OR (length(default_submission_deadline_time)=5 AND default_submission_deadline_time GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(default_submission_deadline_time,1,2)<='23'));
ALTER TABLE users ADD COLUMN submission_defaults_pending INTEGER NOT NULL DEFAULT 0 CHECK(submission_defaults_pending IN (0,1));
