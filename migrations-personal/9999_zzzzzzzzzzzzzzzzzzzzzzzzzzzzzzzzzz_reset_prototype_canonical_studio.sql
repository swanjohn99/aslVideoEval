-- Prototype-only clean-slate reset for the Phase 1 canonical Studio schema.
-- Clears pre-rewrite class, library, assignment response, and lesson comment blobs
-- while preserving user accounts, auth sessions, and media assets.
DELETE FROM class_blob_assignment_attempts;
DELETE FROM class_blob_assignment_accommodations;
DELETE FROM class_blob_assignment_grants;
DELETE FROM class_blob_assignment_restrictions;
DELETE FROM class_blob_invitation_removals;
DELETE FROM class_blob_invitations;
DELETE FROM class_blob_memberships;
DELETE FROM assignment_response_blobs;
DELETE FROM lesson_student_comment_blobs;
DELETE FROM lesson_teacher_comment_blobs;
DELETE FROM class_blobs;
DELETE FROM library_blobs;
DELETE FROM library_deleted_entries;
DELETE FROM student_response_sync_revisions;
DELETE FROM teacher_sync_revisions;
