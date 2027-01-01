# Prototype workflow (exact `prototype` branch only)

For parallel prototype tickets on one machine, see [the worktree commands](parallel-prototype.md). Ticket checks give local feedback. Only the permanent `prototype` checkout can publish a validated prototype.

This is the authoritative workflow for the permanent `prototype` branch. Shared safeguards, AI agent GitHub attribution rules, and engineering principles live in [AGENTS.md](../AGENTS.md).

If the branch is unknown, detached, a pull request, or anything other than the exact `prototype` branch, stop using this guide and follow [main-workflow.md](main-workflow.md) instead.

## Prototype quick start

- Confirm the actual branch/ref and its tip first. Only the permanent `prototype` branch qualifies; if the branch is unknown, detached, a PR, or any other branch, use the normal rules in [main-workflow.md](main-workflow.md).
- Before editing in every PC/VM session run `npm run prototype:start` on a clean `prototype` checkout. Stop on failure. Commit before local preflight, then push the checked HEAD to origin. Never bypass the push hook. For connector-only work verify both live tips, ancestry, freeze and PR state before edits and again before publication as described in [PROTOTYPE.md](../PROTOTYPE.md#session-startup).
- Start with the request, relevant fields in [PROTOTYPE.md](../PROTOTYPE.md), and the affected code in [CODEMAP.md](../CODEMAP.md). Inspect existing implementations and reuse them. Expand into relevant design/business rules and dependencies when the change or risk warrants it; do not routinely audit the whole repository, load unrelated production test docs, or write lengthy plans. Preserve authorization, atomic writes and student work.
- **Stop after lightweight preflight.** On `prototype` these instructions take precedence over the general testing, planning and TDD rules in [testing-strategy.md](testing-strategy.md), even for large refactors. Defer test matrices, RED–GREEN evidence, regression suites and coverage work to production integration. Keep the reviewed preflight checks intact, including their existing tests.
- Unless the owner explicitly requests extra testing, do not write or change automated tests, fixtures, mocks, coverage declarations or temporary test harnesses. Do not run additional suites or batches of targeted tests. Existing-test edits still require specific owner approval (see [AGENTS.md](../AGENTS.md)).
- For a visual change, you may check the requested interaction once in one representative view using an already available browser. Skip it if setup is needed. For example, check that Edit in Studio opens in the same tab without changing the URL in Classes. Leave the four Libraries and offline recovery for integration.
- If a concrete failure occurs, use only the narrow diagnostics needed to identify and confirm the fix. Rerun required preflight on the corrected commit. Record unresolved risks or production bugs in `PROTOTYPE.md` for integration. Once required checks pass, proceed to publication and handover.
- PC/VM: run `npm run preflight` locally before pushing (automatic locked dependency setup) and fix failures locally; PC/VM pushes do not run hosted CI on `prototype`, with no extra browser setup, automated browser tests, heavy functional suites, coverage or mutation runs during ordinary exploration. Connector-only (without a local runtime): to request hosted lightweight validation, add an exact `Prototype-Validation: hosted` trailer line on the tip commit of the push, then verify the `Prototype preflight` run for that exact SHA finishes with job conclusion `success` (`skipped`, `cancelled`, pending, or absent counts as not validated, never a pass); no local runtime setup required. Disclose local failures, hosted validation status and deployment separately.
- Follow the [prototype exploration rules](#prototype-exploration) below for sync, handover and production port; see [connector publishing and diagnostics](testing-strategy.md#prototype-connector-publishing-and-diagnostics) for efficient reads, atomic commits and targeted failure handling.

## Prototype exploration

- Use the single permanent `prototype` branch for exploratory pre-release work only. Start each cycle from latest main after the previous accepted work has been ported, and only reset/recreate the branch with the owner's authorization and no unpreserved work. Record the initial main SHA in `PROTOTYPE.md`. Require verified inclusion of remote main and prototype at startup and publication. If either advances, rerun startup and preflight; resolve conflicts without discarding prototype changes.
- Inspect existing implementations and reuse them before adding equivalents. Use issue-linked commits, searchable `PROTOTYPE(#issue):` markers for temporary code, and a short `PROTOTYPE.md` with the issue, objective, base and sync SHAs, entry points, reuse decisions, shortcuts, gaps and eventual accepted SHA; update only changed fields, not Git history or logs. Freeze an accepted version by SHA. Port only selected changes into a fresh main-based development branch, using all normal planning, RED–GREEN, original-test and PR acceptance requirements ([main-workflow.md](main-workflow.md) and [testing-strategy.md](testing-strategy.md)), or the [Validated Prototype Integration (VPI)](#validated-prototype-integration-vpi) path once the frozen `prototype` SHA has passed `Prototype Quality Audit`. Never open a direct prototype-to-main PR.
- On the exact local `prototype` branch, `npm run preflight` automatically performs locked root dependency setup and runs the reviewed browser-free list; PC/VM pushes do not run hosted CI on `prototype`. Hosted `Prototype preflight` (including `prototype-policy.mjs --verify` and the same reviewed browser-free list) is opt-in only for runtime-less connector sessions that add an exact `Prototype-Validation: hosted` trailer line on the tip commit; a skipped or absent run is not validated, never a pass. Do not add browser, functional-suite, coverage, mutation, browser downloads, system setup or deployment commands to it. Change the check policy, workflow, scanner settings or pinned test selection through a normal reviewed main PR, then merge main into prototype. Do not put any checks in deployment workflows.
- When satisfied with exploratory work on `prototype`, the owner can manually dispatch `Prototype Quality Audit` from `main` to run the detailed `main` PR suite list (excluding `red-green`) directly against the `prototype` checkout and its tests, using `main` as the diff base and listing any `main..prototype` test changes in the report. Review audit failures with the owner before deciding whether to fix code or update tests on `prototype` (existing-test edits still require explicit owner approval). The audit is pre-integration verification, not a substitute for `PR acceptance`.
- The prototype exception is only for inexpensive exploration, not a substitute for production acceptance. Other branches, PRs, merge groups, detached/unknown contexts retain normal full preflight; existing local `--quick` is only edit-time feedback, never PR evidence. See [prototype preflight](testing-strategy.md#prototype-preflight).

## Validated Prototype Integration (VPI)

Use this path when porting an accepted, SHA-frozen `prototype` version that has passed `Prototype Quality Audit` into a fresh `main`-based integration branch (never a direct `prototype`-to-`main` PR). The 200-file `ORIGINAL-TEST-EXCEPTION` cap in `scripts/original-test-exceptions.mjs` applies.

If prototype changes a source listed in `scripts/coverage/browser-only.json`, rerun the existing named Chromium evidence against the candidate. With owner approval, update the source digest and use `git diff --unified=0 origin/main -- <file>` to carry forward only the reviewed lines whose source did not change. Prototype preflight verifies the remap against current `main`. New line exclusions and changes to the named browser evidence require main review. Prototype Quality Audit still executes the mapped checks and coverage gate.

| Requirement | Normal development PR | Validated prototype integration PR |
| --- | --- | --- |
| RED–GREEN | Mandatory | Reuse verified prototype evidence where available |
| Implementation | New development | Direct transfer of validated code |
| Tests | Write and approve | Transfer validated tests |
| Existing test modifications | Owner approval | Consolidated, scope-bound owner approval |
| Coverage requirements | Unchanged | Unchanged |
| Code quality requirements | Unchanged | Unchanged |
| Main PR acceptance gate | Mandatory | Mandatory |
| Additional development | As required | Only for demonstrable integration gaps |

- Use the SHA reported by **Freeze Prototype** and verify it matches the successful audit. Fetch `refs/tags/prototype-accepted/<SHA>` from origin and confirm `git rev-parse 'refs/tags/prototype-accepted/<SHA>^{commit}'` returns that exact SHA (replace `<SHA>` throughout). Stop on any discrepancy. Use that commit as the integration source even if the branch has moved.
- Transfer validated runtime code and tests directly from the accepted `prototype` SHA instead of re-implementing features piecemeal.
- Obtain one consolidated, scope-bound owner approval listing all existing test files to modify (within the 200-file cap) and post the exact `ORIGINAL-TEST-EXCEPTION` comment (`base`, `head`, `paths`, `reason`) on the PR.
- Restrict additional edits to demonstrable integration gaps against newer `main` commits (for example, new lint rules, recently added tests, or behavior merged to `main` after `prototype` was cut).
- All `main` coverage, code quality, red-green, and `PR acceptance` gates remain mandatory and unchanged.

### Final audit and handoff (#579)

1. Fetch both tips and merge current main into prototype immediately before the final audit. Resolve conflicts and run prototype preflight. Use the owner sync operation only for a fast-forward. Repeat the audit if either revision changes before acceptance.
2. Record the audited main SHA, accepted prototype SHA and audit run in the integration plan. Pin the port to that exact prototype SHA. Use owner freeze for a long port. Refresh can create the acceptance tag later only if the branch still matches.
3. On a clean, committed main-based integration branch after fetching main, run `npm run vpi:check`. This includes lesson and assignment Chromium tests. Run both after selector edits. Run full preflight before pushing. Only full preflight can issue a receipt.
4. For approved existing-test changes run `npm run pr:exception -- --reason "explain the changed expectations"`. Review the generated paths against the agreed scope. Only the owner posts the approval. Regenerate after either SHA moves or post `ORIGINAL-TEST-EXCEPTION REVOKE` to replay unchanged originals.
5. After merge, check outstanding work and close or resolve PRs in both directions. Use [owner refresh](../PROTOTYPE.md) with the passing PR head. Verify the archive, refreshed tip and deployment. Update the handover base on prototype before new work. Review merged port and fix branches individually before deleting any. Never prune unmerged work.

## On-demand isolated E2E tests

When the owner requests E2E work, develop new journeys on prototype in separate
`tests/functional-sync/browser/*.test.js` files or `tests/media-functional/*.test.js`
for media lifecycle work. Use simple filenames, synthetic accounts, isolated
storage and the shared browser launcher. Both directories already run in PR
acceptance. Existing tests and helpers still require prior scope-specific owner
approval. Ordinary prototype preflight stays browser-free.

After syncing main, use Node 22 and run `npm ci` and
`npx playwright install chromium` in a disposable checkout without personal
credentials. For the full aggregate also run `npm ci --prefix slide-recorder`
and `node slide-recorder/node_modules/playwright/cli.js install chromium`.

| Local command | Prototype E2E workflow selection |
| --- | --- |
| `npm run e2e:new` | **new** runs every file in the two directories absent from main. Empty selection fails. |
| `npm run e2e:one -- tests/functional-sync/browser/feedback-keyboard.test.js` | **one** takes one exact repository-relative path in either directory. |
| `npm run e2e:all` | **all** runs the full local browser aggregate and continues across suite failures. |

Append `--headed` after the npm argument separator for visible local execution.
Fetch origin/main before comparing. Local discovery includes untracked files
on disk. Commit and push with the normal prototype checks for hosted execution.

In Actions, the repository owner runs **Prototype E2E** from **main** after
syncing main into prototype. Leave the file field empty except for **one**.
The run summary identifies both commits. The hosted job uses main's runner and
locked dependencies, read-only repository access, no persisted checkout token,
no deployment environment and no login generator. It executes arbitrary candidate
code on an ephemeral runner. Local Node processes have the permissions of the
invoking account. Never give either run live credentials. Treat logs and results
as development feedback. Live Cloudflare review, audit, original-test replay
and production acceptance remain separate.
