# PRD 6: Class organization, personal labels, and deletion integration

## Superseding migration decision

The user explicitly authorizes wiping existing project D1 data for this lifecycle rebuild. Prefer a clean D1 reset/reinitialization if it simplifies implementation. Preserving or backfilling old accounts, classes, submissions, feedback, labels, cutoffs, and history is not a release requirement. Existing migration/backfill code may remain, but do not add compatibility or reconstruction work solely to save disposable pre-reset data.

This authorization applies to the project D1 data reset, not unrelated databases, Git history, R2 bucket deletion, or browser-local files. Verify the configured target before executing a reset. This PRD update does not execute a reset. Once the new system accepts work, all runtime submission, closure, authorization, and retention guarantees still apply. Capability activation remains gated until implementation is ready.


Status: Implemented; manual acceptance and PR 5 release integration pending. Activation remains off.
Dependencies: [PRD 1](01-schema-migration-foundation.md), [PRD 2](02-shared-lifecycle-backend.md); integrate with [PRD 5](05-lifecycle-ui-and-historical-review.md) before release.
Suggested branch: `codex/class-personal-organization`.

## Objective

Reduce class clutter without removing old student access or adding institutional term administration. Organization remains independent of publication, enrollment, participation, and permissions.

## Tabs and status

- Teachers: Draft, Current, Inactive, then personal label tabs.
- Students: Current, Inactive, then labels; no student Draft tab.
- Current is the first-visit default. Sync last valid selection per account/view; deleted labels fall back to Current.
- Draft means unpublished class. Current means published and participating under its own dates. Inactive combines published past/future classes.
- Class status does not depend on all assignments being closed. Show an open-assignment count/badge inside inactive classes and keep independent assignments reachable.
- Undated published classes can stay Current indefinitely; no mandatory class end or institutional setup.

## Filters and search

- Inactive supports All/Past/Future and actual date ranges matching class start dates in class timezone.
- Keep undated classes under All without invented dates/terms.
- Generate only represented semester shortcuts: Jan-Apr Spring, May-Jul Summer, Aug-Dec Fall, with year. These are calendar buckets, not official terms.
- Search within selected tab/filters. Preserve existing matching-descendant expansion/restoration.
- Preserve newest-created class ordering with stable ID tie-breaker, independent expansion, and dirty editor state.

## Private labels

Labels are private to the account, ordered, synced, and many-to-many. A label may span statuses and a class may appear in several labels, subject to current class access.

Support create, rename, reorder, delete, attach, and detach through `/api/class-labels` and label/class associations. Names are trimmed, nonempty, maximum 80 characters. Revision conflicts preserve entered values.

Authorize label ownership and current target-class access on every mutation. Do not expose classes lost through enrollment removal/deletion. Deleting a label removes associations only. Labels never grant access or modify publication/dates.

Persist organizer preferences per account/view. Isolate accounts and use accessible scrolling/overflow for long label lists.

## Legacy preferences

- With a clean reset, no legacy Archived-label conversion is required. If any old data is deliberately retained, archive remains organization rather than access control.
- Breadcrumb hiding remains its own teaching display preference, separate from labels, status, and enrollment.
- Preserve Studio/sidebar navigation while keeping inactive classes reachable.

## Logical deletion

Use PR 2 canonical Delete with a subtree summary and clear immediate online-access effect. Tombstone descendants and retain required submissions, feedback, locks, authored revisions, and replacement links.

No Trash, Restore, or automatic metadata purge in this phase. Lesson-list omission must not hard-delete outside the service; use explicit deletion or the guarded canonical action. Do not issue R2 deletes from organizer code.

Let reference-aware retention own bytes. Removing a logically deleted instruction must not indefinitely exempt an object with no other live instructional/library consumer. Shared objects still needed elsewhere survive.

## Manual acceptance

- Check all teacher/student categories, including future and undated classes.
- Open an accepting assignment in an inactive class.
- Create label on device A, view on B, rename/reorder/delete, and verify classes remain.
- Put one class in multiple labels spanning statuses; permissions stay unchanged.
- Try another user's label and an inaccessible class: deny without disclosure.
- Exercise semester/date filters, scoped search, remembered tabs, and mobile overflow.
- On clean initialization, verify there are no invented legacy Archived associations; if old data is retained, confirm its archive is organizational only.
- Delete a parent, try saved URLs, and verify shared media survives.
- Check breadcrumb hiding, keyboard tabs, independent expansion, and dirty navigation.

## Completion and handoff

Both roles have synced personal organization independent of permissions; all deletion entrypoints are logical. Leave activation off until PR 7. User manually tests; do not add/run automated suites. Review source and appropriate syntax/build checks, follow AGENTS.md for eligible commits/push, and record actual checks, remaining gaps, and next PR.

### Implementation handoff

- `/classes` organizes teaching classes; `/classes?view=participating` organizes enrolled classes. Both views provide synced tabs, private many-to-many labels, scoped descendant search, independent expansion, inactive period/date filters, and represented calendar shortcuts. Studio links to the corresponding class view.
- Label management uses ownership/revision guards, atomic reorder, and current class-access checks. Organizer preferences use separate revisions per account/view. Conflicts retain entered names or selected filters; deleted label selections fall back to Current.
- Activated class, unit, lesson, and assignment deletion uses the canonical lifecycle service, subtree counts, and an immediate-access confirmation. Tombstones remain available to canonical ownership checks and idempotent receipts, while ordinary content/media projections omit deleted branches. Legacy deletes and lesson omission fail closed when activated. Breadcrumb hiding remains independent.
- Retention ignores deleted instructional consumers when deciding indefinite exemptions, while keeping live instructional/library consumers and the existing reference-aware expiration policy. Organizer code never deletes R2 objects.
- Preserved the pending shared lifecycle backend source and migration snapshot present during implementation, including publication/access projections, schedule guards, independent assignment closure, and receipt projection changes. That prerequisite work was already underway in the original checkout; this PR uses an isolated worktree to avoid later concurrent edits.
- Validation: JavaScript syntax checks; browser bundles for Classes and Studio; Worker bundle; whitespace/diff review; all 54 personal migrations compiled against ephemeral SQLite with `content_lifecycle_policy.active=0`. No automated test suites were added or run. No remote D1 reset, migration, activation, or deployment was performed.
- Remaining validation: the manual acceptance checklist above, including two-device sync, keyboard/mobile behavior, permission denial, dirty navigation, saved URLs after deletion, and shared media retention. PR 5 must integrate the full lifecycle controls/historical review before release. Next: PR 7 activation/release work after those prerequisites and manual checks pass.
