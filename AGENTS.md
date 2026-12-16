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

- Sync the current branch with its configured upstream by running `git pull --ff-only` before making any local implementation changes.

## Commit and push completed code changes

- After finishing a requested code change, review the final diff and run the relevant checks. Once the change is complete and checks pass, commit and push it before sending the final response. This is standing authorization; do not ask again unless the user overrides this rule or an actual permission restriction requires approval.
- Use a meaningful commit subject and a detailed commit body explaining what changed, why it changed, the resulting behavior, and the checks run with their results. Include material limitations or checks that could not run. Do not use generic messages such as `auto: save Codex changes`.
- Include earlier uncommitted project changes when committing, even when they predate or are unrelated to the current task. The user explicitly prioritizes keeping the repository in sync with its remote. Review the full diff and staged changes, and include all pending project source, test, configuration, and documentation changes, including appropriate new files and deletions. Continue to respect ignore rules and exclude secrets, credentials, and generated or local data that should not be versioned.
- Describe earlier changes in the detailed commit body as accurately as the available diff permits. If their original intent is unknown, say so briefly; uncertainty about their original intent is not a reason to leave them uncommitted. Do not discard or overwrite earlier work.
- Push to the current branch's configured upstream, including any earlier commits on that branch that have not yet been pushed. If no upstream exists, use the existing project remote and the current branch name. Do not change remotes, push a detached HEAD, force-push, rewrite history, or bypass failing checks to satisfy this rule.
- Use the repository's existing commit identity without changing global Git configuration. Do not rely on a completion hook to create the commit: create the detailed commit explicitly before ending the task.
- If checks fail or the work is incomplete, continue fixing it before committing. If a commit or push remains blocked by permissions, authentication, remote rejection, or missing configuration, preserve the work and clearly report the blocker; never claim a push succeeded without verifying it.
- In the final response, briefly report the completed change, validation, commit hash, and push outcome.

## Automated acceptance

The [browserless acceptance gate](docs/software-design-guidelines.md#browserless-acceptance) runs in PR CI. Local testing is mandatory before committing completed changes:

- Run `npm ci` in the checkout, then `npm run acceptance` for local edits. For a complete branch in PowerShell, use `npm run acceptance -- (git merge-base HEAD origin/main)`; for a stacked PR, use its actual target branch instead of `origin/main`.
- Run the affected functional suites and builds in addition to acceptance. For classroom workflows or their fixtures, install Chromium with `npx playwright install chromium` (CI/Linux: `npx playwright install --with-deps chromium`) and run `npm run test:classroom:browser`. Use isolated local storage and synthetic accounts.
- Review the final diff and run `git diff --check`. Fix failing checks before committing; report commands, results and any environment blocker accurately. CI success does not replace required local testing.

The standalone **Classroom lifecycle (Chromium)** job runs the same browser command on every PR and merge group. Browserless acceptance remains separate from browser dependencies and deployment.

## Separate tests from deployment

- Run automated test suites in standalone CI workflows or locally, not in staging or production deployment workflows. Deployment must not depend on those test jobs. Preserve build failures, target validation, migration checks, release verification, and environment safety gates.

## Staging availability and deployment safety

- Normal staging deployments must finish in `preview` with `writes_available=1`. Use `lifecycle_mode=preview` and verify the final remote state; a successful deployment alone does not establish availability.
- Do not select or leave staging in maintenance unless the user explicitly requests it or rollout verification fails. Temporary maintenance during migrations is expected; restore preview after successful verification. Never bypass failed verification to enable writes.
- Preserve existing application data and resources by default. Destructive deployment, data resets, or replacement of populated resources require explicit user authorization for the specific task; prior authorization does not carry over to future tasks.

## Removed UI and dead code

- When removing a UI feature, remove its obsolete markup, CSS, event listeners, state, functions, imports, and exclusively dependent code rather than permanently hiding the feature with CSS or hardcoded hidden attributes, or leaving commented-out markup. Preserve shared functionality, accessibility, and legitimate conditional visibility. Trace references and update relevant tests; do not delete code solely because a selector hides it in one mode or at one viewport size.

## Static analysis enforcement

- During implementation, run the affected `quality:<tool>` command against the actual PR base and its fixtures listed in `npm run test:quality` (HTML/CSS share `quality-html.test.js`; lint uses `quality-integration.test.js`). Commands include lint, complexity, architecture, types, duplication, dead-code, html, css, workflow and dependencies.
- Before committing completed work, run `npm ci`, `npm run acceptance -- <base-sha>`, `npm run test:quality`, applicable functional suites/builds and `git diff --check`. Browser changes also require the isolated classroom and accessibility Chromium checks. Keep browser dependencies out of browserless checks.
- A new finding cannot be offset by resolving another. A scanner failure is a failed check, never a clean scan. Fix failures before committing; report environment blockers accurately and preserve the work. Do not regenerate baselines, add suppressions, lower limits or widen exclusions to obtain a green check.
- Flag changes to enforcement configurations, thresholds, scope, rule identity or scanner versions for explicit owner review in the PR description. Document actual scope and advisory limitations in `docs/static-analysis-plan.md`; do not describe configured checks as required without verifying GitHub branch rules.

## Functional testing and coverage

- During implementation, run the focused policy, authorization, synchronization, coverage or mutation tests for the changed behavior. Use real logic, controlled clocks/transports, synthetic accounts and isolated storage; prove incorrect permissions or lost work fail assertions.
- Before committing functional changes, run npm ci, npm run acceptance -- <actual-base-sha>, npm run test:quality and npm run acceptance:functional -- <actual-base-sha>. The additional functional aggregate is browserless and publishes coverage and mutation evidence under ignored test-results. Run affected builds too.
- Browser/media changes additionally require npm run test:classroom:browser, npm run test:quality:accessibility, npm run test:media:lifecycle and npm run test:sync:browser after installing Chromium. Keep these checks independent of deployment.
- Coverage compares base/head with the candidate toolchain, includes eligible unloaded modules and distinguishes Node imports from native runtime execution. Never hide missing reports, lower thresholds, exclude difficult files or offset an uncovered critical obligation with unrelated gains. Tooling scope and threshold changes require explicit owner review. See docs/testing-strategy.md for limitations and commands.
