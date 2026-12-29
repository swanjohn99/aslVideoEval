# Functional testing strategy

This document is the authoritative testing guide, combined with the shared safeguards in [AGENTS.md](../AGENTS.md) and the active branch workflow ([main-workflow.md](main-workflow.md) for `main`/feature/PR/detached/unknown branches, [ci-prototype.md](ci-prototype.md) for local CI tooling, or [prototype-workflow.md](prototype-workflow.md) for the exact `prototype` branch).

## Active testing rules

### How branch and testing rules combine

- **Branch restrictions always apply.** On the exact `prototype` branch, [prototype-workflow.md](prototype-workflow.md) takes precedence and stops after lightweight preflight unless the owner explicitly requests extra testing or a production port. For local `ci-prototype` and registered CI ticket worktrees, use [CI tooling checks](ci-prototype.md). PRs and merge groups always retain production acceptance. On every other branch (including `main`, feature branches, PRs, merge groups, detached HEAD, and unknown branches), all rules below apply alongside [main-workflow.md](main-workflow.md).
- **Owner approval always applies.** A test task never waives the requirement to obtain explicit, scope-specific owner permission before editing any existing test, fixture, mock, helper, snapshot, or expected result, on any branch.

### Automated, hybrid and manual tests

Classify each scenario by **who can judge the expected outcome**, regardless of who starts the run. Follow the [owner’s policy for #570](https://github.com/swanjohn99/aslVideoEval/issues/570#issuecomment-8020363505) across the repository. Keep a valid scenario even when no meaningful automated assertion is available. Never invent a weak assertion to qualify it for CI.

| Type | How to verify the outcome | Routine PR and merge-group acceptance |
| --- | --- | --- |
| Automated | A reliable assertion detects the relevant failure. Record the named test, its suite and the execution result. | Mandatory selection and execution. |
| Hybrid | Keep the reliable assertions and document a separate manual check for the part that needs judgment. Track both results under the same scenario. | Only the automated checks are mandatory. Run the manual companion on demand. |
| Manual | A reviewer follows a reproducible procedure and judges the outcome against explicit pass and fail criteria. No automated assertion is required. | Run on demand, outside routine acceptance. No recording, review or human sign-off is required by the PR gate. |

For example, a test can verify that a saved feedback marker reopens the correct note. A reviewer can check whether the visible clip returns to the intended frame as the note opens. Together these form a hybrid scenario. A script can drive the manual steps and capture evidence without deciding the visual outcome.

**Document each manual check** in the [coverage matrix](functional-coverage-matrix.md#manual-review-evidence) or link its procedure there. Specify the role, prerequisites, safe test data, steps or dispatch command, expected behavior, and what counts as a pass or failure. Use recordings or screenshots where useful. Record the revision, environment, reviewer, date, observations, verdict and evidence link when available. Missing evidence or an unfinished run leaves the review incomplete. A successful recording alone leaves the verdict pending.

Keep manual procedures and capture scripts outside automated test discovery. Do not rename or omit an automated test to evade selection, downgrade a failure to manual review, or replace required RED–GREEN, original-test, coverage or mutation evidence with human judgment. Existing tests and acceptance controls retain their approval requirements.

### Instructions for test creators

**Narrate visual checks.** When adding or updating a browser test that supports visual verification, including headed `--head --verbose` runs and manual video review suites, emit two short messages at the start of each phase. Write for someone who has never used the feature.

1. **Step** — Say what the user is doing now in plain language. Name the visible control or action instead of an internal ID.
2. **Look for** — Describe the expected screen precisely enough to spot a failure. For example, “Switch to Bob’s account and try to import Alice’s archive.” Then “Bob’s list should stay empty and an import error should appear. Switch back to Alice and check that her archive is still listed.”

Gate these messages on `process.env.ASL_BROWSER_VERBOSE === '1'` so normal headless CI stays quiet. Follow the numbered steps and visual cues in [archive-import.test.js](../tests/functional-sync/browser/archive-import.test.js) (#359). See [verbose reporting](#headless-and-visible-browser-tests) for how to enable them.

**Keep the GitHub Wiki in sync.** Whenever you add, modify, rename or remove any test, update the corresponding pages in the [project Wiki](https://github.com/swanjohn99/aslVideoEval/wiki) as part of the same task. For browser tests, edit `Browser-Tests.md` in `https://github.com/swanjohn99/aslVideoEval.wiki.git`. Document the purpose, coverage, commands, step-by-step procedure, visual cues where applicable and source files. Update links after renames and remove obsolete instructions and coverage claims after deletions.

### Risk-based testing during feature planning

- Before implementing a new feature or behavioral/business-rule change, review the applicable rules, existing implementation, this guide and [functional coverage matrix](functional-coverage-matrix.md). Propose a testing matrix in the feature plan (issue or linked plan): user journeys, expected outcomes, affected rules, failure risks, test type, selected layer, existing evidence and gaps, mandatory PR selection for automated checks and on-demand procedures for manual checks.
- Discuss that matrix with the repository owner as part of planning. Consider permissions, persistence, cancellation, recovery, concurrency and accessibility wherever applicable; explain material exclusions and residual risks. Obtain the owner's agreement on scenarios and expected behavior before application implementation. Record agreement and its source in the plan; do not infer it from silence or a green CI run. If scope or expected behavior materially changes, update the plan and seek agreement on the affected scenarios before proceeding.
- Choose focused unit tests for deterministic rules, integration tests for real storage/API/controller boundaries, and native browser tests for important user journeys and behavior dependent on the browser. A simulated DOM, source-text assertion or mocked browser primitive is not native browser evidence. Reuse existing suites, fixtures and discovery; use synthetic data and isolated environments. Select the smallest sufficient set of tests justified by risk; there is no required browser coverage percentage or arbitrary test count. Existing coverage, mutation and integrity gates still apply.
- Record the agreed scenarios and their automated results and manual verdicts in the existing functional coverage matrix, keeping planned, partial, verified and deferred gaps distinct. Follow the red-green convention below. Prefer separate new files for automated tests and verify that mandatory PR acceptance selects and runs every new automated test, including the automated part of a hybrid scenario. Owner agreement on scenarios is not permission to edit existing tests or an original-test exception.

### Stable UI selectors

Keep planning focused on scenarios and outcomes. Choose the locator directly in the RED test. For a new control, use an explicit presence assertion that can fail with the expected RED message on the unchanged application. A locator timeout or setup failure is invalid evidence. Implement the interaction and run the identical test on GREEN. Verify the resulting state, target and permissions, including persistence when relevant. A button that exists but does nothing must fail the test.

For example, use `page.locator('#add-class').click()` for the Classes toolbar. Scope the submit action separately to its dialog. Within a repeated row, select the intended entity by stable ID before using its functional data attribute or `row.getByTestId('duplicate-assignment')`. Use [Playwright test IDs](https://playwright.dev/docs/locators#locate-by-test-id) only when existing hooks are insufficient. Keep visible wording and accessible names meaningful and test them explicitly where required. Never wire production behavior through a test ID.

Preserve DOM structure and existing hooks during cosmetic changes to templates and dynamically created controls. Explain necessary changes in the PR. Use stable IDs or functional data attributes for application lookups.

**Enforcement.** The existing ESLint `no-restricted-syntax` checks flag common direct actions on text, label, title, placeholder, alt text and named role locators, including one intervening first/last/nth call. They also flag literal label attribute selectors in Playwright locator actions and production querySelector, querySelectorAll, closest and matches calls. Assertions on copy and accessibility remain valid. Run `npm run quality:lint -- origin/main` and `npm run test:quality`. Full preflight and PR acceptance share the lint and fixture jobs. The existing comparison tolerates matching diagnostics on unchanged trimmed lines in the same file. Editing that line or renaming the file can surface a legacy finding.

**Review gaps.** Inspect aliases, helpers, computed or interpolated selectors, longer chains, text filters, raw DOM actions in tests and positional or styling selectors manually. Check that the locator uniquely identifies the intended control and that harmless wrapper, glyph or label changes leave functional tests intact. ESLint cannot establish runtime identity or the strength of an outcome assertion.

### Test-driven development (TDD)

- For reproducible bugs, new features and intentional business-rule changes, read the existing rules and implementation, write the expected behavioral regression test **before changing application code**, and run it against the unchanged application in an isolated local runtime when available or in GitHub Actions. Record the expected assertion failure (RED). A missing import, setup failure, skipped test or crash is not RED. Then implement the simplest fix, obtain GREEN with the identical test, refactor without changing behavior, and run the full PR gate. Keep test-first commits and evidence; do not rewrite a failing test to match the implementation. A test-only intermediate commit may intentionally fail normal candidate tests and the final gate; never merge it. For a hosted RED run use the relevant candidate test job, inspect the named failure, then complete the declared scope and obtain the passing final red-green run.
- Add a new `tests/red-green/<unique-id>.json` declaration for each behavioral proof and its same-name `.test.js` file using the documented protocol. Every changed application path within the documented runtime scope must have explicit evidence scope. For a behavior-preserving refactor, performance-only change or genuinely non-reproducible case, declare the relevant paths and specific rationale; do not use these categories to hide changed behavior. No declaration is required for documentation-only, tooling-only or coverage-only changes with no application diff. Existing original tests and ordinary candidate tests still run.
- GitHub Actions independently checks the exact candidate test against base application code and candidate application code, including the expected named assertion. This validates outcomes, not the chronological order in which code was authored. Do not fake assertions, change selection or circumvent the gate. Report non-behavioral declarations to the owner for review; existing protected-code audit remains advisory. A green gate is not owner permission to edit existing tests, approve a rule change or bypass repository rules. Use the [test-integrity operating checklist](pr-acceptance-enforcement.md) before merge.

### Original test integrity

- **Before making any changes to existing tests, obtain the repository owner's explicit permission.** Stop before editing, adding cases to an existing test file, deleting, renaming, moving, reformatting or otherwise changing an existing test, fixture, mock, helper, snapshot or expected result. Explain the affected files, proposed changes, why they are necessary, and the impact on existing assertions; wait for approval of that specific scope. A general implementation, fix, merge or CI repair request is not permission to edit existing tests. New tests in separate new files are allowed under the normal TDD rules. This instruction overrides general commit/push authorization and applies even if all tests are failing. Permission to edit does not waive the independent original-test gate or its separate owner-approved exception protocol.
- Original behavioral suites run on the exact PR/merge-group candidate application with tests, fixtures, scripts, workflow selection and locked dependencies from the actual target base, in a disposable workspace. Both the original and normal candidate lanes must pass. Add new automated tests to the candidate lane; never edit original tests to bypass a failure.
- Do not weaken original-test selection, overlay scope, dependency isolation, or the final gate. Intentional incompatible business-rule changes or changes requiring new dependencies need explicit owner review. The only original-test exception is the owner-authored, exact-head/base PR comment documented in the testing strategy below; agents must never post, edit, revoke or manufacture this approval on the owner's behalf. Do not invent an exemption or bypass the gate. Changes to acceptance control files require owner review; the advisory protected-code report remains enabled.
- The protected-code audit distinguishes new test files, additions to existing tests, potential weakening, deletions/moves, fixtures/helpers, tooling and guidance. Prefer separate new test files where practical. Additions to existing tests require prior permission and remain reviewable; do not treat textual classification as proof of behavioral equivalence or an approval. Existing mandatory original/candidate lanes remain unchanged.

### Functional testing and coverage

- During implementation, use focused policy, authorization, synchronization, coverage or mutation tests for the changed behavior; prefer local feedback first when available. Use real logic, controlled clocks/transports, synthetic accounts and isolated storage; prove incorrect permissions or lost work fail assertions.
- Before merging, verify the hosted browserless, functional, coverage, mutation and browser jobs. The mandatory standalone Cloudflare build runs in hosted CI without deploying. The optional local functional aggregate is `npm run acceptance:functional -- <actual-base-sha>`.
- Classroom, accessibility, media lifecycle and offline recovery browser checks run on Playwright Chromium in GitHub Actions. Use Playwright Chromium for local browser checks too. Keep these checks independent of deployment.
- Coverage compares base/head with the candidate toolchain, includes eligible unloaded modules and distinguishes Node imports from native runtime execution. Never hide missing reports, lower thresholds, exclude difficult files or offset an uncovered critical obligation with unrelated gains. Tooling scope and threshold changes require explicit owner review. See the measurement sections below for limitations and commands.
- Align testing with the pyramid: preserve the 95% measurable changed-line and 100% applicable changed critical-branch thresholds and all previously covered obligations. Genuine native-browser-only lines may be proposed in the exact-source classification manifest with named mandatory native behavior tests; obtain explicit owner review before merge. See [coverage tooling](../scripts/coverage/README.md#native-browser-only-classification-owner-review-required). Do not use classifications for business logic or treat a green job as approval.

---

> **Historical baseline and detailed reference below.** Stop here unless you need step-by-step planning templates, preflight/browser commands, or phased integrity protocol details. The opening #416 baseline and assignment record is historical; active rules are consolidated above. No deployments, destructive staging tests, protection changes or issue closure are authorized by this strategy.

Issue #416 builds on #414. The integration baseline is origin/main `83f461c40a274fa8c60091bada3d035b0f682008` (contains #414 merge `4060a84c`). All assignments start in separate worktrees. The owner retains approval and merge authority.

## Risk-based feature planning (current operating procedure)

Apply this procedure to new features and intentional behavioral or business-rule changes before application implementation. For focused bug fixes, the existing regression-first rule remains mandatory; use the same risk discussion when a fix changes behavior or exposes material new risks. This procedure supplements, rather than replaces, the existing acceptance, coverage, mutation and test-integrity rules below.

### 1. Propose and agree on scenarios

Read [AGENTS.md](../AGENTS.md), [business rules](business-rules.md), the existing implementation, relevant tests and the [functional coverage matrix](functional-coverage-matrix.md). Identify the affected users, normal journey, boundary conditions, invariants and consequences of failure. Inspect existing assertions rather than assuming a filename establishes coverage. Discuss the proposed matrix and expected outcomes with the owner before editing application code. Clarify unsettled rules instead of making them implicit in tests. Record the owner's agreement (issue/comment, plan or conversation reference), the agreed scenarios, reuse/new evidence, and any accepted residual risk. Do not mark agreement on the owner's behalf. If implementation changes the agreed scope or behavior, revisit the affected scenarios and record the new agreement before proceeding.

Consider these risks where applicable; this is a discussion aid, not a requirement to manufacture one test per category:

| Risk | Questions to consider |
| --- | --- |
| User journeys and business rules | Which role completes the task, what is allowed, what are the boundaries and observable success/failure outcomes? |
| Permissions and privacy | Can another account, role, read-only tab or expired session read or mutate protected work? Does the server reject direct unauthorized requests? |
| Persistence and integrity | What survives save, reload, offline use or restart? Can a failed/partial write corrupt accepted work or change identity? |
| Cancellation | What happens when the user cancels, closes, navigates away or interrupts an upload/save? Are unwanted side effects or resource leaks prevented? |
| Recovery | What happens on timeout, lost connection, storage failure or interrupted retry? Is unsaved work preserved, retry safe and the error actionable? |
| Concurrency | What happens with multiple tabs/devices, stale revisions, simultaneous requests or duplicate retries? Are conflicts and ownership handled correctly? |
| Accessibility | Can the journey be completed using keyboard and meaningful focus/labels, with readable feedback and usable controls? Consider relevant viewport and assistive technology behavior. |

Record material risks as scenarios or explicitly explain why they are not applicable, deferred or covered by existing evidence. Prioritize by severity of user harm/data loss, likelihood/exposure, and ability to detect/recover; avoid arbitrary numeric targets.

### 2. Choose the test layer by the risk

| Layer | Appropriate evidence |
| --- | --- |
| Unit | Real deterministic policy, validation, date boundaries, state transitions and error decisions; use controlled clocks and inputs. |
| Integration | Actual collaborating modules, Worker/API authorization, transaction/SQLite or storage/controller boundaries, persisted readback, rollback, retry/idempotency and concurrent state changes. Use isolated fixtures and controlled faults at the relevant boundary. |
| Native browser | Important end-to-end user journeys and behavior dependent on real rendering, DOM events, keyboard/focus, navigation/reload, IndexedDB, Web Locks, media or multi-page coordination. Exercise production UI/controller boundaries using real browser pages and synthetic accounts; assert user-visible behavior and persisted effects when relevant. Choose browser engines based on the affected risk and existing suite conventions. |

Prefer focused tests at the lowest layer that can actually demonstrate the outcome, with complementary integration or browser evidence where the lower layer cannot establish the risk. A simulated DOM, fake storage/lock primitive or source-text check may support focused tests but cannot establish native browser behavior. Browserless tests remain browserless; native browser tests must use the real browser and the same assertions in headless CI and optional visible local execution (reuse existing launch/fixture conventions; document any limitation). Do not use live staging or external accounts to obtain mandatory evidence. No required browser coverage percentage, minimum number of browser tests, or arbitrary overall test count is imposed. Existing measured coverage and mutation requirements remain unchanged.

### 3. Record the plan and coverage evidence

Use the feature issue or its linked plan for the proposed and agreed matrix; the following is a reusable template, not a mandatory separate document:

| Scenario / rule / role | Risk and priority | Expected observable result | Type and rationale | Automated layer, assertion and PR job | Manual steps and decision criteria | Status / gap |
| --- | --- | --- | --- | --- | --- | --- |
| Stable scenario ID; link rule | Impact and failure mode | Success, denial or recovery outcome | Automated / hybrid / manual | Test path, name and selector if applicable | Procedure or link, pass and fail conditions if applicable | Proposed / agreed / partial / verified / deferred |

Record owner agreement and its source, date or revision, relevant exclusions and accepted residual risks alongside the table. Mirror agreed scenarios in the existing functional coverage matrix (link the plan; add or extend the relevant rule/scenario rows). Keep planned rows clearly distinct from implemented and verified evidence. For automated checks, record the assertion name and file, job, command and exact head/base evidence at PR review. For manual checks, track the verdict separately and keep any unreviewed outcome visible as a gap. A configured job, planned test or passing unrelated suite does not prove a scenario. Do not mark untested/deferred risks verified.

### 4. Add tests using the existing framework and PR discovery

The discovery steps apply to automated tests, including automated checks in hybrid scenarios. Use the [manual review register](functional-coverage-matrix.md#manual-review-evidence) for on-demand checks.

1. Prefer new standalone files; obtain explicit scope-specific owner permission before editing any existing test, fixture, mock, helper, snapshot or expectation. Reuse existing fixtures without changing them; use isolated synthetic accounts/storage and controlled time or transports.
2. Choose an existing mandatory suite. For example, new Node policy, authorization and synchronization files in `tests/functional-domain/*.test.js`, `tests/functional-authorization/*.test.js` and `tests/functional-sync/*.test.js` are selected by `npm run test:functional` (Functional policies and authorization). Classes integration files under `tests/classes-data/integration/*.test.js` are selected through `test:classes-data` / `test:all`. Native Chromium recovery files in `tests/functional-sync/browser/*.test.js` are selected by `npm run test:sync:browser`; native media files in `tests/media-functional/*.test.js` by `npm run test:media:lifecycle`. Classroom, accessibility and Classes/Library browser jobs include explicit file selectors; check the actual commands and installed browsers rather than relying on filenames.
3. If the appropriate existing suite does not select the file, propose the minimal explicit selector or supported glob in its existing mandatory npm script or workflow, subject to owner review of acceptance-control changes. Do not add path filters, optional/conditional steps, skip markers, live-environment exceptions or a new framework just to accommodate a test. Keep browser installation out of browserless jobs.
4. Verify discovery with the existing `tests/pr-test-inventory.test.js` (selected by `npm run test:quality` in Static analysis fixtures). It inventories root `tests/**/*.test.js|mjs|cjs` and resolves literal Node test paths/globs and npm run chains from unconditional PR/merge-group steps. It is a selection check, not proof of execution or adequate assertions; inspect the actual hosted suite result. New automated tests outside that inventory still require verified mandatory execution. Check their actual selectors. Preserve existing exceptions unchanged.
5. For behavioral changes, follow the [red-green convention](#test-driven-development-and-red-green-verification--phase-4): write the new test before application edits, capture its expected RED assertion, add the new `tests/red-green/<id>.json` declaration and same-name standalone `.test.js` with exact paths/name/message, obtain GREEN using identical proof bytes, and run full PR acceptance. The focused runner supports Node and Chromium; use additional ordinary suites for other browser engines or complementary cases. Do not fake RED, reuse historical declarations or weaken assertions. Documentation-only changes with no runtime diff require no behavioral declaration.
6. Verify the exact candidate/base hosted run: the selected mandatory job actually ran and passed the test, the inventory passed, red-green and original-test lanes passed as applicable, and final `PR acceptance` passed. Prefer local preflight when available. Keep the existing [test-integrity operating checklist](pr-acceptance-enforcement.md), protected-code audit, original-test gate, owner-only exception and coverage/mutation protections intact. Scenario approval is distinct from permission to edit existing tests, change enforcement or grant an original-test exception.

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

GitHub Actions is the authoritative PR acceptance environment. Use local checks first where possible. However, no developer-local runtime is required for merging. Every PR and merge group requires automated acceptance under the [preflight rules](#local-preflight). The inventory fixture checks that each inventoried automated test file is selected by an unconditional workflow or explicitly listed as a live-environment exception. On-demand manual checks do not count toward this requirement. There are currently no live exceptions in the automated test inventory. The consolidated `PR acceptance checks` workflow runs all former mandatory jobs concurrently, adds the standalone Cloudflare build (including Slide Recorder), and finishes with a stable `PR acceptance` check that fails unless every direct dependency succeeds. No duplicate PR workflows run. No deployment or remote test is part of acceptance.

### Prototype preflight

Issue #521 and #527 — owner approved the risk-based matrices in the implementation conversations on December 19, 2026. No application behavior or existing test assertions are changed.

Use Node 22, npm, Git and the existing OS Git/tar toolchain. Follow [prototype startup](../PROTOTYPE.md#session-startup) before editing. Commit before local preflight. Startup and the pre-push hook use Git and Node only. On the exact local branch `prototype`, `npm run preflight` automatically selects the reduced plan below; PC and VM sessions run it locally before pushing and fix failures locally, with zero hosted CI runners on `prototype` pushes (including `prototype-policy.mjs --verify`). Runtime-less connector sessions opt in to hosted lightweight validation by adding an exact `Prototype-Validation: hosted` trailer line on the **tip** commit of the push; the push-only `Prototype preflight` workflow gates its single job with a job-level `if:` on `github.event.head_commit.message` matching that exact whole line, so substrings/malformed trailers (such as `Prototype-Validation: hosted-no`), trailers only on non-tip commits, and merge commits without the trailer allocate zero runners. When opted in, the workflow invokes the same direct entrypoint after validating controls with `origin/main:scripts/prototype-policy.mjs --verify`. Deployment (`prototype-deployment-request.yml` / `deploy-prototype.yml`) stays independent and unaffected by the trailer. To verify that a requested hosted check actually ran, run `gh run list --workflow prototype-preflight.yml --commit <sha>` (or inspect the commit's workflow runs) and confirm the `Browser-free prototype checks` job conclusion is `success`; a `skipped`, `cancelled`, pending, or absent run counts as **not validated**, never a pass, even if local validation was skipped. When a newer push cancels an in-progress requested run, the cancelled run is not a pass and the new tip validates only if it also carries the exact trailer. No caller flag can select reduced mode for another branch or PR. Hosted selection additionally checks the actual push event, ref, SHA and workflow identity. Keep the local npm entrypoints unchanged; the hosted path bypasses npm script hooks. Do not add hooks to these entrypoints. Production acceptance keeps every existing mandatory job and rejects direct prototype-to-main pull requests.

| Reviewed check | Command family |
| --- | --- |
| Whitespace | git diff --check against the main merge base |
| HTML partial consistency | node scripts/html-partials.mjs --check |
| Syntax | node --check for changed and untracked JavaScript files (no test execution) |
| Lint | node scripts/quality.mjs --lint BASE |
| Architecture | node scripts/quality/architecture.mjs BASE |
| Type contracts | node scripts/quality/types.mjs BASE |
| Duplication | node scripts/quality/duplication.mjs BASE |
| Fast unit smoke | node --test tests/quiz-core.test.js |

Root locked dependencies are installed with npm ci --include=dev --no-audit --no-fund --ignore-scripts; no nested recorder install, browser download, browser launch, operating-system installation, broad functional suite, coverage or mutation command is selected. The root lock includes packages used by full acceptance, including the Playwright JavaScript package, but the reduced setup never requests its browser binaries. Valid dependency stamps and npm tree checks are reused; missing tool entrypoints, stale runtime/manifest/lock stamps or incomplete trees trigger repair. A failed setup is explicit, not a skipped check. Dependency changes are allowed through the lockfile; check scripts and scanner/tool configuration changes must be reviewed on main. Prototype setup never accepts --with-system-deps. Keep the checks separate from deployment.

Both cold dependency install and warm dependency validation print elapsed milliseconds. Individual checks and total check time are logged separately in test-results/preflight and the Actions summary. The goal is under one minute of warm checks, not a time-based pass condition. Compare the actual reported costs on the first prototype pushes; do not claim a speedup from synthetic process fixtures. Wide scans (types, architecture and duplication) are initially retained for measurement, not replaced by a weaker approximation. Local Windows/macOS and Linux should use the same argv; platform measurements and full-repository cold/warm evidence remain pending until a real checkout or prototype workflow is available.

The trusted policy checks tracked/untracked control changes against origin/main before starting; merge upstream changes to controls rather than editing them in prototype. The production protected-code audit remains advisory. A branch-authored push workflow can itself be removed or rewritten by someone with repository write access; this is not a GitHub ruleset or immutable enforcement against a malicious writer. Protect the check/workflow definitions through repository review/rulesets where available. No candidate preflight report can satisfy the separate required PR acceptance context.

For the exploration cycle, keep PROTOTYPE.md at the repository root on prototype: issue link, original main SHA, last synced main SHA, reviewed existing implementations/reuse, explicitly temporary shortcuts, remaining work, and frozen accepted SHA. Use PROTOTYPE(#issue): markers and issue-linked commits. Preserve accepted work before recreating/resetting prototype, and implement the production port from current main rather than merging the prototype branch. Initial permanent-branch creation is coordinated with #522 only after both workflow changes are merged.

### Prototype quality audit

Prototype verification is split into two stages: fast browser-free `Prototype preflight` during active development, and the manual `Prototype Quality Audit` workflow (`.github/workflows/prototype-quality-audit.yml`) once the owner is satisfied with the prototype.

After **Freeze Prototype**, the audit pins the unique unarchived `prototype-accepted/<SHA>` tag. It rejects mismatched accepted tags and ambiguous freezes. An archive named `prototype-archive/<run>-<attempt>-<SHA>` pointing to the same SHA retires that selection. With no unarchived freeze, exploratory audits use the fetched prototype tip. If a refresh stopped after archival, resolve that failure before starting another audit.

Dispatched manually from `main`, `Prototype Quality Audit` verifies that `main` is an ancestor of the pinned commit, derives the suite plan from `main`'s `pr-acceptance.yml` (excluding `red-green`), and runs each selected suite directly on the `prototype` checkout using `prototype`'s own test suite and `main`'s SHA as the diff base for static analysis and coverage. The audit summary and unzipped `prototype-quality-audit.html` artifact also list any added, modified, or deleted test files between `main` and `prototype`. When failures appear, the owner reviews them with the agent to decide whether to fix the application code or explicitly approve updating the affected tests on `prototype`. The audit does not establish PR acceptance; the eventual `main`-based integration PR still runs the complete `PR acceptance` gate (including `Original tests`, `ORIGINAL-TEST-EXCEPTION` for modified existing tests, and `red-green`).


### Prototype connector publishing and diagnostics

For an authorized connector-only session, confirm the exact branch and capture its current commit SHA. Read the handover and relevant [code map](../CODEMAP.md) entries. List filenames before requesting large diffs; read relevant line ranges and batch independent reads where supported. Pin reads to the captured SHA; reuse unchanged content at that SHA rather than fetching it repeatedly. Check both branches as required by [AGENTS.md](../AGENTS.md) before any edits and again before publication. The hosted policy checks checkout ancestry, tip and freeze tags before reduced checks.

Prepare one coherent edit (including the changed handover fields). Where supported, create a Git tree based on the captured commit tree, then a single commit with that captured commit as parent; include an exact `Prototype-Validation: hosted` trailer line on that tip commit when requesting hosted lightweight validation. Review changed filenames and relevant patches. Re-read the branch tip just before publishing and update the ref without force, with an expected-head guard where supported. If the tip changed or the update is rejected, compare old and new heads, reread affected files, reconcile without discarding either change, and rebuild on the new parent. Never force-push, reset, or blindly retry the stale tree. If atomic publication is unavailable, prefer an authorized runtime/other supported route or report the limitation; avoid per-file pushes that trigger redundant deployments.

After publication, capture and verify the actual pushed SHA. Independently report local checks (if any), hosted checks and deployment. Use `gh run list --workflow prototype-preflight.yml --commit <sha>` or these existing GitHub connector operations (or equivalent GitHub UI/API):

1. Fetch workflow runs for that SHA with event `push` (connector `fetch_commit_workflow_runs`); confirm the run is the `Prototype preflight` workflow and matches branch/SHA. If the compact response omits the SHA or run link, read the run resource. Fetch the latest attempt's jobs (`fetch_workflow_run_jobs`), confirm the `Browser-free prototype checks` job conclusion is `success`, and inspect its failing step summary before requesting logs. A `skipped`, queued, running, missing, cancelled or failed check counts as not validated / not passing (never report `skipped` as a pass); a successful deployment does not change its status.
2. Fetch `GET /repos/{owner}/{repo}/commits/{sha}/check-runs` for check summaries and annotation counts; read the check's annotations (`GET /repos/{owner}/{repo}/check-runs/{id}/annotations`) when exposed. The current connector exposes check-run lists but rejected the annotations endpoint in a probe of #524's Lint and architecture check. Use the GitHub check/run UI when available. If necessary fetch only the affected job's logs (`fetch_workflow_job_logs` can return a whole job; filter to the failing step and diagnostic excerpt before loading into context). If annotations/logs are unavailable, state that limitation; do not invent a file, line or rule. No new workflow is needed.
3. Group failures by root cause, fix related known issues together, and check the new SHA. If the same failure returns, compare the new annotation/log and step to the prior evidence, inspect relevant inputs/dependencies and revise the diagnosis before editing again. Retry an unchanged SHA only for a specific reason (e.g. confirmed transient runner failure). Report remaining blockers concisely.

Illustrative failure report (not an executed prototype check; replace placeholders with actual values):
- Commit: `<full pushed SHA>`; hosted: failed, `Browser-free prototype checks` / lint.
- File: `web/studio-composer-labels.js:5`; rule: `no-undef`; message: `instructionLabel is not defined` (example); run: `https://github.com/swanjohn99/aslVideoEval/actions/runs/<run-id>`.
- Local: not run (connector-only); deployment: succeeded for this SHA (example), not validation.
- If repeated after a fix: compare the new SHA's evidence and actual changed file; check whether the identifier is still undefined, whether the wrong source was edited, or whether the report is from a stale run. Do not rerun blindly.

### Local preflight

Use a local or cloud checkout with Git, Node 22 and npm. Run `npm run preflight:setup` on a fresh checkout, after dependency changes or when prerequisites are missing. The command checks the Node version, runs `npm ci` with development dependencies, installs Playwright Chromium and verifies headless launches of the Chromium headless shell and full Chromium. Launch failures return a nonzero status even when downloads succeeded.

On repeat runs, setup reuses a successful install when the project manifest, lockfile, Node version, platform and architecture match and `npm ls --all` succeeds. A first run or a stale install replaces the root `node_modules` via `npm ci`. The recorder and original-test suites still perform their own locked installs.

On an authorized machine, `npm run preflight:setup -- --with-system-deps` also requests the Chromium system libraries on Linux. This may need administrator rights. Default setup leaves system packages alone. A blocked browser, unavailable network or unsupported host can still prevent local acceptance. Report affected checks and verify them in Actions.

- During edits, run focused tests and `npm run preflight -- --quick` for whitespace, HTML partial consistency and changed-file lint. Stage new files for whitespace checks. `--quick` is edit-time feedback only and never emits a PR receipt.
- Before pushing, commit the intended candidate, fetch the target with `git fetch origin main` and run `npm run preflight`. Full preflight fails fast up front if the working tree is dirty, `target` has advanced past the merge base, or `node_modules/.preflight-lock` is missing or stale. For stacked work pass the actual refreshed target, e.g. `npm run preflight -- origin/feature`.
- The default run mirrors all 17 mandatory `PR acceptance` jobs: quality scanners and fixtures, unit and integration suites, mutation, comparative coverage, offline recovery in Chromium, Classes/Library tests, named native behavior mappings, the Cloudflare build (`npm run build:cloudflare`), red-green regression verification (`node scripts/red-green.mjs`), and original-test replay. New supported test commands in those jobs are picked up directly. Browser-only classification hashes are validated without modification; any classification change still requires owner review.
- Preflight uses the base integrity runner to overlay committed candidate application files onto original tests in a disposable Git worktree. It installs the base dependencies with `npm ci` there and replays all original suites using the base workflow. The local suites share that worktree and use preinstalled browsers. A PR targeting a revision that still selects Firefox, WebKit or the Google Chrome channel will replay those original requirements. Local runs do not apply owner exceptions.
- Inspect the named logs under ignored `test-results/preflight/` for failures. Each check overwrites its own log. The workflow scanner supports pinned `actionlint` binaries on Linux amd64, Windows amd64, and macOS arm64/amd64. `npm audit` and recorder installs need network access.
- When all 17 mandatory jobs pass in full mode, preflight writes `test-results/preflight/receipt.json` and prints a compact `<!-- preflight-receipt ... -->` block bound to `head`, `base`, `tree`, `package-lock.json`, and `.github/workflows/pr-acceptance.yml` hashes. Attach that block to the PR description so GitHub's `verify-preflight` job can verify it in ~15 seconds and skip the 17 heavy hosted jobs. If no valid matching receipt is present (connector-only sessions, stale base after another agent merges to `main`, or `merge_group`), GitHub Actions automatically runs all 17 hosted jobs. Enable GitHub branch protection **Require branches to be up to date before merging** on `main` (#528) so parallel agents cannot merge stale receipts.

#### Individual commands

Use Node 22 as in CI. Run npm ci and resolve the actual base with git merge-base HEAD origin/main. Substitute that commit for BASE below. For a stacked branch use its actual target. The [rule matrix and gap register](functional-coverage-matrix.md) map the assertions to policy.

| Local command | PR and merge group job | Evidence |
| --- | --- | --- |
| npm run acceptance -- BASE and npm run test:quality | Existing browserless and static jobs | Baseline tests, ten scanner comparisons and enforcement fixtures |
| npm run test:functional | Functional policies and authorization | Decision tables, Worker routes with transactional SQLite, concurrent controllers and media regression cases |
| npm run test:coverage:fixtures then npm run test:coverage -- BASE | Functional coverage | Negative fixtures, source inventory, per-runtime summaries, raw execution, test logs, changed lines and individual failures in functional-coverage |
| npm run test:mutation | Critical policy mutations | Real assertion failures for seven changed source sites and outcome counts in critical-policy-mutations |
| npm run test:classroom:browser | Classroom lifecycle (Chromium) | Existing lifecycle and fresh role sessions through Studio |
| npm run test:quality:accessibility | Accessibility (Chromium) | Scoped axe checks and broader advisory findings |
| npm run test:sync:browser | Offline recovery (Chromium) | Native IndexedDB abort, reload and retry with controlled transport |
| npm run test:media:lifecycle | Media lifecycle (Chromium) | Controller cases plus native recording, decoding and resource cleanup |

Run npm run acceptance:functional -- BASE for the three new browserless jobs together. For local browser checks run `npx playwright install chromium`. npm run build:cloudflare includes the recorder build. CI uploads reports from test-results even on test failure when available. Missing evidence fails the job. The workflow configuration does not establish repository protection settings. See [PR acceptance enforcement](pr-acceptance-enforcement.md) for the required repository configuration and verification.

## Manual video review (#570)

In GitHub Actions choose **Manual video review → Run workflow**. Select the branch, choose `target` (`isolated` default, `prototype`, or `staging`), choose `journey` (`all` or one isolated Studio journey), and optionally choose `code_branch_preset` / `test_branch_preset` (`none`, `dispatched`, `main`, `prototype`) or type custom `code_branch` / `test_branch` overrides (for `isolated` cross-branch local dev server runs), or toggle `run_all_browser_suites` (for `isolated`), `continue_on_failure` (default `true`), and `slow_mo` (`0`, `100`, `250`, `500`, `1000`, `1500`, or `2000` ms). The [workflow](../.github/workflows/manual-video-review.yml) runs only on dispatch. Isolated Studio journeys use disposable synthetic accounts and the committed standard and alternate MP4s. When any `code_branch_preset` / `test_branch_preset` (other than `none`) or custom `code_branch` / `test_branch` override is provided under `target: isolated` (#615), the `review-local-dev` job checks out the resolved code ref into `app/` and test ref into `tests-ref/` with no GitHub Environment or Cloudflare secrets, boots `scripts/dev-local.mjs` on `127.0.0.1` with fresh ephemeral state, records teacher/student role verification via `scripts/video-review/live-target.mjs local-dev`, and reports both resolved commit SHAs in the summary and `index.md`. `prototype` and `staging` run non-destructive teacher/student role checks in their dedicated GitHub Environments without mutating live data. Caption journeys show an isolated specimen using production CSS. Studio layout journeys open published feedback at desktop and phone widths. The recorder uses labeled canvas streams and a controlled extension transport. It produces a separate `recorder-export.mp4` for composition review. This does not establish physical camera, actual extension arrangement or signing visibility.

Download the artifact from the run summary within seven days. Extract it and open `index.md`. Keep each MP4 and its same-name SRT together. Load the SRT in your video player and jump to the listed **recording time**. The timestamp visible inside the lesson is the **clip time**. Watch the transitions inside each red interval. The border and instructions remain visible with subtitles off.

Record the run URL, revision, role, interval, reviewer, date, observation and verdict in the issue. Link the result from the [manual review register](functional-coverage-matrix.md#manual-review-evidence). A successful script means the evidence was collected. Human review remains pending until someone checks it. If a journey fails, read the last caption and the summary. Missing footage or captions makes the evidence incomplete. Fix the underlying problem and run that journey again.

For local review on macOS or Ubuntu, use Node 22, the existing browser setup, FFmpeg with libvpx and drawtext, ffprobe, and Arial Bold on macOS or DejaVu Sans Bold on Ubuntu. Run `node scripts/video-review/run.mjs all` or substitute one journey. Results go under `test-results/review-*/`. Only the recorded role appears in each session file. Install locked recorder dependencies with `npm ci --prefix slide-recorder` before running the recorder journey. Classroom creation, sign-in and quiz preparation happen before recording. The runner uses source-timed step messages and the shared verbose status formatter. It omits raw browser exceptions, URLs and console output from subtitles.

## Headless and visible browser tests

Use Node 22 and npm at the repository root. Run `npm ci` and `npx playwright install chromium`. On Linux install system dependencies too with `npx playwright install --with-deps chromium`. The browser suites use Playwright Chromium (with automatic OS-aware Chrome/Chromium fallback in `scripts/browser-launch.cjs`, or explicit `ASL_TEST_BROWSER`). Slide Recorder starts its own server on port 4173 and its aggregate installs its nested lockfile.

All `--head` (alias `--headed`), `--headless`, `--verbose`, `--slow-mo`, and `--debug` flags are manual developer conveniences exposed through `npm run test:browser` (`scripts/browser-test-runner.mjs`), completely independent of the PR acceptance gate. GitHub Actions and the direct browser-test package scripts use their standard headless commands. The direct scripts still honor `HEADED=1`, `BROWSER_SLOW_MO`, and `PWDEBUG=1` via `scripts/browser-launch.cjs` when run directly. The exact same `npm run test:browser` commands work on **Windows PowerShell**, **macOS (zsh/bash)**, and **Linux**. Use a graphical session on Linux.

| Mode / option | CLI flag | Environment equivalent |
| --- | --- | --- |
| Headless (default / CI) | `--headless` | `HEADED=0` (or unset) |
| Visible Chromium (`slowMo: 0` default) | `--head` or `--headed` | `HEADED=1` |
| Detailed append-only reporting and `ASL_BROWSER_VERBOSE=1` for Node tests, standalone scripts and npm suites | `--verbose` | — |
| Continue local suites after a failed suite | `--continue-on-failure` | — |
| Slow down actions (milliseconds) | `--slow-mo=500` or `--slow-mo 500` | `BROWSER_SLOW_MO=500` |
| Playwright Inspector (implies visible) | `--debug` | `PWDEBUG=1` |
| Target environment (`test:browser`) | `--target=local\|staging\|prototype` | `CLIPRESPONSE_BROWSER_TARGET` |
| Media acquisition mode (`test:browser`) | `--media=upload\|record\|camera` | `CLIPRESPONSE_MEDIA_MODE` |
| List runnable suites for a target | `--list` | — |
| Filter suites (`test:browser`) | `--suite=classroom,sync` | — |

Common commands (identical on Windows PowerShell, macOS, and Linux):

```sh
npm run test:browser -- --suite=library-teaching
npm run test:browser -- --suite=library-teaching --head
npm run test:browser -- --suite=library-teaching --verbose
npm run test:browser -- --suite=captions,media,accessibility --continue-on-failure --verbose
npm run test:browser -- --suite=library-teaching --head --verbose
npm run test:browser -- --suite=classroom --headed --slow-mo=500
npm run test:browser -- --suite=media --media=record --verbose
npm run test:browser -- --suite=media --media=record --head --verbose
npm run test:browser -- --suite=media --media=camera --headed --verbose
npm run test:browser -- --list
npm run test:browser -- --target=local --debug
npm run test:browser -- --target=staging --list
npm run test:browser -- --target=staging --headed
npm run test:browser -- --target=prototype --headed
```

By default the runner stops at the first failed suite. Add `--continue-on-failure` to a local `npm run test:browser` command to run the remaining selected suites in order. It prints each suite’s outcome and one final count of passed, failed and unrun suites, even without `--verbose`. The process returns the first failing suite’s exit code after ordinary failures. Launch errors and child termination by signal still stop the run. The flag applies between suites only. It does not retry tests, change individual suite behavior or enable recording. Single commands (`--node-test`, `--script`) and nonlocal targets reject it.

See [browser acceptance timings](browser-acceptance-timing.md) for the #570 measurements of repeated browser work and independent replay.

For [visual checks](#instructions-for-test-creators), the browser runner automatically sets `ASL_BROWSER_VERBOSE=1` for npm suites, Node tests and standalone scripts whenever you pass `--verbose`. To see the archive review steps, run:

```sh
node scripts/browser-test-runner.mjs --head --verbose --node-test tests/functional-sync/browser/archive-import.test.js
```

Omit `--verbose` for the runner’s standard output. Verbose mode shows suite and test starts, progress, outcomes, durations, and failure details as the underlying runner emits them. Node 22 may buffer events from later files while an earlier file is running. The recorder also shows explicit Playwright `test.step` steps. Standalone scripts report their start, elapsed time and exit outcome, alongside their existing output.

Tests discovered by the existing Node file patterns or Playwright config inherit this reporting. Use `node scripts/browser-test-runner.mjs --node-test <paths...> --verbose` for an isolated Node suite, or register a new named suite in the shared runner’s normal suite configuration so it appears under `npm run test:browser -- --list`. Use the shared recorder Playwright config for new recorder tests.

Returning to default headless behavior: omit `--headed`/`--debug` (and if you previously exported environment variables, run `$env:HEADED = '0'; Remove-Item Env:BROWSER_SLOW_MO, Env:PWDEBUG -ErrorAction SilentlyContinue` in PowerShell or `unset HEADED BROWSER_SLOW_MO PWDEBUG` in zsh/bash).

Conflicting options (`--headed --headless`, `--headless --debug`), invalid `--slow-mo` values, and incompatible targets (such as `--target=staging` on a local-only suite) fail immediately before launching a browser. The runner never infers a deployment from the Git branch or `--headed`, never silently skips, never falls back to another environment, and never reports success with zero tests.

Note on timeouts: several suites set `node:test` timeouts (60s–180s) and `page.setDefaultTimeout` (15s–20s). Large `--slow-mo` delays or extended pauses in `--debug` (Playwright Inspector) can exceed those timeouts; use smaller `--slow-mo` values (e.g. `100`–`500`) or target a single suite with `--suite=<name>`.

For `--target=staging` and `--target=prototype` credential setup (including macOS Keychain support and single-use prototype login artifacts), see [Local staging and prototype browser tests](local-staging-browser-tests.md).

### Opt-in recording and physical camera modes (#573)

Video-dependent Studio journeys default to `--media=upload` (fast committed MP4 fixtures in PR acceptance and preflight). Recording variants are strictly opt-in and never run in routine PR acceptance, local preflight, prototype validation, or deployment:

- `--media=record` launches Chromium with `--use-fake-device-for-media-stream` and `--use-fake-ui-for-media-stream` (and auto-granted camera/microphone permissions) on `--target=local` only. Works headlessly or with `--head`/`--headed`, independently of `--verbose`. Simulated camera frames do **not** verify physical camera hardware or OS permission prompts.
- `--media=camera` is strictly human-initiated on a local interactive workstation (`--headed` or `--debug`, `--target=local`, interactive TTY, outside CI/cloud workspaces). It passes **no** fake-device or auto-grant flags, never falls back to simulated capture, sets `CLIPRESPONSE_DISABLE_VISUAL_SCREENSHOTS=1` so live webcam frames are never written to disk, and uses a 60-second prompt wait for real browser/OS prompts.

**Physical-camera operator checklist** (standalone walkthrough: `HEADED=1 node tests/media-functional/manual/physical-camera-walkthrough.mjs`):

1. Confirm you are on a local interactive machine with a non-sensitive test scene; only isolated synthetic local accounts and a temporary local dev server are used (never staging or production).
2. When Chromium (and macOS/OS privacy settings) prompts for **Camera & Microphone** access (the shared recorder requests `audio: true` by default unless audio is disabled), click **Allow** to verify real capture, preview, upload, fresh-session seek/playback, and hardware track release (`readyState: "ended"`), or click **Block** to verify the actionable `Camera unavailable` denial state.
3. Confirm the camera indicator turns off immediately on Stop/Close and record the manual observation and verdict separately in [functional-coverage-matrix.md](functional-coverage-matrix.md#opt-in-recording-and-physical-camera-journeys-573).

| Suite / target | Command | Supported target |
| --- | --- | --- |
| Classroom and accessibility | `npm run test:browser -- --suite=classroom,accessibility` (CI: `npm run test:classroom:browser` and `npm run test:quality:accessibility`) | `local` only |
| Media and offline recovery | `npm run test:browser -- --suite=media,sync` (CI: `npm run test:media:lifecycle` and `npm run test:sync:browser`) | `local` only |
| Studio ownership and content tabs | `npm run test:browser -- --suite=studio-tab,studio-tabs` | `local` only |
| Shared and teaching Libraries | `npm run test:browser -- --suite=library-shared,library-teaching` | `local` only |
| Instructional workspace ownership | `npm run test:browser -- --suite=instructional-workspace` | `local` only |
| Classes reload and editors | `npm run test:browser -- --suite=classes-editors` | `local` only |
| Module journeys and prototype UI | `npm run test:browser -- --suite=module-journeys,prototype-ui` | `local` only |
| Fingerprint and image workers | `npm run test:browser -- --suite=workers-attachments` | `local` only |
| Caption layout | `npm run test:browser -- --suite=captions` (CI: `npm run test:captions`) | `local` only |
| Slide Recorder and extension | `npm run test:recorder` (or `--suite=recorder-e2e` for Playwright only) | `local` only |
| Regression proofs | `npm run test:browser -- --suite=red-green` | `local` only |
| Non-destructive staging role smoke | `npm run test:browser -- --target=staging` | `staging` |
| Non-destructive prototype role smoke | `npm run test:browser -- --target=prototype` | `prototype` |

The recorder command covers Vitest under `slide-recorder/src`, Node launcher tests under `slide-recorder/scripts`, Node extension tests under `extension` and Playwright under `slide-recorder/e2e`. The latter simulates extension messages and media streams. It does not exercise physical devices or an installed extension. Destructive staging stress (`npm run test:classes:staging`) remains manual and excluded from `--target=staging`. Use `node --test tests/browser-launch.test.js tests/browser-test-runner.test.js tests/prototype-browser-auth.test.js tests/pr-test-inventory.test.js` to check the launcher, runner, auth helper and workflow without installing browsers.

## Instructional workspace ownership regression plan

The native suite `tests/instructional-workspace-browser.test.js` is selected by the unconditional **Classes and Library browser regressions** job. It uses the existing isolated local Worker fixture and real Chromium pages. Run the same suite locally with `npm run test:browser -- --suite=instructional-workspace --headed` (or `node --test tests/instructional-workspace-browser.test.js` with `HEADED=1`) for visible Chromium. No path filters, skips or live-environment exceptions. Native browser coverage collection is separate infrastructure work; do not imitate the DOM to obtain Node-only coverage. Hosted acceptance and the remaining scenarios require verification. The local browser fixture explicitly installs the production-generated Library offline service worker and waits for its actual cache and control before disconnecting. This does not change the staging registration policy.

Use isolated synthetic accounts and a local fixture server or controlled transport, real production workspace controllers and UI entry points, native Web Locks and IndexedDB. Open actual pages via `context.newPage()` in one Chromium browser context and the same origin, not simulated lock objects or separate browser contexts. Reuse existing browser fixtures and executable resolution where practical; allow a documented visible local option using the same assertions (default headless in CI). Do not depend on the deferred repository-wide browser launcher migration, a deployment or an external login.

Required assertions: (1) first editor and duplicate read-only UI for each of the five workspaces, including simultaneous different-type editors; (2) saved content, search, expansion and refresh without exposing unsaved updates, new drafts or pending deletions; (3) UI and direct operation rejection for mutations, retries, discard and instructional Studio launch; (4) compare persisted working/accepted records, metadata and frozen pending save IDs/payloads before and after reader refresh, and assert no commit or background reconciliation is initiated by readers; (5) saved refresh online and accepted-cache refresh offline; (6) close editor, reload reader, acquire and safely recover pending work; (7) distinct authenticated account locks and storage isolation on the same origin/context using synthetic account identities, plus existing account-switch guards. Verify unrelated Library source reads do not flush another type's outbox. Assert saved revision changes are visible without touching the owner's local work. Keep pure controller and storage tests as focused complementary coverage, not substitutes for the multi-tab journey. Do not implement a fake DOM, browser or lock manager to test a browser journey.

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

For bug fixes, new features and intentional rule changes, write the regression test before application edits, establish the expected RED (prefer local execution when available and verify in hosted CI), implement the minimum correction, establish GREEN, then refactor and run all acceptance checks. Preserve test-first commits and evidence. The independent `Red-green regression evidence` job is a direct mandatory dependency of `PR acceptance`. It runs on every PR and merge group, uses the actual target base and checked-out merge candidate, and loads its runner from base once merged (candidate bootstrap for this first implementation). It validates test outcomes, not the chronological authoring order.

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

The browser regression job unconditionally runs accumulated `tests/red-green/*.test.js` (including the harness), so after merge the original browser lane also retains previously approved proofs. Ordinary candidate suites, coverage and mutations remain mandatory. The focused runner requires a new standalone proof file; additions to existing tests require explicit prior owner permission and do not replace this evidence. Existing declarations are historical and cannot be modified or reused for new changes. No extra dependency is added.

For genuine non-behavioral or non-reproducible changes, declare `{"kind":"refactor","paths":["web/example.js"],"reason":"Explain why behavior is unchanged"}`, or use `performance` or `not-reproducible` with a concrete reason and appropriate alternative evidence in the PR. Every application diff path must be covered by a declaration, and missing/malformed/out-of-scope declarations fail the gate. Documentation-only, tooling-only or coverage-only PRs without application changes need none. These reasons are visible in the existing protected-code report and Actions summary; classification is self-declared and requires owner review, not an automatic proof of semantic equivalence or an independently authenticated approval. No original-test exceptions, coverage thresholds or other gates are granted by a declaration. This phase checks named assertions and path accounting, not whether a proof exhaustively covers every changed behavior, or malicious code capable of falsifying output. No branch-protection changes.

## Consolidated test-integrity audit report — phase 5

The existing trusted default-branch audit publishes one browser-viewable, unzipped HTML report for the current open main-targeting PR. Alongside protected-file categories and complete diffs, it now displays the upstream acceptance run ID and attempt, GitHub's final gate conclusion, nine original-test suite outcomes and their applied exception records (comment ID, reason, exact substituted files), plus red-green declarations, path scope, assertion marker, reported RED/GREEN outcomes and non-behavioral reasons. Direct links open the relevant GitHub job. Existing test-file review requirements remain unchanged.

The report reads GitHub job metadata for the exact run attempt, checks head, run ID and attempt, then parses the existing runner JSON records and proof markers from the job logs as data only. Base/head and candidate consistency are checked where reported; the report distinguishes runner-reported evidence from GitHub job conclusions. Missing, ambiguous, stale, inconsistent or inaccessible logs/jobs are labeled unverified, not silently marked as passed; a partial failed-job rerun can omit earlier jobs. "No exception applied" and "No behavioral proofs declared" are shown only with corresponding records. An exception is evidence of what was applied during the run, not current authorization: check revocation and exact revision separately. The report does not independently authenticate human approval or certify the semantic sufficiency of tests. The existing advisory verdict and mandatory acceptance gate are unchanged; unavailable supplementary evidence does not create a new mandatory failure. The trusted audit requires no candidate checkout or execution, dependencies or additional write privileges. It explicitly requests read-only Actions access for job metadata and logs, in addition to its existing contents-read and PR-comment permissions. Existing audit fixtures are unchanged; new standalone report fixtures run in the mandatory fixture job. The live report uses this implementation only after it is merged to the default branch.

## Integrated test integrity operating rules — phase 6

The current authority is this guide (for testing), [AGENTS.md](../AGENTS.md) (shared safeguards), the active branch workflow ([main-workflow.md](main-workflow.md) or [prototype-workflow.md](prototype-workflow.md)), the [PR acceptance operating checklist](pr-acceptance-enforcement.md) and the actual workflows. Earlier baseline numbers and phased implementation records are historical evidence, not alternate permission or acceptance policies.

For a behavioral change, read the rules, create a separate new test first, confirm RED against the unchanged application (optional isolated local run or the relevant candidate job on a test-first intermediate PR revision), implement the minimum correction and confirm GREEN. A test-only intermediate revision may fail path accounting and the normal candidate lane; that is not a merge-ready revision. The final candidate must declare changed runtime paths and pass independent red-green, original and normal candidate checks. For an existing test edit, including fixture/helper changes and insertions, obtain scope-specific owner permission before editing. Permission to edit is distinct from the exact-revision exception that allows substituting an existing modified test in the original lane. Do not stage previously changed protected tests without that permission; preserve user work.

The original lane uses base tooling, dependencies, and selection with candidate application overlays; the red-green lane compares full committed revisions with identical new proof bytes and each revision's own locked dependencies. They answer different questions and neither replaces normal test suites, coverage or mutation testing. Reports do not prove chronological authoring order or semantic completeness. No behavioral proof is required for a no-runtime-diff PR. Refactor, performance and non-reproducible declarations account for runtime paths but do not automatically prove those classifications; review rationale and appropriate alternative evidence. New runtime roots and genuinely changed dependency interfaces may require an explicitly reviewed adaptation rather than a fake assertion or weakened gate.

The current main acceptance workflow has 16 direct job groups plus the final aggregator, expanding to 33 hosted jobs with its static and original-test matrices. The exact inventory is asserted by the existing PR inventory test. Phase 5 [run 49960845756](https://github.com/swanjohn99/aslVideoEval/actions/runs/49960845756) passed all 33 jobs, including the 21 audit/integrity fixtures. Phase 4 [run 49958966876](https://github.com/swanjohn99/aslVideoEval/actions/runs/49958966876) passed the real Git worktree isolation harness. These runs do not constitute evidence of repository branch-rule enforcement, a live owner exception, or a live enhanced HTML report produced after Phase 5 merged. Verify those separately, as described in the checklist. Never modify acceptance tests to create a passing result.

## Testing pyramid coverage enforcement

Use unit and integration tests for measurable logic, and native browser tests for actual DOM, browser APIs and important journeys. Retain the 95% measurable changed-line and 100% applicable changed critical-branch gate and all individual regression protections. For genuine native-browser-only lines, use the exact-source classification and mandatory named behavior mapping described in [coverage tooling](../scripts/coverage/README.md#native-browser-only-classification-owner-review-required). Owner review of each entry is mandatory before merge; a manifest is not approval. The coverage and browser jobs independently validate the classification and mapped execution, and the full PR acceptance result is required. Do not classify difficult business logic out of the measurable denominator. No native browser percentage is required.
