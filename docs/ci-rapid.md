# Report-only rapid acceptance pilot (#652)

Run from the root of a clean, isolated candidate checkout with Node 22 and locked development dependencies. Pin both arguments to commits before sharing a report.

```text
node scripts/ci-rapid.mjs <diff-base> <reviewed-manifest-ref>
```

The diff base controls the complete change inventory. The reviewed ref supplies the approved versions of every manifest. Choose it independently of the candidate. A copied or edited manifest in the candidate cannot substitute for a reviewed ref. Use the relevant reviewed snapshot, including earlier accepted criteria. A report is retrievable on stdout, which can be saved outside the repository. The evaluation runs all mapped required tests once per file with the Node test runner. A manifest can declare a Chromium dependency for an audited file. The runner checks that Chromium can launch and leaves installation to the usual setup. Node tests default to headless, and the pilot never installs a browser.

The result binds the candidate, diff base, reviewed ref, manifest, runner, dependency lockfile, Node, platform, executed files, outcomes and command timings. A stale report describes its old checkout. The runner accepts no report or receipt as input. Artifacts are local feedback and remain ineligible for #644 acceptance or promotion. The report can contain diagnostics and local paths, so review before sharing externally.

## Adding an example

1. Add a version 1 record under `config/rapid/<ticket>.json`. Use a stable ID prefixed by the ticket number, Given, When, Then, a preservation rule, verification method, expected evidence, affected paths and test filenames. Explicitly deferred criteria need a reason and a tracking reference. Required criteria must have tests.
2. Add separate new test files with top-level Node test names prefixed by the literal bracketed ID. Use the `outcome(t, actual, expected, description)` helper for meaningful behavioral assertions. The runner discovers additional tracked tests containing the bracketed ID, preserving mapped files. Shared code may map to several tickets. Each affected file needs a mapping or review. The same runner works for a new ID without per-ticket workflow edits. Existing test files still require scope-specific owner approval for edits.
3. Record the approved manifest in the reviewed ref and run again. A missing manifest or criterion, changed outcome, demotion to deferred, pending case, runtime failure, empty selection or unmapped behavior change cannot produce a complete result.
4. Compare the test against a controlled broken outcome. Review the assertion and its provenance. A test name, diagnostic or assertion count can only identify evidence from the local process. Semantic review and independent validation remain separate.

The pilot reuses the #639 classification planner and preserves docs and behavior checks in a mixed diff. Renames arrive as additions and deletions, so both paths need review. The pilot conservatively runs the small declared inventory, including when dependency tracing from #648 is unavailable. Full regression, production acceptance, and the prototype Quality Audit retain their separate entry points.

## Evidence from #635

The fixture in `tests/fixtures/ci-rapid/quiz.mjs` models a confirmation and transactional save in an isolated in-memory repository. `tests/ci-rapid-journeys.test.js` exercises cancellation, eligible confirmation, reopening, ineligible explanation and failed persistence. The fixture is synthetic. Native Chromium must still prove the actual prototype controls, focus, toolbar and shared Questions panel. See the deferred manifest criterion and the #635 application branch.

Run the healthy case with `node --test tests/ci-rapid-journeys.test.js`. Setting `CI_RAPID_NEGATIVE=noop` for the same command opens confirmation and must fail at “confirmation changes the draft type.” Setting `CI_RAPID_NEGATIVE=partial` must fail at “failed save preserves the full record.” Clear the variable and rerun the healthy case. The #640 orchestration conversation records owner agreement on both outcomes and the other pilot criteria.

To roll back, stop invoking this opt-in command. Live enforcement requires separate owner approval, independently verified evidence and a production PR with full acceptance.
