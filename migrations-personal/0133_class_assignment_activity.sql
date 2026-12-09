-- Per-class pre-aggregated assignment activity counts (at most 1 row per class).
-- Eliminates O(classes * assignments * students) scans over assignment_response_blobs
-- during Classes2 and Teacher Studio sync while avoiding BLOB rewrites on class_blobs.
CREATE TABLE IF NOT EXISTS class_assignment_activity (
    class_id TEXT PRIMARY KEY REFERENCES class_blobs(class_id) ON DELETE CASCADE,
    activity_json TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL DEFAULT 0
);

-- Backfill from any existing assignment_response_blobs rows.
INSERT OR REPLACE INTO class_assignment_activity (class_id, activity_json, updated_at)
SELECT
    class_id,
    json_group_object(assignment_id, json_array(students_started, students_submitted)),
    MAX(last_updated)
FROM (
    SELECT
        r.class_id,
        r.assignment_id,
        COUNT(*) AS students_started,
        COUNT(r.submitted_at) AS students_submitted,
        MAX(r.updated_at) AS last_updated
    FROM assignment_response_blobs r
    JOIN class_blobs b ON b.class_id = r.class_id
    GROUP BY r.class_id, r.assignment_id
)
GROUP BY class_id;

CREATE TRIGGER IF NOT EXISTS trg_assignment_response_activity_insert
AFTER INSERT ON assignment_response_blobs
BEGIN
    INSERT INTO class_assignment_activity (class_id, activity_json, updated_at)
    VALUES (
        NEW.class_id,
        json_object(NEW.assignment_id, json_array(1, CASE WHEN NEW.submitted_at IS NOT NULL THEN 1 ELSE 0 END)),
        NEW.updated_at
    )
    ON CONFLICT(class_id) DO UPDATE SET
        activity_json = json_set(
            class_assignment_activity.activity_json,
            '$."' || replace(NEW.assignment_id, '"', '""') || '"',
            json_array(
                COALESCE(json_extract(class_assignment_activity.activity_json, '$."' || replace(NEW.assignment_id, '"', '""') || '"[0]'), 0) + 1,
                COALESCE(json_extract(class_assignment_activity.activity_json, '$."' || replace(NEW.assignment_id, '"', '""') || '"[1]'), 0)
                    + CASE WHEN NEW.submitted_at IS NOT NULL THEN 1 ELSE 0 END
            )
        ),
        updated_at = MAX(class_assignment_activity.updated_at, NEW.updated_at);
END;

CREATE TRIGGER IF NOT EXISTS trg_assignment_response_activity_submit
AFTER UPDATE OF submitted_at ON assignment_response_blobs
WHEN OLD.submitted_at IS NULL AND NEW.submitted_at IS NOT NULL
BEGIN
    INSERT INTO class_assignment_activity (class_id, activity_json, updated_at)
    VALUES (
        NEW.class_id,
        json_object(NEW.assignment_id, json_array(1, 1)),
        NEW.updated_at
    )
    ON CONFLICT(class_id) DO UPDATE SET
        activity_json = json_set(
            class_assignment_activity.activity_json,
            '$."' || replace(NEW.assignment_id, '"', '""') || '"',
            json_array(
                COALESCE(json_extract(class_assignment_activity.activity_json, '$."' || replace(NEW.assignment_id, '"', '""') || '"[0]'), 1),
                COALESCE(json_extract(class_assignment_activity.activity_json, '$."' || replace(NEW.assignment_id, '"', '""') || '"[1]'), 0) + 1
            )
        ),
        updated_at = MAX(class_assignment_activity.updated_at, NEW.updated_at);
END;

CREATE TRIGGER IF NOT EXISTS trg_assignment_response_activity_unsubmit
AFTER UPDATE OF submitted_at ON assignment_response_blobs
WHEN OLD.submitted_at IS NOT NULL AND NEW.submitted_at IS NULL
BEGIN
    UPDATE class_assignment_activity
    SET
        activity_json = json_set(
            activity_json,
            '$."' || replace(NEW.assignment_id, '"', '""') || '"',
            json_array(
                COALESCE(json_extract(activity_json, '$."' || replace(NEW.assignment_id, '"', '""') || '"[0]'), 1),
                MAX(0, COALESCE(json_extract(activity_json, '$."' || replace(NEW.assignment_id, '"', '""') || '"[1]'), 1) - 1)
            )
        ),
        updated_at = MAX(updated_at, NEW.updated_at)
    WHERE class_id = NEW.class_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_assignment_response_activity_delete
AFTER DELETE ON assignment_response_blobs
BEGIN
    UPDATE class_assignment_activity
    SET activity_json = CASE
        WHEN COALESCE(json_extract(activity_json, '$."' || replace(OLD.assignment_id, '"', '""') || '"[0]'), 0) <= 1
        THEN json_remove(activity_json, '$."' || replace(OLD.assignment_id, '"', '""') || '"')
        ELSE json_set(
            activity_json,
            '$."' || replace(OLD.assignment_id, '"', '""') || '"',
            json_array(
                COALESCE(json_extract(activity_json, '$."' || replace(OLD.assignment_id, '"', '""') || '"[0]'), 1) - 1,
                MAX(0, COALESCE(json_extract(activity_json, '$."' || replace(OLD.assignment_id, '"', '""') || '"[1]'), 0)
                    - CASE WHEN OLD.submitted_at IS NOT NULL THEN 1 ELSE 0 END)
            )
        )
    END
    WHERE class_id = OLD.class_id;
    DELETE FROM class_assignment_activity
    WHERE class_id = OLD.class_id AND activity_json = '{}';
END;
