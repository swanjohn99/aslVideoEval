-- Persist the last selected studio mode for each signed-in account.
ALTER TABLE users ADD COLUMN studio_view TEXT NOT NULL DEFAULT 'teaching' CHECK(studio_view IN ('teaching', 'participating'));
