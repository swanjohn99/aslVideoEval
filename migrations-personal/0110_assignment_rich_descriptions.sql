-- Rich assignment descriptions use the same validated node format as Unit Lessons.
-- Existing plain-text instructions remain the backwards-compatible fallback.
ALTER TABLE assignments ADD COLUMN description_json TEXT NOT NULL DEFAULT '[]';
