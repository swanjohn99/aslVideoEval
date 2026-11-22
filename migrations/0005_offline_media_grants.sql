-- Legacy standalone Worker requires the same D1 signing identity.
CREATE TABLE IF NOT EXISTS offline_media_signing_keys (
  id INTEGER PRIMARY KEY CHECK(id=1),
  private_jwk TEXT NOT NULL,
  public_jwk TEXT NOT NULL
);
