-- Teacher Studio & Classes2 D1 read-efficiency schema:
-- 1. Incremental assignment activity counters (avoids recounting assignment_response_blobs on refresh).
-- 2. Incremental member_count on class_blobs (avoids correlated COUNT(*) over class_blob_memberships).
-- 3. Per-teacher sync revision counters (assets_revision, inactive_classes_revision) so unchanged
--    asset metadata and archived/inactive class metadata are skipped on refresh.
-- 4. Covering/partial indexes for active-vs-inactive class metadata and uncommitted media_workflows.

-- 1. Incremental assignment activity counts
CREATE TABLE IF NOT EXISTS assignment_activity_counts (
    class_id TEXT NOT NULL REFERENCES class_blobs(class_id) ON DELETE CASCADE,
    assignment_id TEXT NOT NULL,
    students_started INTEGER NOT NULL DEFAULT 0 CHECK (students_started >= 0),
    students_submitted INTEGER NOT NULL DEFAULT 0 CHECK (students_submitted >= 0),
    PRIMARY KEY (class_id, assignment_id)
);

INSERT OR REPLACE INTO assignment_activity_counts(class_id, assignment_id, students_started, students_submitted)
SELECT r.class_id, r.assignment_id, COUNT(*), COUNT(r.submitted_at)
FROM assignment_response_blobs r
JOIN class_blobs b ON b.class_id = r.class_id
GROUP BY r.class_id, r.assignment_id;

CREATE TRIGGER IF NOT EXISTS assignment_activity_counts_after_insert
AFTER INSERT ON assignment_response_blobs
WHEN EXISTS (SELECT 1 FROM class_blobs WHERE class_id = NEW.class_id)
BEGIN
    INSERT INTO assignment_activity_counts(class_id, assignment_id, students_started, students_submitted)
    VALUES (NEW.class_id, NEW.assignment_id, 1, CASE WHEN NEW.submitted_at IS NOT NULL THEN 1 ELSE 0 END)
    ON CONFLICT(class_id, assignment_id) DO UPDATE SET
        students_started = students_started + 1,
        students_submitted = students_submitted + CASE WHEN NEW.submitted_at IS NOT NULL THEN 1 ELSE 0 END;
END;

CREATE TRIGGER IF NOT EXISTS assignment_activity_counts_after_update_submitted
AFTER UPDATE OF submitted_at ON assignment_response_blobs
WHEN (OLD.submitted_at IS NULL) <> (NEW.submitted_at IS NULL)
BEGIN
    UPDATE assignment_activity_counts
    SET students_submitted = MAX(0, students_submitted + CASE WHEN NEW.submitted_at IS NOT NULL THEN 1 ELSE -1 END)
    WHERE class_id = NEW.class_id AND assignment_id = NEW.assignment_id;
END;

CREATE TRIGGER IF NOT EXISTS assignment_activity_counts_after_delete
AFTER DELETE ON assignment_response_blobs
BEGIN
    UPDATE assignment_activity_counts
    SET students_started = MAX(0, students_started - 1),
        students_submitted = MAX(0, students_submitted - CASE WHEN OLD.submitted_at IS NOT NULL THEN 1 ELSE 0 END)
    WHERE class_id = OLD.class_id AND assignment_id = OLD.assignment_id;
    DELETE FROM assignment_activity_counts
    WHERE class_id = OLD.class_id AND assignment_id = OLD.assignment_id AND students_started <= 0;
END;

-- 2. Incremental member_count on class_blobs
-- Scope class_blobs_next_revision to content/lifecycle columns so membership count maintenance
-- does not trip the optimistic teacher_revision guard.
DROP TRIGGER IF EXISTS class_blobs_next_revision;
CREATE TRIGGER class_blobs_next_revision
BEFORE UPDATE OF active, teacher_revision, student_revision, last_save_id, teacher_data, student_data, marked_for_deletion, updated_at ON class_blobs
WHEN NEW.teacher_revision <> OLD.teacher_revision + 1
  OR (OLD.last_save_id IS NOT NULL AND NEW.last_save_id = OLD.last_save_id)
BEGIN
    SELECT RAISE(ABORT, 'WORKSPACE_CHANGED');
END;

ALTER TABLE class_blobs ADD COLUMN member_count INTEGER NOT NULL DEFAULT 0;

UPDATE class_blobs
SET member_count = (
    SELECT COUNT(*) FROM class_blob_memberships m WHERE m.class_id = class_blobs.class_id
);

CREATE TRIGGER IF NOT EXISTS class_blobs_member_count_after_insert
AFTER INSERT ON class_blob_memberships
BEGIN
    UPDATE class_blobs SET member_count = member_count + 1 WHERE class_id = NEW.class_id;
END;

CREATE TRIGGER IF NOT EXISTS class_blobs_member_count_after_delete
AFTER DELETE ON class_blob_memberships
BEGIN
    UPDATE class_blobs SET member_count = MAX(0, member_count - 1) WHERE class_id = OLD.class_id;
END;

-- 3. Per-teacher lightweight revision counters for asset metadata and inactive classes
CREATE TABLE IF NOT EXISTS teacher_sync_revisions (
    teacher_id TEXT PRIMARY KEY,
    assets_revision INTEGER NOT NULL DEFAULT 0,
    inactive_classes_revision INTEGER NOT NULL DEFAULT 0
);

CREATE TRIGGER IF NOT EXISTS teacher_sync_assets_after_insert
AFTER INSERT ON assets
BEGIN
    INSERT INTO teacher_sync_revisions(teacher_id, assets_revision, inactive_classes_revision)
    VALUES (NEW.owner_id, 1, 0)
    ON CONFLICT(teacher_id) DO UPDATE SET assets_revision = assets_revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS teacher_sync_assets_after_update
AFTER UPDATE ON assets
BEGIN
    INSERT INTO teacher_sync_revisions(teacher_id, assets_revision, inactive_classes_revision)
    VALUES (NEW.owner_id, 1, 0)
    ON CONFLICT(teacher_id) DO UPDATE SET assets_revision = assets_revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS teacher_sync_assets_after_delete
AFTER DELETE ON assets
BEGIN
    INSERT INTO teacher_sync_revisions(teacher_id, assets_revision, inactive_classes_revision)
    VALUES (OLD.owner_id, 1, 0)
    ON CONFLICT(teacher_id) DO UPDATE SET assets_revision = assets_revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS teacher_sync_workflows_after_insert
AFTER INSERT ON media_workflows
WHEN NEW.asset_id IS NOT NULL AND NEW.status <> 'committed'
BEGIN
    INSERT INTO teacher_sync_revisions(teacher_id, assets_revision, inactive_classes_revision)
    VALUES (NEW.owner_id, 1, 0)
    ON CONFLICT(teacher_id) DO UPDATE SET assets_revision = assets_revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS teacher_sync_workflows_after_update
AFTER UPDATE OF status, asset_id ON media_workflows
WHEN (OLD.asset_id IS NOT NEW.asset_id) OR ((OLD.status <> 'committed') <> (NEW.status <> 'committed'))
BEGIN
    INSERT INTO teacher_sync_revisions(teacher_id, assets_revision, inactive_classes_revision)
    VALUES (NEW.owner_id, 1, 0)
    ON CONFLICT(teacher_id) DO UPDATE SET assets_revision = assets_revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS teacher_sync_workflows_after_delete
AFTER DELETE ON media_workflows
WHEN OLD.asset_id IS NOT NULL AND OLD.status <> 'committed'
BEGIN
    INSERT INTO teacher_sync_revisions(teacher_id, assets_revision, inactive_classes_revision)
    VALUES (OLD.owner_id, 1, 0)
    ON CONFLICT(teacher_id) DO UPDATE SET assets_revision = assets_revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS teacher_sync_inactive_class_after_insert
AFTER INSERT ON class_blobs
WHEN NEW.active = 0
BEGIN
    INSERT INTO teacher_sync_revisions(teacher_id, assets_revision, inactive_classes_revision)
    VALUES (NEW.teacher_id, 0, 1)
    ON CONFLICT(teacher_id) DO UPDATE SET inactive_classes_revision = inactive_classes_revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS teacher_sync_inactive_class_after_update
AFTER UPDATE OF active, teacher_revision, marked_for_deletion, member_count ON class_blobs
WHEN OLD.active = 0 OR NEW.active = 0
BEGIN
    INSERT INTO teacher_sync_revisions(teacher_id, assets_revision, inactive_classes_revision)
    VALUES (NEW.teacher_id, 0, 1)
    ON CONFLICT(teacher_id) DO UPDATE SET inactive_classes_revision = inactive_classes_revision + 1;
END;

CREATE TRIGGER IF NOT EXISTS teacher_sync_inactive_class_after_delete
AFTER DELETE ON class_blobs
WHEN OLD.active = 0
BEGIN
    INSERT INTO teacher_sync_revisions(teacher_id, assets_revision, inactive_classes_revision)
    VALUES (OLD.teacher_id, 0, 1)
    ON CONFLICT(teacher_id) DO UPDATE SET inactive_classes_revision = inactive_classes_revision + 1;
END;

-- 4. Indexes for active/inactive class metadata separation and uncommitted workflow checks
CREATE INDEX IF NOT EXISTS idx_class_blobs_teacher_active
    ON class_blobs (teacher_id, marked_for_deletion, active, class_id);

CREATE INDEX IF NOT EXISTS idx_media_workflows_uncommitted_asset
    ON media_workflows (asset_id)
    WHERE status <> 'committed' AND asset_id IS NOT NULL;
