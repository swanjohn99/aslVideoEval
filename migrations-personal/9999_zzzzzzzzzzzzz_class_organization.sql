-- Preferences use compare-and-swap independently for each account and view.
ALTER TABLE class_organizer_preferences ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS class_labels_owner_order ON class_labels(owner_id,position,id);
CREATE INDEX IF NOT EXISTS class_label_memberships_class ON class_label_memberships(class_id);
