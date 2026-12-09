-- Drop legacy triggers left on live media tables after 9999_zzzzzzzzzzzzzzzzzzzzzz_drop_legacy_classes_tables.sql
-- dropped classes, units, assignments, unit_lessons, class_memberships, assignment_participation,
-- assignment_student_targets, assignment_response_components, effective_assignments, and content_lifecycle_policy.
DROP TRIGGER IF EXISTS shared_assignment_history;
DROP TRIGGER IF EXISTS replacement_guard_media_workflows_insert;
DROP TRIGGER IF EXISTS replacement_participation_media_workflows_insert;
DROP TRIGGER IF EXISTS replacement_guard_media_workflows_update;
DROP TRIGGER IF EXISTS replacement_media_accept;
DROP TRIGGER IF EXISTS response_evaluation_complete;
DROP TRIGGER IF EXISTS uploads_lifecycle_participation;
DROP TRIGGER IF EXISTS media_workflows_lifecycle_participation;
