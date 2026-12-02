CREATE TABLE independent_educator_grants (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 business_name TEXT NOT NULL,
 website TEXT NOT NULL,
 statement TEXT NOT NULL,
 plan_id TEXT NOT NULL,
 monthly_price INTEGER NOT NULL,
 student_limit INTEGER NOT NULL,
 storage_gb INTEGER NOT NULL,
 retention_days INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 created_at INTEGER NOT NULL
);