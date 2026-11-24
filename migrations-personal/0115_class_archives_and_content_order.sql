-- Class archiving is reversible and does not change memberships or child data.
ALTER TABLE classes ADD COLUMN archived_at INTEGER;

-- A unit's teaching sequence is shared by lessons and assignments. Existing
-- content receives a deterministic legacy sequence; historical cross-kind
-- creation time cannot be reconstructed for assignments.
CREATE TABLE unit_content_order (
  ordinal INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id TEXT NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  item_kind TEXT NOT NULL CHECK(item_kind IN ('lesson','assignment')),
  item_id TEXT NOT NULL UNIQUE,
  UNIQUE(unit_id,item_kind,item_id)
);
CREATE INDEX unit_content_order_unit_ordinal ON unit_content_order(unit_id,ordinal);

INSERT INTO unit_content_order(unit_id,item_kind,item_id)
SELECT unit_id,item_kind,item_id FROM (
  SELECT unit_id,'lesson' AS item_kind,id AS item_id,position,0 AS kind_order,id AS stable_id
  FROM unit_lessons WHERE archived_at IS NULL AND hidden=0
  UNION ALL
  SELECT unit_id,'assignment',id,position,1,id
  FROM assignments WHERE archived_at IS NULL
)
ORDER BY unit_id,position,kind_order,stable_id;

-- Triggers cover every creation route, including import and non-dashboard code.
CREATE TRIGGER unit_content_order_lesson_insert AFTER INSERT ON unit_lessons
WHEN NEW.archived_at IS NULL AND NEW.hidden=0
BEGIN
  INSERT OR IGNORE INTO unit_content_order(unit_id,item_kind,item_id)
  VALUES(NEW.unit_id,'lesson',NEW.id);
END;
CREATE TRIGGER unit_content_order_assignment_insert AFTER INSERT ON assignments
WHEN NEW.archived_at IS NULL
BEGIN
  INSERT OR IGNORE INTO unit_content_order(unit_id,item_kind,item_id)
  VALUES(NEW.unit_id,'assignment',NEW.id);
END;
