-- Fresh-schema, unified reference registry. Source IDs are scoped by source_type.
-- No compatibility table or old-data backfill.
CREATE TABLE media_references (
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  PRIMARY KEY (source_type, source_id, asset_id)
);
CREATE INDEX idx_media_references_asset ON media_references (asset_id);

CREATE TRIGGER media_references_class_delete
AFTER DELETE ON class_blobs
BEGIN
  DELETE FROM media_references WHERE source_type='class' AND source_id=OLD.class_id;
END;

-- Physical generation registry. Logical pointer cutover is coordinated with PR 2.
CREATE TABLE media_objects (
  id TEXT PRIMARY KEY NOT NULL,
  digest_alg TEXT NOT NULL CHECK(digest_alg='sha256-chunks-10m-v1'),
  digest TEXT NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  size INTEGER NOT NULL CHECK(size>0),
  object_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('uploading','ready','deleting')),
  unreferenced_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX media_objects_ready_digest ON media_objects(digest_alg,digest) WHERE state='ready';
CREATE INDEX media_objects_unreferenced ON media_objects(state,unreferenced_at);
CREATE INDEX media_gc_candidates ON media_objects(unreferenced_at) WHERE state='ready' AND unreferenced_at IS NOT NULL;
CREATE INDEX media_gc_retries ON media_objects(updated_at) WHERE state='deleting';
