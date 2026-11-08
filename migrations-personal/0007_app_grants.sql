-- Application-specific access overrides. No grants are needed for the
-- recorder's default authenticated-user policy. A blocked grant always denies.
CREATE TABLE app_grants (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('member','admin','blocked')),
  PRIMARY KEY(user_id,app_id)
);
CREATE INDEX app_grants_app ON app_grants(app_id,role);
