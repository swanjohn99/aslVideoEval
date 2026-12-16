# Critical policy mutation pilot

This is the bounded equivalent-tool pilot requested by issue #416. StrykerJS was considered; the current need is seven reviewed policy mutations against existing JavaScript modules, so an exact-site runner using existing dependencies is sufficient. Broad operator discovery, large mutation campaigns and arbitrary mutation-score thresholds remain advisory follow-up work. The pilot is intentionally not a whole-application mutation score.

Run from the checkout root:

```powershell
node --test tests/mutation/policy.test.js tests/mutation/pilot.test.js
node tests/mutation/pilot.mjs test-results/mutation/report.json
```

The integrator owns root npm scripts and standalone PR/merge-group CI wiring. The proposed deterministic command executes the seven explicit mutants and fails if any survives, is uncovered, times out or produces an execution error. It requires no browser, live accounts, external services or wall-clock dates. The report is generated under ignored `test-results/`; do not commit a frozen score snapshot.

The policy suite calls actual production functions. It checks permitted and denied membership/eligibility/publication, inclusive start and exclusive deadline, and preservation of accepted original instructions during a linked-assignment split. Mutations alter the actual copied production source, not a test double: invert membership; remove eligibility/publication checks; change start/deadline boundaries; bypass retained-work protection; disable instruction-change detection.

Each run copies current source and the policy suite to a disposable directory. The original checkout is never edited. A nonempty mutant catalog and passing, nonempty, zero-skip baseline are mandatory. Each mutation must match exactly one reviewed source site, otherwise the runner fails visibly. The copied source is restored between cases and all disposable files are removed. Nested Node test context is removed from child environments. A single Node process runs the policy file so a hard timeout does not leave a separate test-worker child running.

Raw V8 coverage confirms whether the baseline executed the source site. This is site execution evidence, not condition/MC/DC coverage. `killed` requires parsed TAP diagnostics with actual `ERR_ASSERTION` code, `AssertionError` name and `testCodeFailure` type from the previously passing policy suite; the existing YAML package parses these diagnostics. Runtime error text containing `ERR_ASSERTION` is insufficient; syntax/import/harness errors are counted as `error`, never kills. `surviving`, `uncovered`, `equivalent`, `timed_out` and `error` have separate counts. No equivalence is inferred automatically: the reviewed catalog contains no declared equivalent mutants, so its equivalent count is zero. A surviving mutant is review work, not silently relabeled equivalent. The default timeout is 30 seconds per subprocess, not a retry.

The effectiveness fixture deliberately creates one of each: an assertion-killed wrong result, a covered wrong result missed by the first input, an unused function mutation, invalid syntax, a runtime error containing assertion-like text, and an infinite loop. Its report must distinguish all five and fail the pilot. Adding a second input assertion then kills the prior survivor. Empty catalogs, missing/ambiguous mutation sites and skipped baseline tests also fail. These disposable fixtures do not alter production code.

Initial local evidence on baseline `83f461c40a274fa8c60091bada3d035b0f682008`, Node 24.20.0: policy 3/3 passed, zero skips; seven production mutants killed with actual assertion diagnostics, zero surviving/uncovered/equivalent/timed-out/error, 32.763 seconds with the final single-process runner (initial isolated-test run: 96.865 seconds under concurrent load). Final integration evidence and exact SHA belong in the component/integration PR, with CI Node 22 checked separately. Limitations: seven selected sites only; no native browser/Worker runtime mutation; no assertion about other operators or unselected policy branches.

Observer corrections were independently checked by the integrator: focused tests5/5, no skips (13.206s), followed by seven actual policy kills and zero other outcomes (2.918s). Broad checks and final commit/hosted evidence remain required.
