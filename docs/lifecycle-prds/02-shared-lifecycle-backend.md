# PRD 2: Shared lifecycle backend, scheduling, and access control

## Superseding migration decision

The user explicitly authorizes wiping existing project D1 data for this lifecycle rebuild. Prefer a clean D1 reset/reinitialization if it simplifies implementation. Preserving or backfilling old accounts, classes, submissions, feedback, labels, cutoffs, and history is not a release requirement. Existing migration/backfill code may remain, but do not add compatibility or reconstruction work solely to save disposable pre-reset data.

This authorization applies to the project D1 data reset, not unrelated databases, Git history, R2 bucket deletion, or browser-local files. Verify the configured target before executing a reset. This PRD update does not execute a reset. Once the new system accepts work, all runtime submission, closure, authorization, and retention guarantees still apply. Capability activation remains gated until implementation is ready.


Status: Implemented behind the inactive capability gate; manual acceptance pending.
Handoff: [backend contract, validation, and next work](02-backend-handoff.md).
Dependencies: [PRD 1](01-schema-migration-foundation.md).
Suggested branch: `codex/content-lifecycle-backend`.

## Objective

Provide one authoritative service for lifecycle mutations and enforce its publication, scheduling, and deletion rules across all student data/media paths. Keep activation off until PR 7.

## Product requirements

- Shared actions: Publish, Change to draft, Schedule, Set to read-only, Delete. Publish All is recursive Publish.
- Student access requires item and ancestors published and not deleted. Drafting preserves dates and child publication choices; ordinary republish never publishes independently draft descendants.
- First publish initializes missing starts to server now within parent bounds. Preserve explicit future schedules and dates on republish.
- Published ordinary content is readable before/after participation. Lesson comments require the own/ancestor windows to be open.
- Assignment participation and answer release use its own stored cutoff. Parent ends do not close assignments; starts remain ancestor-bounded.
- Teachers retain management/evaluation rights outside student participation windows.

## Scheduling algorithm

Compute the entire final graph before writing:

1. Parent start changes recursively shift child starts by the same local-calendar offset, preserving each parent/child delta.
2. Unit ends track parent ends unless manually closed; moving unit start does not preserve unit duration.
3. Lesson/assignment finite scheduled ends move only with their starts, preserving duration. Shift assignment due dates by the same offset.
4. Parent-end-only edits leave leaf stored ends unchanged. Ordinary lesson participation uses the earliest own/ancestor end; assignment participation does not.
5. Manual closure timestamps remain absolute through start/timezone changes. Reject the complete move if a shifted start reaches/passes its protected end.
6. Infinite ends stay infinite. Without an old parent start, preserve explicit child dates, initialize missing inherited starts, and validate rather than inventing offsets.
7. Grace is whole calendar days at the class-local deadline. Preserve existing date-only and DST conventions.
8. Explicit due/grace changes recalculate cutoff. Reads, unrelated saves, drafting, republishing, and parent-end edits do not.
9. Use start <= server time < end. Reject close-now before own or applicable descendant starts, consistently including nondeleted drafts and excluding historical hidden/archived records.
10. Already-closed Close is a no-op; exact retries preserve original receipts. Reopening invokes PR 4 reconciliation.

## API and atomicity

GET/POST `/api/content/:kind/:id/lifecycle` is teacher-authorized. Mutations carry contract version, stable request ID, target and hierarchy revisions, action, and action data. Return resulting revisions/timestamp and structured conflicts identifying affected IDs.

Use actor-scoped canonical hashes and durable receipts. Exact retries succeed even after later state changes; changed payload under the same ID fails. Publish All preflights the complete final tree and commits all or nothing.

For multirow rebases, one D1 batch asserts revisions, inserts a class-scoped validation guard, writes final ancestor/child values, validates the final graph on guard removal, and stores the receipt. No guard survives commit or affects another class. Do not use artificial temporary widened dates. Keep immediate validation for ordinary writes.

Update every lifecycle writer: existing schedule/settings endpoints, timezone rebasing, replacement release, copy/import, library insertion, and creation. Ensure all relevant changes advance hierarchy revision.

## Authorization and deletion

Split can_read from can_comment/can_submit. Cover dashboard, Studio, saved URLs, quiz/writing, rich attachments, media/thumbnails, uploads, grants, and exports. Remove parent-end assignment caps from SQL and D1 evaluation guards, not just UI helpers.

Delete atomically tombstones descendants while preserving history, feedback, locks, and foreign keys. Lesson-list omission must not hard-delete outside this service. Never directly delete R2 objects; reference-aware cleanup owns physical bytes. Legacy class archive and breadcrumb hiding remain independent preferences.

## Manual acceptance

- Future published lesson readable, comments blocked; draft ancestor blocks every student path.
- Republish preserves independent drafts; Publish All preserves future dates or rejects unchanged.
- Move schedules across DST; verify offsets, unit ends, leaf duration, infinity, and manual-close rejection.
- End-only extension does not reopen a leaf whose own end elapsed.
- Parent close rejects future-start conflicts but leaves already-started independent assignments open.
- Retry Close after reschedule returns its old receipt without closing again.
- Deleted subtree denies online saved URLs while shared media survives.

## Completion and handoff

One consistent policy covers every path, including legacy mutation gates. Preserve browser-folder behavior and media v2. No activation here. The user manually tests; do not add/run automated suites. Perform source review and appropriate syntax/build checks, follow AGENTS.md for eligible commits/push, and record actual results, unresolved gaps, and next PR.
