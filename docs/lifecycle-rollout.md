# Content lifecycle release operations (PRD 7)

Implementation is ready for owner staging acceptance; owner acceptance and
production activation are **pending**. Integrated scheduling/publication staging deployment
and observed checks are recorded in
[the integration verification log](manual-tests/scheduling-publication-integration.md).
Staging preview does not authorize production activation. The owner must complete
[the acceptance record](lifecycle-prds/07-acceptance.json). A build or migration
file is not acceptance evidence. No automated suites should be added or run.

## Contracts and release identity

Media/review protocol 2 remains independent of content lifecycle version 1.
`GET /api/lifecycle/capabilities` is authenticated and reports both
`content_lifecycle` and `assignment_submission`, their versions/activation,
write availability, supported contracts and release ID. New browser modules
support inactive and active content policy. Stale component Submit, timing,
reset and hard-delete writers cannot opt out of server policy. A rejection must
retain local recordings and immutable pending commands for recovery; never
rewrite an old command into a new acceptance contract.

The asset build emits `dist/lifecycle-release.json` with SHA-256 digests of
first-party JS/CSS/HTML, the runtime configuration, Worker/browser/operations
sources, and the migration fingerprint. The prepared Worker config receives
the same release ID and schema fingerprint. The public, no-store
`GET /api/lifecycle/release` exposes only release metadata and supported
contracts. `verify` compares the deployed Worker identity, exact manifest and
every listed browser asset against the local build. Protected Library HTML is
checked through its actual asset-binding digest without bypassing page authentication.
The manifest and first-party modules are served with no-store. Verification
retries canonical URLs (not cache-busted substitutes) with a bounded four-minute
propagation window and increasing backoff, logging release IDs and available
Cloudflare cache/edge headers on mismatch. Every attempt must pass the complete
identity and SHA-256 checks; persistent mismatches leave maintenance enabled.
Third-party vendor and
Slide Recorder artifacts retain their separate existing build process.
The content contracts are not activated by `CLIPRESPONSE_MEDIA_V2_ENABLED`.

Migration `9999_zzzzzzzzzzzzzzz_lifecycle_rollout.sql` adds the rollout receipt,
guards direct policy switches/rollback, couples the two flags inside a single
triggered statement, and fences new acceptance/reset transactions in maintenance.
The complete ordered migration list is emitted by `verify` and activation in
the workflow summary. Existing migration files are unchanged.

## Target and initialization

Use the existing **Deploy Still to staging** and **Promote Still to production**
manual workflows. Preserve their environment bindings and secrets. Both establish
maintenance **before** applying migrations, deploy the complete browser/Worker
and verify it before activation. Staging defaults to `preview` so successful
deployments reopen for testing. Choose `maintenance` only to intentionally keep
staging unavailable. Production still defaults to maintenance and requires owner
acceptance before activation. Failed verification leaves maintenance enabled.
Configuration preparation requires a current complete build. Build with
`CLIPRESPONSE_MEDIA_V2_ENABLED=1` for this release in both environments.

The staging selector initially uses the existing schema-isolated D1/R2
resource workflow. Once a lifecycle release exists, it reuses that release's
resource fingerprint so future migrations cannot strand newly accepted work.
Prior resources are retained. No R2 objects or browser-local files are wiped.

For a specifically authorized disposable staging deployment, select the manual
workflow input **reset_staging_data** (default: false). This abandons the active
staging dataset and selects a new, empty, uniquely named D1 database and R2
bucket, even if the schema has not changed. All migrations run from scratch;
the new bucket is configured automatically. Previous resources remain private
and are not physically deleted by this workflow. Previously stored accounts,
classes, submissions and media will not be available in the new staging app.
Browser-local files are not erased; use a fresh browser profile for reset testing.
A failed attempt does not deploy a new Worker if migrations fail; retrying with
reset selected provisions another fresh pair. Subsequent ordinary deployments
reuse the successfully deployed resource identity. The option is staging-only
and never changes the production workflow or authorizes future resets.
Every rollout command verifies the actual D1 UUID/name in the authenticated
Cloudflare account before issuing SQL. Staging must match its exact isolated
worker, origin, database and bucket names. Production must match all five
existing deployment variables, with no staging bindings. Do not copy the
staging UUID into production configuration.

Run the following only with the existing deployment credentials and prepared
`.wrangler.deploy.jsonc`. Use the project-local Wrangler, not a global version.
The rollout CLI uses that pinned executable and always passes `--remote` and
the config path explicitly. The required API token must have access to the
selected account/D1 and the existing Worker deployment; see Cloudflare's
[D1 commands](https://developers.cloudflare.com/workers/wrangler/commands/d1/)
and [Worker permissions](https://developers.cloudflare.com/workers/authorization/workers/).
Do not put credentials or cookies in the acceptance record.

```powershell
# Staging: workflows perform these steps in this order.
node scripts/lifecycle-rollout.mjs prepare --environment staging
npx --no-install wrangler d1 migrations apply <verified-staging-database-name> --remote --config .wrangler.deploy.jsonc
# Deploy complete Worker/assets through the existing workflow, then:
node scripts/lifecycle-rollout.mjs verify --environment staging
node scripts/lifecycle-rollout.mjs preview --environment staging
node scripts/lifecycle-rollout.mjs status --environment staging
```

`prepare` starts an empty target in maintenance even while the migration chain
is applying; its temporary D1 hold trigger prevents the historical media-v2
migration from re-enabling writes and is removed only after verified activation.
It does not reset populated data. A recognized existing database
is maintained and migrated in place. An unrecognized populated schema fails
closed. Disposable pre-rebuild D1 data may be reset under the PRD authorization
after verifying the exact target, but no purge command is provided or run here:
the explicit staging reset option replaces bindings without a physical purge.
Once this release accepts work, do not replace its database without specific
new authorization; never reuse earlier authorization as a routine purge. Do not introduce legacy reconstruction/backfill as a gate.

`verify` requires the exact migration list, no foreign-key violations, compilable
effective/retained/participation projections, no leftover transition/schedule
guards or schedule conflicts, consistent policy flags, and matching deployed
artifacts. It is an operational schema/release inspection, not an automated
acceptance suite. Fresh initialization must show both content flags off and
`stage=inactive` before preview. Record actual target, commands, migration list,
release ID, Worker version ID and workflow URL from the run summary. Until a
workflow is actually run these values remain unknown, not successful.

## Owner acceptance and promotion

Select `preview` in the staging workflow to enable version 1 on isolated staging
for owner testing. It makes no claim of completed acceptance. Sign in using
fresh representative teacher and at least two student accounts through the
normal authentication flow; create classes, units, lessons, ordinary combined
and text-only assignments, standalone quizzes and timed assignments using the
real UI. Invite both students, use two browser profiles/devices, and retain an
old tab/offline queue across activation. Do not seed fabricated OAuth sessions
or commit student/private response content as evidence.

Use every scenario in the [integrated manual acceptance checklist](#integrated-manual-acceptance). The JSON scenario IDs correspond in order to
the integrated checklist; `accessibility_layout` adds keyboard, screen-reader,
narrow viewport and dirty-navigation checks. Evidence should record
observed behavior, non-private entity/operation IDs, date/tester and outcome.

The existing production rollout also requires the completion criteria from [legacy PRDs 1–6 at the pre-cleanup revision](https://github.com/swanjohn99/aslVideoEval/tree/614f618621e445b5019a32de15b212b6e5040b6a/docs/lifecycle-prds). Their removal from the current tree does not mark those criteria complete or waive that rollout gate.

For stale tabs verify actual `CLIENT_UPDATE_REQUIRED`, immutable recovery and
that unrelated feedback Done/Publish and browser-folder work still behave as
before. Test publication/deletion against saved API, attachment, media,
thumbnail and grant URLs. Do not call syntax/build checks manual passes.

After all scenarios pass, the owner fills `owner`, `accepted_at`, `release_id`,
`schema_fingerprint`, the staging target/version/run/initialization result,
all six prerequisite completion results, every scenario's `result=passed` and
evidence, and the exact `production_target`
tuple printed by the production preflight. Keep production results pending.
Commit this record without changing implementation sources. The release hash
excludes this documentation record, so recording acceptance does not change the
reviewed binary identity. Any source, schema or runtime-configuration change
requires a new staging release and acceptance.

Use the existing manual production workflow, first with `maintenance` to verify
the production target/schema/artifacts, then `activate` with the acceptance file
path. For a verified prepared config the equivalent final policy command is:

```powershell
node scripts/lifecycle-rollout.mjs activate --environment production --acceptance docs/lifecycle-prds/07-acceptance.json
```

Activation rejects incomplete, future-dated or mismatched owner evidence and
records its SHA-256 digest in D1. Flags change while writes remain blocked;
only a matching acknowledgement permits new acceptance. Save actual production
Worker version, run URL, initialization/activation result, repeat the critical
publication/submission/quiz/media smoke checks, then fill production results.
The project is complete only after the owner accepts those observed results.

## Monitoring and recovery

Worker Logs and sampled traces are enabled, with query strings redacted. Custom
`lifecycle.*` records allow only operation/entity/workflow IDs, revisions,
window generation, conflict codes and numeric outcomes/durations. They do not
include request documents, response text, credentials or private feedback.
See [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/).
Watch `lifecycle.request.denied` for stale-client 426s, authorization 403/404s,
acceptance/window 409s and maintenance 503s. Inspect
`lifecycle.operation.accepted`, `lifecycle.closure.persisted/failed`,
`lifecycle.attachment.completed/failed` and `lifecycle.retention.*` for transitions and
exceptions. Normal stale tabs can produce rejections; investigate sustained
increases after owners reload or any unexpected successful old-client mutation.

`status` reports pending media, unfinished accepted sources (including older
revisions), unmaterialized closures, blocked publications and queued deletions.
Compare consecutive operator snapshots; rising/stagnant acknowledged work
needs investigation. Scheduled closure processing is bounded to 100 per run;
elapsed rights and reopening reconciliation remain enforced on demand. Do not
extend cutoffs as a way to clear closure failures. Inspect object reference and
retention policy before any deletion repair; shared consumers must survive.

For an incident run `maintenance --environment <environment>`. All new content
mutations stop before routing, including labels/shared content/attachments.
Authenticated reads remain available. Only existing owned protocol-2 workflow
upload sessions/parts/completion/commit tied to accepted submissions or saved
review bindings can continue over the API; no new draft workflows or destructive
discard is permitted. Keep existing tabs/recordings; a newly opened app displays
maintenance until recovery. The scheduled reconciler can finish acknowledged
media/publications. Never clear IndexedDB or manually retarget a pending command.

Deploy a compatible fix while maintenance stays on. `resume` verifies the same
previously activated release/schema; production also requires its owner record.
A changed release must use staging preview and owner-gated production activation
again. A failure after a partial deployment leaves maintenance on. Do not deploy
an old Worker that bypasses policy, downgrade populated schema, rewrite migration
history, disable the content flags, purge accepted source/reset history, or delete
R2 buckets. D1's [transactional batch contract](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)
keeps mutation receipts atomic; code rollback does not undo data changes.

## Integrated scheduling and publication rules (PRs 185–187)

Classes exposes publication and scheduling controls on teacher rows for classes,
units, lessons and assignments. More actions contains Delete and class/unit
Publish All. Status describes the item's own publication state; a published
child can still be blocked by a draft or future ancestor. Scheduling alone never
publishes content. Studio uses the breadcrumb and content sidebar for selection;
it does not render content administration controls. Review and feedback lifecycle
controls and server-authoritative availability checks remain in Studio.

Scheduled class creation defaults to 16 positive whole weeks; optional unit
whole-week creation defaults to 2. A week includes both calendar endpoints:
Monday plus one week ends Sunday. Creation sends only calendar `starts_at` and
`ends_at` in the original request; there is no persisted duration field or second
schedule write. Unit dates require configured class submission settings and must
fit the class window. An omitted unit end inherits the class end at creation;
a stored explicit unit end remains independent on later class end changes.
Ongoing/no-end modes remain available. Custom ends and exact manual closures
remain stored until explicitly replaced; the editor does not round them into
whole-week durations.

Dates use the class timezone and submission deadline, including calendar-day
moves across DST. Midnight deadlines mean the end of the selected calendar day.
Ambiguous local times choose the earlier instant; nonexistent times advance by
the DST gap. Moving a scheduled parent start moves descendant starts and
scheduled unit/lesson/assignment ends by calendar days. Manual closure instants
stay fixed. Schedule changes must satisfy hierarchy bounds and protected history;
conflicts reject the entire mutation and identify affected content.

Publish writes the selected item's start to one D1 operation timestamp, including
when it already had a start. Existing descendant starts stay unchanged. Only
missing descendant starts initialize from their effective ancestor start (the
latest applicable ancestor start), including future ancestors. Ordinary Publish
changes only the selected publication state and preserves independent descendant
drafts. Publish All changes live descendant publication states too, while using
the same rules for starts. Hidden, archived and deleted content is excluded.
Publication-assigned starts are distinguished from calendar scheduling by the
forward `9999_zzzzzzzzzzzzzzzzzz_server_scheduling_rules.sql` migration.

Close for Submission writes the selected end to the D1 operation timestamp.
Already elapsed ends retain the earlier cutoff on repeated Close. Ancestor Close
does not rewrite independent assignment cutoffs. Academic due and whole-calendar-
day grace (default zero) remain distinct from the stored submission cutoff.
Changing due or grace recomputes that cutoff; unchanged values and unrelated
saves preserve an existing manual cutoff. Blank due means no academic due/cutoff
when explicitly selected. Protected accepted submissions and closure history do
not reopen when a schedule is extended.

Mutations keep item and hierarchy revision fences and stable request IDs. Exact
retries return the original acknowledgement and timestamp; reusing an ID for a
different body is rejected. Network uncertainty retains the immutable command;
conflict refresh retains edits for review before issuing a new command.

Integration validation uses syntax, the complete build, ordered schema checks and
observed manual flows. Existing PR test files are retained as source but automated
suites are not run. Staging deploys through **Deploy Still to staging** with
`lifecycle_mode=preview`, followed by verification of migration results, exact
Worker/browser release identity and active capabilities with `writes_available=1`.
Staging observations do not constitute owner acceptance. Production activation
continues to require the completed owner acceptance record for that exact release.

## Integrated manual acceptance

This retained checklist belongs to the existing lifecycle rollout and its acceptance JSON. Classes offline verification steps are recorded in [classes-local-first-startup.md](classes-local-first-startup.md).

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
