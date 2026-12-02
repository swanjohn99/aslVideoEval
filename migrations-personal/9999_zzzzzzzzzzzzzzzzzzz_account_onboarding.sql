-- Existing accounts are already onboarded; OAuth inserts explicitly opt in.
ALTER TABLE users ADD COLUMN onboarding_pending INTEGER NOT NULL DEFAULT 0 CHECK(onboarding_pending IN (0,1));
