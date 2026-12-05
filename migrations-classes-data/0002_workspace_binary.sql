-- Opt-in Classes2 teacher workspace, never applied to the primary LMS DB.
-- The latest committed generation is the head; no separately mutable pointer.
CREATE TABLE IF NOT EXISTS workspace_v2_generations (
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
CREATE TABLE IF NOT EXISTS workspace_v2_parts (
  teacher_id TEXT NOT NULL,
  save_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  gzip BLOB NOT NULL CHECK(typeof(gzip)='blob' AND length(gzip) BETWEEN 1 AND 1800000),
  PRIMARY KEY(teacher_id,save_id,ordinal),
  FOREIGN KEY(teacher_id,save_id) REFERENCES workspace_v2_generations(teacher_id,save_id)
);
-- Evaluated inside the same D1 batch as the generation, receipt, and parts.
CREATE TRIGGER IF NOT EXISTS workspace_v2_revision_guard
BEFORE INSERT ON workspace_v2_generations
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM experiment_state WHERE singleton=1 AND lifecycle_mode='preview' AND writes_available=1)
    THEN RAISE(ABORT,'workspace writes disabled') END;
  SELECT CASE WHEN COALESCE(
    (SELECT MAX(revision) FROM workspace_v2_generations WHERE teacher_id=NEW.teacher_id),
    (SELECT revision FROM teacher_heads WHERE teacher_id=NEW.teacher_id),0
  )<>COALESCE(NEW.reviewed_revision,NEW.base_revision)
  OR NEW.revision<>COALESCE(NEW.reviewed_revision,NEW.base_revision)+1
    THEN RAISE(ABORT,'workspace revision changed') END;
END;
-- Once a teacher uses the binary path, stale legacy clients cannot advance
-- the old head (including a legacy save that began before the cutover).
CREATE TRIGGER IF NOT EXISTS workspace_v2_freeze_legacy_head
BEFORE UPDATE OF revision,generation_id ON teacher_heads
WHEN EXISTS(SELECT 1 FROM workspace_v2_generations WHERE teacher_id=OLD.teacher_id)
BEGIN
  SELECT RAISE(ABORT,'workspace revision changed');
END;
