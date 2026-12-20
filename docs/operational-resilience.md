# Operational resilience and performance budgets — Phase 4 (#418)

## Scope and execution

The six component drafts extend Phase 3 with isolated regression evidence. Run the consolidated **PR acceptance checks** on every pull request and merge group; the aggregate **PR acceptance** must pass. No local execution, staging, deployment, physical camera, live D1 or production data is required. Existing job dependencies and scanners are unchanged. The current offline job runs all recovery cases on Playwright Chromium. The component runs recorded below also ran the scale journey on Firefox and WebKit. The advisory protected-code audit added on main is preserved.

Original component base: `5694e5ae24eb21c1bf55a28b5672a86885dab8f2`. Integration target at preparation: `ea6fffcb4930805e48b6e3b1ef8f2b201b189bfb`. Component results are historical, not substitutes for the final candidate's hosted gate. The [diagnostic baseline](https://github.com/swanjohn99/aslVideoEval/actions/runs/49893483291) passed 23 jobs; 121 baseline, 50 quality fixtures, 118 functional, 16 coverage fixtures, 5 mutation, 7 media, 4 offline, 2 classroom and 1 accessibility tests were reported. The baseline was a dispatch against HEAD^, not a final PR run. Runner in the budget job: Linux, Node v22.23.5, 4 logical CPUs, 16,759,431,168 bytes RAM; timing varies by runner.

| Component / mandatory command | Candidate SHA | Hosted run / focused job | Reported focused job passes |
| --- | --- | --- | ---: |
| A [#433](https://github.com/swanjohn99/aslVideoEval/pull/433) storage, npm run test:sync:browser | `87040a7223f2c428e2caa859a6ac2978419ddd1f` | [run](https://github.com/swanjohn99/aslVideoEval/actions/runs/49894822260) / [offline](https://github.com/swanjohn99/aslVideoEval/actions/runs/49894822260/job/153765114076) | 6 |
| B [#434](https://github.com/swanjohn99/aslVideoEval/pull/434) network, npm run test:functional | `1767bdc7c0eb2d47165a2ea2278ee7b5db76e7db` | [run](https://github.com/swanjohn99/aslVideoEval/actions/runs/49897795758) / [functional](https://github.com/swanjohn99/aslVideoEval/actions/runs/49897795758/job/153775926325) | 122 |
| C [#435](https://github.com/swanjohn99/aslVideoEval/pull/435) sessions, npm run test:sync:browser | `fde50db0ad5b16750306770a84844e81af455284` | [run](https://github.com/swanjohn99/aslVideoEval/actions/runs/49896776103) / [offline](https://github.com/swanjohn99/aslVideoEval/actions/runs/49896776103/job/153772168353) | 6 |
| D [#432](https://github.com/swanjohn99/aslVideoEval/pull/432) budgets, npm run test:functional | `209d390a6bc93bb4645eb595a4b14e65a50b5b0a` | [run](https://github.com/swanjohn99/aslVideoEval/actions/runs/49895681453) / [functional](https://github.com/swanjohn99/aslVideoEval/actions/runs/49895681453/job/153768177733) | 125 |
| E [#437](https://github.com/swanjohn99/aslVideoEval/pull/437) media, npm run test:media:lifecycle | `cc8facd028340796302747e1f31ead0796f66011` | [run](https://github.com/swanjohn99/aslVideoEval/actions/runs/49898074332) / [media](https://github.com/swanjohn99/aslVideoEval/actions/runs/49898074332/job/153776946536) | 8 |
| F [#436](https://github.com/swanjohn99/aslVideoEval/pull/436) scale, npm run test:sync:browser | `a73dca84cc6ab37bc175218fb4211f4d8c0dbce3` | [run](https://github.com/swanjohn99/aslVideoEval/actions/runs/49897266678) / [offline](https://github.com/swanjohn99/aslVideoEval/actions/runs/49897266678/job/153773986275) | 7 |

All six component runs had 23 successful jobs, zero failed/skipped/cancelled jobs; focused logs report zero failed/skipped/cancelled tests. Counts include existing cases and must not be added together as unique tests. See each run's artifacts and component review for detailed evidence. The integration PR must record exact candidate/base/tested checkout, job and artifact links, counts and independent verdict separately.

## Fault and recovery scenarios

- [Storage](../tests/functional-sync/browser/storage-recovery.test.js): accepted writing followed by simulated quota exhaustion or native IndexedDB transaction abort, visible local draft status, atomic receipt rollback, two fresh loads, newer private draft survives and no duplicate submission. Does not certify physical disk failure or power loss.
- [Network](../tests/functional-sync/network-retry.test.js): controlled lost acknowledgement, transient 503, reconnect, stable request identity, no duplicate SQLite writes, actual isolated Worker authorization after teacher removal; 403 pauses retained checkpoint. Legacy quiz replay preserves original prompt; protected content comparison checks prompt change. No live D1/network throughput.
- [Sessions](../tests/functional-sync/browser/sessions.test.js): actual queued Web Lock, owner page closure, frozen save handoff, out-of-order receipt after second page saves newer answers and changes store account, durable revision/account isolation. Not full authentication/sign-out or every Studio entrypoint.
- [Media](../tests/media-functional/resources.test.js): three cycles on persistent DOM with synthetic capture, two shared cached players, navigation away and manager disposal; tracks, timers, unload and error listeners, subscriptions and owned status nodes are checked. Exactly six URLs acquired and revoked in acquisition order. No noisy heap threshold; not a physical-device, cryptographic grant or full routing test.
- [Scale](../tests/functional-sync/browser/scale.test.js): synthetic class with 10 units and 300 written assignments, three accounts, deliberate interruption before acceptance, keyboard focus/retry, accessible names, restored draft and accepted response with no automatic replay. Headless Chromium on Linux, with historical Firefox and WebKit results below. No screen reader or mobile certification.

## Deterministic budgets

The real Classes adapter, codec, controlled transport and migrated SQLite execute three fresh samples each at 1 and 30 classes, one published assignment per class. The 30-class case comes from [Classes storage design](classes-per-class-storage.md); neither size is a production percentile. The fixture preserves accepted student work on edit. Let N be the number of classes.

| Operation | Requests exact | SQL statements maximum | Class document reads / writes exact | Response body cap (bytes) | Request body cap (bytes) |
| --- | ---: | ---: | --- | ---: | ---: |
| Startup | N+1 | N+3 | N / 0 | 128+640N | 0 |
| Unchanged refresh | 1 | 3 | 0 / 0 | 128+160N | 0 |
| Favorite edit | 1 | 2 | 0 / 1 | 160 | 1024 |

[Measured hosted samples](https://github.com/swanjohn99/aslVideoEval/actions/runs/49895681453/job/153768177733) were structurally identical across all three samples per size:

| Classes / phase | Requests / SQL / reads / writes | Download / upload bytes | Elapsed samples (ms; advisory) |
| --- | --- | --- | --- |
| 1 startup | 2 / 4 / 1 / 0 | 723 / 0 | 16.29, 5.39, 4.31 |
| 1 refresh | 1 / 3 / 0 / 0 | 288 / 0 | 3.03, 2.17, 1.74 |
| 1 edit | 1 / 2 / 0 / 1 | 115 / 850 | 26.50, 12.83, 9.50 |
| 30 startup | 31 / 33 / 30 / 0 | 17774 / 0 | 49.81, 48.63, 41.53 |
| 30 refresh | 1 / 3 / 0 / 0 | 4658 / 0 | 4.40, 4.12, 3.35 |
| 30 edit | 1 / 2 / 0 / 1 | 115 / 850 | 17.02, 14.35, 12.12 |

These are fixture-specific body bytes and SQLite statement counts, not live billing, network latency, headers, release checks or total page cost. Timing and heap measurements remain advisory; no timing threshold or additional stress job was introduced. Do not relax structural budgets without explicit owner review.

[Scale measurements](https://github.com/swanjohn99/aslVideoEval/actions/runs/49897266678/job/153773986275):

| Engine | Compressed student projection bytes | Projection samples (ms; advisory) |
| --- | ---: | --- |
| Chromium 156.0.8078.4 | 16473 | 93.1, 32.6, 30.4 |
| Firefox 157.0 | 16395 | 82, 66, 61 |
| WebKit 27.2 | 17364 | 71, 45, 53 |

All reported IndexedDB, compression/decompression and locks available. Optional Windows Firefox debug timed out at newPage during axe analysis (component F report); no retries or skips were introduced.

## Adverse evidence and handoff

The disposable [probe run](https://github.com/swanjohn99/aslVideoEval/actions/runs/49897179566) intentionally failed the aggregate gate (15 successful and 8 failed jobs). [Functional logs](https://github.com/swanjohn99/aslVideoEval/actions/runs/49897179566/job/153773670692) show lost request identity fails both replay cases and an extra refresh request fails all six budget samples; [offline logs](https://github.com/swanjohn99/aslVideoEval/actions/runs/49897179566/job/153773670713) show stale revision rollback fails the native receipt and two-page assertions. Never integrate probe changes. The first budget component run failed coverage at classes-adapter.js line 53; the corrected test includes accepted student work and passes coverage. These are test/probe findings, not newly confirmed production defects.

Risk-ranked gaps for Phase 5 (see [coverage matrix](functional-coverage-matrix.md) and [debt register](technical-debt-register.md)): P0 written teacher feedback UI and repeated linked Library refresh after split; P1 archive membership race/account import, OPFS and media grant expiry/revocation, full sign-out and device/browser accessibility; P2 complete Studio navigation/release recovery and legacy migration replay. Investigate shared save/retry identity, authorization/receipt boundaries, document fanout and media ownership only with reproducible evidence; no speculative architecture changes. The live Studio tabs exception and shared headed/headless launcher migration remain deferred. The full independent observer verdict and combined hosted result must be attached to the integration PR; this document does not claim either has happened.

Branch readback confirms main requires the named PR acceptance check; the full protection API was inaccessible to the connector. Earlier issue comment reports strict protection including administrators and no listed bypass. No protection edits, deployment, or staging tests.
