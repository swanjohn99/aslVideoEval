# Technical debt register

Initial observations use commit `1fac602c`. Each item is independently actionable. Confirm the current state before starting work. Close an item with a passing check and the commit that removed the risk. The [coverage matrix](functional-coverage-matrix.md) identifies related behavior to protect.

| Priority | Evidence and risk | Action and completion check |
| --- | --- | --- |
| High · sync failure diagnostics | [Class controller](../web/classes-data/class-blob-controller.js#L178) catches a failed outbox status write while reporting the original error. [Classes adapter](../web/classes-data/classes-adapter.js#L422) can notify sync listeners after a metadata write fails. These paths merit fault injection. This review did not establish data loss. | Reject each storage operation independently. Assert what survives a reload, which error reaches the caller and whether a retry retains the original request. Document best-effort metadata separately from durable save state. Change runtime behavior only for a demonstrated mismatch. |
| High · runtime imports | [Initial exception list](../scripts/quality.mjs) has seven Worker-to-browser edges. Four route through [attachment](../web/rich-text-attachment.js) and [schedule](../web/schedule-dates.js) re-exports. Three consume [lifecycle contracts](../web/lifecycle-contracts.js). | First point the four consumers at the existing shared implementations. Remove exactly those exceptions and run attachment, schedule and quality tests. Separately inspect lifecycle dependencies, preserve browser entry points and test both runtimes before removing the last three. Target zero Worker-to-browser imports. |
| High · reproducible staging scenarios | The original [stress runner](../tests/classes-data/manual/staging-stress.mjs) used a fixed current class ending December 20, 2026 while expecting 12 historical classes. That assumption expires. | Generate all cohorts from one supplied date. Test year rollover and leap dates with a controlled clock. Assert the intended active, future and inactive groups without running destructive staging cleanup. |
| Medium · view dependency rules | [Dependency rules](../.dependency-cruiser.json) identify services by filename suffix. A differently named module can perform I/O without matching. [Rule tests](../tests/quality.test.js) exercise selected paths. | Identify actual service entry points used by Classes. Add a failing import fixture for a demonstrated bypass and a passing one for an allowed view helper. Validate both with the actual dependency scanner before expanding the rule. |

## Integration order

Run the sync experiments, wrapper cleanup and staging fixture work independently. Give one owner the dependency rules and exception list. Run the combined acceptance gate after integration. Do not use a reduction in total exceptions to justify a different forbidden import.

## First integration results

- Four Worker imports now use the existing shared implementations. Three lifecycle imports remain.
- The [calendar tests](../tests/staging-dates.test.js) cover the new relative staging cohorts at year rollover and leap day in three time zones.
- [Quiz retry tests](../tests/sync-resilience.test.js) reproduced a late acknowledgement clearing newer offline work. The store now matches the request before clearing pending answers and ignores older server revisions. The class metadata and outbox failures above remain separate open items.
