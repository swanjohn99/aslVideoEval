-- Existing schedules close at midnight at the end of their selected day.
ALTER TABLE classes ADD COLUMN submission_deadline_time TEXT NOT NULL DEFAULT '00:00'
  CHECK(length(submission_deadline_time)=5 AND submission_deadline_time GLOB '[0-2][0-9]:[0-5][0-9]' AND substr(submission_deadline_time,1,2)<='23');
DROP TRIGGER IF EXISTS immutable_class_timezone;
