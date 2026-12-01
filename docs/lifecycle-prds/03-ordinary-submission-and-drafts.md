# PRD 3: Atomic ordinary assignment Submit and private drafts

## Superseding migration decision

The user explicitly authorizes wiping existing project D1 data for this lifecycle rebuild. Prefer a clean D1 reset/reinitialization if it simplifies implementation. Preserving or backfilling old accounts, classes, submissions, feedback, labels, cutoffs, and history is not a release requirement. Existing migration/backfill code may remain, but do not add compatibility or reconstruction work solely to save disposable pre-reset data.

This authorization applies to the project D1 data reset, not unrelated databases, Git history, R2 bucket deletion, or browser-local files. Verify the configured target before executing a reset. This PRD update does not execute a reset. Once the new system accepts work, all runtime submission, closure, authorization, and retention guarantees still apply. Capability activation remains gated until implementation is ready.


Status: Planned.
Dependencies: [PRD 1](01-schema-migration-foundation.md), [PRD 2](02-shared-lifecycle-backend.md).
Suggested branch: `codex/assignment-submit-bundles`.

## Objective and boundaries

Replace ordinary video's immediate Save/Upload submission and independent writing Submit with one assignment-level action accepting all required responses together. Support text-only, video-only, and combined ordinary assignments. Preserve timed selection/finalization; quiz completion belongs to PR 4.

Saving text, selecting files, and recorder Save prepare private drafts. Teachers see accepted snapshots, never newer private edits. Explicit Resubmit is allowed until evaluation or closure. D1 acknowledgement establishes timing; video bytes can synchronize afterward. Local-only pending work is not submitted.

## Acceptance contract

Extend ordinary assignment Submit with an explicit version, keeping timed dispatch separate. Pin stable request ID, authored revision, expected acceptance generation/revision, expected writing draft revision, exact text snapshot, optional video workflow/generation, and participation-window revision.

One guarded D1 batch must:

1. Recheck enrollment, effective publication, start, assignment-owned cutoff, replacement allocation, evaluation/closure locks, and source revisions.
2. Validate every required response; accept nothing if any component is absent or stale.
3. Capture trusted acceptance time inside the guarded operation. Acknowledgement exactly at cutoff is not accepted.
4. Store an immutable submitted bundle and advance its current head.
5. Persist submitted writing separately from editable writing.
6. Update video intent only when selection changes. Text-only work creates no dummy media/intent.
7. Store the original acknowledgement in the same transaction.

Do not sequentially call old text and video Submit endpoints. Exact retries must return their original acknowledgement after later resubmission/closure/reset; ID reuse with changed content fails.

## Accepted media versus draft candidates

Separate accepted workflow ownership from the newest private draft head:

- Accepted pending A -> save draft B -> A still recovers, uploads, and attaches.
- Teacher view remains on A until explicit Submit B.
- Preparing B cannot supersede accepted A or make recovery reject it as stale.
- Post-cutoff attachment checks accepted content/workflow/generation, not current participation dates.
- An older accepted upload cannot overwrite a newer accepted head or resurrect an explicitly invalidated reset generation.
- Text-only resubmission retaining video A emits no video replacement event and does not destroy its review source.

Audit allocation, multipart recovery, workflow heads, commit, attachment, superseding, cancellation, and cleanup together. Include accepted/frozen revision references in retention decisions.

## Browser and compatibility

Generalize controller/journal support for ordinary drafts, text-only work, and combined commands. Pin the selected snapshot durably before dispatch. An offline command must not later read newer input or silently change its immutable payload.

Represent Draft; Submission pending on this device; Submitted - video synchronizing; Submitted; and Locked/read-only. Show accepted work separately from newer unsubmitted changes. Provide explicit Submit/Resubmit plus appropriate retry/download controls.

Reconnect may allocate the selected workflow but does not make earlier local activity server-submitted. Terminal closure/replacement/conflict rejection preserves downloadable work, stops inappropriate acceptance retries, and requires explicit reconciliation.

Gate obsolete ordinary per-component Submit routes on activation while preserving authorized private saves. Expose accepted bundle revision/component sources for teacher evaluation fencing in PR 4. Preserve browser-folder behavior and media protocol 2.

## Manual acceptance

- Save/reload ordinary writing and video: drafts persist, no new teacher-visible submission.
- Submit text-only, video-only, combined; omit a required component and verify no partial acceptance.
- Accept before cutoff, interrupt upload, resume afterward.
- Record offline before cutoff but reach D1 afterward: reject safely and retain download.
- Save B during accepted A upload; complete A; Submit B explicitly.
- Resubmit writing with unchanged video and inspect media/source stability.
- Lose acknowledgement, submit newer work, retry original request: receive original receipt.
- Two devices submit stale revisions: reject without clearing local work.

## Completion and handoff

The whole-assignment boundary is atomic and wired through browser/server. No accepted media loses recovery rights merely because a draft or date changed. Keep activation off. The user manually tests: do not add/run automated suites. Review source, perform appropriate syntax/build checks, follow AGENTS.md for eligible commits/push, and document delivered contracts, actual checks, gaps, and next PR.
