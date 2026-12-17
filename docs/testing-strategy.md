# Functional testing strategy

Issue #416 builds on #414. The integration baseline is origin/main `83f461c40a274fa8c60091bada3d035b0f682008` (contains #414 merge `4060a84c`). All assignments start in separate worktrees. The owner retains approval and merge authority. No deployments, destructive staging tests, protection changes or issue closure are authorized.

## Baseline reproduced before changes

Local Windows Node 24.20.0/npm 11.19.0 differs from CI Node 22. An independent pristine observer reproduced the tests and environment failures. Existing jobs include Browserless acceptance, Lint and architecture, Static analysis (complexity, types, duplication, dead-code, html, css, workflow, dependencies), Static analysis fixtures, Classroom lifecycle (Chromium), Accessibility (Chromium), plus path-filtered domain/comment and manual staging/deployment workflows. Preserve names; protection is owned separately.

| Command | Pristine result | Runtime / limitation |
| --- | --- | --- |
| npm ci | Passed; three high advisories | Integrator reported 29 minutes uncached; observer 129.23s. No audit fix. |
| npm run acceptance -- 83f461c40a274fa8c60091bada3d035b0f682008 | Baseline 120 passed, zero failed/skipped/cancelled/todo; aggregate exit 2 | Integrator tests 21.747s; observer tests 19.951s, aggregate 426.108s. Windows CRLF complexity identities and architecture/types symlinks fail; actionlint is Linux-only; npm audit cannot spawn npm. |
| npm run test:quality | 36 passed / 7 failed / zero skipped | 64.551s. Three symlink failures, three missing type diagnostics due to path normalization, one Linux-only bootstrap. |
| npm run test:classroom:browser | 1 passed / zero skipped | Integrator 39.178s; observer 62.842s. Teacher feedback and classmate privacy use API evidence. |
| npm run test:quality:accessibility | 1 passed / zero skipped | Integrator 38.476s; observer 40.979s. Button/link naming blocks; contrast and name mismatch remain advisory. |

Pristine static results: complexity 217 files/17 false new findings caused by CRLF identity hashes (117.358s); duplication 63 existing/no new; dead code 26 existing/no new; HTML 24 files/31 existing/no new; CSS 22 files/no findings. Loaded-shared coverage differs across identical-source runs (56.05–56.17% lines, 76.96–77.95% branches, 70.75% functions). It cannot establish a deterministic whole-application ratchet. Unloaded modules and native browser/Worker/extension/recorder execution are outside that denominator. The live-environment Studio tabs suite has an environment-dependent skip and is not isolated acceptance evidence.

## Assignment boundaries

| Role | Owned paths | Required outcome |
| --- | --- | --- |
| Integrator | Root scripts/lockfiles, CI, shared helpers, AGENTS.md, this strategy | Shared setup, combined verification and owner review |
| Observer | Independent disposable checkout, no implementation writes | Challenge effectiveness, reports and offsets; final exact-SHA verdict |
| L | scripts/coverage, tests/coverage | Same-tooling base/head, all-source inventory, honest runtime scope, intentional failure fixtures |
| M | tests/functional-domain, functional-coverage-matrix.md | Actual policy decisions/boundaries and rule-specific evidence/gaps |
| N | tests/functional-authorization | Worker/SQLite permissions and persisted accepted work |
| O | tests/functional-sync | Transport/storage faults, retry and account/concurrency outcomes |
| P | tests/classroom-functional-browser.test.js | Isolated real controls, fresh sessions and private-work readback |
| Q | tests/mutation | Actual-policy pilot; separate killed/surviving/uncovered/equivalent/timed-out outcomes |
| R | tests/media-functional | Synthetic recording/playback/disposal; physical-device limits explicit |

The matrix records exact assertions, layer, CI trigger and remaining gaps for each rule. A filename or source-text match alone is not workflow execution. Keep untested critical scenarios explicit. Runtime defects need a failing regression, minimal fix and one owner. Use synthetic accounts, isolated storage, generated media and controlled time/transports; no shared staging resources.

## Enforcement and approval

Scope and thresholds need explicit owner review in the PR. Measure same-source reliability before enforcement; keep legacy gaps visible. Required missing/invalid reports fail. A newly uncovered critical obligation cannot be offset by unrelated gains. Proposed goals are complete new critical decisions and 95% changed executable lines elsewhere in reliably measured scopes. Record final enforced versus advisory scope with evidence; never describe loaded-module percentages as whole-app coverage.

Browserless acceptance remains independent. Standalone PR/merge-group jobs publish coverage/mutation evidence separately from deployment. Expensive broad mutation/stress remains advisory. Preserve Phase 2 static gates and names. Final review needs clean-install acceptance against the actual PR base, quality fixtures, affected builds, isolated classroom/accessibility/media checks, deliberate failures, hosted results and observer verdict on the combined SHA. Component drafts use non-closing issue references. Review components, approve the combined PR, then merge only that combined PR; no automatic merge or draft closure.

## Shared setup corrections

Reproduced Windows failures are corrected without relaxing expectations: canonical TypeScript paths retain diagnostics, directory junctions replace privileged symlinks with fixture dependencies ignored by Git, CRLF is normalized before complexity identity hashing, the same actionlint 1.7.7 release has a checksum-pinned Windows asset, and audit invokes npm through its Node CLI on Windows. Focused real-scanner checks passed 16/16 with zero skips (435.993s under concurrent Windows filesystem load). The added CRLF fixture preserves duplicate-function multiplicity and catches a new violation.

Coverage uses pinned c8 12.0.0. Its test-exclude dependency requires scoped overrides to glob 15.0.5 and minimatch 11.0.13 to avoid newly introduced moderate advisories. Both unpatched c8 12 and older 10.1.3 produced new findings. The patched tree reports only the original three high advisories. This toolchain/override change requires explicit owner review and real coverage fixture validation; existing application dependencies are unchanged.

Shared setup final local verification: clean npm ci; npm run acceptance -- 83f461c40a274fa8c60091bada3d035b0f682008 passed 120 baseline tests and all ten static scanners; npm run test:quality passed 44/44 with zero failures/skips (93.578s); git diff --check passed. Dependency comparison reports no new findings and the existing ws advisory.

## Running the combined checks

GitHub Actions is the authoritative PR acceptance environment. Local runs are optional for debugging; no developer-local runtime is required for merging. All isolated test workflows run on every PR and merge group. The inventory fixture checks that each test file is selected by an unconditional workflow or explicitly listed as a live-environment exception. The only current exception is `tests/studio-tabs-browser.test.js`, which requires a seeded deployment and authenticated sessions; converting it to isolated acceptance is a follow-up. The shared browser launcher and isolated replacement for the live-environment test remain follow-ups. The consolidated `PR acceptance checks` workflow runs all former mandatory jobs concurrently, adds the standalone Cloudflare build (including Slide Recorder), and finishes with a stable `PR acceptance` check that fails unless every direct dependency succeeds. No duplicate PR workflows run. No deployment or remote test is part of acceptance.

For optional local debugging, use Node 22 as in CI. Run npm ci and resolve the actual base with git merge-base HEAD origin/main. Substitute that commit for BASE below. For a stacked branch use its actual target. The [rule matrix and gap register](functional-coverage-matrix.md) map the assertions to policy.

| Local command | PR and merge group job | Evidence |
| --- | --- | --- |
| npm run acceptance -- BASE and npm run test:quality | Existing browserless and static jobs | Baseline tests, ten scanner comparisons and enforcement fixtures |
| npm run test:functional | Functional policies and authorization | Decision tables, Worker routes with transactional SQLite, concurrent controllers and media regression cases |
| npm run test:coverage:fixtures then npm run test:coverage -- BASE | Functional coverage | Negative fixtures, source inventory, per-runtime summaries, raw execution, test logs, changed lines and individual failures in functional-coverage |
| npm run test:mutation | Critical policy mutations | Real assertion failures for seven changed source sites and outcome counts in critical-policy-mutations |
| npm run test:classroom:browser | Classroom lifecycle (Chromium) | Existing lifecycle and fresh role sessions through Studio |
| npm run test:quality:accessibility | Accessibility (Chromium) | Scoped axe checks and broader advisory findings |
| npm run test:sync:browser | Offline recovery (Chromium, Firefox, WebKit) | Native IndexedDB abort, reload and retry with controlled transport |
| npm run test:media:lifecycle | Media lifecycle (Chromium) | Controller cases plus native recording, decoding and resource cleanup |

Run npm run acceptance:functional -- BASE for the three new browserless jobs together. For local browser checks run `npx playwright install chromium firefox webkit`. Firefox and WebKit are needed only for the cross-engine recovery journey. npm run build:cloudflare includes the recorder build. CI uploads reports from test-results even on test failure when available. Missing evidence fails the job. The workflow configuration does not establish repository protection settings. See [PR acceptance enforcement](pr-acceptance-enforcement.md) for the required repository configuration and verification.

## Instructional workspace ownership regression plan

Planned, not yet implemented. Extend the existing unconditional **Classes and Library browser regressions** job in `.github/workflows/pr-acceptance.yml`; it already installs Chromium and is a direct dependency of the final `PR acceptance` gate. Select the new test explicitly or through an existing unconditional npm script, with no path filters, skips or live-environment exceptions. Every PR (including documentation-only PRs) and merge group must run it. Preserve the inventory fixture, quality baselines and all current mandatory gates.

Use isolated synthetic accounts and a local fixture server or controlled transport, real production workspace controllers and UI entry points, native Web Locks and IndexedDB. Open actual pages via `context.newPage()` in one Chromium browser context and the same origin, not simulated lock objects or separate browser contexts. Reuse existing browser fixtures and executable resolution where practical; allow a documented visible local option using the same assertions (default headless in CI). Do not depend on the deferred repository-wide browser launcher migration, a deployment or an external login.

Required assertions: (1) first editor and duplicate read-only UI for each of the five workspaces, including simultaneous different-type editors; (2) saved content, search, expansion and refresh without exposing unsaved updates, new drafts or pending deletions; (3) UI and direct operation rejection for mutations, retries, discard and instructional Studio launch; (4) compare persisted working/accepted records, metadata and frozen pending save IDs/payloads before and after reader refresh, and assert no commit or background reconciliation is initiated by readers; (5) saved refresh online and accepted-cache refresh offline; (6) close editor, reload reader, acquire and safely recover pending work; (7) distinct authenticated account locks and storage isolation on the same origin/context using synthetic account identities, plus existing account-switch guards. Verify unrelated Library source reads do not flush another type's outbox. Assert saved revision changes are visible without touching the owner's local work. Keep Classes simulated tests and Library storage tests as focused complementary coverage, not substitutes for the multi-tab journey.

Document the actual test path, command, CI step and assertion evidence once implemented. Review hosted results for the exact PR head/base and the final gate; do not treat the configured workflow as proof of branch protection or a passing run. No deployment.

## Measurement decisions for owner review

The initial 120-test run omitted unloaded files. With the four extra existing controller and media suites, the component comparison ran 159 tests on each side and inventoried 229 modules. The [coverage runner](../scripts/coverage/README.md) uses identical candidate tooling and common tests, then supplements the candidate with new suites. See the published reports for the actual counts per revision. Node imports of web and Worker code exercise only imported paths. Native Chromium, deployed Workers, extension and recorder coverage percentages and inline HTML scripts remain unmeasured. Unloaded files contribute zero, with synthetic c8 denominators for unexecuted functions and branches.

The gate requires 95% of changed c8 lines per file and 100% of observable changed critical branch obligations in the four pilot modules. These thresholds let unchanged debt remain visible and require evidence for each critical change. Previously hit line, function and branch identities cannot lose coverage in exchange for unrelated gains. Source movement and formatting can affect matching. V8 ranges cannot establish every Boolean outcome. Changed critical default parameters without independent evidence block the gate. Complete decision coverage across all business logic remains a goal. Broad mutation, device permutations and stress runs remain outside the mandatory pilot.

The browser journey exposed a metadata refresh that closed a newly opened blank teacher evaluation. A failing controller assertion reproduced it. The correction preserves the unsaved selection while still reconciling saved entries and lost edit access. The browser test forces the metadata event before editing. Written feedback for class-blob assignments remains a separate P0 gap because the current UI excludes it.

## Original test integrity — phase 1

Before editing any existing test, fixture, mock, helper, snapshot or expected result (including additions to an existing test file, renames and formatting-only edits), agents must obtain explicit, scope-specific permission from the repository owner. Explain the proposed changes and their rationale before editing. General implementation or CI repair authorization does not grant permission. Prefer new standalone test files. Permission to edit is separate from an original-test exception; all mandatory checks remain enforced.

The mandatory `Original tests` matrix is a direct dependency of `PR acceptance`. It reruns the base workflow's commands for Browserless acceptance, Functional policies, general tests, Classes/Library browser, comment sync, Media lifecycle, Offline recovery, Classroom lifecycle and Accessibility. On every PR and merge group it uses the actual target base SHA and the checked-out merge candidate. Each matrix entry creates an isolated detached base worktree, overlays candidate application changes (including additions/deletions), installs base locked npm dependencies, then runs the original job's commands. The original root tests and helpers, scripts, workflow, root package manifests/lockfiles and configs are not overlaid. Browser install commands come from the original workflow. Once merged, the preparation/execution helper is itself taken from the base; the first PR bootstraps it from the candidate. Missing jobs, unsupported commands, preparation errors and command failures block acceptance. New tests run normally in the candidate lane.

Scope: application roots `web`, `shared`, `cloudflare`, `migrations-personal`, `extension` (excluding tests), `slide-recorder/src` (excluding tests/setup), `slide-recorder/index.html` and `wrangler.jsonc`. Base data, test dependencies, build and deployment scripts, nested package tooling, docs and configs are preserved. New runtime roots, dependency or tooling changes, and intentional incompatible business-rule changes may need owner-approved adaptations; Only the explicitly owner-approved PR test-file exception below is supported. Existing static, coverage, mutation, build and fixture gates continue to run the candidate normally; they are not duplicated in this behavioral lane. Original test commands retain their base skip semantics; this does not newly certify skipped or manual suites. This is defense against accidental test weakening, not a sandbox for malicious candidate code. A candidate can propose changes to the workflow itself; the existing base-run protected-code advisory and owner review are still necessary. Independent enforcement-control approval remains a follow-up; see the later phase sections for classification and red-green validation.

## Protected-code change classification — phase 2

The trusted default-branch advisory audit now assigns one primary category per protected file and shows file counts and exact complete Git diffs in the existing HTML report and Actions summary. A new test file without suspicious textual signals is informational. Existing-test insertions without removed lines are identified separately from replacements, deletions, moves and possible weakening; they remain reviewable because even a single insertion can change a mock, control flow or test selection. Removing or replacing assertion/test declaration lines and adding skip/todo/only markers are potential weakening signals, not a semantic verdict. Missing or binary test diffs require review. Existing test helpers/fixtures, enforcement/tooling and protected guidance are distinct review categories. Colocated `.test`/`.spec` files (including extension and Slide Recorder JS/TS/JSX/TSX), Slide Recorder test setup/e2e support and Vite configuration are covered. Categories count files, not individual test cases or assertions.

The audit stays advisory and runs trusted base code without installing or executing candidate dependencies. The original-test matrix and normal candidate gates remain mandatory and unchanged. Classification is conservative textual triage, not AST proof that a change is safe or an authorization for intentional rule changes. Prefer separate new test files when practical; additions to existing tests are allowed but visible for review. Mandatory enforcement-control authorization remains a follow-up. No new workflow or dependency.

## Owner-approved original-test exceptions — phase 3

For an intentional business-rule change, first review the exact PR diff and obtain the failed original-test evidence. The human repository owner personally posts a PR comment (one line, plain text) in this format, replacing the example hashes with the full current PR head and target base SHAs:

```text
ORIGINAL-TEST-EXCEPTION {"head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","base":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","paths":["tests/example.test.js"],"reason":"Explain the approved business-rule change"}
```

Re-run **all jobs** for the matching acceptance run after posting. The latest owner comment with this prefix controls the decision. To revoke, personally post `ORIGINAL-TEST-EXCEPTION REVOKE` and rerun all jobs before merging. An approval is for the exact PR head and base and expires on either revision change; do not merge a run if the approval was withdrawn after it completed. Agents must never post, edit, delete or revoke approval comments. GitHub's account identity is verified (repository owner ID, user type and OWNER association); this cannot distinguish a human from automation using the owner's same account credentials. This is an accidental-bypass control, not independently authenticated human approval. A stronger human-only control would require separate credentials or separately administered approval protection.

The base-owned helper reads PR comments using read-only GitHub permissions before original dependencies or tests run. It substitutes only the explicitly listed existing modified root `tests/**/*.test.js|mjs|cjs` files from the exact merge candidate, maximum ten. This is **file-level diff approval**, not a test-case-level waiver; the owner must review the complete diff of each file. Wildcards, new/deleted/renamed files, helpers, dependencies, scripts, workflow/config files, symlinks, binary changes and added textual skip/todo/only markers are not eligible. Other original tests and helpers remain frozen. Both lanes still must pass; no entire job or assertion failure is ignored. The normal candidate tests and existing coverage/mutation/static gates are unchanged. Approval evidence (revision, comment ID, reason and files) appears in each original job summary. Missing/stale approval applies nothing; malformed approval or API/validation failure blocks the lane.

No exception is applied for merge-group or workflow-dispatch events; the unmodified original suite must pass there. If merge queues are later required for intentional rule changes, extend exact-PR approval verification before enabling exceptions there. The first implementation PR has no exception capability in its base and therefore applies none; fixtures exercise the candidate implementation. The privileged audit remains advisory, and approval does not clear other protected-code findings. The candidate workflow can still propose changes to enforcement; independent control-file protection is a separate follow-up.

## Test-driven development and red-green verification — phase 4

For bug fixes, new features and intentional rule changes, write the regression test before application edits, establish the expected RED (hosted CI is authoritative; local debugging is optional), implement the minimum correction, establish GREEN, then refactor and run all acceptance checks. Preserve test-first commits and evidence. The independent `Red-green regression evidence` job is a direct mandatory dependency of `PR acceptance`. It runs on every PR and merge group, uses the actual target base and checked-out merge candidate, and loads its runner from base once merged (candidate bootstrap for this first implementation). It validates test outcomes, not the chronological authoring order.

For every runtime path changed within the original-test overlay scope, create one or more **new** uniquely named `tests/red-green/<id>.json` declarations covering those exact changed paths (no globs; multiple tests may cover the same path). Use lower-case letters, digits and hyphens in IDs. For behavior changes, add the matching new `tests/red-green/<id>.test.js` containing one top-level, unskipped Node `test()` with the exact name and an explicit `node:assert/strict` failure message. Example:

```json
{
  "kind": "behavior",
  "paths": ["web/example.js"],
  "reason": "Fix incorrect behavior when the workspace is read-only",
  "name": "read-only workspace rejects a write",
  "message": "RED-GREEN: read-only workspace rejects a write",
  "browser": "none"
}
```

Use `browser: "chromium"` for an isolated Node-driven Chromium test; additional browsers are not yet supported by the focused proof runner. Put the same message in the behavioral assertion, for example `assert.equal(actual, expected, "RED-GREEN: read-only workspace rejects a write")`. Use a unique test name and marker. For each behavioral proof, the runner creates fresh disposable worktrees at the exact base and candidate commits, installs each revision's own lockfile, writes the identical committed candidate test bytes into both and runs Node's structured test reporter. Tests cannot carry scratch files or worktree edits into the next proof, and local uncommitted changes cannot affect evidence. Chromium installation is performed once per revision when needed. Non-behavioral and no-runtime-change PRs do not install dependencies in this job. Use temporary directories and independent synthetic state for all proof tests; worktree isolation does not isolate external services or global machine state. RED must be one named top-level `ERR_ASSERTION` with the expected message and exit 1; GREEN must be the same named test passing with exit 0. Missing imports, setup failures, crashes, timeouts, wrong assertion messages, empty output, extra tests, skips and todos cannot count as proof. Avoid imports of newly introduced modules at top level; exercise the pre-existing behavioral boundary, or explicitly assert that a new capability exists. If the test needs newly introduced dependencies/helpers that cannot run against base, report the limitation; do not fake RED.

The browser regression job unconditionally runs accumulated `tests/red-green/*.test.js` (including the harness), so after merge the original browser lane also retains previously approved proofs. Ordinary candidate suites, coverage and mutations remain mandatory. The focused runner requires a new standalone proof file; existing test additions are still allowed in normal suites, but do not replace this evidence. Existing declarations are historical and cannot be modified or reused for new changes. No extra dependency is added.

For genuine non-behavioral or non-reproducible changes, declare `{"kind":"refactor","paths":["web/example.js"],"reason":"Explain why behavior is unchanged"}`, or use `performance` or `not-reproducible` with a concrete reason and appropriate alternative evidence in the PR. Every application diff path must be covered by a declaration, and missing/malformed/out-of-scope declarations fail the gate. Documentation-only, tooling-only or coverage-only PRs without application changes need none. These reasons are visible in the existing protected-code report and Actions summary; classification is self-declared and requires owner review, not an automatic proof of semantic equivalence or an independently authenticated approval. No original-test exceptions, coverage thresholds or other gates are granted by a declaration. This phase checks named assertions and path accounting, not whether a proof exhaustively covers every changed behavior, or malicious code capable of falsifying output. No branch-protection changes.

## Native Chromium functional coverage — issue #457

The mandatory Functional coverage job now combines separately retained Node V8 and native Chromium CDP evidence by source obligation, with identical candidate tooling/runtime and common scenario bytes on base/candidate. It preserves the supplemental candidate lane, original behavioral suites, source inventory, 95% changed executable-line minimum, 100% applicable critical changed-branch minimum and individual regression protections. Inline HTML and unmappable generated/blob scripts remain explicit gaps. Native Cloudflare/extension/recorder APIs remain unmeasured. This supersedes the historical Node-only limitations above for mapped Chromium modules only.

See [coverage commands, lifecycle/source mapping and limitations](../scripts/coverage/README.md) for exact Node 22 laptop headless/visible commands, Chromium installation, CI commands, worker evidence and correspondence boundaries. The same browser assertions run in both launch modes. Node fixtures remain browserless; the coverage comparison and optional functional aggregate need Chromium. The existing independent browser jobs remain uninstrumented and mandatory. The comparison publishes a raw-evidence archive plus directly viewable HTML with exact revisions, per-runtime contributions and source-linked failures. The single existing workflow fixture was updated with owner permission to assert two coverage uploads, each failing on missing evidence. No original-test overlay, exception protocol, final dependency graph, static threshold or deployment workflow changes.
