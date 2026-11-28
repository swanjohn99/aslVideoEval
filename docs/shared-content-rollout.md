# Shared content reset rollout

PR 1 adds `9999_zzzzzzzzz_shared_content.sql`, sorted after the existing personal migrations. Do not apply it to the old database. Its first statement is an assertion: an empty target inserts zero rows; any users or teaching records cause an invalid-JSON error before schema changes. Dependent Library composition and quiz answer tables are dropped before their parents. Foreign keys stay enabled and the final foreign-key check also has a failing assertion.

The new schema stores immutable `rich_text_documents`, `quiz_sets`, `quiz_questions` and `authored_revisions`. Insert all questions before the first revision referencing a quiz set; that reference seals the set. Title, description and settings edits create a new revision pointing to the existing quiz set when questions are unchanged. Description attachment nodes keep their original IDs. Documents validate attachment ownership. Composite foreign keys keep documents, quizzes and video assets within the revision owner's scope.

`teaching_library_entries` becomes the mutable Library head, pointing to its current revision. Tags, favorite and readiness remain on the head. `assignments` and `unit_lessons` accept either `library_id` (live) or `pinned_revision_id`, never both. Both may be null during the compatibility period. Placement triggers validate the class owner's content ownership. Schedules, release state, ordering and lesson comment privacy stay on the placement. Legacy columns remain with their existing defaults until the effective-content resolver replaces all content reads. New content writes must use the shared records rather than copying JSON into placements.

Answers use `(assignment_id, question_id, participant_id)` as their primary key. The same immutable question can therefore receive independent answers in two assignments.

## Coordinated deployment after PR 4

Do not deploy the new database with the current client. Subsequent PRs must implement the resolver, shared write paths and client integration, including media retention and authorization through revision references. Current-client integration fixtures explicitly stay on the pre-reset schema; `npm run test:shared-content` applies the complete migration chain to a fresh local D1 instance.

After PR 4, provision a fresh D1 database and a new private R2 bucket, then deploy the new client and those bindings together. Everyone signs in again. Do not copy accounts, Classes, Library entries, responses or media from the old deployment. Preserve the old database and bucket and record the old deployment and bindings for rollback. PR 1 changes no remote resources or deployment bindings.

## Automatic staging schema replacement

Staging now hashes the ordered migration filenames and file bytes on every manual deployment. Each fingerprint selects a dedicated D1 database and private R2 bucket; absent resources are created with the staging Cloudflare API token. The full migration chain runs before the Worker deploys. Ordinary application-only deploys and retries reuse that fingerprint's resources. Any migration file addition, removal, rename or edit selects a different pair. This intentionally resets the active staging environment, including accounts and media, without deleting the old physical database or bucket. Reverting to an already deployed fingerprint reuses its preserved data; this is useful for rollback, but is not an empty reset. The original staging environment variables remain the validated base identity. Production is not affected. Do not delete old resources until rollback is no longer needed; monitor D1 and R2 quotas and storage costs. The token must allow D1 and R2 resource creation. No automated tests are added to GitHub Actions.
