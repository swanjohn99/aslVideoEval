-- Strictly single-writer per-participant compressed blob tables for student
-- assignment responses, teacher feedback, and lesson comments.
-- See docs/student-response-and-lesson-comment-blobs.md.

CREATE TABLE assignment_response_blobs (
    assignment_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    class_id TEXT NOT NULL,
    assignment_version TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    submitted_at INTEGER,
    student_revision INTEGER NOT NULL DEFAULT 0,
    teacher_revision INTEGER NOT NULL DEFAULT 0,
    last_student_request_id TEXT,
    last_teacher_request_id TEXT,
    published_at INTEGER,
    locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
    submitted_data BLOB,
    teacher_feedback_data BLOB,
    published_feedback_data BLOB,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (assignment_id, student_id)
);

CREATE INDEX idx_assignment_response_blobs_class_student
    ON assignment_response_blobs (class_id, student_id);

CREATE INDEX idx_assignment_response_blobs_assignment_submitted
    ON assignment_response_blobs (assignment_id, submitted_at);

CREATE TABLE lesson_teacher_comment_blobs (
    lesson_id TEXT PRIMARY KEY,
    class_id TEXT NOT NULL,
    teacher_id TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    last_request_id TEXT,
    comments_private INTEGER NOT NULL DEFAULT 0 CHECK (comments_private IN (0, 1)),
    teacher_comments_data BLOB NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX idx_lesson_teacher_comment_blobs_class
    ON lesson_teacher_comment_blobs (class_id);

CREATE TABLE lesson_student_comment_blobs (
    lesson_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    class_id TEXT NOT NULL,
    student_revision INTEGER NOT NULL DEFAULT 0,
    teacher_revision INTEGER NOT NULL DEFAULT 0,
    last_student_request_id TEXT,
    last_teacher_request_id TEXT,
    student_comments_data BLOB,
    teacher_replies_data BLOB,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (lesson_id, student_id)
);

CREATE INDEX idx_lesson_student_comment_blobs_lesson
    ON lesson_student_comment_blobs (lesson_id);

CREATE INDEX idx_lesson_student_comment_blobs_class_student
    ON lesson_student_comment_blobs (class_id, student_id);
