# Evaluation Library wiring pilot (#659)

The owner approved the testing scenarios in the #640 orchestration conversation on December 27, 2026. The rapid acceptance manifest reuses the #652 runner and outcome IDs. The existing fixtures job discovers the new test file. No prototype startup step is added.

## Reproduction and observations

Use Node 22. Install tooling dependencies in the CI ticket checkout and production dependencies in a clean, detached application worktree. The two worktrees need independent installations. From the tooling root:

```sh
node scripts/ci-wiring-audit.mjs <pinned-application-checkout> <audit.json>
node scripts/ci-wiring-probe.mjs <pinned-application-checkout> <mutations.json>
node --test tests/ci-wiring.test.js
```

The audit command replays the issue's fixed 33-file inventory. It reports every missing path, process status, timed-out or skipped test and elapsed duration. Its fixed comparison inventory is separate from discovery in the #652 runner. New criterion mappings use the same manifest and existing test discovery. A missing mapping stays unresolved. The rapid runner reports unmatched paths, and the #648 observer remains available for conservative related-suite recommendations when a graph is incomplete. Neither report changes acceptance.

Application snapshot `aac40b436eb15bffaaa98a85789f6e03a53402d1`, tooling base `1f0c7523`, Windows x64, Node 22.24.0. All 33 files resolved and emitted 163 tests in each run. Setup takes minutes on this host and is excluded. No OS caches were cleared. Other local validation was active during measurement.

| Sample | Elapsed | Passed | Failed |
| --- | ---: | ---: | ---: |
| First execution | 23.218 s | 159 | 4 |
| Warm 1 | 15.802 s | 158 | 5 |
| Warm 2 | 16.666 s | 158 | 5 |
| Warm 3 | 11.778 s | 159 | 4 |

The warm durations have a 15.802 s median and 16.666 s observed p95 with n=3. Zero skips or cancellations. This is a timing observation for a failing suite. The observed failures included Classes authorization, ZIP import in Class Library and a Studio seeker markup assertion. The audit at `449ec4bd` used Node 24 and a retrieved source subset. Different runtime, revision, checkout and machine load prevent an apples-to-apples comparison.

## Behavior and negative controls

The browserless fixture parses production templates with LinkeDOM, mounts the full Evaluation and Teaching Library controllers, and uses the production response adapter. TypeScript parses the top-level app declarations so the Studio callbacks run verbatim with an explicit dependency boundary. Missing declarations fail. Media, dialog primitives, navigation history and persisting the candidate record are simulated. The save assertion independently reads the synthetic persistent store and verifies the attached asset, public note and write count. Review writes are counted independently. The tests exercise first click, cancel, a late selection, a locked marker, normal reopen, retry and a pending response.

The probe loads the mutation into only the requested test process. Each mutation substitutes one audited anchor, runs the scoped named test and requires an assertion failure at the expected outcome. Setup problems, timeouts, skips and missing anchors fail the probe. Green runs bracket the mutations and Git checks pin the application input throughout. The source checkout is never written. On current prototype the seven Library mutations failed at the expected first-click assertion, including both formerly missed Studio callbacks. The eighth mutation disabled Authoring Back after a permitted history traversal and failed the parent-restoration assertion. All six unmodified scenarios passed before and after, taking 8.766 s and 13.394 s. These two runs do not establish a warm budget. In a separate simulated reviewed-manifest run, the #652 runner reported all six #659 criteria passing and kept the overall report incomplete because eight tooling paths were unmapped.

## Scope and activation

The six mapped browserless outcomes use synthetic data. Save/attach, guard behavior, pending behavior, reopen/retry and Authoring Back prove only their simulated controller and storage boundaries. **Full browserless product outcomes established against the audit's 125 top-level rule bullets: 0/125.** The six scenarios overlap mixed rules, and the pilot does not provide one-to-one rule coverage. The other 125 rule-level outcomes remain unverified at the full-outcome level here. The audit's 50 primarily browserless, 61 mixed and 14 browser-dependent categories describe potential reach. Neither those categories nor execution counts are line, branch or mutation coverage.

Native coverage still includes pointer interception, focus restoration, multi-host routing, dialog stacking, media, IndexedDB durability, multi-tab ownership and offline recovery. The fixture's direct mount covers the shared Evaluation controller in a representative host. It does not reproduce the reported live #629 failure or establish multi-host equivalence. Interrupted opening and stale inner-visible/outer-closed recovery remain for separate host-specific validation. Keep actual quiz and navigation journeys in the #652 pilot and their existing native suites.

Retire the report-only command by removing the #659 manifest and tooling after review. Any future rollout needs reviewed test mappings, a clean baseline, native parity, overlap against full runs and measured time on a quieter host. A locked dev-only DOM dependency belongs to this experiment and should be reviewed before a production port. No production acceptance receipt is generated.

## Test dependency maintenance

The browserless fixture uses LinkeDOM 0.18.15. Its declared HTML parser range still resolves the older DOM utilities, so a LinkeDOM-only override selects htmlparser2 12.0.0. The resulting lockfile uses css-what 8.1.0 and domutils 4.1.2. The repository dependency scan remains in force. Recheck the override when LinkeDOM supports a patched parser directly.

The December 28, 2026 Windows check found no new dependency advisories against main at `6a5798d4`. The unchanged six-case wiring suite passed. [css-what advisory](https://github.com/advisories/GHSA-2xp8-p559-r942) [domutils advisory](https://github.com/advisories/GHSA-42h4-gpjh-8xhf)
