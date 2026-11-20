-- Extend the existing four-event journal to include the irreversible lock event.
-- Retains historical upload/replacement events if that migration was applied
-- separately. This follows 9999_zzzzz_media_lifecycle_events.sql.
DROP INDEX IF EXISTS media_lifecycle_one_start;
DROP INDEX IF EXISTS media_lifecycle_one_completion;
DROP INDEX IF EXISTS media_lifecycle_by_destination;
ALTER TABLE media_lifecycle_events RENAME TO media_lifecycle_events_before_locks;

CREATE TABLE media_lifecycle_events (
  id INTEGER PRIMARY KEY,
  event_type TEXT NOT NULL CHECK(event_type IN
    ('UPLOAD_STARTED','UPLOAD_COMPLETED','REPLACEMENT_STARTED',
     'REPLACEMENT_COMPLETED','REPLACEMENT_NOT_ALLOWED')),
  destination_key TEXT NOT NULL,
  workflow_id TEXT,
  generation INTEGER CHECK(generation IS NULL OR generation > 0),
  actor_id TEXT,
  asset_id TEXT,
  superseded_asset_id TEXT,
  occurred_at INTEGER NOT NULL,
  trigger_kind TEXT,
  CHECK (
    (event_type='REPLACEMENT_NOT_ALLOWED' AND workflow_id IS NULL
      AND generation IS NULL AND asset_id IS NULL AND superseded_asset_id IS NULL)
    OR
    (event_type<>'REPLACEMENT_NOT_ALLOWED' AND workflow_id IS NOT NULL
      AND generation IS NOT NULL AND generation>0 AND actor_id IS NOT NULL)
  ),
  UNIQUE(workflow_id,event_type)
);
INSERT INTO media_lifecycle_events
  (id,event_type,destination_key,workflow_id,generation,actor_id,
   asset_id,superseded_asset_id,occurred_at)
SELECT id,event_type,destination_key,workflow_id,generation,actor_id,
       asset_id,superseded_asset_id,occurred_at
FROM media_lifecycle_events_before_locks;
DROP TABLE media_lifecycle_events_before_locks;

CREATE UNIQUE INDEX media_lifecycle_one_start ON media_lifecycle_events(workflow_id)
  WHERE event_type IN ('UPLOAD_STARTED','REPLACEMENT_STARTED');
CREATE UNIQUE INDEX media_lifecycle_one_completion ON media_lifecycle_events(workflow_id)
  WHERE event_type IN ('UPLOAD_COMPLETED','REPLACEMENT_COMPLETED');
CREATE UNIQUE INDEX media_lifecycle_one_lock ON media_lifecycle_events(destination_key)
  WHERE event_type='REPLACEMENT_NOT_ALLOWED';
CREATE INDEX media_lifecycle_by_destination ON media_lifecycle_events(destination_key,id);

-- Even direct writes from an independently authorized service/timer create the
-- same durable audit event in the exact SQLite transaction as the first lock.
-- INSERT OR IGNORE on an existing permanent lock emits no additional event.
CREATE TRIGGER media_replacement_locks_log_first_event
AFTER INSERT ON media_replacement_locks
BEGIN
  INSERT OR IGNORE INTO media_lifecycle_events
    (event_type,destination_key,workflow_id,generation,actor_id,
     asset_id,superseded_asset_id,occurred_at,trigger_kind)
  VALUES
    ('REPLACEMENT_NOT_ALLOWED',NEW.destination_key,NULL,NULL,
     NEW.triggered_by,NULL,NULL,NEW.locked_at,NEW.trigger_kind);
END;

-- Previous migration can have populated irreversible locks before this event
-- table supported them. Seed precisely one event per pre-existing lock.
INSERT OR IGNORE INTO media_lifecycle_events
  (event_type,destination_key,workflow_id,generation,actor_id,
   asset_id,superseded_asset_id,occurred_at,trigger_kind)
SELECT 'REPLACEMENT_NOT_ALLOWED',destination_key,NULL,NULL,triggered_by,
       NULL,NULL,locked_at,trigger_kind
FROM media_replacement_locks;

-- Prevent the event journal from claiming a lock that does not exist.
CREATE TRIGGER media_lifecycle_lock_event_requires_lock
BEFORE INSERT ON media_lifecycle_events
WHEN NEW.event_type='REPLACEMENT_NOT_ALLOWED'
  AND NOT EXISTS (
    SELECT 1 FROM media_replacement_locks WHERE destination_key=NEW.destination_key
  )
BEGIN
  SELECT RAISE(ABORT,'LOCK_EVENT_REQUIRES_LOCK');
END;

-- Lock history is append-only, just like the permanent lock itself.
CREATE TRIGGER media_lifecycle_events_no_update
BEFORE UPDATE ON media_lifecycle_events
BEGIN
  SELECT RAISE(ABORT,'IMMUTABLE_MEDIA_EVENT');
END;
CREATE TRIGGER media_lifecycle_events_no_delete
BEFORE DELETE ON media_lifecycle_events
BEGIN
  SELECT RAISE(ABORT,'IMMUTABLE_MEDIA_EVENT');
END;
