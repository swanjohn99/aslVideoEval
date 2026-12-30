-- Drop retired legacy quiz tables and triggers.
-- Canonical quiz questions live in class_blobs / library_blobs Annotations (purpose = 'quizQuestion').
-- Canonical student quiz answers live in assignment_response_blobs.submitted_data.quiz.
-- Canonical quiz attempts live in class_blob_assignment_attempts.

DROP TRIGGER IF EXISTS quiz_questions_sealed;
DROP TRIGGER IF EXISTS quiz_questions_immutable_update;
DROP TRIGGER IF EXISTS quiz_questions_immutable_delete;
DROP TRIGGER IF EXISTS quiz_sets_immutable_update;
DROP TRIGGER IF EXISTS quiz_sets_immutable_delete;
DROP VIEW IF EXISTS effective_quiz_questions;
DROP TABLE IF EXISTS quiz_answers;
DROP TABLE IF EXISTS quiz_questions;
DROP TABLE IF EXISTS quiz_sets;
