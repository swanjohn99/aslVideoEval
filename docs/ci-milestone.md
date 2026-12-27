# Prototype milestone compatibility check (#646)

Use Node 22 with locked CI tooling dependencies in an isolated environment containing synthetic data and no deployment credentials. The replay runs application code. A disposable Git repository protects checkout state but does not sandbox processes.

1. Fetch both tips with `git fetch origin main prototype`.
2. Run `node scripts/ci-milestone.mjs` for a trial merge and inventory only. Resolve conflicts separately. The command reads the two remote-tracking refs and never publishes.
3. For a milestone, run `node scripts/ci-milestone.mjs --replay`. Allow room for a disposable Git repository, original worktree and locked dependency install. Install Chromium and its OS prerequisites separately when needed. The command never installs system packages. Inspect the final JSON after the overlay diagnostic. Temporary suite logs remain at the reported paths for local diagnosis.
4. Fetch again before VPI handoff. Compare both current tips against the recorded tips and compare the proposed integration tree against the recorded tree. Discard stale findings and repeat after either tip moves. The command detects local ref changes during execution, not unobserved remote pushes.

The audit inventory assumes all optional groups were selected. Compare it with the actual audit summary for operator omissions. The default audit runs candidate tests and excludes RED–GREEN. The milestone additionally replays main's original suites against merged application and help sources using main's own overlay and plan. The report lists incomplete browser groups separately. Review failed commands by suite and log. Installation or browser prerequisites require environment repair. Archive failures require checking compatibility against the original contracts. Do not edit fixtures or issue exceptions without owner approval.

All production jobs in `due`, including coverage and RED–GREEN, still require evidence on the actual port. The diagnostic never issues acceptance evidence and has no startup, deployment or automatic workflow binding. Stop invoking it to roll back.

The owner approved the two disposable Git scenarios on 2026-12-27. Run `node --test tests/ci-milestone.test.js` for mixed help and archive replay, conflicts and stale tips. Both passed locally. The mandatory fixtures group selects this file via the CI glob in #642. Full browser and hosted results remain due.
