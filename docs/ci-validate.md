# Validation routing (#641)

Run `npm run --silent validate -- --plan` in a checkout to inspect the JSON plan on stdout. This reads local refs and checks dependencies without fetching, installing or running tests. A planned status is never a passing result. Review the listed failures, revision pair, dirty flag and upstream. Fetch stale refs before comparing plans.

Run `npm run validate` with Node 22 and npm in an idle checkout. For JSON consumers add `--silent` before `validate`. Commands and diagnostics go to stderr. The first failed command stops execution. Keep its log and correct the failure before retrying. Switching executors cannot clear a failed result.

- Local CI tooling uses `ci:check`. Install locked dependencies per the [CI guide](ci-prototype.md). Registered application tickets use `prototype:check`. The exact prototype uses browser-free preflight. Registration requires the local Git record, path and ancestry. The existing tools independently check their own restrictions.
- Ordinary validation refreshes origin/main, requires a clean checkout containing the target, and runs setup followed by preflight against the pinned commit. A matching GitHub PR or merge group event pins its own base. The base planner supplies advisory content checks. Unknown contexts and unavailable classifications retain full validation. No additional checks are skipped.
- Setup checks the dependency stamp and npm tree, reuses a healthy installation and probes both Chromium launches. Missing downloads may be installed. Missing system libraries need authorized installation outside this command. Never run setup against another active job in the same checkout.
- For local feedback on a feature branch use `-- --quick` with installed dependencies or `-- --vpi` for focused integration checks. Neither produces full evidence. A local pass does not establish PR acceptance.

## Connector-only route

Without a runtime, report local checks as unavailable. For an authorized prototype push only, put the exact line `Prototype-Validation: hosted` in the tip commit trailer. Verify the Prototype preflight run for that SHA and the successful Browser-free prototype checks job. A skipped, missing, cancelled or unsuccessful job is incomplete. For PRs verify the required PR acceptance job and mandatory results on the current candidate and base. CI experiments require a runtime-backed checkout for local validation before publication. Never substitute a prototype push or receipt.

## Evidence and rollback

The owner agreed to routing scenarios in chat on 2026-12-27. Run `node --test tests/ci-validate.test.js` for route selection, event matching, dirty and stale guards, missing tools, focused modes, failure propagation and target policy parity using disposable Git history. The mandatory test:quality CI wildcard selects this suite after #642. Real hosted checks remain due at production integration. To roll back use the original commands directly. No workflow or acceptance policy depends on this wrapper.
