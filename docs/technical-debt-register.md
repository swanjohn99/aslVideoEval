# Technical debt register

Initial observations use commit `1fac602c`. Each item is independently actionable. Confirm the current state before starting work. Close an item with a passing check and the commit that removed the risk. The [coverage matrix](functional-coverage-matrix.md) identifies related behavior to protect.

| Priority | Evidence and risk | Action and completion check |
| --- | --- | --- |
| Follow-up · sync failure diagnostics | [Class controller](../web/classes-data/class-blob-controller.js#L178) catches a failed outbox status write while reporting the original error. [Classes adapter](../web/classes-data/classes-adapter.js#L422) can notify sync listeners after a metadata write fails. Fault injection is now covered by `tests/class-save-failures.test.js` (`e8a92c21`): four cases preserve drafts and frozen retry identity across reopened memory stores. Failed conflict-status persistence leaves the durable request pending; sync metadata is best effort. These experiments did not establish data loss or real IndexedDB durability. | Completed the four independent storage-boundary experiments without changing runtime policy. Remaining verification: repeat with real IndexedDB transaction failures and browser reload. A failed conflict status write still returns the original transport conflict; reopening can retry the same pending request. |
| Closed · runtime imports | [Initial exception list](../scripts/quality.mjs) has seven Worker-to-browser edges. Four route through [attachment](../web/rich-text-attachment.js) and [schedule](../web/schedule-dates.js) re-exports. Three consume [lifecycle contracts](../web/lifecycle-contracts.js). | Closed by `0e78f2fa`: all three lifecycle consumers now import shared contracts, the browser re-export and built shared asset preserve all 19 exports, and the remaining exceptions were deleted. Lifecycle/consumer tests passed 21/21; acceptance passed 103/103 plus quality; full static build and built Chromium import passed. The earlier four attachment/schedule edges were already removed. |
| High · reproducible staging scenarios | The original [stress runner](../tests/classes-data/manual/staging-stress.mjs) used a fixed current class ending December 20, 2026 while expecting 12 historical classes. That assumption expires. | Generate all cohorts from one supplied date. Test year rollover and leap dates with a controlled clock. Assert the intended active, future and inactive groups without running destructive staging cleanup. |
| Closed · view dependency bypass | [Dependency rules](../.dependency-cruiser.json) identify services by filename suffix. A differently named module can perform I/O without matching. [Rule tests](../tests/quality.test.js) exercise selected paths. | Addressed in [#408](https://github.com/swanjohn99/aslVideoEval/pull/408), `c50e954`: actual dependency-cruiser scans the full transitive graph against concrete Classes infrastructure entry points, including preview.js. Eight real-scanner fixtures prove the bypass fails, injection/public helpers pass, and offsets, reintroduction, renames and scanner failures remain distinct. Future infrastructure still requires inventory review. |

## Integration order

Run the sync experiments, wrapper cleanup and staging fixture work independently. Give one owner the dependency rules and exception list. Run the combined acceptance gate after integration. Do not use a reduction in total exceptions to justify a different forbidden import.

## First integration results

- Four Worker imports now use the existing shared implementations. Three lifecycle imports remain.
- The [calendar tests](../tests/staging-dates.test.js) cover the new relative staging cohorts at year rollover and leap day in three time zones.
- [Quiz retry tests](../tests/sync-resilience.test.js) reproduced a late acknowledgement clearing newer offline work. The store now matches the request before clearing pending answers and ignores older server revisions. The class metadata and outbox failures above remain separate open items.

## Second integration evidence

- Task A is reused at `5785b71e`; it is not recreated. GitHub main was `d160f7ca` and did not contain that commit when this batch started. The owner selected `codex/linked-assignment-splitting` as the temporary PR target. Current main and Task A were combined on isolated task branches before editing.
- Separate draft reviews: [save failures #402](https://github.com/swanjohn99/aslVideoEval/pull/402), [test automation #403](https://github.com/swanjohn99/aslVideoEval/pull/403), [shared contracts #404](https://github.com/swanjohn99/aslVideoEval/pull/404), and [coverage inventory #405](https://github.com/swanjohn99/aslVideoEval/pull/405). Automation is stacked on save failures because it adds that file to the baseline.
- The coverage inventory maps assertions and CI triggers for offline media, archives, account transitions and accessibility. Existing archive cases are promoted to the unconditional baseline; broader browser gaps remain explicit.
- GitHub returned no classic protection and no active branch rules for main. Passing checks therefore must not be represented as enforced merge blocking. No protection settings, deployment resources or product policies were changed. No PR may merge before owner approval.

- Combined local acceptance against `5785b71e` passed 120/120 with zero failures/cancellations and lint/architecture success. The shared coverage report covered loaded modules only (55.96% lines, 76.96% branches, 70.75% functions); it is not whole-application coverage. The combined Cloudflare build and classroom Chromium journey passed. Focused Studio unit/gate tests passed 30/30 and the recovery browser suite passed 2/2 after waiting for observed Web Lock release before Retry.
- Review reproduced two fixture gaps: the offline-shell synthetic build omitted the new shared contract asset, and an unreferenced BroadcastChannel wait could outlive the Node event loop on Linux. Corrections keep production behavior unchanged and preserve assertions rather than bypassing checks. Remote check results are recorded in the PRs.

## Phase 2 static analysis (#407)

The [static analysis plan](static-analysis-plan.md) records ownership, commands and CI scope. Base/candidate scans use the same candidate toolchain rather than a regenerated snapshot. New findings cannot be offset by unrelated fixes. These gates identify review work; they do not authorize deleting application code or changing approved behavior.

| Area | Measured starting debt / scope | Remaining work |
| --- | --- | --- |
| Complexity | 217 application JavaScript files; targets cyclomatic 20, cognitive 25, nesting 4, parameters 5 selected after measuring distributions. Individual legacy functions may improve above target. | Incrementally reduce high-tail functions; TypeScript and tooling scripts are outside this gate. See [measurements](quality-complexity.md). |
| Architecture | 210 modules, zero findings; actual dependency-cruiser fixtures demonstrate private imports, cycles, runtime boundaries and an indirect infrastructure bypass. | Keep Worker/browser exceptions zero. Review new service entry points and indirect I/O. [Public entry points](quality-architecture.md). |
| Function contracts | Initial static reverse-import closure around two shared domain modules has 36 files and hundreds of legacy diagnostics. | Incrementally annotate actual contracts and expand measured scope. Dynamic consumers remain review work. [Contract scope](quality-types.md). |
| Duplication/dead code | Final candidate config measures 63 clone pairs and 26 unused file/export findings on the starting source. | Review each finding; preserve legitimate dynamic/public consumers and avoid automatic deletion. [Scope and limitations](quality-duplication.md). |
| HTML/CSS | 24 HTML files/31 legacy findings; 22 CSS files/zero. | Reduce HTML debt. Embedded/generated styles and recorder/extension markup remain outside the pilot. [Markup scope](quality-markup.md). |
| Accessibility | Actual isolated teacher/student Classes screens; clean button/link naming rules block. Full axe findings are advisory with selectors reported. | Review/fix legacy rules before promotion; expand dialog states, keyboard journeys and pages. [Promotion criteria](quality-markup.md). |
| Workflow/dependencies | Nine workflows clean. Root lock has one existing high ws 8.21.0 advisory (1251030), zero new findings and zero critical. Same advisory union applies to both trees. | Review/fix the high advisory separately; recorder lock remains unchecked. Critical findings require explicit review; outages fail. [Workflow/dependency scope](quality-workflow.md). |

The earlier medium-priority filename-only view-boundary risk is addressed by G's real transitive scanner and concrete infrastructure inventory; it is not a proof that every future I/O service can be recognized automatically. Classic branch protection could not be read (HTTP 403); zero returned rulesets alone does not establish which checks are required.

## Phase 4 operational resilience (#418)

[Operational resilience evidence](operational-resilience.md) adds native receipt rollback/reopen, stable replay identity and revocation, page lock handoff and stale-account receipts, deterministic Classes query/body/document budgets, repeated media disposal and cross-engine recovery. These scoped tests do not close unrelated class metadata-write failures or native OPFS/power-loss gaps. No production defects are inferred from intentional probe failures.

| Priority | Remaining evidence / architectural question | Completion check |
| --- | --- | --- |
| P0 | Written teacher feedback UI and repeat linked-Library refresh after split | Author/publish/reopen with privacy; repeat split refresh and verify accepted work and ACLs. |
| P1 | Durable replay and local-account boundaries beyond scoped fixtures; archive and offline media authorization | Actual archive revoke/import, OPFS grant expiry and sign-out/reopen regressions. |
| P1 | Resource and accessibility coverage beyond synthetic media and name checks | Physical/device and assistive-tech checks; broader dialog focus and full lifecycle coverage. |
| P2 | Classes budget fixture represents a narrow projection; Studio navigation and migration remain partial | Measure representative additional fixtures before new thresholds; isolate live Studio suite separately. |
