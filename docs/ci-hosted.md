# Hosted runner experiments (#647)

Only the PR acceptance workflow gains concurrency control. Updated pushes to one PR share a key. Other PRs have different numbers and manual and merge-group runs use their event and unique run ID. The required gate still needs all results. Cancellation cannot supply a pass. Remove the workflow concurrency block to roll back. Before production adoption confirm that two pushes cancel only the older run while a different PR and merge group continue.

## Static setup and browser scheduling

Historical run 52127960988, attempt one, used 194 seconds across eight static scanner jobs. Their longest job took 35 seconds. Using the longest setup per bin and summing the remaining steps gives these estimates in seconds.

| Bins | Runner sum | Longest bin |
| --- | ---: | ---: |
| 4 | 152 | 42 |
| 2 | 127 | 64 |
| 1 | 114 | 114 |

These estimates omit contention and queue changes. Keep all eight jobs until a hosted benchmark confirms a net benefit. To reproduce, filter the #642 attempt's groups to names starting with `Static analysis (`, then call `benchmark(groups, width)` from scripts/ci-hosted.mjs. Outputs use milliseconds. For a trial, pass a scanner callback that streams stdout and stderr and returns the process exit code to runGroup. A failed scanner leaves siblings running and fails the group.

Use balance separately per suite and replay context with stable ordered unit IDs and historical durations. Keep dependent steps together as one unit. Missing timings use unit cost and ties follow inventory order. This remains a model. No browser command, original replay, workflow matrix or cache changes are activated.

The sample lacks npm cache-hit telemetry and per-test browser timings. Keep current npm download caching. Measure cold and warm install and launch before considering Playwright reuse keyed by OS, architecture and pinned browser version. Never cache credentials, writable profiles or application state. Compare flakes, missed results and runner minutes with the unchanged inventory before enabling any sharding.
