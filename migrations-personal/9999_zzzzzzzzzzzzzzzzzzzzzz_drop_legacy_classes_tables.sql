-- Drop legacy relational classes, units, assignments, lessons, submissions,
-- review lifecycle, and teacher_workspaces views and tables.
-- Active class storage lives in class_blobs, class_blob_invitations,
-- class_blob_memberships, class_blob_invitation_removals, class_blob_assets,
-- assignment_activity_index, assignment_response_blobs,
-- lesson_teacher_comment_blobs, lesson_student_comment_blobs, and
-- student_preferences.

DROP VIEW IF EXISTS content_schedule_conflicts;
DROP VIEW IF EXISTS content_schedule_assignment_conflicts;
DROP VIEW IF EXISTS content_schedule_lesson_conflicts;
DROP VIEW IF EXISTS content_schedule_unit_conflicts;
DROP VIEW IF EXISTS content_schedule_class_conflicts;
DROP VIEW IF EXISTS content_schedule_nodes;
DROP VIEW IF EXISTS assignment_frozen_submissions;
DROP VIEW IF EXISTS content_assignment_participation;
DROP VIEW IF EXISTS assignment_student_targets;
DROP VIEW IF EXISTS assignment_active_heads;
DROP VIEW IF EXISTS assignment_response_components;
DROP VIEW IF EXISTS assignment_retained_sources;
DROP VIEW IF EXISTS effective_quiz_questions;
DROP VIEW IF EXISTS effective_unit_lessons;
DROP VIEW IF EXISTS effective_assignments;

DROP TABLE IF EXISTS class_invitation_removals;
DROP TABLE IF EXISTS class_invitations;
DROP TABLE IF EXISTS class_favorites;
DROP TABLE IF EXISTS class_label_memberships;
DROP TABLE IF EXISTS class_labels;
DROP TABLE IF EXISTS class_organizer_preferences;
DROP TABLE IF EXISTS student_class_preferences;
DROP TABLE IF EXISTS class_copy_requests;
DROP TABLE IF EXISTS content_schedule_guards;
DROP TABLE IF EXISTS content_transition_guards;
DROP TABLE IF EXISTS content_reset_batches;
DROP TABLE IF EXISTS unit_lesson_comments;
DROP TABLE IF EXISTS unit_lessons;
DROP TABLE IF EXISTS unit_content_order;
DROP TABLE IF EXISTS unit_feedback_comments;
DROP TABLE IF EXISTS unit_feedback_videos;
DROP TABLE IF EXISTS written_response_reviews;
DROP TABLE IF EXISTS written_responses;
DROP TABLE IF EXISTS quiz_answers;
DROP TABLE IF EXISTS assignment_student_closures;
DROP TABLE IF EXISTS assignment_closures;
DROP TABLE IF EXISTS assignment_closure_capture_guards;
DROP TABLE IF EXISTS assignment_submission_revisions;
DROP TABLE IF EXISTS assignment_submission_heads;
DROP TABLE IF EXISTS assignment_acceptance_generations;
DROP TABLE IF EXISTS assignment_timed_reset_history;
DROP TABLE IF EXISTS assignment_legacy_cutoffs;
DROP TABLE IF EXISTS assignment_legacy_components;
DROP TABLE IF EXISTS assignment_participation;
DROP TABLE IF EXISTS assignment_groups;
DROP TABLE IF EXISTS assignment_creation_requests;
DROP TABLE IF EXISTS assignment_inbox_reviews;
DROP TABLE IF EXISTS timed_attempt_takes;
DROP TABLE IF EXISTS evaluation_attempts;
DROP TABLE IF EXISTS submission_intents;
DROP TABLE IF EXISTS review_media_bindings;
DROP TABLE IF EXISTS review_publications;
DROP TABLE IF EXISTS submissions;
DROP TABLE IF EXISTS assignments;
DROP TABLE IF EXISTS units;
DROP TABLE IF EXISTS class_memberships;
DROP TABLE IF EXISTS classes;
DROP TABLE IF EXISTS content_lifecycle_migration_boundary;
DROP TABLE IF EXISTS content_lifecycle_policy;
DROP TABLE IF EXISTS ordinary_submission_policy;
DROP TABLE IF EXISTS lifecycle_rollout;
DROP TABLE IF EXISTS lifecycle_operations;
DROP TABLE IF EXISTS teacher_workspace_saves;
DROP TABLE IF EXISTS teacher_workspace_heads;
DROP TABLE IF EXISTS teacher_workspaces;
