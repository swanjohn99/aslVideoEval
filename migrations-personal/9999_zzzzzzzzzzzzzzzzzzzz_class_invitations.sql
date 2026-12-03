CREATE TABLE class_invitations (
  class_id TEXT PRIMARY KEY NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16))))
);

INSERT INTO class_invitations (class_id)
SELECT id FROM classes;

CREATE TRIGGER class_invitations_create_after_class_insert
AFTER INSERT ON classes
BEGIN
  INSERT INTO class_invitations (class_id) VALUES (NEW.id);
END;

CREATE TABLE class_invitation_removals (
  class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (class_id, user_id)
);
