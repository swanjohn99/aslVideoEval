# PRD 1: Schema, contracts, and clean D1 initialization

## Superseding migration decision

The user explicitly authorizes wiping existing project D1 data for this lifecycle rebuild. Prefer a clean D1 reset/reinitialization if it simplifies implementation. Preserving or backfilling old accounts, classes, submissions, feedback, labels, cutoffs, and history is not a release requirement. Existing migration/backfill code may remain, but do not add compatibility or reconstruction work solely to save disposable pre-reset data.

This authorization applies to the project D1 data reset, not unrelated databases, Git history, R2 bucket deletion, or browser-local files. Verify the configured target before executing a reset. This PRD update does not execute a reset. Once the new system accepts work, all runtime submission, closure, authorization, and retention guarantees still apply. Capability activation remains gated until implementation is ready.


Status: Foundation implemented; clean initialization review and activation remain pending. See [foundation handoff](01-foundation-handoff.md).
Dependencies: None. Required by PRs 2–6.
Suggested branch: `codex/lifecycle-schema-foundation`.

## Objective

Introduce common lifecycle state and media-independent submissions without activating unfinished behavior; existing D1 data may be discarded. Preserve the browser-folder edition and protocol-v2 media recovery.

## Requirements

- Keep Class > Unit > Lesson or Assignment, with sibling leaf types.
- Add publication state, first-publication history, lifecycle revision, deletion timestamp, and end provenance to all four entities. Add stored ends to units/lessons; use nullable ends for infinity and no read-only boolean.
- Add a class hierarchy revision covering structural, publication, schedule, and deletion changes. Unrelated feedback/label changes must not invalidate schedule editors.
- Add assignment due date, whole calendar grace days, and participation-window generation. Stored cutoff remains authoritative.
- Add current submission heads per assignment/student and immutable accepted revisions. Pin acceptance generation/revision, authored definition, exact text snapshot, optional video workflow/generation, and trusted acceptance time.
- Add immutable assignment closures and student/frozen-revision associations. Preserve scheduled cutoff, actual transition time, window, and reason.
- Add private ordered class labels, many-to-many associations, and per-account/view organizer preferences.
- Advertise content-lifecycle v1 and ordinary-submission v1 independently of media protocol 2. Both remain inactive until PR 7.

## Initialization and migration

1. Choose the reset/reinitialization path for the configured project D1 and document the exact target and commands. Do not create or change unrelated remote resources implicitly.
2. Establish the complete final schema and effective assignment/lesson views from an empty database using the existing migration chain or a documented clean bootstrap. Keep migration ordering deterministic.
3. Verify foreign keys, source references, default publication, date provenance, hierarchy revisions, capabilities, and current-head/immutable-revision contracts.
4. Keep activation flags off until PR 7. Media protocol 2 remains supported by the new application.
5. Do not require legacy cutoff snapshots, reconstructed submission heads, archive-to-label backfills, or populated-data reconciliation. Remove these from the critical path; existing compatible code may remain.
6. Inventory accepted/frozen source references for retention once new data is created. Reset permission does not weaken runtime history guarantees.
7. Existing R2 objects may become unreferenced after D1 reset. Record that operational consequence; do not delete bucket contents under this database-only authorization.

## Existing foundation and manual acceptance

The foundation has been committed; see the foundation handoff for historical implementation details. Audit its schema, effective views, revision coverage, and inactive gates before reuse. Historical preservation requirements in that handoff are superseded by the reset decision above.

- Initialize an empty database and verify final schema, effective views, references, and default inactive capabilities.
- Create fresh users/classes/units/lessons/assignments and verify their defaults.
- Confirm application startup and media protocol capability reporting after reset.
- Record the reset target and result; do not claim a remote reset occurred unless performed and verified.

## Completion and handoff

Deliver complete schema/views, a repeatable clean initialization/reset procedure, capability definitions, and activation instructions. An authorized D1 reset may be performed as part of initialization; feature activation remains PR 7 work.

The user performs manual testing: do not add/run automated suites. Review source and run appropriate syntax/build checks. Follow AGENTS.md for commits/push and exclusions; do not commit generated logs or credentials. Handoff must identify delivered contracts, remaining gaps, activation state, checks actually performed, and next PR. Mark complete only when these criteria hold.
