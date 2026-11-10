-- Video quiz checkpoints and participant answers. Only teachers can create or edit questions.
CREATE TABLE IF NOT EXISTS quiz_questions (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  at_seconds REAL NOT NULL CHECK (at_seconds >= 0),
  question_type TEXT NOT NULL CHECK (question_type IN ('multiple_choice', 'open_ended')),
  prompt TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '[]',
  correct_option INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS quiz_questions_assignment_time ON quiz_questions(assignment_id, at_seconds, created_at, id);

CREATE TABLE IF NOT EXISTS quiz_answers (
  question_id TEXT NOT NULL REFERENCES quiz_questions(id) ON DELETE CASCADE,
  participant_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answer TEXT NOT NULL,
  answered_at INTEGER NOT NULL,
  PRIMARY KEY(question_id, participant_id)
);
CREATE INDEX IF NOT EXISTS quiz_answers_participant ON quiz_answers(participant_id, question_id);
