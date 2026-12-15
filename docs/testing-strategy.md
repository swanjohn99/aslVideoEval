# Functional testing strategy

Issue #416 builds on #414. The integration baseline is origin/main `83f461c40a274fa8c60091bada3d035b0f682008` (contains #414 merge `4060a84c`). All assignments start in separate worktrees. The owner retains approval and merge authority. No deployments, destructive staging tests, protection changes or issue closure are authorized.

## Baseline reproduced before changes

Local Windows Node 24.20.0/npm 11.19.0 differs from CI Node 22. An independent pristine observer reproduced the tests and environment failures. Existing jobs include Browserless acceptance, Lint and architecture, Static analysis (complexity, types, duplication, dead-code, html, css, workflow, dependencies), Static analysis fixtures, Classroom lifecycle (Chromium), Accessibility (Chromium), plus path-filtered domain/comment and manual staging/deployment workflows. Preserve names; protection is owned separately.

| Command | Pristine result | Runtime / limitation |
| --- | --- | --- |
| npm ci | Passed; three high advisories | Integrator reported 29 minutes uncached; observer 129.23s. No audit fix. |
| npm run acceptance -- 83f461c40a274fa8c60091bada3d035b0f682008 | Baseline 120 passed, zero failed/skipped/cancelled/todo; aggregate exit 2 | Integrator tests 21.747s; observer tests 19.951s, aggregate 426.108s. Windows CRLF complexity identities and architecture/types symlinks fail; actionlint is Linux-only; npm audit cannot spawn npm. |
| npm run test:quality | 36 passed / 7 failed / zero skipped | 64.551s. Three symlink failures, three missing type diagnostics due to path normalization, one Linux-only bootstrap. |
| npm run test:classroom:browser | 1 passed / zero skipped | Integrator 39.178s; observer 62.842s. Teacher feedback and classmate privacy use API evidence. |
| npm run test:quality:accessibility | 1 passed / zero skipped | Integrator 38.476s; observer 40.979s. Button/link naming blocks; contrast and name mismatch remain advisory. |

Pristine static results: complexity 217 files/17 false new findings caused by CRLF identity hashes (117.358s); duplication 63 existing/no new; dead code 26 existing/no new; HTML 24 files/31 existing/no new; CSS 22 files/no findings. Loaded-shared coverage differs across identical-source runs (56.05–56.17% lines, 76.96–77.95% branches, 70.75% functions). It cannot establish a deterministic whole-application ratchet. Unloaded modules and native browser/Worker/extension/recorder execution are outside that denominator. The live-environment Studio tabs suite has an environment-dependent skip and is not isolated acceptance evidence.

## Assignment boundaries

| Role | Owned paths | Required outcome |
| --- | --- | --- |
| Integrator | Root scripts/lockfiles, CI, shared helpers, AGENTS.md, this strategy | Shared setup, combined verification and owner review |
| Observer | Independent disposable checkout, no implementation writes | Challenge effectiveness, reports and offsets; final exact-SHA verdict |
| L | scripts/coverage, tests/coverage | Same-tooling base/head, all-source inventory, honest runtime scope, intentional failure fixtures |
| M | tests/functional-domain, functional-coverage-matrix.md | Actual policy decisions/boundaries and rule-specific evidence/gaps |
| N | tests/functional-authorization | Worker/SQLite permissions and persisted accepted work |
| O | tests/functional-sync | Transport/storage faults, retry and account/concurrency outcomes |
| P | tests/classroom-functional-browser.test.js | Isolated real controls, fresh sessions and private-work readback |
| Q | tests/mutation | Actual-policy pilot; separate killed/surviving/uncovered/equivalent/timed-out outcomes |
| R | tests/media-functional | Synthetic recording/playback/disposal; physical-device limits explicit |

The matrix records exact assertions, layer, CI trigger and remaining gaps for each rule. A filename or source-text match alone is not workflow execution. Keep untested critical scenarios explicit. Runtime defects need a failing regression, minimal fix and one owner. Use synthetic accounts, isolated storage, generated media and controlled time/transports; no shared staging resources.

## Enforcement and approval

Scope and thresholds need explicit owner review in the PR. Measure same-source reliability before enforcement; keep legacy gaps visible. Required missing/invalid reports fail. A newly uncovered critical obligation cannot be offset by unrelated gains. Proposed goals are complete new critical decisions and 95% changed executable lines elsewhere in reliably measured scopes. Record final enforced versus advisory scope with evidence; never describe loaded-module percentages as whole-app coverage.

Browserless acceptance remains independent. Standalone PR/merge-group jobs publish coverage/mutation evidence separately from deployment. Expensive broad mutation/stress remains advisory. Preserve Phase 2 static gates and names. Final review needs clean-install acceptance against the actual PR base, quality fixtures, affected builds, isolated classroom/accessibility/media checks, deliberate failures, hosted results and observer verdict on the combined SHA. Component drafts use non-closing issue references. Review components, approve the combined PR, then merge only that combined PR; no automatic merge or draft closure.

## Shared setup corrections

Reproduced Windows failures are corrected without relaxing expectations: canonical TypeScript paths retain diagnostics, directory junctions replace privileged symlinks with fixture dependencies ignored by Git, CRLF is normalized before complexity identity hashing, the same actionlint 1.7.7 release has a checksum-pinned Windows asset, and audit invokes npm through its Node CLI on Windows. Focused real-scanner checks passed 16/16 with zero skips (435.993s under concurrent Windows filesystem load). The added CRLF fixture preserves duplicate-function multiplicity and catches a new violation.

Coverage uses pinned c8 12.0.0. Its test-exclude dependency requires scoped overrides to glob 15.0.5 and minimatch 11.0.13 to avoid newly introduced moderate advisories. Both unpatched c8 12 and older 10.1.3 produced new findings. The patched tree reports only the original three high advisories. This toolchain/override change requires explicit owner review and real coverage fixture validation; existing application dependencies are unchanged.

Shared setup final local verification: clean npm ci; npm run acceptance -- 83f461c40a274fa8c60091bada3d035b0f682008 passed120baseline tests and all ten static scanners; npm run test:quality passed44/44 with zero failures/skips (93.578s); git diff --check passed. Dependency comparison reports no new findings and the existing ws advisory. Five of seven saved L coverage fixtures pass against the patched tree; two current identity-regression fixtures fail in the unfinished L implementation, which is outside this setup commit and blocks L integration. Final combined validation and independent verdict are still required.
