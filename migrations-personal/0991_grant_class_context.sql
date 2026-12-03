-- Keep the requested class identity and its name at submission for review.
-- Nullable for existing applications and applications started from /grant directly.
-- Historical applications retain their context even if the class is later renamed/deleted.
ALTER TABLE independent_educator_grants ADD COLUMN class_id TEXT;
ALTER TABLE independent_educator_grants ADD COLUMN class_name TEXT;
