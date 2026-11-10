-- Preserve existing single-attempt assignments and in-progress evaluations.
ALTER TABLE assignments ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 1 CHECK(max_attempts BETWEEN 1 AND 100);
ALTER TABLE evaluation_attempts ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 1 CHECK(attempt_count >= 1);
