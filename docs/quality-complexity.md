# Complexity and code smells (assignment F, issue 407)

Run `node scripts/quality/complexity.mjs [base SHA]` (default `HEAD`) and
`node --test tests/quality-complexity.test.js`. Integration owner exposes the
focused npm command and adds this runner to deterministic quality CI.

The isolated scanner uses pinned ESLint 10.17.0 built-in cyclomatic complexity,
maximum nesting and maximum parameter count, plus SonarJS 4.2.3 cognitive
complexity. SonarJS 3.0.5 was evaluated and rejected because its peer range
excludes ESLint 10. No recommended SonarJS preset or unrelated smell rules are
enabled without measurements and dedicated fixtures.

Scope: all tracked and untracked JavaScript (`.js`, `.mjs`, `.cjs`) under web,
shared, cloudflare and extension. Vendor directories and minified JavaScript
are excluded. Tests, tool scripts, recorder TypeScript and generated builds
are unchecked by this gate; existing lint and other scoped gates remain.

Both revisions run through the candidate's exact toolchain and rules. There
is no stored or regenerated numeric baseline. Each function/rule finding is
matched by file and lexical function/class ownership. Movement of source
lines preserves identity. A function may stay at its legacy value or improve
while above the target, but cannot worsen. A new over-limit function cannot
be offset by deleting an unrelated finding. Once a fix reaches the comparison
base, reintroducing the old finding fails. Renamed files and functions must
meet current standards.

Anonymous functions use their enclosing owner and callback argument position.
When multiple functions share the same lexical label, exact source fingerprints
and occurrence counts disambiguate them, preventing one duplicate from absorbing
another. Editing ambiguous duplicate functions above target is conservatively
rejected, even for improvements; give them distinct names before incremental
refactoring. This narrow fingerprint mechanism addresses an actual duplicate
identity fixture, and is not a persisted baseline or recovery system.

Parser failures and unknown/unmatched scanner diagnostics fail with exit 2;
violations return 1; clean comparisons return 0. Inline rule suppressions are
disabled. JSON stdout publishes scope, scanned file count, new, existing and
resolved findings. No application runtime or approved behavior changes.

## Validation

Five real-scanner fixture tests cover new and worsening violations, above-target
improvement, line movement, unrelated offset attempts, reintroduction, renamed
files, invalid syntax, duplicate identities, constructors, top-level blocks,
parameter count, nesting and cognitive complexity.

## Measured baseline and limits

Initial SHA `5d33fd9e28bc82ed1f892ddbe25d31d49a174462`: 217 files.
The scanner records only positive metrics (cyclomatic complexity includes
all 6,690 measured functions); zero parameter/depth/cognitive functions are
absent from those distributions.

| Metric | Positive count | p50 | p90 | p95 | p99 | Maximum | Target |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Cyclomatic complexity | 6690 | 2 | 11 | 18 | 41 | 233 | 20 |
| Cognitive complexity | 3230 | 2 | 13 | 21 | 51 | 357 | 25 |
| Nesting depth | 2598 | 1 | 2 | 3 | 4 | 7 | 4 |
| Parameter count | 4447 | 1 | 3 | 3 | 5 | 10 | 5 |

Targets sit above the ordinary distribution while exposing the high tail.
These are explicit reviewable policy choices rather than claims of an
industry-wide optimum. Existing findings remain visible and can only decrease.
The complete two-tree scan takes roughly two minutes on this shared Cloud
machine; concurrent suites affect runtime. JSON reports actual elapsed time.
No sampled finding was suppressed as a false positive. Function renames and
ambiguous anonymous edits can conservatively require a cleanup to target;
those identity limits are documented above rather than silently ignored.

Local checks: clean `npm ci`; `npm run acceptance` passed 120 tests and existing
lint/architecture; focused complexity tests passed 5/5; `git diff --check`.
No build is required for this tooling-only change; the integration owner runs
combined application builds and Chromium coverage before owner approval.
