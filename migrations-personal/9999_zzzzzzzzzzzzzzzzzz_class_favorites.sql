-- Private organization metadata; never changes access or lifecycle.
CREATE TABLE class_favorites (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  PRIMARY KEY(owner_id,class_id)
);
