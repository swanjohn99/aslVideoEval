# Parallel quality work plan

Use the [coverage matrix](functional-coverage-matrix.md) and [debt register](technical-debt-register.md) as the starting evidence. Each row below is a separate agent assignment. The first round delivered the targeted audit, calendar fixtures, quiz retry tests and shared import cleanup. The next round can start after those changes land.

## Common instructions for every agent

Read AGENTS.md and the applicable design and business rules. Sync before editing. Use an isolated checkout per agent or have a single integrator synchronize a shared checkout before the agents begin. Search for an existing implementation and reuse relevant fixtures. Work only in the assigned paths. Report any required changes outside those paths to the integrator. Reproduce failures before fixing them. Preserve approved behavior, authorization, atomic saves and student work. Use local synthetic accounts and isolated storage. Do not deploy or run destructive staging tests.

Return the changed files, commands, pass and failure counts, evidence for each acceptance criterion and remaining gaps. The integrator owns package scripts, CI, shared configuration, final review, commit and push in a shared checkout.

## Next parallel batch

| Owner | Assignment and allowed paths | Acceptance evidence |
| --- | --- | --- |
| A · Classroom acceptance | Reuse the existing local Worker and Playwright fixtures. Add only tests/classroom-lifecycle-browser.test.js and a dedicated helper under tests/helpers/. Use separate teacher and student contexts. | Create and publish one class, join by invitation, submit, evaluate, then reopen both sessions and verify saved feedback. Verify a third account cannot read the response. No live credentials or fixed sleeps. |
| B · Save failures | Add tests/class-save-failures.test.js. Inject failed outbox updates and metadata writes independently into the real class controller and adapter. | Show what survives reopening, how callers see each failure and whether retry preserves identity. Report a failing reproducer to the integrator before changing runtime behavior. |
| C · Runtime imports | Inspect web/lifecycle-contracts.js and its consumers in cloudflare/lifecycle-routes.js, cloudflare/lms.js and cloudflare/personal-worker.js. Move runtime-neutral contracts into shared/ with a browser re-export only if the static build can serve it. Own those paths and tests/lifecycle-contracts.test.js. | Preserve the browser API, run lifecycle tests and verify a built browser load. Report removed edges to the integrator for simultaneous deletion of exceptions. |
| D · Coverage inventory | Extend docs/functional-coverage-matrix.md for offline media, archive exports, account changes and accessibility. Inspect assertions and CI triggers. | Map each rule to a specific test, identify whether it runs on every PR, and give a reproducible missing scenario where coverage is incomplete. |

## Integration and release

1. Review changes for overlap, especially shared imports and test fixtures. Keep product fixes separate from unconfirmed changes to policy.
2. Add reliable browserless suites to the baseline. Run browser tests in isolated CI with their own dependencies. Keep deployment independent.
3. Run npm run acceptance against the PR base, the new browser suite, the affected builds and git diff --check. Compare individual violations and review the shared module coverage report. It only counts loaded files.
4. Update the register with evidence. Verify required checks on GitHub before treating the gate as merge blocking. Resolve failing checks before advancing.

## Current execution

Task A is reused from `5785b71e`. Tasks B, C, D and the additional automation owner worked in independent Git worktrees and branches. See the [second integration evidence](technical-debt-register.md#second-integration-evidence) for separate draft PRs, the selected temporary base and remaining limits. The automation owner also added mandatory local testing instructions to AGENTS.md and isolated classroom Chromium CI. All PRs remain drafts pending owner approval; local integration merges do not authorize GitHub merges.
