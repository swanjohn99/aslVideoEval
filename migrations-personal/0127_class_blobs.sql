-- Per-class compressed blob storage for Classes2, Teacher Studio, and Student Studio.
-- Each class has one row with teacher_data (full class) and student_data (sanitized
-- published projection, NULL for draft classes) plus independent teacher/student revisions.
CREATE TABLE class_blobs (
    class_id TEXT PRIMARY KEY,
    teacher_id TEXT NOT NULL,
    video_retention_days INTEGER NOT NULL DEFAULT 60 CHECK(video_retention_days IN (60,90,180,365,730)),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    teacher_revision INTEGER NOT NULL,
    student_revision INTEGER NOT NULL DEFAULT 0,
    last_save_id TEXT,
    teacher_data BLOB NOT NULL,
    student_data BLOB,
    marked_for_deletion INTEGER NOT NULL DEFAULT 0 CHECK (marked_for_deletion IN (0, 1)),
    updated_at INTEGER NOT NULL
);

CREATE INDEX idx_class_blobs_teacher ON class_blobs (teacher_id, marked_for_deletion);

CREATE TRIGGER class_blobs_first_revision
BEFORE INSERT ON class_blobs
WHEN NEW.teacher_revision <> 1
BEGIN
    SELECT RAISE(ABORT, 'WORKSPACE_CHANGED');
END;

CREATE TRIGGER class_blobs_next_revision
BEFORE UPDATE ON class_blobs
WHEN NEW.teacher_revision <> OLD.teacher_revision + 1
  OR (OLD.last_save_id IS NOT NULL AND NEW.last_save_id = OLD.last_save_id)
BEGIN
    SELECT RAISE(ABORT, 'WORKSPACE_CHANGED');
END;
