-- Four lifecycle facts are distinct from media workflow transport status and from
-- the irreversible REPLACEMENT_NOT_ALLOWED lock. Append-only, idempotent events.
-- Future video interfaces can reuse the same table and server-side helpers.
CREATE TABLE IF NOT EXISTS media_lifecycle_events (
  id INTEGER PRIMARY KEY,
  event_type TEXT NOT NULL CHECK(event_type IN
    ('UPLOAD_STARTED','UPLOAD_COMPLETED','REPLACEMENT_STARTED','REPLACEMENT_COMPLETED')),
  destination_key TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK(generation > 0),
  actor_id TEXT NOT NULL,
  asset_id TEXT,
  superseded_asset_id TEXT,
  occurred_at INTEGER NOT NULL,
  UNIQUE(workflow_id,event_type)
);
-- One logical start and one logical completion for each workflow, including retries.
CREATE UNIQUE INDEX IF NOT EXISTS media_lifecycle_one_start
  ON media_lifecycle_events(workflow_id)
  WHERE event_type IN ('UPLOAD_STARTED','REPLACEMENT_STARTED');
CREATE UNIQUE INDEX IF NOT EXISTS media_lifecycle_one_completion
  ON media_lifecycle_events(workflow_id)
  WHERE event_type IN ('UPLOAD_COMPLETED','REPLACEMENT_COMPLETED');
CREATE INDEX IF NOT EXISTS media_lifecycle_by_destination
  ON media_lifecycle_events(destination_key,id);
