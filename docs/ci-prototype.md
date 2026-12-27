# Developing CI tools on ci-prototype

Use this branch for [roadmap #640](https://github.com/swanjohn99/aslVideoEval/issues/640) tooling experiments. Application changes belong on [prototype](prototype-workflow.md). Only reviewed integration into main changes production policy. The local commands do not request deployment, create acceptance tags, run Quality Audit or issue acceptance receipts.

## Set up once per checkout

Use Node 22, npm and Git with `merge-tree --write-tree`. Start in a clean clone. If the branch already has a permanent checkout, reuse it.

```sh
git fetch origin main ci-prototype
git switch ci-prototype
git pull --ff-only origin ci-prototype
npm ci --include=dev --ignore-scripts --no-audit --no-fund
npm run ci:list
```

If Git does not know the local branch yet, use `git switch --track origin/ci-prototype`. Repeat dependency installation after a lockfile change. Never share a writable node_modules between worktrees.

## One ticket per worktree

1. From the permanent checkout run `npm run ci:work -- 641`. Open the printed sibling path. The branch is `ci-proto/641` at the fetched origin/ci-prototype tip. The matching application branch `proto/641` remains independent.
2. Alternatively, open a clean IDE worktree at that same tip and run `npm run ci:work -- 641 --here`. The tool records its original branch for cleanup. A branch name alone does not register a worktree.
3. Install locked dependencies in the new folder as above. Edit CI tooling and technical docs there. Preserve existing-test approvals. Use focused RED and GREEN checks for the changed behavior. Commit all intended files and run `npm run ci:check`. Resolve failures before handing off the commit.
4. In the permanent checkout, inspect the ticket diff and run `npm run ci:integrate -- 641`. This serializes publication, fetches the target, checks ancestry and merge conflicts, merges locally, checks the combined tooling scope, whitespace, changed JS syntax, workflow YAML and acceptance plan, and pushes only to ci-prototype. Check the published SHA. The separate ticket lint and policy suite run in step 3.
5. Run `npm run ci:cleanup -- 641` only after publication. The tool checks both local and published ancestry. It preserves IDE folders and refuses dirty or unmerged work.

Agents without a local runtime may prepare a proposed diff. Report unexecuted checks and hand it to a runtime-backed checkout for validation before publication. Do not use the application prototype trailer or a PR receipt as a substitute.

## Checks and limits

`ci:check` is the fast local path. It loads the candidate and merge-base acceptance plans, rejects missing mandatory jobs or suites and reports changed commands. It also runs lint and `npm run ci:policy`. Changes may touch scripts, config, workflows, tests, docs, package manifests, eslint.config.js, AGENTS.md, CODEMAP.md and README.md. Keep unrelated application changes out. Never introduce deployment triggers or privileged push jobs for experimental refs. Use isolated fixtures without deployment secrets.

YAML parsing and plan comparison cannot prove workflow equivalence. Inspect reported changes, run focused tooling tests and retain the [normal production gate](main-workflow.md). The usual preflight command retains its existing validation scope. Experimental branches cannot issue a full receipt. The base-owned verifier rejects receipt shortcuts for these refs once this foundation reaches main.

## Recovery and integration

- A failed combined check leaves the merge local. Fix the same ticket, commit, check again and retry integration with the same ID. The pending record in the common Git directory is ci-prototype-integration.json. Keep other tickets queued. Do not reset or force push.
- If the remote moves, publication can fail. Preserve both histories and inspect the pending head before reconciling. If a process stops while holding prototype-worktrees.lock, verify that no publisher is running before recovering the lock.
- To bring in newer main changes, use a clean, idle permanent checkout. Fetch both refs, fast-forward to origin/ci-prototype, merge origin/main normally, review the diff, run ci:check and push the reviewed merge to ci-prototype. Never reset outstanding work.
- For production, pin the reviewed CI commit on a separate integration branch and open a PR to main with no experimental receipt. Validate against current main, run the full required checks and follow existing approval rules. After merge, synchronize main back into ci-prototype and the application prototype through their normal paths. No custom freeze or refresh workflow is needed.

## Automated evidence

The owner approved the tooling matrix in chat on 2026-12-27. Run `node --test tests/ci-prototype.test.js` from the repository root. The mandatory static fixtures group also selects this file through test:quality.

| Scenario | Expected outcome | Layer |
| --- | --- | --- |
| Registered local worktree | Only the CI target advances. Dirty work and premature cleanup are blocked. | Disposable Git repositories |
| Broken script and retry | Publication fails and the corrected ticket can publish. | Disposable Git repositories |
| Unregistered checkout or malformed workflow | Local validation fails. | Git and YAML |
| Experimental receipt | The verifier requires hosted checks. | Unit and verifier process |

No application UI, live deployment or persistent classroom data is involved. GitHub-hosted acceptance remains separate evidence.
