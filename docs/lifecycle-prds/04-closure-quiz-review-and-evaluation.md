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

## Implementation handoff — closure foundation only

- New migration `9999_zzzzzzzzzzzzz_assignment_closure_cohorts.sql` captures accepted submission heads inside the closure insert, seals cohort membership, and excludes prior frozen students from later cohorts. Cutoff updates reconcile the elapsed window before replacement and advance the generation only when reopening. The database statement clock controls expiration, independently of a Worker preflight or maintenance job.
- `assignment_frozen_submissions` is an internal read model for durable and elapsed-but-unmaterialized frozen revisions. Future callers must scope every use to an authorized assignment and actor. Head insertion/advancement/deletion is guarded against closure when content lifecycle is active; accepted byte attachment is not a head mutation.
- The canonical scheduling service now delegates cohort capture/window advancement to the database and materializes elapsed closures on repeated Close. No activation flags were changed.
- Dependency gap: the inspected main branch contains the PRD 2 schema/service, but no PRD 3 runtime atomic submission-bundle writer was located; the assignment submission capability is hardcoded inactive. Do not mistake the head-level protections for complete enforcement of legacy answer, draft, review, reset or media routes.
- Remaining PRD 4 work after PRD 3 lands: standalone quiz final-answer atomic acceptance/idempotency and immutable answer snapshots; student-scoped historical review route and key redaction across all projections; accepted bundle evaluation CAS and warning; timed acceptance generations and reset integration; retained-source/media access audit; browser review behavior and end-to-end manual acceptance. PRD 5 and PRD 7 must not assume PRD 4 is complete.
- Validation performed: new migration DDL and relevant trigger statements compiled in ephemeral SQLite against a minimal matching table schema; changed JavaScript parsed with module declarations removed; source review. No automated suites added or run; no full migration chain or application build available because the execution environment could not clone the repository. No remote reset, migration, deployment or activation performed.
- Next: land/verify PRD 3, complete PRD 4 integration on this branch, then PRD 5 historical UI. Keep capabilities disabled until PRD 7 and manual acceptance.
