# PRD 1: Schema, contracts, and access-preserving migration

Status: Foundation implemented; populated-database manual reconciliation and activation remain pending. See [foundation handoff](01-foundation-handoff.md).
Dependencies: None. Required by PRs 2–6.
Suggested branch: `codex/lifecycle-schema-foundation`.

## Objective

Introduce common lifecycle state and media-independent submissions without activating unfinished behavior or changing existing effective access. Preserve the browser-folder edition and protocol-v2 media recovery.

## Requirements

- Keep Class > Unit > Lesson or Assignment, with sibling leaf types.
- Add publication state, first-publication history, lifecycle revision, deletion timestamp, and end provenance to all four entities. Add stored ends to units/lessons; use nullable ends for infinity and no read-only boolean.
- Add a class hierarchy revision covering structural, publication, schedule, and deletion changes. Unrelated feedback/label changes must not invalidate schedule editors.
- Add assignment due date, whole calendar grace days, and participation-window generation. Stored cutoff remains authoritative.
- Add current submission heads per assignment/student and immutable accepted revisions. Pin acceptance generation/revision, authored definition, exact text snapshot, optional video workflow/generation, and trusted acceptance time.
- Add immutable assignment closures and student/frozen-revision associations. Preserve scheduled cutoff, actual transition time, window, and reason.
- Add private ordered class labels, many-to-many associations, and per-account/view organizer preferences.
- Advertise content-lifecycle v1 and ordinary-submission v1 independently of media protocol 2. Both remain inactive until PR 7.

## Migration and compatibility

1. Sort new migrations after the existing shared-content/replacement migrations. Never replay historical schedule-reset SQL.
2. Rebuild effective assignment/lesson views; the shared-content adapter rewrites reads to these views, so physical columns alone are insufficient.
3. Backfill classes/units as published and assignments from existing release state. Preserve hidden/archived historical exclusions, including exclusion from Publish All.
4. Legacy class archive is organization only. Preserve student access and create a private Archived label; do not draft, close, or delete these classes.
5. Preserve each assignment's old effective cutoff, including inherited class end, before enabling independent ends. Maintain old-mode semantics while inactive through compatibility writes or final backfill under scoped maintenance.
6. Preserve legacy cutoff provenance without inventing academic due dates or grace. Initialize existing first-publication history so republish cannot reset old starts.
7. Backfill complete heads only from trustworthy accepted work. Preserve incomplete legacy components without declaring the whole assignment submitted. Empty requirements alone are not participation.
8. Use durable receipts when reconstruction is reliable; otherwise record a migration boundary instead of guessing historical submission times. Seed current elapsed closure cohorts, not fictional past events.
9. Inventory accepted/frozen source references for retention and object cleanup.

## Existing partial work

Audit the uncommitted lifecycle migration, service/API scaffolding, capability wiring, shared policy, and calendar helpers before reuse. Views, backfill completeness, revision coverage, and activation compatibility are not finished. Their existence is not evidence of completion.

## Manual acceptance

- Apply to fresh and representative populated databases; reconcile access, cutoffs, accepted/partial work, replacement history, and permanent locks.
- Check archived-class access, hidden children, pending accepted workflows, and republish preserving dates.
- Confirm flags stay inactive and legacy workflows still function after migration.

## Completion and handoff

Deliver complete schema/views/backfill, reconciliation notes, capability definitions, and activation procedure. No destructive reset or activation belongs here.

The user performs manual testing: do not add/run automated suites. Review source and run appropriate syntax/build checks. Follow AGENTS.md for commits/push and exclusions; do not commit generated logs or credentials. Handoff must identify delivered contracts, remaining gaps, activation state, checks actually performed, and next PR. Mark complete only when these criteria hold.
