# Functional coverage of critical Classes workflows

This first pass maps selected [business rules](business-rules.md) to assertions in the browserless PR baseline at `1fac602c`. It is a source review. The rows do not measure line coverage or certify full workflow coverage. The last column identifies evidence still needed beyond the cited tests. Check other suites for reusable cases before writing new ones.

Run `npm run test:baseline` to exercise the referenced suites. The [PR workflow](../.github/workflows/quality.yml) calls `npm run acceptance`, which also checks lint and architecture. The browserless cases use local test databases or in-memory stores.

| Rule or risk | Evidence in baseline | Additional verification |
| --- | --- | --- |
| Only eligible students can join | [Invitation lifecycle](../tests/classes-data/integration/classes-route.test.js#L518) verifies enrollment, member counts and rejection of removed students. | Follow a real invitation from a second browser context and verify the teacher roster after reload. |
| Keep unpublished changes private | [Class projection](../tests/classes-data/integration/classes-route.test.js#L329) checks sanitized student data and student revision stability after draft edits. | Keep Student Studio open while the teacher edits a draft. Verify visibility before and after publication. |
| Enforce schedules on the server | [Schedule validation and clock skew](../tests/classes-data/integration/classes-route.test.js#L1132) and [participation checks](../tests/classes-data/integration/response-and-comment-blobs.test.js#L632) cover invalid child dates, authoritative time and version eligibility. | Compare teacher and student screens across different time zones at the final cutoff. |
| Preserve started work during a linked assignment split | [Split test](../tests/classes-data/integration/assignment-student-access.test.js#L600) changes the authorized cohort during a save, expects a conflict, then checks a 7/13 split and retained comment row. | Reopen the original as a started student and the replacement as an unstarted student. Verify actual comment contents and access. |
| Retrying an accepted request must still respect enrollment | [Replay test](../tests/classes-data/integration/response-and-comment-blobs.test.js#L842) accepts a replay after locking, then expects 403 after membership removal. [Race tests](../tests/classes-data/integration/response-and-comment-blobs.test.js#L878) change enrollment or revision between validation and write. | Drop a successful HTTP response and restart the client before retry. Verify one accepted response survives. |
| Preserve pending Library edits | [Offline and conflict tests](../tests/classes-data/integration/library-workspace.test.js#L22) check stable save ID and bytes on retry, local intent on remote deletion and coalescing before first send. | Exercise real IndexedDB through an offline reload and verify the conflict recovery controls. |
| Keep private discussions and draft feedback private | [Discussion tests](../tests/classes-data/integration/response-and-comment-blobs.test.js#L343) cover writer isolation and privacy changes. [Feedback test](../tests/classes-data/integration/response-and-comment-blobs.test.js#L804) distinguishes draft from publication. | Use two student sessions and verify that private replies never appear to a classmate after refresh. |
| Distinguish account identity from authorization | [Staging session test](../tests/classes-data/integration/classes-route.test.js#L612) checks production rejection and separate identities. [Assignment access](../tests/classes-data/integration/assignment-student-access.test.js#L304) exercises access to protected resources. | The [manual browser check](../tests/classes-data/manual/staging-roles.mjs) checks separate workspaces and logout. It does not enroll either user or exercise a submission. |

## Next review

Prioritize a reproducible teacher and student workflow in an isolated environment. Collect evidence for enrollment, submission, feedback and a fresh session readback before counting that journey as covered. Separately inventory the remaining rules, including media retention, accessibility, archive exports, background activity and release reloads. Track manual checks separately from tests that actually execute in PR CI.

## Added after the initial inventory

The [quiz synchronization suite](../tests/sync-resilience.test.js) covers lost acknowledgements, late rejections, preservation of newer offline answers through reopening and retry, and out-of-order successful receipts. It uses memory storage. A real IndexedDB reload with two browser contexts remains open.

The browserless gate now runs scheduling, Studio sync, teacher sync efficiency, calendar rollover, attachment and submission defaults tests. Node reports line, branch and function coverage for loaded shared JavaScript modules. Unloaded modules are absent from the denominator. This report has no percentage threshold.
