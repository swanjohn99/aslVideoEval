-- Standalone Classes2 whole-workspace storage in the application's DB binding.
-- No dependency on the former Classes Data experiment.
-- The compressed payload remains opaque; all parts form one complete workspace.
CREATE TABLE IF NOT EXISTS teacher_workspaces (
    teacher_id TEXT NOT NULL,
    part_number INTEGER NOT NULL,
    total_parts INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    compressed_data BLOB NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (teacher_id, part_number)
);

CREATE TABLE teacher_workspace_heads (
    teacher_id TEXT NOT NULL PRIMARY KEY,
    revision INTEGER NOT NULL CHECK(typeof(revision) = 'integer' AND revision BETWEEN 0 AND 9007199254740991),
    total_parts INTEGER NOT NULL CHECK(typeof(total_parts) = 'integer' AND total_parts >= 0),
    updated_at INTEGER NOT NULL CHECK(typeof(updated_at) = 'integer' AND updated_at >= 0),
    CHECK(total_parts > 0 OR revision = 0)
);

-- Preserve existing complete, zero-indexed workspaces. Inconsistent metadata or
-- missing parts deliberately fail the migration rather than inventing a head.
INSERT INTO teacher_workspace_heads (teacher_id, revision, total_parts, updated_at)
SELECT teacher_id, MAX(revision),
    CASE WHEN MIN(revision) = MAX(revision)
        AND MIN(total_parts) = MAX(total_parts)
        AND COUNT(*) = MAX(total_parts)
        AND MIN(part_number) = 0 AND MAX(part_number) = COUNT(*) - 1
        AND MIN(updated_at) >= 0
    THEN MAX(total_parts) ELSE -1 END,
    MAX(updated_at)
FROM teacher_workspaces GROUP BY teacher_id;

CREATE TABLE teacher_workspace_saves (
    teacher_id TEXT NOT NULL,
    save_id TEXT NOT NULL CHECK(length(save_id) BETWEEN 1 AND 128),
    request_hash TEXT NOT NULL CHECK(length(request_hash) = 64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
    base_revision INTEGER NOT NULL CHECK(typeof(base_revision) = 'integer' AND base_revision BETWEEN 0 AND 9007199254740990),
    revision INTEGER NOT NULL CHECK(typeof(revision) = 'integer' AND revision = base_revision + 1),
    saved_at INTEGER NOT NULL CHECK(typeof(saved_at) = 'integer' AND saved_at >= 0),
    PRIMARY KEY (teacher_id, save_id),
    UNIQUE (teacher_id, revision),
    FOREIGN KEY (teacher_id) REFERENCES teacher_workspace_heads(teacher_id)
);

-- Insert the receipt BEFORE replacing parts, in the SAME D1 batch. A stale or
-- missing head raises an error (a zero-row UPDATE alone would not abort a batch).
CREATE TRIGGER teacher_workspace_saves_revision_guard
BEFORE INSERT ON teacher_workspace_saves
WHEN NOT EXISTS (
    SELECT 1 FROM teacher_workspace_heads
    WHERE teacher_id = NEW.teacher_id AND revision = NEW.base_revision
)
BEGIN
    SELECT RAISE(ABORT, 'WORKSPACE_CHANGED');
END;
