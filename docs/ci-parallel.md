# Opt-in preflight scheduling (#643)

Use Node 22.13 or newer on the Node 22 line (tested on 22.24) for built-in SQLite file locking. Run `npm run preflight:setup` in a clean worktree with its own locked dependencies. Run `npm run preflight -- --parallel` for a diagnostic run without a receipt. Omit the flag for serial execution. Prototype, quick and focused VPI checks cannot opt in. Keep production adoption separate.

Only the lint/architecture and static scanner groups are allowed to overlap. Each retains command order and separate logs under `test-results/preflight/parallel-<pid>`. Each candidate command has its own temporary directory. A maximum of two groups requires four logical CPUs and 6 GiB free memory at scheduling time. This is a conservative admission limit, not a hard memory cap. All other groups including browser, coverage, nested Node workers, build and mutation reserve the whole run. They retain the existing isolated test accounts, storage, ports and browser profiles. Original replay follows candidate completion with its own disposable checkout and installation.

Setup, full and VPI commands use one OS-managed exclusive lock on `~/.asl-preflight.lock` across worktrees sharing a local home. This serializes competing runs, including the dependency installer. A busy runner waits. On interruption the scheduler drains started commands and refuses new ones. A dead process releases its lock without a timeout or PID-based cleanup. Never delete the lock while a run is active. After a forced process kill, inspect any orphan child or temp directory before restarting. Different OS accounts, raw npm commands and independent runners do not participate. Keep one runner account and avoid manual installs in active checkouts.

## Evidence and remaining work

The owner agreed in chat on 2026-12-27 to synthetic tests covering parity, failure, low capacity, interrupted leases and recovery. Run `node --test tests/ci-parallel.test.js`. The tests compare the actual workflow inventory with synthetic command results and exercise separate processes in temporary folders. The shared test:quality selection belongs to the roadmap integration.

A five-command synthetic workload (two pairs of 50 ms waits and one exclusive 50 ms wait) on Windows at 559be7a9 plus these edits took median 455 ms serial and 243 ms with two slots over five trials each. Peak process RSS reached 41,900 and 42,016 KiB respectively in the same process. No failures in ten trials. The host reported eight CPUs and only 1.36 GiB free so automatic selection would stay serial. Forced widths here measure the scheduler only.

Before considering a default change, compare repeated real runs of both commands against the same clean candidate and base on a suitably provisioned host. Compare all job results, replay, peak process-tree memory, failures and wall times. No browser throughput or production speedup is established.

## Windows RED–GREEN runner

The structured Node test reporter loads by file URL, including when the workflow copies the runner outside the repository. npm dependencies still install from each proof revision's lockfile. On Windows, a direct runner invocation locates the npm CLI beside Node or on PATH. Use the npm-provided CLI path when available. Browser proof setup runs the revision's locked Playwright CLI directly. Linux retains installation of Chromium system dependencies, while Windows uses the host browser prerequisites.

On Windows with Node 22.24.0, the unchanged harness passed all five tests with and without npm supplying its CLI path. A disposable Chromium proof verified the expected RED failure and GREEN success in separate worktrees. This fix addresses the runner portability failure from the full preflight comparison. The prototype mock imports, line endings, TypeScript scope paths and full-suite browser stalls are separate findings. Production acceptance uses the runner from the trusted base where available, so that base needs the reviewed fix before relying on it.

## Windows fixture and scanner paths

Prototype workflow fixtures pass the mocked API preload as a file URL so Node can import it on Windows. The original-test exception fixture sets LF behavior in its disposable repository and still asserts exact bytes. The TypeScript scanner reports scope paths with forward slashes, matching the path format used for its diagnostics and Git comparisons.

The focused Windows run covered prototype refresh and sync, the original-test exception overlay, the absolute module boundaries and the scheduling caller checks. It went from eight failing cases before the fixes to all thirteen cases passing afterward. Existing assertions and test selection are unchanged.
