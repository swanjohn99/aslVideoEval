# PR acceptance enforcement

The workflow `PR acceptance checks` runs on every pull request, merge group, and manual dispatch. Its stable final check is `PR acceptance`. Existing quality, functional, classroom, Classes/Library and Studio jobs run independently; the static scanner matrix must succeed. The Cloudflare build uses the same build command as deployment without publishing or accessing staging resources. The final job uses `always()` and exits nonzero if any expected job is absent, failed, skipped, cancelled or has an unexpected result. Regression fixtures execute the exact gate command with synthetic results and verify the dependency graph.

## Repository administration (not a workflow permission)

The repository administrator must configure the actual GitHub protection rule after this check appears on a real PR.

1. Open [repository branch settings](https://github.com/swanjohn99/aslVideoEval/settings/branches) or the existing main ruleset. Preserve unrelated protection rules.
2. Require a pull request before merging to `main`. Require status checks to pass before merging and select the exact observed GitHub Actions check `PR acceptance`. Require branches to be up to date before merging (or use a merge queue). Remove obsolete acceptance check names only after confirming the new check runs successfully; retain unrelated required checks.
3. Apply the rules to administrators and other potential bypass actors; do not grant a bypass for this acceptance gate. Keep force pushes and deletion disabled.
4. Read back the rule and check source, then use a disposable non-production PR to demonstrate a failing gate prevents merge. Also verify a successful candidate is eligible and that a new commit invalidates the previous green check. Do not merge the intentionally failing PR. If using a merge queue verify its merge-group run too.

At implementation time the branch API reported status check enforcement off and no required contexts. The connector cannot write repository branch protection; this document is a configuration checklist, not a claim that it has been applied. The PR must be reviewed and validated on its exact revision. Until repository enforcement is verified, manually require all hosted results to pass.

The browser launcher migration (PR2) is deliberately deferred. The existing live-environment Studio tabs exception remains explicitly tracked in the inventory; it is not mandatory acceptance evidence. No deployment workflows are changed.

## Coverage evidence expansion (#457)

The existing mandatory Functional coverage job additionally installs Chromium and runs native collection fixtures before comparing base/candidate. It publishes raw evidence and directly viewable HTML; failures/missing evidence remain fatal. This changes acceptance control and requires owner review. All existing jobs, final gate dependencies, ten quality scanners, original-test and red-green protections remain intact. Browserless acceptance does not install a browser. No branch-rule or deployment changes are made. Recheck GitHub protection independently for the actual PR revision; workflow configuration is not enforcement evidence.
