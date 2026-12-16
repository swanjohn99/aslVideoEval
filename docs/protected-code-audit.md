# Protected Code Integrity Audit

The advisory audit is separate from the mandatory PR acceptance check. It runs for pull requests targeting main on open, reopen, synchronization, ready-for-review and edits (including retargeting). It does not change branch protection, acceptance requirements or deployment.

The policy lives in `scripts/protected-code-audit.mjs`. It watches existing tests and their fixtures, GitHub workflow/configuration, all scripts and config, agent instructions, documentation, package manifests/lockfiles and common quality configuration. Additions of ordinary new test files are informational unless their patch contains suspicious markers or is unavailable. Existing protected changes, deletions, renames into or out of a protected path and new control files require review. No exceptions based on author identity.

## Where to look

- Actions → Protected Code Integrity Audit → run summary: counts, protected paths and textual warning signals.
- Download the `protected-code-audit` artifact for the standalone HTML report and available patch excerpts.
- A PR comment mentions @swanjohn99 when protected changes require review, or if the audit fails. Delivery follows GitHub notification settings; no separate email integration. New runs can generate additional comments.
- Verify the reported base/head SHA and inspect the full PR diff before accepting protected changes. Audit success means inspection completed, not that protected files were unchanged.

## Trust boundary and limitations

The pull_request_target workflow checks out only the event's trusted main base SHA, with credential persistence disabled. It uses GitHub's paginated PR files API as data; no checkout or execution of candidate code, candidate dependencies or candidate scripts. The token has contents read and pull-requests write only. Reports escape untrusted strings, and comments contain only trusted metadata and counts. File-list counts, duplicate entries and the current PR base/head are verified before producing evidence. Oversized PRs (over 3,000 changed files), missing file data or revision races fail visibly; inspect the latest revision rather than accepting stale evidence. GitHub may omit/truncate patches, so warning heuristics are not exhaustive or semantic. The audit does not guarantee that runtime code cannot manipulate test outcomes.

The auditor cannot notify on its own initial introduction before it is merged to main. Its fixtures run in the existing unfiltered acceptance workflow on PRs and merge groups. Once merged, verify a disposable PR with a normal code change, a protected test edit and a test deletion, and confirm notification delivery. Do not merge that disposable PR solely for testing. Stacked PRs targeting a development branch are outside this trusted-main audit until retargeted to main. A user or agent with repository administration rights could disable the workflow or alter main, so this is visibility, not an independent security boundary. No new accounts, secrets, external services or local runtime are required.

Optional local regression command: `node --test tests/protected-code-audit.test.js` (after npm ci).
