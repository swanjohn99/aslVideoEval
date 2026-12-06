-- Follow-up to already-applied migrations 0124 and 0125.
-- Adds the active workspace flag (1 = editable active classes, 0 = read-only past classes)
-- to teacher_workspaces and scopes the primary key and part-zero revision guard by active.
DROP TRIGGER IF EXISTS teacher_workspaces_first_revision;
DROP TRIGGER IF EXISTS teacher_workspaces_next_revision;

ALTER TABLE teacher_workspaces RENAME TO teacher_workspaces_previous;

CREATE TABLE teacher_workspaces (
    teacher_id TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
    part_number INTEGER NOT NULL,
    total_parts INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    compressed_data BLOB NOT NULL,
    updated_at INTEGER NOT NULL,
    last_save_id TEXT,
    PRIMARY KEY (teacher_id, active, part_number)
);

INSERT INTO teacher_workspaces (
    teacher_id,
    active,
    part_number,
    total_parts,
    revision,
    compressed_data,
    updated_at,
    last_save_id
)
SELECT
    teacher_id,
    1,
    part_number,
    total_parts,
    revision,
    compressed_data,
    updated_at,
    last_save_id
FROM teacher_workspaces_previous;

DROP TABLE teacher_workspaces_previous;

CREATE TRIGGER teacher_workspaces_first_revision
BEFORE INSERT ON teacher_workspaces
WHEN NEW.part_number = 0
 AND NOT EXISTS (
     SELECT 1 FROM teacher_workspaces
     WHERE teacher_id = NEW.teacher_id
       AND active = NEW.active
       AND part_number = 0
 )
 AND NEW.revision <> 1
BEGIN
    SELECT RAISE(ABORT, 'WORKSPACE_CHANGED');
END;

CREATE TRIGGER teacher_workspaces_next_revision
BEFORE UPDATE ON teacher_workspaces
WHEN OLD.part_number = 0 AND (
    NEW.revision <> OLD.revision + 1
    OR NEW.last_save_id = OLD.last_save_id
)
BEGIN
    SELECT RAISE(ABORT, 'WORKSPACE_CHANGED');
END;
