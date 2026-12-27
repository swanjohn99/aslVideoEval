# Parallel prototype work on one machine

For CI infrastructure use [CI worktrees](ci-prototype.md) and the separate `ci:*` commands. Application tickets continue to use `prototype:*`.

Use one clone with a permanent `prototype` checkout and a separate Git worktree for each ticket. The worktrees share Git refs and the integration lock. Separate clones do not share that lock. Reserve the permanent checkout for integration while tickets are active. Avoid independent Git operations there during integration.

## Start a ticket

After the tooling lands on main, run `npm run prototype:start` in the clean permanent checkout to bring in main. If this creates an unpublished commit, run `npm run preflight` and push the checked prototype before starting tickets. Each push requests a prototype deployment.

- **Current checkout only.** Run `npm run prototype:work -- 621` from any checkout containing the tooling. Open the printed sibling folder in your IDE, or direct your agent to run all edits and commands there. The original checkout stays on its branch.
- **IDE-created worktree.** Start a new worktree at the latest published prototype commit. Run `npm run prototype:work -- 621 --here` there before editing. The command requires a clean checkout outside main and prototype. It preserves the original branch and switches to `proto/621`. If the tip is stale, omit `--here` to create a fresh sibling instead.

Use a different positive ticket number for each task. Run `npm run prototype:list` to see branches, commits and paths. A prompt for an agent that can access sibling directories is “Work on prototype ticket 621 using docs/parallel-prototype.md. Create an isolated worktree and stop after committing and checking the ticket.”

## Work in parallel

Keep edits and commits in the printed folder. Run `npm run prototype:check` there for browser-free feedback against the ticket's starting commit. It uses the reviewed lightweight commands and cannot authorize a push. Keep existing-test approval rules. Use the main workflow for changes to protected tooling or policies. Avoid editing the shared handover concurrently. Coordinate its updates before integration.

## Integrate one ticket at a time

1. Review the ticket diff and commit all intended changes. From the permanent checkout run `npm run prototype:integrate -- 621`. This command **pushes prototype on success**. It checks the session, merges current upstream changes, checks for conflicts, merges the committed ticket, runs preflight on the combined commit and pushes through the existing hook. No ticket PR is needed. An open PR involving prototype blocks startup.
2. Check the automatic deployment in GitHub Actions for the printed commit. A successful push only confirms Git publication. Keep the worktree while investigating any failure.
3. Run `npm run prototype:cleanup -- 621` from the permanent checkout. Both local and published prototype must contain the ticket. Cleanup removes a generated worktree and its local branch. Preserve ignored files first, except disposable root `node_modules/`. IDE-created folders stay open on their previous branch, or detached at their original commit if they began detached or already on the ticket branch. No remote branches are deleted.

## Recovery

- For a conflict, merge the updated local prototype into the ticket worktree, resolve there, commit, check and retry the same ticket. Changes to the integration checkout from startup are preserved.
- If validation or push fails, the candidate stays local. Fix the ticket in its worktree, commit and rerun integration for that ticket. A pending integration blocks other tickets from publishing the failed candidate. If the recorded commit differs from local HEAD, inspect the history and `prototype-integration.json` in the Git common directory before proceeding.
- A competing command exits with the lock path. Retry after the active command finishes. If a process was killed, verify that no operation is running and inspect both checkouts before removing an abandoned empty lock directory. Never remove pending state to bypass failed checks.

Production integration still uses the documented freeze and main-based PR process.
