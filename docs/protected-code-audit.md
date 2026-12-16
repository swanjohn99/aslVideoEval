# Protected Code Integrity Audit

The separate advisory workflow runs after each completed PR acceptance checks run (including failed acceptance runs) for the current open PR targeting main. It is not a required merge check and does not modify deployment or branch protection. Review-level protected changes deliberately fail the audit only after publishing the report and notifying the owner. New ordinary test files remain informational. The audit scope and heuristics are unchanged.

## Open the report

- Actions → Protected Code Integrity Audit → run summary → **Open protected-code-audit.html directly in your browser**.
- The Artifacts section also opens the standalone HTML directly, using upload-artifact v7 with archive: false. No ZIP download or Pages setup is needed.
- When review-level changes exist, the PR comment mentions @swanjohn99 and links directly to the HTML. Notification delivery depends on GitHub settings.
- The report lists every protected path, status, additions/deletions, warnings, and complete color-coded Git diffs with hunk line numbers. Review rows are expanded by default. Binary changes include Git binary patch data. No display clipping; the complete report is separate from the condensed run summary.

## Trust boundary and limitations

GitHub began blocking pull_request_target by default for public repositories on December 2, 2026. Use workflow_run on the existing PR acceptance workflow instead, without changing repository security policies. The audit workflow and executable script come from the trusted default branch; no candidate checkout, dependencies, artifacts, cache or executable code are used. Candidate Git objects are fetched as data and diffed with literal pathspecs, no external diff or text conversion. The PR file API supplies the paginated file inventory, not the report patches. The script verifies exact head, current base and file inventory; superseded or closed PRs produce no audit verdict. Fork PR associations fall back to GitHub's commit-to-PR API. Ambiguous associations and incomplete data fail visibly. PRs above the API's 3,000-file limit or diffs above process buffer limits fail as incomplete rather than publishing truncated evidence. Stacked PRs targeting other branches are excluded.

The policy in scripts/protected-code-audit.mjs protects tests/fixtures, GitHub config, scripts, config, agent instructions, docs, package manifests and common quality configurations; renamed protected paths remain protected. Assertion and skip detection is heuristic, not semantic. A repository administrator can disable the audit or change main. The audit is not a security boundary against a fully privileged coder.

The existing acceptance fixture job runs the audit regression tests on every PR and merge group. After merging this workflow change, verify a real disposable PR with normal code, modified and deleted protected tests, and direct report access and notification; do not merge disposable changes. Existing failed startup runs cannot retroactively generate reports. No additional accounts, external services, or repository policy exceptions are needed.
