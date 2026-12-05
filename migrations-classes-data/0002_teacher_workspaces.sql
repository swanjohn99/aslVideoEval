-- Classes2 experiment database (CLASSES_DATA_DB) only.
CREATE TABLE teacher_workspaces (
    teacher_id TEXT NOT NULL,
    part_number INTEGER NOT NULL,
    total_parts INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    compressed_data BLOB NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (teacher_id, part_number)
);
