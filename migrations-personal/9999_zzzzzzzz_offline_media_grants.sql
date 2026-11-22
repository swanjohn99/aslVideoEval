-- Keep the private signing key only in D1; the Worker issues 24h media grants.
CREATE TABLE IF NOT EXISTS offline_media_signing_keys (
  id INTEGER PRIMARY KEY CHECK(id=1),
  private_jwk TEXT NOT NULL,
  public_jwk TEXT NOT NULL
);
