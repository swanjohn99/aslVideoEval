# Static analysis enforcement

Issue [#407](https://github.com/swanjohn99/aslVideoEval/issues/407) starts from `5d33fd9e28bc82ed1f892ddbe25d31d49a174462`, synced with origin/main. The independent observer reviews the assignments and combined result; the repository owner retains approval and merge authority. No deployment or protection changes are part of this work.

## Execution and ownership

The integrator owns package scripts and lockfile, shared ESLint configuration, the aggregate runner, workflows and shared instructions. F owns complexity; G owns architecture; H owns scoped contracts; I owns duplication and dead code; J owns markup and accessibility; K owns workflow validation and dependency comparison. Each assignment has its own `codex/407-*` branch and isolated worktree from the starting SHA, plus the common pinned toolchain commit `522ea25`.

| Command | Owner | Intended scope / evidence |
| --- | --- | --- |
| `npm run quality:lint -- <base>` | Integrator | Changed/untracked JavaScript and TypeScript under shared ESLint config; renamed files meet current rules. |
| `npm run quality:complexity -- <base>` | F | Application JavaScript function metrics; see [complexity](quality-complexity.md). |
| `npm run quality:architecture -- <base>` | G | Full web, Worker and shared graph; see [public entry points and boundaries](quality-architecture.md). |
| `npm run quality:types -- <base>` | H | Selected shared domain contracts and static reverse caller closure; see [contracts](quality-types.md). |
| `npm run quality:duplication -- <base>` | I | Existing jscpd application/recorder/scripts/extension scope, with assembler-verified generated HTML blocks masked in a temporary source view for both PR and advisory reports; see [duplication and dead code](quality-duplication.md). |
| `npm run quality:dead-code -- <base>` | I | Knip with browser HTML, Worker, recorder and dynamic entries; see [scope](quality-duplication.md). |
| `npm run quality:html -- <base>` | J | First-party web HTML; see [markup](quality-markup.md). |
| `npm run quality:css -- <base>` | J | First-party web CSS; see [markup](quality-markup.md). |
| `npm run quality:workflow -- <base>` | K | GitHub Actions workflow validation; see [workflow and dependency evidence](quality-workflow.md). |
| `npm run quality:dependencies -- <base>` | K | Same audit information applied to base/candidate manifests; see [workflow and dependency evidence](quality-workflow.md). |
| `npm run test:quality:accessibility` | J | Isolated teacher/student browser screens; clean scoped axe rules block, broader findings are advisory. |

`npm run quality -- <base>` aggregates the deterministic static scanners once. `npm run acceptance -- <base>` preserves the baseline tests and forwards the same base to quality. The default base is HEAD for local uncommitted changes; use the actual PR target merge-base for the complete branch. An unchanged historical finding can pass only under that scanner's individual matching rules. Resolving an unrelated finding cannot pay for a new one. Scanner failure is not a clean report. Enforcement scope/configuration/version changes require explicit owner review.

## Local validation

GitHub Actions is authoritative for PR acceptance; local validation is optional. For local debugging run `npm ci`, the affected focused command and fixtures, or `npm run acceptance -- <base>`, `npm run test:quality`, affected functional suites/builds and `git diff --check`. For browser coverage install Chromium, then run `npm run test:classroom:browser` and `npm run test:quality:accessibility`; use synthetic accounts and isolated storage. Browser dependencies remain outside browserless acceptance.

In this Cloud environment the default npm and Chromium caches are outside writable roots. Use `npm_config_cache=/tmp/407-npm-root` and `PLAYWRIGHT_BROWSERS_PATH=/tmp/407-browsers` for local commands. These are environment workarounds, not repository requirements.

## CI and protection

The unfiltered consolidated PR/merge-group workflow runs browserless acceptance independently from scanners. It does not invoke the aggregate quality command a second time. Classroom and isolated accessibility remain separate jobs, alongside all functional/domain/comment jobs and a standalone build. Deployment workflows remain independent.

Recommended sole required check: `PR acceptance` (job in `PR acceptance checks`). Individual job names remain visible as diagnostic evidence. The aggregate checks every direct dependency, including the static matrix. Repository protection is a separate administrative action; see [PR acceptance enforcement](pr-acceptance-enforcement.md).

## Starting verification and limits

Clean `npm ci` and `npm run acceptance` at the starting SHA passed **120 tests, zero failures**, plus lint and architecture. The shared setup passed the same baseline after a clean install. GitHub returned no check runs for the starting merge commit. This is local verification, not a claim of hosted enforcement.

Per-assignment documents record measured distributions, legacy findings, scope/exclusions, false positives, timings and reproduction commands. Scoped checks do not certify unscanned code. In particular checkJs is an incremental contract gate rather than whole-application type coverage, dead-code findings need human review, and broad axe findings remain advisory outside the explicitly clean rule scope.

## Assignment reviews and measured results

| Assignment draft PR | Implementation SHA | Focused fixtures | Existing findings at base under candidate rules |
| --- | --- | ---: | --- |
| [F #409](https://github.com/swanjohn99/aslVideoEval/pull/409) | `9f79d4a` | 5 | 435 over-target function/rule findings across 217 JS files |
| [G #408](https://github.com/swanjohn99/aslVideoEval/pull/408) | `c50e954` | 8 | 0 findings across 210 modules |
| [H #413](https://github.com/swanjohn99/aslVideoEval/pull/413) | `675a503` | 5 | 604 diagnostics across 36 scoped files |
| [I #410](https://github.com/swanjohn99/aslVideoEval/pull/410) | `8c5f945` | 5 | 63 clone pairs; 26 unused file/export findings |
| [J #411](https://github.com/swanjohn99/aslVideoEval/pull/411) | `4d93dba` | 7 | 31 HTML findings across 24 files; 0 CSS findings across 22 files |
| [K #412](https://github.com/swanjohn99/aslVideoEval/pull/412) | `4052ffb` | 5 | 9 workflows clean; 1 existing high advisory, 0 critical |

The existing high dependency finding is `ws` 8.21.0, advisory 1251030, in the root lockfile. It was already present at the starting revision; the same current advisory union is applied to both locks. It remains review work. No critical finding was observed. The recorder lock is outside this dependency gate. Blocking accessible-name rules are clean on both actual role screens; the full axe scan reports color contrast on `.empty-card` and visible/accessibility-name mismatch on `.brand` and the account summary as advisory debt. Broader axe rules require reviewed fixes before promotion.

Each agent passed its clean-install 120-test acceptance baseline and the focused fixtures above. The observer independently ran representative real scanners and additional adverse cases, including improving/worsening legacy functions, offsets, reintroduction, dynamic browser entries and inline suppression attempts. The integrator also tests the aggregate runner and CI separation. Final combined local results, exact pushed SHA, hosted workflow links and the observer's final ready/blocked recommendation are recorded in the integration PR and issue #407 rather than committing a regenerated debt snapshot.

The combined integration PR contains all six implementations plus shared wiring. Recommended approval/merge sequence is to review the six assignment drafts as components, approve the combined integration PR, merge that combined PR only, then close the superseded assignment drafts. This avoids merging the same shared setup/cherry-picked changes repeatedly. No merge, draft closure, deployment or protection change is automatic.

Combined local verification against `5d33fd9` passed: clean `npm ci`; `npm run acceptance -- 5d33fd9` (120 baseline tests plus all ten static scanners, zero new findings); `npm run test:quality` (43 fixtures); classroom lifecycle Chromium (1); accessibility Chromium (1); `npm run build:cloudflare` including recorder typecheck/build; `git diff --check`. Browser installation from the CDN returned HTTP 403, so local runs used installed system Chromium via the disposable Playwright browser-path mapping. Hosted CI installs its configured Chromium normally. The full combined gate took several minutes under concurrent load; the type comparison alone measured 138 seconds. No deployment, data reset, protection update or GitHub merge occurred.

## Prototype deployment enforcement (#522; owner review required)

The deployment-only trusted baseline policy compares executable inputs with
the captured main commit before dependency installation. It protects workflow
steps/actions, build/deployment helpers, package manifests/locks/hooks, nested
configuration and the application imports executed by build/verification
tooling. It rejects symlinks and submodules. This is separate from all ten
unchanged static scanners, their fixtures and the advisory protected-code audit.
New focused fixtures and a native banner check join existing unconditional PR
jobs; the final acceptance dependencies remain unchanged. These workflow and
enforcement changes require explicit owner review before merge.

The independent credential boundary is GitHub's main-only environment branch
policy plus environment-scoped credentials; repository/organization secrets
accessible to experimental workflows must be removed by the owner. A copied
candidate workflow cannot override that environment restriction. Repository
administrators remain trusted. Branch protection currently requires
`PR acceptance` with strict up-to-date checks (read via GitHub API December 19,
2026); no protection update was performed.

## Windows execution in #416

The TypeScript scanner canonicalizes Windows diagnostic paths. Complexity identities normalize CRLF before hashing. Temporary fixture directories use junctions on Windows. Workflow checks verify the Windows actionlint 1.7.7 archive checksum, and dependency checks invoke the installed npm CLI through Node on Windows. Existing static limits and exclusions still apply. The root lock adds c8 12.0.0 with scoped test-exclude overrides. Review these changes alongside the [functional policy](testing-strategy.md). Advisory results depend on the current registry response.

## Phase 5 boundary review

Issue #464 proposes a narrow acceptance-control change for owner review:
`originalCommands()` additionally permits the exact base-owned
`node scripts/coverage/browser-behaviors.mjs` command. The fixtures
job checks command validation and replays selection against the proposed
workflow. Only #465 on the affected base applies the pinned allowlist diff
to its original browser runner and checks byte equality before execution. Existing test
files, scanner scope, versions, thresholds, exclusions and baselines are unchanged.
The frozen-base recovery limitation and follow-up validation are documented in
[PR acceptance enforcement](pr-acceptance-enforcement.md#issue-464-mapped-browser-command-recovery).

[Assignment B](https://github.com/swanjohn99/aslVideoEval/pull/441) adds one dependency-cruiser rule, `classes-private-workspace-store`. Only modules under `web/classes-data/` may import its workspace store in the scanned production graph. The Library page calls the existing account-scoped catalog for deletion impact. The same candidate rule finds the previous page edge at the base and zero external edges after migration. [Real scanner fixtures](../tests/quality-architecture.test.js) cover the public catalog, a direct import and an outside intermediary. Code inside Classes still needs review for unnecessary exposure. The rule does not inspect computed runtime dependencies. No other rule identities, tool versions, thresholds, exclusions or job dependencies change. This scope expansion requires owner review.

## Scheduling contract scope · #420

Owner review required for the additional scheduling entry in checkJs and its fixture in test:quality. The existing comparison includes unchanged static callers. The fixture compiles real scheduling code with valid and invalid caller expressions independently of the comparison. This step leaves the other scanners and thresholds unchanged. [Certification status](module-certification.md) records the remaining absolute checks.

### Both candidates · #420 follow-up

Owner review required for the organizer type entry, shadowing guard, absolute checks in test:quality, coverage requirement on all named exports, additional mutation report and mandatory Chromium step. The [scope](module-certification.md) is pinned separately from type configuration. All ten comparison scanners, fixture selection, gate dependencies, original lanes and limits remain in place. The six applicable JavaScript scanners also check both whole files through their existing APIs. These checks cover static import edges and registered source paths. Dynamic resolution and arbitrary external input still need runtime evidence.
