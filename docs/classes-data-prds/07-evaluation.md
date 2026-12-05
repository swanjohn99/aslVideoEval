# Database evaluation and implementation handoff

PR 7 delivers this checklist with observed results for the exact deployed revision. These PRDs describe planned work; no implementation or deployment is claimed by their creation.

## Owner session

Provide the isolated URL, synthetic sign-in instructions, fixture seed/clock and a way to inspect measurements outside the permanent product UI. Use the existing Classes interface for ordinary creation, editing, search, reorder, explicit save, reopen, archive search and copy. Include a class and archive that split internally.

The owner decides when the database approach is satisfactory through hands-on use and inspecting its behavior. Performance targets follow that judgment. Database acceptance is separate from quiz/timed and production readiness.

## Correctness checklist

- Published future material is readable, draft ancestors hide content, and synthetic participation checks current timing and roster.
- One browser profile has one editor. Comparison tabs are read-only.
- Two computers start at 44. One saves 45. The other compares without losing its draft and explicitly saves the merged result as 46. Another intervening save is detected.
- A lost successful response recovers its receipt without replacing a later saved workspace.
- First student activity races the teacher edit in both commit orders. Accepted work and original instructions survive.
- Parent deletion removes unprotected branches and retains locked assignments with their original ancestor chain.
- Creating a replacement closes the old version and preserves the targeted audience before excluding prior submitters. Explicit add-back is represented; actual email is deferred.
- A class ends while an independent assignment stays open or starts later. Content stays readable and teacher instructional editing is read-only.
- Future schedules keep local clock times across time-zone changes. Default-hour changes preserve deadlines. Manual closes remain fixed.
- Reconnect verifies class access. Removed students retain their own submissions and returned feedback.
- Split documents preserve order, IDs, bytes and access. Interrupted save cannot expose a partial generation.
- Existing Classes rows, dates, search and ordinary workflow match their baseline.

## Evidence and interpretation

Record commit, Worker version, DB fingerprint, migration set, fixture version/hash, protocol, device/browser, cold/warm cache and clock. Attach measurements outside source control. Exclude credentials and private response content.

Report read/write rows, queries, bytes, CPU/wall time, latency, errors/retries and storage together. Include regressions and explain baseline output differences. SQLite establishes fixture integrity. Miniflare establishes local provider behavior. Remote D1 establishes only the tested profile. Hands-on use establishes the owner's decision for that scope.

## Next phase

After database acceptance, prepare separate technical PRDs for detailed quiz, timed attempt, recording, grading, enrollment, real media and production integration. Revisit size/contention choices using measured results. The application business rules remain the product authority.
