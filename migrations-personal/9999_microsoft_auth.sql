-- Keep Microsoft identities distinct from Google identities.
-- Never link existing accounts solely by a matching email address.
ALTER TABLE users ADD COLUMN microsoft_sub TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_microsoft_sub ON users(microsoft_sub) WHERE microsoft_sub IS NOT NULL;
