-- Indexed published asset and rich-text attachment references per class_blobs row.
-- Populated on teacher save (after verifying teacher ownership) so student media
-- authorization and metadata lookups require zero BLOB reads or decompression.
CREATE TABLE class_blob_assets (
  class_id TEXT NOT NULL REFERENCES class_blobs(class_id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL,
  PRIMARY KEY (class_id, asset_id)
);

CREATE INDEX idx_class_blob_assets_asset ON class_blob_assets (asset_id);
