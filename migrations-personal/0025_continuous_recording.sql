-- Regular assignments may disable intentional pauses in the ClipResponse student recorder.
ALTER TABLE assignments ADD COLUMN continuous_recording_only INTEGER NOT NULL DEFAULT 0 CHECK (continuous_recording_only IN (0, 1));
