# Foundation handoff

## Superseding migration decision

The user explicitly authorizes wiping existing project D1 data for this lifecycle rebuild. Prefer a clean D1 reset/reinitialization if it simplifies implementation. Preserving or backfilling old accounts, classes, submissions, feedback, labels, cutoffs, and history is not a release requirement. Existing migration/backfill code may remain, but do not add compatibility or reconstruction work solely to save disposable pre-reset data.

This authorization applies to the project D1 data reset, not unrelated databases, Git history, R2 bucket deletion, or browser-local files. Verify the configured target before executing a reset. This PRD update does not execute a reset. Once the new system accepts work, all runtime submission, closure, authorization, and retention guarantees still apply. Capability activation remains gated until implementation is ready.


The sections below describe the earlier preservation-oriented implementation. Their populated-data preservation and final-backfill requirements are no longer release gates. Keep the factual implementation/validation history for reference.


The final additive personal migration sorts after shared content and assignment replacements. Apply only this pending migration on an existing deployment; never replay the shared-content reset or historical scheduling migrations. No remote migration or activation was performed for this change.

## Delivered contracts

Classes, units, lessons and assignments expose publication, first-publication history, lifecycle revision, deletion and end provenance. Class hierarchy revision triggers cover legacy structural/order, publication, deletion and schedule writes, including both parents on moves. Feedback and label writes do not change this revision. Effective authored views retain replacement metadata and expose new columns. Nullable ends mean infinity; assignment due dates remain NULL and grace remains zero for legacy work.

Submission heads reference immutable accepted revisions with definition, exact submitted text, workflow generation, source intent/asset, acceptance basis and time. Legacy reconstruction uses the migration observation boundary rather than claiming the current authored definition or mutable receipt reconstructs past acceptance. Only complete ordinary responses with a provable pinned video definition or submitted text definition become heads. Pending accepted media remains accepted; readiness is independent. Empty requirements, partial writing, quiz answers and timed attempts do not become ordinary submissions. Unreconstructed participation/intent/writing components remain in their original tables and are inventoried in assignment_legacy_components. Replacement history and permanent media locks are unchanged.

Elapsed cutoffs seed one current-window closure at the observation time, with original scheduled effective cutoff and migration_boundary reason. Frozen associations are immutable and checked against assignment/student identity. No earlier closure events are invented.

Private ordered labels, memberships and account/view preferences are stored separately from academic state. Legacy archived classes retain their publication/access state and receive the owner's private Archived label. Hidden/archived leaves stay excluded from publication recursion. Existing first-publication history prevents resetting starts on republish.

## Inactive compatibility and activation procedure

content_lifecycle_policy.active and submission_active start at zero. Capabilities independently advertise content_lifecycle v1 and assignment_submission v1 (inactive), while media protocol 2 remains unchanged. The service, labels and shared policy scaffolding from earlier pending work are retained behind the inactive gate; they are not activation-ready. Browser-folder behavior is unchanged.

Legacy closes_at remains untouched while inactive. assignment_legacy_cutoffs records original stored cutoff, class end, effective cutoff and provenance. This preserves inheritance when a teacher extends or removes a class end after migration. Unit/lesson stored ends are initial snapshots only until cutover.

PR 7 must stop academic/acceptance writers under scoped maintenance, refresh cutoff snapshots from current assignments/classes, backfill stored independent ends to those effective cutoffs, refresh first-publication/publication from final legacy state, and reconcile all work accepted since the boundary. Refresh unit/lesson ends from current parents. Do not use the original cutoff snapshot as the final cutover value. Seed any newly elapsed current cohorts at the actual observation time. Reconcile accepted definitions against durable receipts; use an explicit boundary when attribution is uncertain. Review unresolved legacy components with the operator before enabling writes. PRs 2–6 must supply atomic acceptance, closure and retention integration before PR 7 changes either flag. Do not toggle flags with this foundation alone.

## Retention and manual reconciliation

assignment_retained_sources inventories accepted definition, rich text document, quiz set, authored video, workflow/generation and selected source asset. Frozen cohorts point into these revisions. Cleanup integration in subsequent PRs must traverse these references, document attachments and workflow manifests in addition to existing legacy retention references; this view alone does not install a cleanup policy.

On a representative populated copy, compare assignment_legacy_cutoffs.effective_cutoff with the old min(assignment cutoff, class end); reconcile counts and identities in heads, legacy components and frozen cohorts. Check archived-class access, hidden children/Publish All, class-end extension/removal, pending media recovery, republish dates, replacement targets and permanent locks. Apply the pending migration only and retain backup/reconciliation evidence. Manual acceptance has not been performed by the agent.

## Validation and next work

No automated suites were added or run for this task. The pre-existing uncommitted policy test is preserved in the commit. Validation performed: complete personal migration chain compiled/applied in an empty in-memory SQLite database, foreign_key_check returned no violations, effective projections prepared successfully; JavaScript syntax checks and existing asset-build script passed; final diff whitespace check passed. Empty-database checks do not establish populated-data correctness.

Next: PR 2, shared lifecycle backend. Complete atomic revision semantics, compatibility cutover logic, closure scheduling and gated service behavior; PR 3 supplies ordinary acceptance. Manual populated reconciliation and PR 7 activation remain outstanding.
