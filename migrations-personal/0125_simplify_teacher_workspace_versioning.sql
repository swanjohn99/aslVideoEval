-- Follow-up to the already-applied 0124 migration. All current state lives in
-- teacher_workspaces; part zero is the revision and latest-save authority.
ALTER TABLE teacher_workspaces ADD COLUMN last_save_id TEXT;

UPDATE teacher_workspaces
SET last_save_id = (
    SELECT save_id FROM teacher_workspace_saves s
    WHERE s.teacher_id = teacher_workspaces.teacher_id
      AND s.revision = teacher_workspaces.revision
)
WHERE part_number = 0;

DROP TRIGGER teacher_workspace_saves_revision_guard;
DROP TABLE teacher_workspace_saves;
DROP TABLE teacher_workspace_heads;

-- UPSERT invokes INSERT triggers even on an existing row: only enforce the
-- first-save revision here when part zero does not exist yet.
CREATE TRIGGER teacher_workspaces_first_revision
BEFORE INSERT ON teacher_workspaces
WHEN NEW.part_number = 0
 AND NOT EXISTS (SELECT 1 FROM teacher_workspaces WHERE teacher_id = NEW.teacher_id AND part_number = 0)
 AND NEW.revision <> 1
BEGIN
    SELECT RAISE(ABORT, 'WORKSPACE_CHANGED');
END;

-- The caller supplies base_revision + 1. A stale UPSERT must raise, rather than
-- update zero rows and let subsequent part writes commit. All parts are saved
-- in the same D1 batch, starting with part zero.
CREATE TRIGGER teacher_workspaces_next_revision
BEFORE UPDATE ON teacher_workspaces
WHEN OLD.part_number = 0 AND (
    NEW.revision <> OLD.revision + 1
    OR NEW.last_save_id = OLD.last_save_id
)
BEGIN
    SELECT RAISE(ABORT, 'WORKSPACE_CHANGED');
END;
