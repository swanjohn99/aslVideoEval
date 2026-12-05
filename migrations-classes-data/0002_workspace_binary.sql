-- Opt-in Classes2 teacher workspace, never applied to the primary LMS DB.
CREATE TABLE IF NOT EXISTS teacher_workspaces (
  teacher_id TEXT NOT NULL,
  part_number INTEGER NOT NULL,
  total_parts INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  compressed_data BLOB NOT NULL,
  updated_at INTEGER NOT NULL,
  last_save_id TEXT,
  PRIMARY KEY(teacher_id,part_number)
);
-- BEFORE INSERT also fires on the part-zero UPSERT's conflict path.
-- It runs before any changes in the batch and is the compare-and-swap.
CREATE TRIGGER IF NOT EXISTS teacher_workspaces_revision_guard
BEFORE INSERT ON teacher_workspaces
WHEN NEW.part_number=0
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM experiment_state WHERE singleton=1 AND lifecycle_mode='preview' AND writes_available=1)
    THEN RAISE(ABORT,'workspace writes disabled') END;
  SELECT CASE WHEN NEW.last_save_id IS NULL OR NEW.revision<>COALESCE(
    (SELECT revision FROM teacher_workspaces WHERE teacher_id=NEW.teacher_id AND part_number=0),
    (SELECT revision FROM teacher_heads WHERE teacher_id=NEW.teacher_id),0
  )+1 OR EXISTS(SELECT 1 FROM teacher_workspaces WHERE teacher_id=NEW.teacher_id AND part_number=0 AND last_save_id=NEW.last_save_id)
    THEN RAISE(ABORT,'workspace revision changed') END;
END;
-- Once binary storage is authoritative, stale legacy saves cannot move the head.
CREATE TRIGGER IF NOT EXISTS teacher_workspaces_freeze_legacy_head
BEFORE UPDATE OF revision,generation_id ON teacher_heads
WHEN EXISTS(SELECT 1 FROM teacher_workspaces WHERE teacher_id=OLD.teacher_id AND part_number=0)
BEGIN
  SELECT RAISE(ABORT,'workspace revision changed');
END;
