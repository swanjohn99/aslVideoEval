# Offline Chromium investigation for #683

All times are seconds. Setup starts at checkout. npm ends at the Playwright command and includes intervening checks. Browser install ends at TAP start. TAP includes teardown through summary or cancellation. Percentiles are nearest rank across completed tests. Cancelled rows are censored. GitHub job logs do not isolate queue time, in-test build, launch or teardown. No separate application build step ran.

| Job | Completed | Setup | npm | Browser install | TAP | p50 | p95 | Max | Sum of tests |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| [681 original cancelled](https://github.com/swanjohn99/aslVideoEval/actions/runs/52607329744/job/162788537018) | 77 | 8.9 | 11.1 | 19.9 | 1171.1 | 9.7 | 27.0 | 40.8 | 841.8 |
| [670 candidate cancelled](https://github.com/swanjohn99/aslVideoEval/actions/runs/52609849476/job/162797138269) | 28 | 3.4 | 4.4 | 27.3 | 875.5 | 4.8 | 18.0 | 22.3 | 219.2 |
| [670 original](https://github.com/swanjohn99/aslVideoEval/actions/runs/52609849476/job/162797138507) | 96 | 8.2 | 5.6 | 19.8 | 398.4 | 11.8 | 25.7 | 35.6 | 1124.7 |
| [681 candidate](https://github.com/swanjohn99/aslVideoEval/actions/runs/52614343667/job/162898696731) | 96 | 5.8 | 9.8 | 26.0 | 372.0 | 10.5 | 25.2 | 32.3 | 1054.2 |
| [681 original](https://github.com/swanjohn99/aslVideoEval/actions/runs/52614343667/job/162898616433) | 96 | 5.3 | 8.0 | 14.6 | 345.1 | 9.3 | 26.0 | 40.8 | 985.0 |
| [670 candidate rerun](https://github.com/swanjohn99/aslVideoEval/actions/runs/52609849476/job/162807044003) | 96 | 4.0 | 4.2 | 13.2 | 366.1 | 9.9 | 26.2 | 41.2 | 1035.4 |

The two cancellations followed 832 and 794 seconds of silence after #77 and #28. The next names in passing logs use the Studio video helper and classroomBrowser. Parallel TAP can buffer output. Neither is a proven culprit. The two workflow limits are 20 and 15 minutes including installation. Windows previously required manual intervention in evaluation-reconcile-offline-rollout after sleep. That file uses the same classroom fixture. Each test can already specify up to 240 seconds. Cleanup awaits each context, browser, server and temporary directory in sequence. An unresolved or rejected close can prevent later cleanup.

## Coverage and owner agreement

- Preserve candidate and base-owned replay separately. Both call test:sync:browser but original replay restores trusted tests. Retain all 45 files, 96 current tests, and default discovery of future cases. Preserve full preflight scheduling, original integrity, receipts, prototype and deployment behavior.
- Keep real browsers for service workers, IndexedDB, OPFS, media, keyboard, layout, navigation and offline recovery. No proven redundant assertions. Evaluate pure fixture preparation outside Chromium only after timing it.
- New isolated runner tests should verify automatic names and timings, progress during a stalled body or teardown, failure propagation, cleanup including grandchildren, interrupt handling, discovery, no duplicates, headed/verbose independence and command parity.
- Measure isolated file groups with separate profiles, temp roots and dynamic ports. Passing runs consumed 985–1125 cumulative test seconds. At unchanged costs a 180-second target requires at least 6–7 concurrent slots. Benchmark capped concurrency before changing scheduling. Do not share writable state or remove checks.
- Compare three baseline and three candidate runs on the same host and revision. Keep hosted acceptance independent. The owner approved the bounded runner, separate tests and setup/teardown edits to the two helpers in the #683 conversation on December 29, 2026.


## File totals across the four completed jobs

Seconds summed from TAP test durations, excluding file startup. Test names and order match across all four successful jobs. Names were matched to source declarations including parameterized titles. No individual test time can be attributed to unreported work on cancelled jobs.

| File | #670 original | #681 candidate | #681 original | #670 candidate |
|---|---:|---:|---:|---:|
| archive-import.test.js | 7.8 | 7.1 | 5.9 | 6.3 |
| archive-streaming-playback.test.js | 9.9 | 8.6 | 7.5 | 7.8 |
| assignment-lifecycle-631.test.js | 104.1 | 94.1 | 87.5 | 89.1 |
| authoring-history.test.js | 0.5 | 0.5 | 0.9 | 0.5 |
| authoring-quizzes-cutover.test.js | 19.4 | 22.2 | 18.8 | 17.4 |
| authoring-return.test.js | 0.4 | 0.5 | 0.4 | 0.5 |
| authoring-rich-text-video.test.js | 12.8 | 12.3 | 12 | 10.4 |
| caption-responsive.test.js | 10.2 | 8.6 | 5 | 4.6 |
| classes-embedded-authoring.test.js | 12.8 | 13.1 | 12.5 | 16 |
| dialog-navigation-550.test.js | 26.2 | 23.9 | 25.8 | 26.9 |
| dialog-retry.test.js | 66.8 | 60.6 | 54.3 | 59 |
| evaluation-reconcile-offline-rollout.test.js | 29.1 | 31.7 | 28.2 | 29.4 |
| feedback-keyboard.test.js | 21.8 | 22.4 | 19.8 | 21.1 |
| indexed-recovery.test.js | 2 | 2.7 | 2.3 | 2.4 |
| instructional-ownership.test.js | 30.6 | 28.8 | 28.3 | 29 |
| library-copy-activity.test.js | 9 | 9.6 | 8.6 | 8.9 |
| library-copy-launchers.test.js | 25.7 | 25.2 | 22.9 | 24.5 |
| library-copy-recovery.test.js | 16.2 | 12.8 | 12.2 | 12.2 |
| library-copy-video.test.js | 10.3 | 10.2 | 10.1 | 10.2 |
| library-embedded-authoring.test.js | 28.7 | 27.4 | 26 | 28.5 |
| library-instructional-patch-browser.test.js | 8.8 | 8.5 | 8.4 | 8.6 |
| library-lifecycle-e2e.test.js | 59.6 | 54 | 54.8 | 56.1 |
| library-live-copy.test.js | 14.1 | 12.6 | 12.5 | 13.4 |
| library-transfer-offline-e2e.test.js | 25.5 | 24.1 | 23.4 | 23.8 |
| membership-revocation.test.js | 12.7 | 11.9 | 11.2 | 12.1 |
| mp4-dedup.test.js | 4.5 | 4.4 | 4.3 | 3.8 |
| p2-media.test.js | 14.1 | 12.3 | 11.2 | 11.6 |
| pending-media-account.test.js | 6.8 | 6.2 | 5.8 | 6 |
| personal-archive-export.test.js | 22.4 | 21.1 | 19.1 | 20.5 |
| quiz-mode-sliding-panel.test.js | 27.6 | 28.3 | 26.2 | 26.2 |
| recorder-opfs.test.js | 5.4 | 5.1 | 4.6 | 5 |
| rich-text-pending-save-hosts.test.js | 1.9 | 2 | 1.4 | 1.5 |
| scale.test.js | 4.1 | 2.8 | 3.7 | 2.9 |
| sessions.test.js | 1.7 | 1.4 | 1.6 | 1.5 |
| storage-recovery.test.js | 1.6 | 1.6 | 1.6 | 1.7 |
| student-prefetch.test.js | 17.1 | 17.8 | 15.5 | 15.7 |
| studio-button-lifecycle-630.test.js | 62.4 | 55.7 | 49.6 | 54.5 |
| studio-navigation-lifecycle-630.test.js | 69.3 | 60.5 | 54.2 | 55.2 |
| studio-pending-media.test.js | 60.1 | 54.3 | 80.4 | 82.8 |
| studio-video.test.js | 52.1 | 46.7 | 35.5 | 39.5 |
| studio-viewers.test.js | 67.3 | 60.6 | 48.1 | 54.4 |
| video-journeys.test.js | 68.8 | 66.9 | 56.3 | 60.1 |
| viewer-occurrences-547.test.js | 30.9 | 28.7 | 23.1 | 26.5 |
| visual-dialogs-and-checkpoints.test.js | 21.8 | 22.9 | 22 | 24.7 |
| visual-layout-regression.test.js | 19.6 | 21.9 | 21.6 | 23 |

## Scheduling estimate

Using #670 original file totals to balance independent shards, then replaying the other three timing samples at three slots per runner, yields these optimistic suite times in seconds. The model assumes no startup overhead and no resource contention. It excludes checkout, dependency installation, queueing, workflow fan-out and replay. No change to production scheduling is implied.

| Shards | #681 candidate | #681 original | #670 candidate |
|---|---:|---:|---:|
| 1 | 352 | 329 | 346 |
| 2 | 177 | 170 | 179 |
| 3 | 120 | 117 | 121 |

Preserving the mandatory original lane means candidate sharding alone cannot reduce the whole gate below the original lane. Original replay checks out the base scripts and overlays candidate application files only. The new runner reaches that lane only once the trusted base contains it.

## Local investigation

The owner approved the isolated template and its tests in the same conversation. On Windows with Node 22.24.0, starting a fresh classroom server took 18.752, 17.516 and 21.601 seconds. Starting with a private copy of a closed D1 database took 3.703, 4.548 and 6.049 seconds including the copy. Creating the initial template took 12.891 seconds before shutdown. These are setup probes under load, separate from end-to-end suite timing.

The coordinator starts the current dev server with the usual UTC settings and login disabled, then awaits shutdown before workers start. Each classroom uses a separate directory, copy of D1, real migration check, Miniflare instance and browser. No sessions, R2 data, browser state or writable database files are shared. This relies on the pinned Miniflare D1 directory layout. A missing source fails the copy. Outside the supervisor each fixture still creates its own database. Run `node --test tests/ci-offline-template.test.js` to verify login, database isolation and missing-source failure.

The supervised pilot on the same Windows machine observed an 8.76-second Chromium close and two browser shutdowns that exceeded an initial ten-second ceiling in Evaluation and keyboard feedback. The supervisor reported both as failures. The new shutdown limit is 30 seconds, leaving test-specific deadlines intact. This demonstrates a slow local teardown and does not establish the cause of either hosted cancellation. [An additional original replay](https://github.com/swanjohn99/aslVideoEval/actions/runs/52607329744/job/162812298291) failed the revision guard before tests ran. [The candidate](https://github.com/swanjohn99/aslVideoEval/actions/runs/52607329744/job/162812299425) completed in 304.4 seconds.

## Local reproduction

Use Node 22, locked dependencies and Playwright Chromium. Run `node --test tests/ci-offline-runner.test.js tests/browser-launch.test.js tests/preflight.test.js tests/pr-test-inventory.test.js`, then `npm run test:sync:browser`. The existing HEADED and ASL_BROWSER_VERBOSE switches remain independent. For diagnostics on a subset, pass explicit paths after `node scripts/offline-runner.mjs node --test`. Only the unfiltered command is acceptance evidence.

The supervisor runs Node's normal test discovery. With more than three available CPUs and less than 1 GiB of free memory per available CPU at startup, it caps automatic concurrency at two workers, the width used for local Chromium measurements. This budget leaves 1 GiB for the coordinator and OS and 1 GiB for each of Node's default test workers. The earlier 2 GiB threshold let seven workers start on the eight-CPU Windows host. The run stopped after 418 seconds following test and shutdown timeouts. The regression in `tests/ci-offline-concurrency.test.js` covers that worker selection and the default when enough memory is available. A diagnostic command can set its own width. No worker count is increased.

Each worker reports its name and phase independently of buffered TAP. END includes teardown time through the next test or process exit. FILE includes module loading after preload. A heartbeat every 15 seconds includes resource types and the latest observed fixture operation. The supervisor allows 240 seconds for loading and for each test body, and 90 seconds for teardown. Explicit shorter test deadlines still apply. In the two-worker Windows run, Node's CLI timeout stopped the assignment lifecycle file after 240 seconds of cumulative work. The supervisor resets its deadline for each test. The suite stops after 13 minutes in CI or one hour locally. Timeouts and signals fail the command and terminate the owned process tree. No retry is performed.

The classroom and loopback fixtures report setup and teardown timings. Cleanup tries each stage even after earlier failures, with 30 seconds for browser shutdown and ten seconds for each other stage. Browser profiles, temporary state and server ports remain isolated. The supervisor owns the temporary directory so it can remove leftovers from a terminated worker. No application files or deployment commands change.

Existing 150 ms and 500 ms Library and Assignment polling delays wait between condition checks. Short evaluation delays include negative observation windows and idle preload. Replacing them requires distinct behavioral evidence and separate test approval. They do not explain gaps of over 13 minutes.

## Local proxy disconnect regression

A Windows keyboard feedback worker retained a loopback listener after its test body finished. The supervisor reported the test and failed the run after 90 seconds of teardown. The separate regression in `tests/ci-dev-proxy-disconnect.test.js` disconnects a local HTTP client before releasing a pending upstream response. The original proxy left that response locked. The corrected proxy cancels the abandoned response and starts server shutdown before draining client connections. Run it with `node --test tests/ci-dev-proxy-disconnect.test.js`.

## Windows full-suite validation

On Node 22.24.0 at `5d5aea5f`, the unfiltered command selected all 45 files and ran all 96 tests. The run took 1,594.3 seconds elapsed, with 1,517.0 seconds reported by TAP. It passed 94 tests and failed two. Archive streaming playback (#358) and the combined assignment lifecycle case (#631) each exceeded an existing 15-second Playwright navigation deadline. Dependency installation in the permanent checkout overlapped the start of the run. The Windows result does not establish what caused either navigation timeout.

The assignment lifecycle file completed in 369.1 seconds and reported the navigation failure along with the remaining cases. The prior two-worker run stopped that file after 240 seconds because Node's command-line timeout applied to the whole file. The corrected supervisor reported all cases without a supervisor timeout. Across the full run, per-test time through teardown was 22.1 seconds at the median, 74.6 seconds at the 95th percentile, and 132.5 seconds at the maximum. The slowest case exercised Classes quiz and checkpoint authoring, concurrent Evaluation and student view. The combined assignment lifecycle case was next at 123.2 seconds.

The two failures and the Browser Back case from the earlier diagnostic passed in a separate single-worker probe. A second unfiltered two-worker run at the same code revision with dependency installation complete passed all 96 tests without skips or cancellations. It took 1,071.9 seconds elapsed and 1,054.5 seconds in TAP. The median, 95th percentile and maximum through teardown were 16.5, 49.5 and 68.2 seconds. The slowest case was Library CRUD and read-only isolation (LIB-1). Both Windows runs exceeded the 13-minute hosted budget. Hosted runner performance remains unverified.

### Six-test comparison

On the same Windows machine, each run used two workers and the same six tests in `feedback-keyboard`, `studio-video` and `evaluation-reconcile-offline-rollout`. All six completed successfully in each run. The baseline used plain Node. The candidate used the supervisor at `5d5aea5f`. Measurements were taken at different times under variable host load. Times are seconds. TAP excludes the candidate's initial database preparation. Only the candidate has a recorded wall time including setup. The slowest test in every run was keyboard access to published feedback.

| Run | Baseline TAP | Candidate TAP | Candidate wall time | Baseline slowest | Candidate slowest |
|---|---:|---:|---:|---:|---:|
| 1 | 182.0 | 253.9 | 293.8 | 85.4 | 84.5 |
| 2 | 161.3 | 235.6 | 258.3 | 53.9 | 99.2 |
| 3 | 197.4 | 164.2 | 182.7 | 74.0 | 77.7 |

Median TAP duration increased from 182.0 to 235.6 seconds. Database preparation alone took 14.6 to 32.0 seconds. This sample shows no speedup. The three-minute goal applies to the full suite, which exceeded it on this machine. The candidate requires independent hosted measurements and comparison against the updated application after the prototype merge.
