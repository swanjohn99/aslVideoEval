# Module certification

[Issue #420 and owner agreement](https://github.com/swanjohn99/aslVideoEval/issues/420#issuecomment-7844100831) cover two JavaScript files. A **candidate** has a defined boundary and incomplete evidence. **Certified** applies to a reviewed revision with all evidence below. **Deferred** means work is explicitly postponed with a reason and a condition for resuming. Both candidates remain open.

For each file, review all exports and runtime input validation. Require zero applicable findings inside the file, compare other files with the actual base and include unchanged reverse callers. Keep individual coverage obligations, 95% measurable changed lines per file and 100% applicable changed critical branches. Require targeted mutations, named journey assertions and isolated failure probes for missing or relocated source, broken callers, reintroduced findings, scanner failures and absent reports. Check that declarations cannot conceal failures. Record passing PR acceptance on the exact head, base and tested merge, plus independent review, before promotion.

## Baseline

[Hosted main run](https://github.com/swanjohn99/aslVideoEval/actions/runs/50200500789) passed all 33 jobs at `5a92b2c113d49466d2849ed2eeefd45e2de8ed48` against parent `91dc70239b47dabd382c23f41524cf9843397f60`. The dispatch cannot establish PR acceptance for subsequent changes. Local Node 24 c8 on the same main revision ran 215 tests without failures or skips. No native-only classification covers either file.

Running the existing type scanner with different entry sets in memory gave the following counts. All diagnostics were outside the two files. Inferred types still allowed incorrect calls.

| Entries | Static closure | Diagnostics |
| --- | ---: | ---: |
| Original two | 35 | 595 |
| Scheduling alone | 51 | 635 |
| Organizer alone | 11 | 423 |
| All four | 59 | 639 |

Local architecture, duplication and dead-code scans returned no matching identities. HTML, CSS, workflow and dependency checks remain repository-wide within their respective scopes. Neither module has a direct mutation in the seven-case pilot. Its start and deadline mutations exercise model authorization. No baseline or suppression was added.

## Candidate · shared/classes-data/scheduling.js

Depends on contracts.js and schedule-dates.js. Direct shared consumers are class-projection, library-model and model. Browser consumers include schedule-calendar, schedule-editor, schedule-summary, studio-assignment-deadline, studio-discussion-order, class-organization and the Classes assignment splits, render model, student views, Studio projection and schedule section. Worker consumers are class-blobs, assignment-sync and response-comment-blobs.

| Exports | Contract to verify |
| --- | --- |
| effectiveSchedule, validateScheduleHierarchy | Intersect inherited dates, reject invalid instants, hierarchy and grace with entity context. |
| scheduledFinalSubmission, participationWindow | Apply class-zone calendar grace, explicit extensions and manual limits. Keep academic end separate from cutoff. |
| scheduleStatus, nextScheduleBoundary | Open inclusively, report late from due, close at cutoff and refresh only at a finite future instant. |
| refreshAssignmentCutoffs, rebaseFutureSchedules, initializePublishedStart | Recompute changed schedules, preserve manual closures and future wall time, roll back an incompatible publish start. |
| scheduleConstraints | Resolve parent and replacement limits, violations, inherited dates and same-day start clamping. |

Projection maps end to due to distinguish late work. The student view passes assignment end and closure independently. Worker response and comment writes use start and cutoff to deny upcoming and closed writes. During grace they need no late label.

Baseline c8 covered 120/168 lines and 18/26 functions. The hierarchy visitor and cutoff refresh measured 34 and 23 against complexity 20. Remaining work includes those findings, complete contract and critical branch evidence, direct boundary mutations, native student and deadline journeys and enforcement probes.

## Candidate · web/class-organization.js

Depends on collection-tag-model, schedule-dates, class-projection and scheduling. Browser callers are class-browser, class-organizer-ui and Classes render-model, preview, student-classes-view and student-preferences-store. There is no direct Worker caller.

| Exports | Contract to verify |
| --- | --- |
| classStartDate, classEndDate, classFilterStatus | Render class-zone dates with inclusive end labels and use the correct role and publication facet. |
| teacherGraceWarnings, teacherClassBoundary, openAssignmentCount | Respect active grace, read-only states, published assignments and student projections. |
| normalizeSort, nextSort, sortBrowserItems | Normalize per level, cycle direction and preserve ties without mutating input. |
| organizerSelection, organizedClasses | Sanitize legacy and role selections, combine tags, favorites and inclusive inactive dates, exclude deleted courses. |
| relevantClassYears, nearestClassYear, orderClassesByEnd | Limit inactive years, resolve closest year and order by end with deterministic ties. |

Baseline c8 covered 71/118 lines and 7/16 functions. organizedClasses has six parameters against five. ESLint found unused level and a redundant cmp initializer. Remaining work includes those findings, explicit contracts, direct mutation of filter and sort decisions, storage reload, retry, role and focus evidence, and enforcement probes.

## Implementation evidence · 09edf1d against bd6cb816add1ca6051a1df430476eede32e7a340

The baseline above is historical. [#468](https://github.com/swanjohn99/aslVideoEval/pull/468) merged the first contracts. The follow-up covers both modules. Both remain candidates until the final hosted evidence and independent verdict are recorded on [#420](https://github.com/swanjohn99/aslVideoEval/issues/420). The PR record identifies the exact merge tested, including later documentation changes.

| Module | Checks added | Residual risk |
| --- | --- | --- |
| Scheduling | All ten exports have JSDoc. Separate range, parent, grace and prior-item helpers keep validation order. Functional cases check missing grace and timezone, overflow, rollback and rebasing. The pilot kills exclusive-start, inclusive-close and extend-manual-close. | The native journey uses a synthetic response store. Real Worker route tests independently check denied writes and retained snapshots. Calendar coverage samples time zones and transitions. |
| Organizer | All fourteen exports have JSDoc. The optional favorites and order tuple preserves positional calls. Sorting ignores the historical level argument. The pilot kills accept-draft-filter, ignore-favorites and reverse-sort. | Native tests exercise the organizer with real IndexedDB and controlled operation failures. They do not prove cross-device sync. Student filters are temporary. Locale-sensitive collation depends on the engine. |

The mandatory quality fixture requires both paths, exact export lists and explicit type entries. It runs ESLint, complexity, architecture, duplication, dead-code and checkJs without accepting prior findings in these files. Existing comparison jobs continue to check callers and other files. A missing type entry, relocated file, invalid syntax, restored parameter violation, incompatible caller or shadowing declaration fails independently of runtime evidence declarations. The coverage job rejects a missing report, unloaded module or unexecuted named export. It retains ordinary changed-line, branch and regression requirements. No exemptions or new score threshold apply.

The mutation job publishes both reports and fails if any of the six added mutants lacks an assertion kill. Unsupported mutations include arbitrary storage interleavings and engine-specific rendering faults. The compiler uses the existing non-strict configuration and cannot prove the shape of untyped external JSON. Native and runtime assertions remain necessary. See [the journey matrix](functional-coverage-matrix.md#module-certification-journeys--420).
