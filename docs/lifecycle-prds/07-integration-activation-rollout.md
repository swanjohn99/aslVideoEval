# PRD 7: Integration, manual acceptance, activation, and rollout

Status: Planned.
Dependencies: Completion of [PRD 1](01-schema-migration-foundation.md), [PRD 2](02-shared-lifecycle-backend.md), [PRD 3](03-ordinary-submission-and-drafts.md), [PRD 4](04-closure-quiz-review-and-evaluation.md), [PRD 5](05-lifecycle-ui-and-historical-review.md), and [PRD 6](06-class-organization-labels-deletion.md).
Suggested branch: `codex/lifecycle-integration-activation`.

## Objective

Coordinate Worker, browser, migrations, stale tabs, offline queues, and acceptance before activation. Merged scaffolding does not establish readiness. Release a manually verified feature with explicit operational recovery and monitoring.

## Activation preconditions

- All earlier PR completion criteria and handoff gaps are resolved.
- Every data/media path enforces publication/deletion and independent assignment cutoff rules.
- Combined Submit and accepted-media protection are fully wired.
- Reconciliation persists elapsed closures before reopening and preserves earlier cohorts.
- Quiz corrections are student-scoped and source-version-bound; private feedback never leaks.
- Old clients cannot bypass new ordinary Submit, lifecycle, reset, or logical deletion.
- The owner completes manual acceptance. Do not add/run automated suites unless the user changes that instruction.

## Data reconciliation

Take a recoverable database backup through the existing operational process. Record pre/post migration access, effective cutoffs, and counts/references for:

- Publication/draft/hidden/deleted hierarchy states.
- Legacy inherited cutoffs converted without broadening participation.
- Private Archived labels with unchanged enrollment/access.
- Accepted and partial work, pending media, current closure cohorts, evaluation locks, and reset generations.
- Authored definitions, replacement allocation, shared objects, and retention references.

Stop on unexplained differences. Do not reset schemas, purge records, or invent historical events to make reconciliation pass.

## Deployment sequence

1. Deploy additive schema and compatible Worker with activation flags off; preserve old-mode behavior.
2. Deploy browser support for inactive and active capability versions, independently from media protocol 2.
3. Use existing isolated staging resources/workflow; preserve bindings and secrets.
4. Briefly stop new lifecycle/submission acceptance for final reconciliation/backfill. Keep already accepted media recovery/attachment available.
5. Complete idempotent reconciliation and enable server-authoritative capabilities only with compatible Worker/browser deployed.
6. Verify stale tabs receive CLIENT_UPDATE_REQUIRED for obsolete component Submit/hard-delete paths while retaining local recovery.
7. Complete owner staging acceptance. Promote with the existing manual production workflow after acceptance.
8. Repeat production resource/reconciliation/activation checks and record actual release identifiers/results.

Never activate while ordinary submission or authorization remains a placeholder. A migration file in Git is not evidence that its capability is ready.

## Integrated manual acceptance

- Create/publish all hierarchy types, an ordinary assignment, standalone video quiz, and timed assignment.
- Draft an ancestor and try saved URL/API/media/attachment/thumbnail paths. Republish without exposing independent drafts.
- Move class/unit start across DST; inspect offsets, unit ends, leaf duration, due/grace, infinity, and protected closure rejection.
- Close a parent while an already-started independent assignment stays open; reject a future-child conflict.
- Save private text/video, submit atomically, resubmit before evaluation, and race evaluation from another device.
- Accept A, save draft B, close assignment, finish A after cutoff; accepted source remains stable.
- Submit offline work too late: preserve recovery without claiming on-time acceptance.
- Let cutoff expire with maintenance delayed, then extend repeatedly: prior cohorts remain locked.
- Complete quiz as one student and leave another incomplete. Only submitter gets corrections after closure. Reopen and repeat with a reused video in another cohort.
- Reset timed work before versus after closure; preserve limits/history.
- Exercise synced labels, category tabs, date/semester filters, breadcrumbs, and deletion.
- Verify shared-object survival, server expiry versus authorized local cache, and another device's uncached behavior.
- Keep an old tab/offline queue through activation; verify safe gates/recovery.
- Manually check browser-folder and unrelated feedback Done/Publish behavior.

## Observability and recovery

Log operation/entity IDs, revisions, closure/window, conflict codes, and attachment outcomes. Never log response text, credentials, or private feedback. Monitor stale-client rejection, denied acceptance, stuck acknowledged media, closure failures, authorization, and retention/deletion exceptions.

After activation, rollback means a compatible release or scoped maintenance mode. Never deploy an old Worker bypassing new policy, downgrade populated schema, rewrite migrations, or purge source history. Preserve accepted media recovery during incidents.

## Completion and release handoff

Review the full diff and run appropriate syntax/build checks. Report owner manual results as manual results, never as agent-run automated checks. Follow AGENTS.md for meaningful detailed commits and verified push, excluding generated logs/local data/secrets.

Deliver activated contracts, migration identifiers, Worker/browser releases, staging/production results, backup/recovery references, known limitations, manual acceptance record, and monitoring instructions. Mark the project complete only when actually delivered and accepted.
