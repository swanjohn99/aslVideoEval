# Browser acceptance timing for [#570](https://github.com/swanjohn99/aslVideoEval/issues/570)

**Keep all current checks.** The biggest repeatable cost in the local browser job is the mapping verifier. It reruns five files that other commands already execute. The full hosted run below finished with original browser replay, so reducing candidate work alone would have left the last job unchanged at the observed start times.

## Hosted elapsed time

The [full run on 3de797ad](https://github.com/swanjohn99/aslVideoEval/actions/runs/51680149324) took **4 min 53 s** from creation to completion. The table uses GitHub job start and finish timestamps in UTC. Jobs ran concurrently.

| Job | Start | Finish | Elapsed |
| --- | --- | --- | ---: |
| [Candidate browser](https://github.com/swanjohn99/aslVideoEval/actions/runs/51680149324/job/159753435812) | 22:41:48 | 22:44:52 | 184 s |
| [Candidate offline](https://github.com/swanjohn99/aslVideoEval/actions/runs/51680149324/job/159753435998) | 22:42:14 | 22:44:50 | 156 s |
| [Original offline](https://github.com/swanjohn99/aslVideoEval/actions/runs/51680149324/job/159753436089) | 22:42:37 | 22:45:14 | 157 s |
| [Original browser](https://github.com/swanjohn99/aslVideoEval/actions/runs/51680149324/job/159753436103) | 22:42:30 | 22:46:12 | 222 s |
| [PR acceptance](https://github.com/swanjohn99/aslVideoEval/actions/runs/51680149324/job/159755432267) | 22:46:19 | 22:46:22 | 3 s |

Sequential candidate browser steps included Chromium setup (15 s), caption layout (1 s), Slide Recorder installation and tests (14 s), multi-tab workspace ownership (19 s), browser mappings (60 s) and accumulated regression proofs (20 s). The original browser job started 42 s after its candidate counterpart and finished 80 s later. One run cannot predict scheduling or separate the cost of each original command.

Three subsequent runs used verified local receipts. GitHub elapsed time was [25 s](https://github.com/swanjohn99/aslVideoEval/actions/runs/51686579366), [25 s](https://github.com/swanjohn99/aslVideoEval/actions/runs/51688815973) and [38 s](https://github.com/swanjohn99/aslVideoEval/actions/runs/51692738724). These durations exclude local validation. No change in test selection or measured speedup is claimed.

## Local preflight

The following are seconds from three passing Node 22.24.0 preflights on macOS arm64. The total sums the 17 job durations in each receipt. The browser job includes its mapping step. Original replay runs its own copy of the mapping command. These revisions differ in test inventory and RED–GREEN work.

| PR and head | All jobs | Candidate browser | Candidate offline | Candidate mappings | Original mappings |
| --- | ---: | ---: | ---: | ---: | ---: |
| [#599](https://github.com/swanjohn99/aslVideoEval/pull/599) `d2a19e80` | 548.4 | 98.0 | 68.8 | 37.8 | 36.7 |
| [#600](https://github.com/swanjohn99/aslVideoEval/pull/600) `216035fe` | 519.6 | 98.0 | 63.4 | 38.4 | 38.2 |
| [#601](https://github.com/swanjohn99/aslVideoEval/pull/601) `cf18fd78` | 516.6 | 97.0 | 67.9 | 37.8 | 37.7 |

On #601 the [mapping runner](../scripts/coverage/browser-behaviors.mjs) executed the following files serially. Times come from each file's TAP duration in the candidate mapping log. Each file is launched again by an independent suite command, in some cases concurrently with other files.

| File | Other selection | Mapping run |
| --- | --- | ---: |
| `evaluation-reconcile-offline-rollout.test.js` | Offline recovery | 10.19 s |
| `library-embedded-authoring.test.js` | Offline recovery | 9.61 s |
| `authoring-quizzes-cutover.test.js` | Offline recovery | 7.44 s |
| `590-replaced-instruction.test.js` | Accumulated RED–GREEN proofs | 6.48 s |
| `classes-embedded-authoring.test.js` | Offline recovery | 3.70 s |

## Samples worth keeping

- **Large class.** On #601 the [300-assignment keyboard recovery test](../tests/functional-sync/browser/scale.test.js) took 3.18 s. Its three logged projection samples took 24.7, 15.3 and 14.2 ms. Each account exercises interrupted submission, reopened drafts and retry. Projection timings alone cannot estimate the cost of removing an account.
- **Authoring.** On `2fd421d7`, one Playwright API trace of [the embedded Authoring test](../tests/functional-sync/browser/evaluation-reconcile-offline-rollout.test.js) showed 109, 89 and 84 ms from each edit click through the post-close cleanup check. Repetition tests inert state, player release and absence of transition requests.
- **Captions.** On the same revision, three screenshot calls in [caption layout](../scripts/test-caption-layout.cjs) took 22, 11 and 23 ms. Keep the bounds assertions and images. The entire caption command took 0.48–0.50 s in the three local preflights.

To repeat the measurements, run full preflight on a clean commit, then inspect `test-results/preflight/receipt.json`, the mapping logs and the offline TAP log. For individual Playwright calls, compare matching start and success timestamps from these local diagnostics. Debug logging can affect timings.

```sh
DEBUG=pw:api npm run test:captions
DEBUG=pw:api node --test --test-name-pattern='Embedded Authoring measures' tests/functional-sync/browser/evaluation-reconcile-offline-rollout.test.js
```

## Decision before changing selection

The current verifier requires complete passing output for each mapped file and exactly one pass for every named proof. A combined job status or a name found anywhere in a merged log cannot establish that correspondence. The four offline files also run in a separate hosted job. Reuse would require trustworthy file-level results for the exact revision, explicit rejection of missing, duplicate, skipped or incomplete results, and retention of [source classification validation](../scripts/coverage/browser-only.mjs).

If a separate owner-reviewed experiment goes ahead, compare the same revision with and without candidate replay, measure both local elapsed time and hosted job finish times, and keep original replay independent. Include a negative test for a same-named pass from the wrong file. Leave the current commands intact until equivalence and savings are demonstrated.
