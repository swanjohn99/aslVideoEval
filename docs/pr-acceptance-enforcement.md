# PR acceptance enforcement

The workflow `PR acceptance checks` runs on every pull request, merge group, and manual dispatch. Its stable final check is `PR acceptance`. Existing quality, functional, classroom, Classes/Library and Studio jobs run independently; the static scanner matrix must succeed. The Cloudflare build uses the same build command as deployment without publishing or accessing staging resources. The final job uses `always()` and exits nonzero if any expected job is absent, failed, skipped, cancelled or has an unexpected result. Regression fixtures execute the exact gate command with synthetic results and verify the dependency graph.

## Repository administration (not a workflow permission)

The repository administrator must configure the actual GitHub protection rule after this check appears on a real PR.

1. Open [repository branch settings](https://github.com/swanjohn99/aslVideoEval/settings/branches) or the existing main ruleset. Preserve unrelated protection rules.
2. Require a pull request before merging to `main`. Require status checks to pass before merging and select the exact observed GitHub Actions check `PR acceptance`. Require branches to be up to date before merging (or use a merge queue). Remove obsolete acceptance check names only after confirming the new check runs successfully; retain unrelated required checks.
3. Apply the rules to administrators and other potential bypass actors; do not grant a bypass for this acceptance gate. Keep force pushes and deletion disabled.
4. Read back the rule and check source, then use a disposable non-production PR to demonstrate a failing gate prevents merge. Also verify a successful candidate is eligible and that a new commit invalidates the previous green check. Do not merge the intentionally failing PR. If using a merge queue verify its merge-group run too.

At initial implementation time the branch API reported status check enforcement off and no required contexts. At the Phase 6 audit (main `fe127982bd63b4c0c56a3bb456d2e6a0ad1f6486`), the branch endpoint reported `protected: true`, but the detailed protection API returned 403 and the rules endpoint was unavailable through the connector. The exact required checks, strict up-to-date setting, and bypass configuration therefore remain unverified; do not infer them from the protected flag. The connector cannot write repository branch protection; this document is a configuration checklist, not a claim that it has been applied. The PR must be reviewed and validated on its exact revision. Until repository enforcement is verified, manually require all hosted results to pass.

The browser launcher migration (PR2) is deliberately deferred. The existing live-environment Studio tabs exception remains explicitly tracked in the inventory; it is not mandatory acceptance evidence. No deployment workflows are changed.

## Current test integrity checklist

Use this checklist for the exact open PR head and actual target base, not an older green run. Keep the owner's prior explicit permission for existing test edits distinct from any original-test exception.

| Control | Current enforcement | Review evidence |
| --- | --- | --- |
| Normal candidate acceptance | Mandatory workflow job groups; all direct dependencies must succeed | Full run, exact head/base, final `PR acceptance` |
| Original behavioral tests | Mandatory nine-suite matrix, base-owned runner, base test files/fixtures/commands/dependencies and candidate runtime overlay | Original job outcomes and overlay scope; approved substitutions only |
| New behavioral proofs | Mandatory red-green job with declared runtime path scope, base-owned runner, fresh committed worktrees and structured named assertion verification | RED intended failure and GREEN same test pass; review scope and rationale |
| Existing-test edit permission | Explicit AGENTS.md instruction, plus advisory protected-diff inspection | Owner permission before edit; do not infer permission from a passing run |
| Intentional incompatible test change | Exact-head/base owner PR comment, only existing modified eligible test files; both lanes still pass | Review exact diff, approval identity, reason and paths; all jobs rerun; check revocation |
| Protected control/test changes | Default-branch advisory audit; does not independently block a merge | Browser-viewable HTML, complete diffs, runner evidence, review rows |
| Branch protection | External GitHub administrator configuration | Verify required check source, current-base requirement, no bypass and failed-PR blocking in repository settings |

Before merging:

1. Compare the PR head and actual target base with the checked-out candidate and exact completed acceptance run; all expected jobs, including the final gate, must succeed. At Phase 6 the workflow expands to 33 jobs; use the current workflow/inventory rather than hardcoding the historical count.
2. Inspect the complete diff. If any existing test, fixture, mock, helper, snapshot or expected result was changed, require the owner's specific prior permission. A new test file does not need permission; changing an existing file does, even for an addition or formatting.
3. Review red-green declarations and their scope; require concrete evidence for behavior changes and appropriate alternative evidence for declared non-behavioral cases. Verify the exact test and expected assertion, not just the reported pass. Do not infer test-first chronology or semantic correctness from red-green outcomes.
4. For an approved original-test exception, check the latest owner comment, exact head and base, all substituted file diffs, and every original job's evidence. Do not change approval while jobs are running; if approval is revoked, edited or the revision moves, rerun all jobs before merging. The runner cannot distinguish automation using the same owner credentials from the owner. Merge-group and manual-dispatch events do not apply PR exceptions.
5. Open the HTML audit report from the advisory run or notification. Missing or stale evidence is not a clean audit; a partial rerun may omit earlier jobs. If needed, rerun all jobs and review the exact matching audit. The report may arrive after acceptance; review actual diffs and logs directly if it is unavailable. A clean report does not authorize changes. Confirm repository protection separately.

## Remaining gaps and follow-up decisions

- **External enforcement (priority):** independently verify the main ruleset in the settings UI and demonstrate a disposable failing PR cannot be merged, including by administrators. The connector cannot read the required rule details or administer them. No intentional failing PR or protection settings change was performed in the Phase 6 audit.
- **Approval identity and control files:** the same GitHub credentials can act as the owner; neither AGENTS.md nor an advisory report makes that an independent approval boundary. A PR may propose changes to its own workflow and test-selection tooling. Stronger independent approval/required checks would need separate trusted administration or credentials and a design that does not block legitimate workflow fixes. Do not add a bypass or label the present advisory report mandatory.
- **Coverage and scope:** the runtime overlay and red-green scope are fixed to the documented roots/exclusions; new roots and changed dependencies require review. Original suites do not rerun all static/build/coverage/mutation/fixture checks from base; those candidate gates remain mandatory. Non-behavioral reasons are self-declared; an assertion and file accounting cannot prove every business rule. The inventory has one explicitly documented live-environment exception. Keep these gaps visible.
- **Real hosted evidence:** the exact Phase 5 revision passed [all 33 jobs](https://github.com/swanjohn99/aslVideoEval/actions/runs/49960845756); Phase 4 exercised the runner in real temporary Git worktrees. No production-behavior red-green PR, live exception approval/revocation or post-merge enhanced report has yet been independently verified in this audit. Validate them on actual applicable PRs or isolated synthetic fixtures; never manufacture owner approval or deploy for the purpose of testing. The focused runner supports Node and Chromium; external shared state, infrastructure failures and other browsers are limitations. Do not weaken checks or existing tests to address environmental failures.

This consistency audit does not authorize branch-rule changes, test edits or new acceptance gates.

## Issue #464: mapped-browser command recovery

Main `dfb3ff75c11d4c6a2796facda7299e88e2a970b0` contains an unconditional
`node scripts/coverage/browser-behaviors.mjs` browser step that its frozen
original-test runner rejects. The corrective runner accepts that exact string
in addition to the existing command conventions. It retains command ordering,
execution through the existing fail-fast shell, rejection of conditional or
failure-tolerant steps/jobs, and the requirement for an original test command.
No workflow condition, overlay scope, dependency isolation or exception rule is
relaxed. New positive and negative fixtures in
`tests/original-mapped-browser.test.js` run unconditionally in the fixtures job.
The unchanged fixture first failed with the named assertion
`base-owned mapped-browser command must be supported`; after correction all
three new tests and both existing original-integrity tests passed locally.
This is tooling-only work, outside application red-green declaration scope.

The corrective PR still loads the broken **base-owned** runner. Its original
browser job and final acceptance gate are therefore expected to fail against
this base; candidate success cannot establish full acceptance. An existing-test
exception substitutes eligible test files only and cannot repair this runner.
The repository owner must review the exact runner/selection diff and decide how
to recover the base under repository administration policy. No agent-authored
approval, fabricated green result, gate bypass, protection change or merge is
authorized by this recovery note. Keep the failed run visible and do not bypass
the gate on unrelated PRs.

After owner-directed base recovery, synchronize an unrelated subsequent PR
(such as #463) with the recovered main and inspect full acceptance for its exact
head and actual base. Confirm the original browser log genuinely executes the
mapped-browser command and its tests, all nine original suites succeed, every
mandatory candidate job succeeds, and `PR acceptance` passes. Validate the
infrastructure revision too and record both hosted run links and exact revisions
in the corrective PR before considering the recovery verified. Until then,
full acceptance and subsequent-PR verification remain blocked, not waived.
