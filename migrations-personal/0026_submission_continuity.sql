-- Record the student's submission method independently of optional browser analysis.
-- Existing submissions retain unknown provenance rather than being incorrectly labeled.
ALTER TABLE uploads ADD COLUMN recording_source TEXT NOT NULL DEFAULT 'unknown'
  CHECK (recording_source IN ('unknown', 'uploaded', 'recorded'));
ALTER TABLE submissions ADD COLUMN recording_source TEXT NOT NULL DEFAULT 'unknown'
  CHECK (recording_source IN ('unknown', 'uploaded', 'recorded'));
ALTER TABLE submissions ADD COLUMN continuity_analysis_status TEXT NOT NULL DEFAULT 'not_checked'
  CHECK (continuity_analysis_status IN ('not_checked', 'skipped', 'no_obvious_anomaly', 'possible_discontinuity'));
ALTER TABLE submissions ADD COLUMN continuity_analysis_details TEXT;
