# Project instructions

These instructions apply only to this repository and its subdirectories.

## Prefer the simplest sufficient solution

- Implement the simplest solution that satisfies the current confirmed requirements first. Add complexity gradually when a concrete need, observed failure, or measured limit justifies it.
- Do not add speculative abstractions, extra storage tables, version history, hashes, recovery systems, or compatibility layers for hypothetical future needs. Reuse existing data and mechanisms when they are sufficient.
- Simplicity must preserve correctness, authorization, atomic writes, and protection against data loss required by the task. Explain any material tradeoff before implementing extra guarantees beyond the agreed scope.

## Software design guidelines

- Review [docs/software-design-guidelines.md](docs/software-design-guidelines.md) before proposing, designing, or implementing any new feature, database schema, API, or storage mechanism. Start with browser-first processing and JSON document persistence. Justify deviations with a concrete requirement or measured limitation. Preserve server-enforced authorization, atomic saves, conflict detection, and protection of accepted student work.

## Application business rules

- Review [docs/business-rules.md](docs/business-rules.md) when discussing, planning, or changing product behavior.
- Identify app-wide rules from confirmed decisions about user-visible behavior, permissions, or policy that hold regardless of implementation. When a discussion settles or changes such a rule, update that file as part of the same task. Replace any superseded rule and honor any narrower scope the user specifies.
- Keep open proposals and technical choices in the relevant plan or design document. Recording the decision is a documentation change. Implement the behavior when the user requests implementation.
- For Classes local-first workspace storage and startup architecture, review [docs/classes-per-class-storage.md](docs/classes-per-class-storage.md) and [docs/classes-local-first-startup.md](docs/classes-local-first-startup.md).
- Review [docs/ui-design-guide.md](docs/ui-design-guide.md) when designing, proposing, or implementing UI changes.

## Pull before implementing

- Start from the current remote target branch or synchronize the development branch with its upstream. For local checkouts use `git pull --ff-only`; connector-based edits must use the current remote revision.

## Commit and push completed code changes

- Review the diff, commit and push requested code changes to a development branch, then validate the current PR revision through GitHub Actions. Use local preflight when possible before pushing. This is standing authorization; do not ask again unless the user overrides this rule or an actual permission restriction requires approval.
- Use a meaningful commit subject and a detailed commit body explaining what changed, why it changed, the resulting behavior, and the checks run with their results. Include material limitations or checks that could not run. Do not use generic messages such as `auto: save Codex changes`.
- Include earlier uncommitted project changes when committing, even when they predate or are unrelated to the current task. The user explicitly prioritizes keeping the repository in sync with its remote. Review the full diff and staged changes, and include all pending project source, test, configuration, and documentation changes, including appropriate new files and deletions. Continue to respect ignore rules and exclude secrets, credentials, and generated or local data that should not be versioned. The specific existing-test permission rule below takes precedence: preserve any unapproved existing-test changes without staging, committing or pushing them; report them to the owner and obtain permission before including them. Never revert the owner's work to obtain a clean checkout.
- Describe earlier changes in the detailed commit body as accurately as the available diff permits. If their original intent is unknown, say so briefly; uncertainty about their original intent is not a reason to leave them uncommitted. Do not discard or overwrite earlier work.
- Push to the current branch's configured upstream, including any earlier commits on that branch that have not yet been pushed. If no upstream exists, use the existing project remote and the current branch name. Do not change remotes, push a detached HEAD, force-push, rewrite history, or bypass failing checks to satisfy this rule.
- Use the repository's existing commit identity without changing global Git configuration. Do not rely on a completion hook to create the commit: create the detailed commit explicitly before ending the task.
- If required hosted checks fail, investigate their logs, fix and push corrections before merging. Report any incomplete or pending validation; never claim success without evidence. If a commit or push remains blocked by permissions, authentication, remote rejection, or missing configuration, preserve the work and clearly report the blocker; never claim a push succeeded without verifying it.
- In the final response, briefly report the completed change, validation, commit hash, and push outcome.

## Automated acceptance

GitHub Actions is the authoritative automated PR acceptance environment. A developer-local runtime is not required to commit, push or merge a PR.

- Every PR and merge group must run the isolated test suites, quality scanners, coverage and mutation checks through GitHub Actions. Inspect the results for the exact candidate revision and its actual target base. Never merge with failed, cancelled, missing or unexpectedly skipped mandatory checks.
- Run focused tests locally during development, including RED and GREEN, whenever the agent has a suitable checkout (cloud or workstation). Run `npm run preflight:setup` automatically on fresh checkouts, after dependency changes or when prerequisites are missing. Use `--with-system-deps` only when authorized to install system packages. If setup is incomplete, run available checks and report the missing prerequisites. Use `npm run preflight -- --quick` during edits. Before pushing, run `npm run preflight` on the committed candidate against the refreshed target when possible with CI Node, locked dependencies and native browsers. Never rewrite browser-only hashes to clear a failure. Fix actionable failures and rerun affected checks locally. Read only relevant excerpts of failure logs. If prerequisites are unavailable, report the gap and use hosted checks for the remaining evidence. See [local preflight](docs/testing-strategy.md#local-preflight). Use synthetic accounts and isolated storage, whether running locally or on a hosted runner.
- Every new automated test must be selected by an unconditional PR workflow. The test inventory check rejects unselected files; explicitly documented live-environment/manual exceptions are not acceptance evidence.
- Review the final diff, including whitespace and unintended changes. Report the hosted run links, results and any remaining validation limitations. The single `PR acceptance` job must pass for the exact candidate and base. It depends on every isolated mandatory job, including the Cloudflare build, and fails for unsuccessful or missing results. Verify branch protection separately; never confuse configured workflows with repository enforcement.
- Keep browserless acceptance separate from browser dependencies and deployment. Use `scripts/browser-launch.cjs` for isolated browser tests. Run the same assertions headlessly by default and visibly with `HEADED=1`. Preserve engine selection, launch options, cleanup and failure propagation. Keep live staging scripts manual. See [browser commands](docs/testing-strategy.md#headless-and-visible-browser-tests).

## Risk-based testing during feature planning

- Before implementing a new feature or behavioral/business-rule change, review the applicable rules, existing implementation, [testing strategy](docs/testing-strategy.md) and [functional coverage matrix](docs/functional-coverage-matrix.md). Propose a testing matrix in the feature plan (issue or linked plan): user journeys, expected outcomes, affected rules, failure risks, selected test layer, existing evidence/gaps and mandatory PR selection.
- Discuss that matrix with the repository owner as part of planning. Consider permissions, persistence, cancellation, recovery, concurrency and accessibility wherever applicable; explain material exclusions and residual risks. Obtain the owner's agreement on scenarios and expected behavior before application implementation. Record agreement and its source in the plan; do not infer it from silence or a green CI run. If scope or expected behavior materially changes, update the plan and seek agreement on the affected scenarios before proceeding.
- Choose focused unit tests for deterministic rules, integration tests for real storage/API/controller boundaries, and native browser tests for important user journeys and behavior dependent on the browser. A simulated DOM, source-text assertion or mocked browser primitive is not native browser evidence. Reuse existing suites, fixtures and discovery; use synthetic data and isolated environments. Select the smallest sufficient set of tests justified by risk; there is no required browser coverage percentage or arbitrary test count. Existing coverage, mutation and integrity gates still apply.
- Record the agreed scenarios and their eventual assertion evidence in the existing functional coverage matrix, keeping planned, partial, verified and deferred gaps distinct. Follow the red-green convention below, prefer separate new test files, and verify each is selected and executed by mandatory PR acceptance. Owner agreement on scenarios is not permission to edit existing tests or an original-test exception.

## Test-driven development (TDD)

- For reproducible bugs, new features and intentional business-rule changes, read the existing rules and implementation, write the expected behavioral regression test **before changing application code**, and run it against the unchanged application in an isolated local runtime when available or in GitHub Actions. Record the expected assertion failure (RED). A missing import, setup failure, skipped test or crash is not RED. Then implement the simplest fix, obtain GREEN with the identical test, refactor without changing behavior, and run the full PR gate. Keep test-first commits and evidence; do not rewrite a failing test to match the implementation. A test-only intermediate commit may intentionally fail normal candidate tests and the final gate; never merge it. For a hosted RED run use the relevant candidate test job, inspect the named failure, then complete the declared scope and obtain the passing final red-green run.
- Add a new `tests/red-green/<unique-id>.json` declaration for each behavioral proof and its same-name `.test.js` file using the documented protocol. Every changed application path within the documented runtime scope must have explicit evidence scope. For a behavior-preserving refactor, performance-only change or genuinely non-reproducible case, declare the relevant paths and specific rationale; do not use these categories to hide changed behavior. No declaration is required for documentation-only, tooling-only or coverage-only changes with no application diff. Existing original tests and ordinary candidate tests still run.
- GitHub Actions independently checks the exact candidate test against base application code and candidate application code, including the expected named assertion. This validates outcomes, not the chronological order in which code was authored. Do not fake assertions, change selection or circumvent the gate. Report non-behavioral declarations to the owner for review; existing protected-code audit remains advisory. A green gate is not owner permission to edit existing tests, approve a rule change or bypass repository rules. Use the [test-integrity operating checklist](docs/pr-acceptance-enforcement.md) before merge.

## Original test integrity

- **Before making any changes to existing tests, obtain the repository owner's explicit permission.** Stop before editing, adding cases to an existing test file, deleting, renaming, moving, reformatting or otherwise changing an existing test, fixture, mock, helper, snapshot or expected result. Explain the affected files, proposed changes, why they are necessary, and the impact on existing assertions; wait for approval of that specific scope. A general implementation, fix, merge or CI repair request is not permission to edit existing tests. New tests in separate new files are allowed under the normal TDD rules. This instruction overrides general commit/push authorization and applies even if all tests are failing. Permission to edit does not waive the independent original-test gate or its separate owner-approved exception protocol.
- Original behavioral suites run on the exact PR/merge-group candidate application with tests, fixtures, scripts, workflow selection and locked dependencies from the actual target base, in a disposable workspace. Both the original and normal candidate lanes must pass. Add new tests to the candidate lane; never edit original tests to bypass a failure.
- Do not weaken original-test selection, overlay scope, dependency isolation, or the final gate. Intentional incompatible business-rule changes or changes requiring new dependencies need explicit owner review. The only original-test exception is the owner-authored, exact-head/base PR comment documented in the testing strategy; agents must never post, edit, revoke or manufacture this approval on the owner's behalf. Do not invent an exemption or bypass the gate. Changes to acceptance control files require owner review; the advisory protected-code report remains enabled.

- The protected-code audit distinguishes new test files, additions to existing tests, potential weakening, deletions/moves, fixtures/helpers, tooling and guidance. Prefer separate new test files where practical. Additions to existing tests require prior permission and remain reviewable; do not treat textual classification as proof of behavioral equivalence or an approval. Existing mandatory original/candidate lanes remain unchanged.

## Separate tests from deployment

- Run automated test suites in standalone CI workflows or locally, not in staging or production deployment workflows. Deployment must not depend on those test jobs. Preserve build failures, target validation, migration checks, release verification, and environment safety gates.

## Staging availability and deployment safety

- Normal staging deployments must finish in `preview` with `writes_available=1`. Use `lifecycle_mode=preview` and verify the final remote state; a successful deployment alone does not establish availability.
- Do not select or leave staging in maintenance unless the user explicitly requests it or rollout verification fails. Temporary maintenance during migrations is expected; restore preview after successful verification. Never bypass failed verification to enable writes.
- Preserve existing application data and resources by default. Destructive deployment, data resets, or replacement of populated resources require explicit user authorization for the specific task; prior authorization does not carry over to future tasks.

## Removed UI and dead code

- When removing a UI feature, remove its obsolete markup, CSS, event listeners, state, functions, imports, and exclusively dependent code rather than permanently hiding the feature with CSS or hardcoded hidden attributes, or leaving commented-out markup. Preserve shared functionality, accessibility, and legitimate conditional visibility. Trace references and add new tests as appropriate; obtain explicit owner permission before updating existing tests. Do not delete code solely because a selector hides it in one mode or at one viewport size.

## Static analysis enforcement

- Validate all ten `quality:<tool>` scanners against the actual PR base and their fixture suite in GitHub Actions. Local verification can use the same commands (`npm run acceptance -- <base-sha>` and `npm run test:quality`). Keep browser dependencies out of browserless checks.
- A new finding cannot be offset by resolving another. A scanner failure is a failed check, never a clean scan. Fix failures before merging; report environment blockers accurately and preserve the work. Do not regenerate baselines, add suppressions, lower limits or widen exclusions to obtain a green check.
- Flag changes to enforcement configurations, thresholds, scope, rule identity or scanner versions for explicit owner review in the PR description. Document actual scope and advisory limitations in `docs/static-analysis-plan.md`; do not describe configured checks as required without verifying GitHub branch rules.

## Functional testing and coverage

- During implementation, use focused policy, authorization, synchronization, coverage or mutation tests for the changed behavior; prefer local feedback first when available. Use real logic, controlled clocks/transports, synthetic accounts and isolated storage; prove incorrect permissions or lost work fail assertions.
- Before merging, verify the hosted browserless, functional, coverage, mutation and browser jobs. The mandatory standalone Cloudflare build runs in hosted CI without deploying. The optional local functional aggregate is `npm run acceptance:functional -- <actual-base-sha>`.
- Classroom, accessibility and media lifecycle Chromium checks and the Chromium, Firefox and WebKit offline checks run in GitHub Actions. Keep these checks independent of deployment.
- Coverage compares base/head with the candidate toolchain, includes eligible unloaded modules and distinguishes Node imports from native runtime execution. Never hide missing reports, lower thresholds, exclude difficult files or offset an uncovered critical obligation with unrelated gains. Tooling scope and threshold changes require explicit owner review. See docs/testing-strategy.md for limitations and commands.

- Align testing with the pyramid: preserve the 95% measurable changed-line and 100% applicable changed critical-branch thresholds and all previously covered obligations. Genuine native-browser-only lines may be proposed in the exact-source classification manifest with named mandatory native behavior tests; obtain explicit owner review before merge. See [coverage tooling](scripts/coverage/README.md#native-browser-only-classification-owner-review-required). Do not use classifications for business logic or treat a green job as approval.
