-- Reusable assignment definitions preserve full instructional configuration.
ALTER TABLE teaching_library_entries ADD COLUMN assignment_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE teaching_library_entries ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE teaching_library_entries ADD COLUMN readiness TEXT NOT NULL DEFAULT 'ready'
  CHECK(readiness IN ('ready','pending','needs_attention'));

-- A Unit Library entry is an ordered composition of the owner's reusable
-- lessons and assignments. Child FKs make deletion remove all occurrences.
CREATE TABLE unit_library_entries (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  favorite INTEGER NOT NULL DEFAULT 0 CHECK(favorite IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX unit_library_owner_title ON unit_library_entries(owner_id,lower(trim(title)));
CREATE INDEX unit_library_owner_updated ON unit_library_entries(owner_id,updated_at DESC,id);
CREATE TABLE unit_library_items (
  id TEXT PRIMARY KEY,
  unit_entry_id TEXT NOT NULL REFERENCES unit_library_entries(id) ON DELETE CASCADE,
  child_entry_id TEXT NOT NULL REFERENCES teaching_library_entries(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  UNIQUE(unit_entry_id,position)
);
CREATE INDEX unit_library_items_child ON unit_library_items(child_entry_id);

-- A child definition being removed also removes its occurrences and advances
-- affected composition revisions so an open editor detects the change.
CREATE TRIGGER unit_library_child_delete AFTER DELETE ON teaching_library_entries
BEGIN
  UPDATE unit_library_entries SET revision=revision+1,updated_at=CAST(strftime('%s','now') AS INTEGER)*1000
    WHERE id IN (SELECT unit_entry_id FROM unit_library_items WHERE child_entry_id=OLD.id);
  DELETE FROM unit_library_items WHERE child_entry_id=OLD.id;
END;
