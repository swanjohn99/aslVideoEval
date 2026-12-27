# CI timing and rollout plan (#640, #642)

Run `node scripts/ci-timing.mjs 52127960988 code report.json` with read-only GitHub CLI access. Replace the run ID and category (docs, help, mixed, code, vpi or prototype). Supply prior report filenames after the output, oldest first. Compare the new sample with the previous p95 after five prior observations. The rolling window covers 30 runs. Timing never changes acceptance. Omit the command to stop collection.

For local data pass a JSON file instead of a run ID. Supply a unique numeric id, head_sha, base_sha, policy (commit), measured wallMs and preflight checks keyed by group with passed and durationMs. Do not use the sum of durations as wall time. The report discards arbitrary fields. Use only synthetic data and public group names. Store artifacts outside Git.

Hosted wall time runs from creation to last completion, including retry delays. Runner time sums job intervals across attempts, including overlapping work. It is not billing data. Failed runs count toward observed latency. Cancelled and incomplete runs remain in the artifact but outside percentiles. Queue and setup durations are partial when timestamps or recognizable setup steps are absent. Unknown base or policy means attribution is incomplete. Never use such samples to claim a policy improvement.

The first historical code sample, [run 52127960988](https://github.com/swanjohn99/aslVideoEval/actions/runs/52127960988), took 764 seconds wall and 2564 runner seconds across two attempts (2297 plus 267). The retry returned 32 already completed jobs under new IDs. Jobs completed before their retry creation time contribute zero additional runner or setup time. No heavy work was avoided on the last attempt. The run API omitted the base. This is a collection smoke test. Comparable before and after samples across all six categories remain due.

## Approved scenarios

The owner approved this matrix in the orchestration conversation on 2026-12-27. New Node tests under tests/ci-*.test.js run through the unconditional test:quality fixtures group. Existing foundation coverage checks registration and experimental receipt isolation. These additional checks cover the gaps below. No existing test edits, acceptance skips or production activation are approved.

| Ticket | Automated scenario and expected result | Local evidence |
| --- | --- | --- |
| 641 | Git and runtime fixtures keep uncertain routes full and report missing executors | [5 focused checks passed](ci-validate.md) |
| 642 | Overlap, retries, pagination and missing jobs yield distinct wall and runner totals with incomplete samples excluded | [4 focused checks passed](ci-timing.md) |
| 643 | Concurrent, interrupted and serial runs preserve mandatory inventory and limits | [4 focused checks passed](ci-parallel.md) |
| 644 | Forged, stale and partial evidence cannot authorize reuse | [6 focused checks passed](ci-evidence.md) |
| 645 | Disposable repositories preserve queued commits through conflicts, freeze and recovery | [3 focused checks passed](ci-batch.md) |
| 646 | Disposable milestone replay exposes incompatible overlays and stale tips | [2 focused checks passed](ci-milestone.md) |
| 647 | Separate PR cancellation and complete shard inventories survive missing timing and failures | [3 focused checks passed](ci-hosted.md) |
| 648 | Full execution exposes prediction misses and invalid cache keys | [3 focused checks passed](ci-impact.md) |
| 649 | Offline, expired and duplicate requests keep hosted fallback | [3 focused checks passed](ci-worker.md) |

Compare real hosted runs separately after review. Keep Mac installation, production rollout and live acceptance outside these experiments. No UI or classroom state is involved.

These results cover local scenarios only, including the separate rerun test. The batch and worker pilots use simulations. Hosted measurements, a trusted result provider, live cancellation and a production port remain unverified. Keep acceptance and deployment decisions independent of this table.
