# PR 7 Existing Classes integration and isolated staging

## Outcome and ownership

Compose merged PRs 1–6. Own cloudflare/classes-data/routes.js, tests/classes-data/integration/, shared existing app/bootstrap files, package/build/config/workflow wiring and the final evaluation handoff. This is the sole workstream editing these integration points. Public ports and contract tests must pass before wiring them into the app.

## Existing UI boundary

Use /classes on a separate staging hostname with current web/cloud-portal.html, Classes styles, organizer and search. The read-only comparison uses the same layout with an immutable generation descriptor. Preserve normal forms, actions, full result rows and dates. Only the explicitly agreed exceptional conflict comparison needs wiring.

web/cloud-portal.js refreshes /api/lms/dashboard. Introduce a Classes-only provider boundary there. Studio in web/app.js also uses that endpoint; do not replace its global meaning. Authentication, Studio, Library and media remain on their current paths. All experiment API calls use /api/classes-data.

Inventory the request hooks in web/class-organizer-ui.js and the current title/copy/lifecycle/roster dialogs. Inject the experimental adapter into all class-affecting controls. On the experiment host, reject class-affecting legacy mutation paths for experiment identities rather than writing the wrong DB. Verify network traffic for labels, preferences, favorites, copy and publication as well as Save. Existing focus/schedule refresh triggers call the adapter's lightweight manifest check and fetch data only if needed. Authentication checks are accounted separately from the manifest read.

The current web/lifecycle-app-gate.js requires online auth/capability reads and blocks a second Classes tab. Add an isolated-provider startup branch that permits an authorized read-only secondary/comparison renderer and offline recovery for the last locally verified account. Offline access grants no new server authorization; reconnect revalidates identity and permissions before sync. Keep current legacy startup intact. Read-only mode must not initialize edit handlers or write recovery. Test both comparison startup and offline reload through the real gate.

Map existing explicit save actions and lifecycle intentions to the browser adapter. Retain success and error semantics. Keep specialized quiz/timed mutations outside the isolated basic fixture experience while ordinary deployment supports them. Describe scope limits in operator instructions. No new global save toolbar, permanent diagnostic panel or different search layout.

## Identity and deployment configuration

Create a separately named staging Worker/config with CLASSES_DATA_DB and its own synthetic authentication accounts. Sign in through the existing auth path. Missing experimental binding or disabled flag fails closed. Test clock/admin routes require a fixture administrator; event commands require their actual synthetic student. Never authorize identity from body IDs.

The current scripts/lifecycle-rollout.mjs expects exactly one DB and one VIDEOS binding. Do not add the experiment binding to that pipeline and hope it passes. Introduce isolated experiment configuration and verification under this integration owner. Production identities and rollout remain unchanged.

Validate deep refresh, authentication redirects, account-scoped caches, disabled-feature behavior, chunk authorization, comparison URLs and private no-store headers. Keep secrets outside committed config. Verify exact experiment hostname, database ID, fixture fingerprint, migrations and protocol before any staging seed.

## Merge and verification order

1. Merge the shared contract PR, then merge independently passing PRs 2–6 in any order. Run provider contract suites as each lands.
2. Wire storage into save and views. Wire the browser transport into the Classes-only adapter. Use synthetic routes that call the same acceptance and commit code as the provider.
3. Add one central package test entry and isolated staging commands after checking current repository conventions. Only update the lockfile for a necessary dependency change.
4. Run the new integration suite through actual requests with Miniflare D1 and deterministic barriers. Build the existing application with its normal build commands. Verify unrelated route/regression suites selected from the touched seams.
5. Compare current Classes screenshots and keyboard flows with the adapter active under the same fixture. Exercise search, rows, dates, filters, parent controls, dialogs, title editing, archive opening and navigation.
6. Deploy only the isolated staging config. Smoke-test authentication and basic save/activity, then run measurements.
7. Verify the final remote experiment_state is lifecycle_mode=preview and writes_available=1 after all rollout checks pass. Failed verification keeps experiment writes unavailable and is reported. Confirm normal staging/production resources were untouched.
8. Deliver the [owner evaluation](07-evaluation.md) with actual identifiers and observed results.

The save/compare path uses the frozen outbox and receipt protocol. Test two devices, a third save during comparison, one editor tab, an old accepted receipt after a newer head, and accepted activity during teacher deletion. No test-only route may bypass the actual version/roster/access guards.

## Rollback and completion

Disable the experimental provider or isolated deployment. Retain local drafts and receipt-referenced generations for inspection. Do not reset unrelated resources. Production cutover and detailed assignment-type completion are outside this PR.

Report the exact deployed commit, Worker version, configuration/DB identity, verification results and observed preview/write state. A successful build or deployment alone does not establish availability or owner acceptance.
