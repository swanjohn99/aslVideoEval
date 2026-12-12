-- Student response sync: indexed per-student enumeration and O(1) unchanged check.
CREATE INDEX IF NOT EXISTS idx_assignment_response_blobs_student_assignment
  ON assignment_response_blobs(student_id, assignment_id);

CREATE TABLE IF NOT EXISTS student_response_sync_revisions (
  student_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 0
);

CREATE TRIGGER IF NOT EXISTS student_response_sync_insert
AFTER INSERT ON assignment_response_blobs
BEGIN
  INSERT INTO student_response_sync_revisions(student_id, revision) VALUES(NEW.student_id, 1)
  ON CONFLICT(student_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS student_response_sync_update
AFTER UPDATE ON assignment_response_blobs
BEGIN
  INSERT INTO student_response_sync_revisions(student_id, revision) VALUES(NEW.student_id, 1)
  ON CONFLICT(student_id) DO UPDATE SET revision = revision + 1;
  INSERT INTO student_response_sync_revisions(student_id, revision)
  SELECT OLD.student_id, 1 WHERE OLD.student_id <> NEW.student_id
  ON CONFLICT(student_id) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS student_response_sync_delete
AFTER DELETE ON assignment_response_blobs
BEGIN
  INSERT INTO student_response_sync_revisions(student_id, revision) VALUES(OLD.student_id, 1)
  ON CONFLICT(student_id) DO UPDATE SET revision = revision + 1;
END;

-- Class asset access can change without an assets/media_workflows mutation.
CREATE TRIGGER IF NOT EXISTS teacher_sync_class_asset_insert
AFTER INSERT ON media_references
WHEN NEW.source_type='class'
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id, assets_revision, inactive_classes_revision)
  SELECT teacher_id, 1, 0 FROM class_blobs WHERE class_id = NEW.source_id
  ON CONFLICT(teacher_id) DO UPDATE SET assets_revision = assets_revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS teacher_sync_class_asset_delete
AFTER DELETE ON media_references
WHEN OLD.source_type='class'
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id, assets_revision, inactive_classes_revision)
  SELECT teacher_id, 1, 0 FROM class_blobs WHERE class_id = OLD.source_id
  ON CONFLICT(teacher_id) DO UPDATE SET assets_revision = assets_revision + 1;
END;

-- An archived class may still have a response activity correction. Its cached
-- metadata must be invalidated even though the class definition did not change.
CREATE TRIGGER IF NOT EXISTS teacher_sync_inactive_activity_insert
AFTER INSERT ON class_assignment_activity
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id, assets_revision, inactive_classes_revision)
  SELECT teacher_id, 0, 1 FROM class_blobs WHERE class_id = NEW.class_id AND active = 0
  ON CONFLICT(teacher_id) DO UPDATE SET inactive_classes_revision = inactive_classes_revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS teacher_sync_inactive_activity_update
AFTER UPDATE ON class_assignment_activity
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id, assets_revision, inactive_classes_revision)
  SELECT teacher_id, 0, 1 FROM class_blobs WHERE class_id = NEW.class_id AND active = 0
  ON CONFLICT(teacher_id) DO UPDATE SET inactive_classes_revision = inactive_classes_revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS teacher_sync_inactive_activity_delete
AFTER DELETE ON class_assignment_activity
BEGIN
  INSERT INTO teacher_sync_revisions(teacher_id, assets_revision, inactive_classes_revision)
  SELECT teacher_id, 0, 1 FROM class_blobs WHERE class_id = OLD.class_id AND active = 0
  ON CONFLICT(teacher_id) DO UPDATE SET inactive_classes_revision = inactive_classes_revision + 1;
END;

-- Invalidate old cached revision markers once at migration time, including
-- owners/classes that predate 0135 and have no counter row yet.
INSERT OR IGNORE INTO teacher_sync_revisions(teacher_id)
SELECT DISTINCT owner_id FROM assets;
INSERT OR IGNORE INTO teacher_sync_revisions(teacher_id)
SELECT DISTINCT teacher_id FROM class_blobs;
UPDATE teacher_sync_revisions
SET assets_revision = assets_revision + 1, inactive_classes_revision = inactive_classes_revision + 1;
