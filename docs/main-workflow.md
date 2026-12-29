# Main and feature branch workflow

For parallel prototype tickets on one machine, see [the worktree commands](parallel-prototype.md). Ticket checks give local feedback. Only the permanent `prototype` checkout can publish a validated prototype.

This is the authoritative workflow for `main`, feature branches, pull requests, merge groups, detached HEAD, and any unknown branch. Local exceptions are [application prototype](prototype-workflow.md) and [CI tooling development](ci-prototype.md). Shared safeguards, AI agent GitHub attribution rules, and engineering principles live in [AGENTS.md](../AGENTS.md).

For new features, behavioral or business-rule changes, or test work, also read the active rules at the top of [testing-strategy.md](testing-strategy.md) at the planning stage.

## Pull before implementing

- Start from the current remote target branch or synchronize the development branch with its upstream. For local checkouts use `git pull --ff-only`; connector-based edits must use the current remote revision.

## Commit and push completed code changes

- Review the diff, commit and push requested code changes to a development branch, then validate the current PR revision through GitHub Actions. Use local preflight when possible before pushing. This is standing authorization; do not ask again unless the user overrides this rule or an actual permission restriction requires approval.
- Use a meaningful commit subject and a detailed commit body explaining what changed, why it changed, the resulting behavior, and the checks run with their results. Include material limitations or checks that could not run. Do not use generic messages such as `auto: save Codex changes`.
- Include earlier uncommitted project changes when committing, even when they predate or are unrelated to the current task. The user explicitly prioritizes keeping the repository in sync with its remote. Review the full diff and staged changes, and include all pending project source, test, configuration, and documentation changes, including appropriate new files and deletions. Continue to respect ignore rules and exclude secrets, credentials, and generated or local data that should not be versioned. The specific existing-test permission rule in [AGENTS.md](../AGENTS.md) and [testing-strategy.md](testing-strategy.md) takes precedence: preserve any unapproved existing-test changes without staging, committing or pushing them; report them to the owner and obtain permission before including them. Never revert the owner's work to obtain a clean checkout.
- Describe earlier changes in the detailed commit body as accurately as the available diff permits. If their original intent is unknown, say so briefly; uncertainty about their original intent is not a reason to leave them uncommitted. Do not discard or overwrite earlier work.
- Push to the current branch's configured upstream, including any earlier commits on that branch that have not yet been pushed. If no upstream exists, use the existing project remote and the current branch name. Do not change remotes, push a detached HEAD, force-push, rewrite history, or bypass failing checks to satisfy this rule.
- Use the repository's existing commit identity without changing global Git configuration. Do not rely on a completion hook to create the commit: create the detailed commit explicitly before ending the task.
- If required hosted checks fail, investigate their logs, fix and push corrections before merging. Report any incomplete or pending validation; never claim success without evidence. If a commit or push remains blocked by permissions, authentication, remote rejection, or missing configuration, preserve the work and clearly report the blocker; never claim a push succeeded without verifying it.
- In the final response, briefly report the completed change, validation, commit hash, and push outcome.

## Automated acceptance

GitHub Actions is the authoritative automated PR acceptance environment. A developer-local runtime is not required to commit, push or merge a PR.

- On local PCs and cloud VMs, prefer running full `npm run preflight` (which covers all 17 mandatory acceptance jobs, including Cloudflare build, red-green verification, and original-test replay) on the committed candidate against freshly fetched `origin/main`, then attach the emitted `<!-- preflight-receipt ... -->` block to the PR description. GitHub Actions runs `verify-preflight` (~15s); when the receipt matches the exact PR `head`, current `base`, candidate tree, `package-lock.json`, and `.github/workflows/pr-acceptance.yml` hashes with all mandatory jobs passing, the 17 heavy hosted jobs are skipped and `PR acceptance` passes. Without a valid matching receipt (connector-only sessions, stale base after another PR merges to `main`, or `merge_group`), GitHub Actions automatically runs all 17 isolated hosted jobs. Never merge with failed, cancelled, missing or unexpectedly skipped mandatory checks.
- Run focused tests locally during development, including RED and GREEN, whenever the agent has a suitable checkout (cloud or workstation). Run `npm run preflight:setup` automatically on fresh checkouts, after dependency changes or when prerequisites are missing (the exact prototype branch runs browser-free setup automatically through preflight). Use `--with-system-deps` only when authorized to install system packages. If setup is incomplete, run available checks and report the missing prerequisites. Use `npm run preflight -- --quick` during edits (it never emits a PR receipt). Before pushing, run `npm run preflight` on the committed candidate against the refreshed target with CI Node, locked dependencies and native browsers. Never rewrite browser-only hashes to clear a failure. Fix actionable failures and rerun affected checks locally. Read only relevant excerpts of failure logs. If prerequisites are unavailable, report the gap and let hosted `PR acceptance` run. See [local preflight](testing-strategy.md#local-preflight). Use synthetic accounts and isolated storage, whether running locally or on a hosted runner.
- Every new automated test must be selected by an unconditional PR workflow. The test inventory check rejects unselected files; explicitly documented live-environment/manual exceptions are not acceptance evidence.
- Review the final diff, including whitespace and unintended changes. Report the hosted run links, results and any remaining validation limitations. The single `PR acceptance` job must pass for the exact candidate and base. It depends on every isolated mandatory job, including the Cloudflare build, and fails for unsuccessful or missing results. Verify branch protection separately; never confuse configured workflows with repository enforcement.
- Keep browserless acceptance separate from browser dependencies and deployment. Use `scripts/browser-launch.cjs` for isolated browser tests. Run the same assertions headlessly by default and visibly with `HEADED=1`. Preserve engine selection, launch options, cleanup and failure propagation. Keep live staging scripts manual. See [browser commands](testing-strategy.md#headless-and-visible-browser-tests).

## Static analysis enforcement

- Validate all ten `quality:<tool>` scanners against the actual PR base and their fixture suite in GitHub Actions. Local verification can use the same commands (`npm run acceptance -- <base-sha>` and `npm run test:quality`). Keep browser dependencies out of browserless checks.
- A new finding cannot be offset by resolving another. A scanner failure is a failed check, never a clean scan. Fix failures before merging; report environment blockers accurately and preserve the work. Do not regenerate baselines, add suppressions, lower limits or widen exclusions to obtain a green check.
- Flag changes to enforcement configurations, thresholds, scope, rule identity or scanner versions for explicit owner review in the PR description. Document actual scope and advisory limitations in [static-analysis-plan.md](static-analysis-plan.md); do not describe configured checks as required without verifying GitHub branch rules.

## Separate tests from deployment

- Run automated test suites in standalone CI workflows or locally, not in staging or production deployment workflows. Deployment must not depend on those test jobs. Preserve build failures, target validation, migration checks, release verification, and environment safety gates.

## Staging availability and deployment safety

- Normal staging deployments must finish in `preview` with `writes_available=1`. Use `lifecycle_mode=preview` and verify the final remote state; a successful deployment alone does not establish availability.
- Do not select or leave staging in maintenance unless the user explicitly requests it or rollout verification fails. Temporary maintenance during migrations is expected; restore preview after successful verification. Never bypass failed verification to enable writes.
- Preserve existing application data and resources by default. Destructive deployment, data resets, or replacement of populated resources require explicit user authorization for the specific task; prior authorization does not carry over to future tasks.
