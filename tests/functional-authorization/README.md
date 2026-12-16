# Authorization and accepted-work evidence (N)

Run `node --test tests/functional-authorization/student-work.test.js` with Node 22 or newer. No live accounts, remote services or browser are used.

The fixture applies the repository's complete current personal migrations to isolated in-memory SQLite, wraps statements with the existing D1 interface and atomic batch transactions, and calls production `handleClasses`, class-save and split-planning code. Time is fixed with the Node test clock boundary. This executes server authorization and real persisted BLOBs, not source-text assertions or canned authorization results.

| Case | Observable assertions |
| --- | --- |
| Ownership and revisions | Owner reads/evaluates; another teacher, author and classmate cannot use teacher read/write routes. Stale student and teacher writes reject. Complete work BLOBs and request/revision metadata remain unchanged. Draft/private feedback is absent from the student's response. |
| Membership revocation | Accepted replay is idempotent while enrolled. Both replay and new writes reject after removal, without changing accepted bytes. Class material becomes unavailable while the student's own accepted work remains readable. |
| Assignment access | An enrolled classmate without assignment access cannot start or submit; no response row is created or changed. Another student's accepted work remains intact. |
| Protected Library split | Valid-hash tampering with preserved instructions rejects; stale cohort input rejects. Class document and all accepted work remain byte-identical after rejection. Successful split retains original instruction identity, submission, discussion, private evaluation and published feedback. Started Alice sees only the original, unstarted Bob only the replacement; excluded and removed users cannot read original instructional discussion or start the replacement. Bob's independent submission preserves all original rows and does not inherit feedback. Removed users retain their own response history. |

The split case builds on the earlier integration suite's cohort counts by checking actual content through read routes and inspecting exact SQLite rows. No production behavior changes are included.

Limitations: the D1 adapter uses SQLite transactions in one local process; this is not Cloudflare network/runtime or real concurrent D1 scheduling evidence. Browser authoring, media access and offline storage remain separate assignments. The tests do not claim complete application authorization coverage.

## Focused validation and adverse probes

The strengthened suite passed 4/4 with zero failures, skips or cancellations on Node 24.20.0 (94.412s with coverage under concurrent machine load). Command:

```powershell
node --test --experimental-test-coverage --test-coverage-include=cloudflare/response-comment-blobs.js --test-coverage-include=cloudflare/assignment-sync.js tests/functional-authorization/student-work.test.js
```

This focused Node execution measured `assignment-sync.js` at 97.25% lines / 67.57% branches / 100% functions and `response-comment-blobs.js` at 57.51% / 51.06% / 69.01%. These are only two loaded server modules running in Node; they are not whole-application or native Cloudflare-runtime coverage. Other integration/domain suites cover additional decisions independently.

Four manually selected source changes were exercised only in disposable archived checkouts, with the final dedicated tests copied in and `NODE_TEST_CONTEXT` removed from child environments. The production worktree was unchanged. All four produced expected assertion failures; these deliberate changes are test-effectiveness evidence, not discovered application defects or a broad mutation score.

| Deliberate change to copied production code | Detected outcome | Layered limitation |
| --- | --- | --- |
| Replace `Boolean(context.assignment_accessible)` with `true` in response/start validation | Required 403 becomes 409; two assertions fail | Conditional SQL guards still prevent unauthorized writes. This establishes authorization-response detection, not full bypass of every safeguard. |
| Disable `saveTeacherFeedback` class-teacher check | Another teacher's feedback is accepted (200 instead of 403); owner-permission assertion fails | Demonstrates an actual wrong server business decision and unauthorized write in the disposable fixture. |
| Disable preserved-snapshot equality in `validateSync` | Required INVALID_DOCUMENT becomes ASSIGNMENT_LOCKED; assertion fails | Independent class protection still rejects the write; this probe does not establish data-loss acceptance. |
| Increment the stored teacher revision immediately before the existing forbidden-feedback throw | Status remains 403; exact persisted-state assertion fails with revision 2 versus 1 | Specifically proves a rejection cannot hide an unauthorized durable side effect. |

To reproduce the final probe, copy the source/test tree to a disposable checkout, insert `await db.prepare('UPDATE assignment_response_blobs SET teacher_revision=teacher_revision+1 WHERE assignment_id=? AND student_id=?').bind(assignmentId,studentId).run();` inside the existing failed ownership branch of `saveTeacherFeedback`, then run the focused command. The expected failure is “other-teacher rejection must not alter work or feedback”. Do not apply this deliberate defect to an implementation branch.
