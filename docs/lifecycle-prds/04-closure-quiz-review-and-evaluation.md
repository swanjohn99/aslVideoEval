# PRD 4: Closure cohorts, quiz review, reopening, and evaluation

## Superseding migration decision

The user explicitly authorizes wiping existing project D1 data for this lifecycle rebuild. Prefer a clean D1 reset/reinitialization if it simplifies implementation. Preserving or backfilling old accounts, classes, submissions, feedback, labels, cutoffs, and history is not a release requirement. Existing migration/backfill code may remain, but do not add compatibility or reconstruction work solely to save disposable pre-reset data.

This authorization applies to the project D1 data reset, not unrelated databases, Git history, R2 bucket deletion, or browser-local files. Verify the configured target before executing a reset. This PRD update does not execute a reset. Once the new system accepts work, all runtime submission, closure, authorization, and retention guarantees still apply. Capability activation remains gated until implementation is ready.


Status: Partial implementation — inactive closure foundation; not ready for activation.
Dependencies: [PRD 2](02-shared-lifecycle-backend.md), [PRD 3](03-ordinary-submission-and-drafts.md).
Suggested branch: `codex/assignment-closure-review`.

## Objective

Make closure and answer-release rights durable across schedule edits. Preserve submitted work, expose only student-scoped historical review, and fence teacher evaluation against racing resubmissions.

## Closure and reopening

- Only the assignment's own stored end governs assignment closure/corrections. Parent end changes do neither.
- Closing captures current accepted submitters and freezes their exact submitted bundle revisions; newer private drafts are excluded.
- Reopening extends participation only for prior non-submitters. Earlier submitters remain locked through every subsequent extension.
- Students first submitting during an extension may explicitly resubmit until evaluation or that extension closes.
- Persist assignment, window, acceptance generation, frozen revision, authored content, selected component sources, and closure reason/timestamps.
- Backdated cutoff edits preserve legitimate D1 acknowledgements. Record actual transition/cohort information separately from academic cutoff; do not derive eligibility solely from timestamps.

## Scheduled expiry without cron dependence

Reads/writes enforce elapsed cutoff even before a maintenance job materializes closure. Before replacing an elapsed cutoff, reconcile its cohort in the same transaction, before opening another participation window.

Cover direct schedule edits, parent-start shifts, timezone/deadline rebasing, legacy writers, replacement release, and any republish/copy/import touching dates. A job may materialize history but cannot authorize participation.

Use start <= trusted time < end. Capture manual/backdated cohorts from accepted heads in the transaction so same-resolution timestamps cannot omit accepted work. Keep closure membership immutable after reopening.

## Standalone video quizzes

- New quizzes require quiz responses only; open-ended questions are quiz questions, not separate ordinary writing.
- The final accepted answer atomically creates an assignment submission receipt. No extra quiz Submit button.
- Answer writes use stable request IDs and exact-retry receipts.
- New quizzes are standalone. Legacy mixed quiz/text migration support is optional because pre-reset D1 data may be discarded; if retained, completion must still require every configured component.
- Require actual accepted participation; vacuous completeness must not submit every class member.
- Corrections release only to submitters when the assignment closes. New extension submitters wait for that extension's closure.
- Previously released review remains available to prior submitters during reopening.

## Student review contract

GET `/api/student/assignments/:id/review` returns only that student's applicable immutable definition, submitted responses, authorized corrections/correctness, and published feedback. Do not expose the teacher's whole-class answer sheet.

Bind review to concrete assignment and frozen content revision, never shared video/question identity or current replacement head. Use private/no-store responses and account/assignment/revision-scoped local state. Active/pre-start payloads omit keys unless the student already holds durable released review rights.

Post-closure original playback is unrestricted, without quiz checkpoints, timer, retake, or upload. Non-submitters can read published original material without corrections. Subjective answers remain ungraded unless published teacher assessment exists. Exclude private notes and unpublished feedback from every student projection.

## Evaluation and timed reset

Fence the accepted bundle revision and text/video sources before teacher start/Done acquires the shared permanent evaluation lock. A racing evaluation and Resubmit must have one winner. Preserve feedback Done/Publish and render-fingerprint semantics.

Show a soft warning while a finite assignment cutoff remains open, including grace. No mandatory delay or infinite-deadline warning; other students remain eligible.

Preserve timed limits, selected takes, early finalization, and final-take auto-finalization. Before closure, teacher reset creates a new acceptance generation and preserves audit history. After closure freezes that student, reject same-assignment reset and require versioned replacement. Starting a timed attempt is not Submit; accepted pending bytes can finish afterward.

## Manual acceptance

- Close, reopen, extend again: earlier submitters never regain write access.
- Submit during extension: corrections wait until its closure.
- Delay maintenance, expire cutoff, extend: prior cohort still freezes.
- Backdate cutoff after accepted work: acknowledgement and cohort remain valid.
- Race final answer/Submit with closure and evaluation; inspect authoritative source.
- Verify no keys for partial/non-submitters, no other-student responses, no reused-asset/cohort leaks.
- Reset before versus after closure; preserve timed limits/history.
- Confirm unpublished feedback and private notes are absent from review payloads.

## Completion and handoff

Accepted source snapshots and closure history control access independently of UI/cron timing. Keep activation off until PR 7. The user manually tests; do not add/run automated suites. Review source and appropriate syntax/build checks; follow AGENTS.md for eligible commits/push. Record actual validation, contract changes, remaining issues, and next PR.

## Implementation handoff

PR #180 now integrates the PRD 2 and PRD 3 runtime implementations. No database was reset, no remote migration/deployment was performed, and the content lifecycle and ordinary submission policies remain inactive for PRD 7.

- Closure insertion captures and seals accepted heads inside D1. Every assignment cutoff update reconciles an elapsed old window before changing it; reopening advances the window in the database. Parent end-only changes do not close assignments. Manual/backdated edits retain accepted acknowledgements, actual transition time, academic cutoff, window, acceptance generation and exact bundle/content/source revisions independently.
- Standalone quizzes disable separate ordinary writing/video requirements. Each answer uses a stable request ID and exact receipt; accepting the final configured answer also writes the immutable answer snapshot, bundle and head in the same transaction. Partial participation cannot create a receipt. Explicit answer resubmission advances the immutable accepted quiz bundle while the student remains eligible; prior cohorts stay frozen. The browser retains the exact pending answer request by account/assignment/content/question until acknowledged.
- `GET /api/student/assignments/:id/review` authorizes current class membership and publication/deletion, chooses that student's frozen definition and bundle, and returns only their submitted work and published feedback. Correct answers/correctness are omitted until that student's closure, including elapsed closures not yet materialized by maintenance. Subjective answers remain ungraded. Reopening preserves prior cohorts' released review, while new extension submitters wait for their own closure. Responses use private/no-store; answer keys are not persisted in browser storage.
- Historical ordinary, timed and quiz rendering uses unrestricted original playback and submitted work without checkpoints, timer, recorder, retake or upload controls. Non-submitters receive published original content without keys. Historical media and description attachments are authorized through the frozen revision; cleanup/retention traverses accepted authored and submitted sources, not only current heads.
- Teacher start/Done and written evaluation require `expected_bundle_id` as well as existing writing/video revision fences, in the same transaction as the shared permanent evaluation lock. The browser sends the selected accepted bundle ID. Finite open cutoffs, including grace, show a soft warning; infinity adds no warning or delay. Done/Publish/render fingerprint behavior is retained.
- Timed Start is participation only. Final/last-take acceptance creates an immutable bundle for the exact attempt definition and selected workflow generation. Before closure and permanent evaluation, reset journals the attempt/takes/intent/review, advances acceptance generation and removes the live head atomically. Frozen or permanently evaluated work returns `VERSIONED_REPLACEMENT_REQUIRED`; the universal evaluation lock is never erased. Reset races with finalization, retakes and byte completion are fenced. Already accepted workflows remain protected and can finish pending bytes without replacing newer heads or creating another submission.
- Existing main-branch class organization and logical-deletion protections were preserved while integrating the newer PRD 2/3 code.

Validation: full personal migration chain (57 files) applied to an ephemeral in-memory SQLite schema; foreign-key check returned no violations; 207 table mutation statements and their trigger programs compiled with EXPLAIN without mutating rows. JavaScript syntax, Worker/browser bundle and Cloudflare asset build results are recorded in the completion commit. No automated suites were added or run, as required above. Browser/manual acceptance remains the user's next verification step.

Next: PRD 5 lifecycle scheduling and historical-navigation UI, followed by PRD 7 coordinated activation and manual acceptance. This PR supplies the review route and historical playback boundary; it does not activate the rollout or implement PRD 5's full schedule editor/state presentation.
