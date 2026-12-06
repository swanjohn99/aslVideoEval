-- Classes2 isolated database only. Same payload schema as PR #257.
-- IF NOT EXISTS also supports an already provisioned teacher_workspaces table.
CREATE TABLE IF NOT EXISTS teacher_workspaces (
    teacher_id TEXT NOT NULL,
    part_number INTEGER NOT NULL,
    total_parts INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    compressed_data BLOB NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (teacher_id, part_number)
);
-- Metadata only, never a historical compressed workspace.
CREATE TABLE IF NOT EXISTS teacher_workspace_receipts (
  teacher_id TEXT NOT NULL,
  save_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0),
  base_revision INTEGER NOT NULL CHECK(base_revision>=0),
  reviewed_revision INTEGER CHECK(reviewed_revision IS NULL OR reviewed_revision>=base_revision),
  checksum TEXT NOT NULL CHECK(length(checksum)=64),
  compressed_bytes INTEGER NOT NULL CHECK(compressed_bytes BETWEEN 1 AND 3600000),
  part_count INTEGER NOT NULL CHECK(part_count=(compressed_bytes+1799999)/1800000),
  accepted_at INTEGER NOT NULL,
  PRIMARY KEY(teacher_id,save_id),
  UNIQUE(teacher_id,revision)
);
-- Guard runs BEFORE the first modification to payload parts in the same batch.
CREATE TRIGGER IF NOT EXISTS teacher_workspace_revision_guard
BEFORE INSERT ON teacher_workspace_receipts
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM experiment_state WHERE singleton=1 AND lifecycle_mode='preview' AND writes_available=1)
    THEN RAISE(ABORT,'workspace writes disabled') END;
  SELECT CASE WHEN COALESCE(
    (SELECT revision FROM teacher_workspaces WHERE teacher_id=NEW.teacher_id AND part_number=0),
    (SELECT revision FROM teacher_heads WHERE teacher_id=NEW.teacher_id),0
  )<>COALESCE(NEW.reviewed_revision,NEW.base_revision)
  OR NEW.revision<>COALESCE(NEW.reviewed_revision,NEW.base_revision)+1
    THEN RAISE(ABORT,'workspace revision changed') END;
END;
CREATE TRIGGER IF NOT EXISTS teacher_workspace_freeze_legacy_head
BEFORE UPDATE OF revision,generation_id ON teacher_heads
WHEN EXISTS(SELECT 1 FROM teacher_workspaces WHERE teacher_id=OLD.teacher_id)
BEGIN
  SELECT RAISE(ABORT,'workspace revision changed');
END;
