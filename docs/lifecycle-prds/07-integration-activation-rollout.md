# PRD 7: Integration, manual acceptance, activation, and rollout

## Superseding migration decision

The user explicitly authorizes wiping existing project D1 data for this lifecycle rebuild. Prefer a clean D1 reset/reinitialization if it simplifies implementation. Preserving or backfilling old accounts, classes, submissions, feedback, labels, cutoffs, and history is not a release requirement. Existing migration/backfill code may remain, but do not add compatibility or reconstruction work solely to save disposable pre-reset data.

This authorization applies to the project D1 data reset, not unrelated databases, Git history, R2 bucket deletion, or browser-local files. Verify the configured target before executing a reset. This PRD update does not execute a reset. Once the new system accepts work, all runtime submission, closure, authorization, and retention guarantees still apply. Capability activation remains gated until implementation is ready.


Status: Integration and gated rollout tooling implemented; owner staging acceptance, remote initialization/deployment, and production activation pending. No release acceptance is claimed.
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

## Clean initialization

Verify the configured project D1 target before resetting it. Existing D1 contents may be wiped; populated-data preservation, backups for old disposable data, legacy reconstruction, and before/after access reconciliation are not acceptance gates.

Initialize the final schema, verify foreign keys/effective projections/inactive capabilities, and create fresh representative accounts and course content for manual acceptance. Record initialization commands and actual target/result. Do not wipe unrelated databases or R2 objects. After the new application begins accepting real work, preserve its runtime history and use normal incident recovery rather than treating this authorization as a standing routine purge policy.

## Deployment sequence

1. Reset/reinitialize the authorized project D1 and deploy the complete schema and compatible Worker with activation flags off.
2. Deploy browser support for inactive and active capability versions, independently from media protocol 2.
3. Use existing isolated staging resources/workflow; preserve bindings and secrets.
4. Block acceptance while switching schema/application versions. For fresh initialization there is no legacy backfill requirement; preserve any new work accepted after initialization.
5. Verify initialized schema and representative fresh data; enable server-authoritative capabilities only with compatible Worker/browser deployed.
6. Verify stale tabs receive CLIENT_UPDATE_REQUIRED for obsolete component Submit/hard-delete paths while retaining local recovery.
7. Complete owner staging acceptance. Promote with the existing manual production workflow after acceptance.
8. Repeat configured-target, clean-initialization, and activation checks for production; record actual identifiers/results.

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

Deliver activated contracts, migration identifiers, Worker/browser releases, staging/production results, initialization and recovery references, known limitations, manual acceptance record, and monitoring instructions. Mark the project complete only when actually delivered and accepted.

## Implementation handoff

See [the rollout runbook](../lifecycle-rollout.md) for target verification,
initialization, staging preview, production owner acceptance, monitoring and
incident recovery. The [owner acceptance record](07-acceptance.json) is pending;
fill it only with observed results for the exact deployed release/schema/targets.

Migration `9999_zzzzzzzzzzzzzzz_lifecycle_rollout.sql` leaves content and ordinary
submission inactive, couples their later activation and forbids rollback. Build
manifests bind first-party assets, Worker/browser/operations sources and schema;
the rollout tool verifies exact remote D1 identity, migrations, foreign keys,
effective projections, policy and deployed artifacts. Existing staging and manual
production workflows default to maintenance before migration and require explicit
staging preview or owner-gated production activation. Initialized staging resources
are reused across future schema changes to preserve newly accepted work.

Maintenance now gates content, label, shared-content and attachment writers before
routing, while authenticated reads and acknowledged media recovery remain usable.
Acceptance/reset transactions are fenced at D1. Studio refreshes capabilities on
hydration/recovery; controller changes retain IndexedDB drafts and immutable
commands. Structured privacy-safe logs cover acceptance, rejection, closure,
attachment and retention outcomes; status reports outstanding recovery work.

No remote D1 reset, migration, deployment or activation was performed. The clean
isolated initialization path avoids destructive wiping; populated existing targets
use migrations in place. Owner manual checks remain required, including all earlier
PRD completion criteria. No automated suites were added or run.

Validation: changed JavaScript syntax; Worker/Studio/Classes bundles; Slide
Recorder TypeScript and Vite production build; complete Cloudflare asset build;
prepared deployment configuration; Wrangler packaging dry run; workflow YAML
parsing; all 58 migrations applied to ephemeral SQLite with no foreign-key
violations, inactive coupled capabilities and writes unavailable; effective
projections and 210 table/trigger mutation programs compiled; diff whitespace
review. Local syntax/build/SQL compilation does not establish deployed D1 or
manual acceptance results. The initial sandbox dependency-install/log-writing
permission failures were resolved by retrying the build/dry run with elevated
access. Earlier generated test-result logs remain local and untracked.
