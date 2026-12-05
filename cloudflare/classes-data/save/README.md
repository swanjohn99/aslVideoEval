# PR 3 teacher save — draft handoff

Base: merged PR #234 (857e9371febe6f9d7ef0040ad4b29884516dd036).
Owned files: cloudflare/classes-data/save/ and tests/classes-data/save/.

Exports: createTeacherSave, planClass, readCommittedSnapshot,
createStagedSnapshotReader; pure reconcileClass in planner.js.
The save factory injects storage, views, a verified staged snapshot reader and
candidate inspection. Storage is responsible for authoritative activity checks
and atomic generation publication. No route, migration, or existing UI is changed.

## Provider wiring and verified behavior

`readCommittedSnapshot` supports both the fixture manifest and PR 2's linked
manifest pages. It verifies descriptor pages, raw document lengths and SHA-256,
generation binding, class identities/scopes and page counts before collection
can succeed. Manifest pages contain at most 256 references. The reader still
materializes individual JSON documents; pagination does not make it a streaming
class parser.

Use `createStagedSnapshotReader({authorizeRoot, readPage, readDocument})` for
submitted data. The storage adapter must authorize the authenticated teacher's
save/root binding in `authorizeRoot`, and scope every subsequent read to the
supplied save ID and root. These are additional injected adapter capabilities,
not existing protocol-v1 storage ports. There is no committed-read fallback.
Receipt replay happens before this adapter is invoked. Tests verify raw-byte
corruption/truncation and frozen save/root propagation, not a deployed staging
authorization service.

Inject `readMembership(actor, classId, capturedState)` to return authoritative
active student IDs for a class. It is read after the policy fence; storage must
fence membership mutations in commitPlan. Creating an assignment without this
capability fails with RETRYABLE rather than trusting a submitted roster. An
explicit roster action can override the initial audience and add prior group
submitters back to a replacement.

`stageReconciliations(actor, candidateId, records)` defaults to the storage helper
when present. Large results are staged before candidate inspection/sealing, so
their documents belong to the verified candidate. `readCandidate` must return
the updated root/document count. The ordering test uses a spy and does not
establish persistence of those result documents.

The shared memory test provider now creates a distinct inactive candidate for
each attempt of the same frozen command. Deterministic provider barriers cover
first participation before capture, after the activity read, after sealing and
immediately before publication; duplicate finalization; lost responses followed
by newer saves; bounded policy conflicts; reviewed comparisons invalidated by a
third save; and class ending with a dirty draft. No timers establish write order.

## Remaining acceptance blockers — keep the PR in draft

- External record/index spool and streaming class parser: the default reader caps
  documents at 8 MB and the collector caps the workspace at 16 MB. Class trees
  remain in memory. Do not use this implementation on large workspaces.
- Coordinated storage/view contract: v1's candidate envelope cannot carry the
  injected projection outputs or unchanged descriptor references. Projections
  are validated/exhausted, but storage currently constructs its own baseline
  view. Identical public-byte/view-revision preservation is not established.
- Provider integration: wire verified staged authorization and authoritative
  membership capabilities to PR 2, align its reviewed-revision check and action
  timestamp with the planner, and run the planner against actual D1 storage.
- Complete the fence-capture/activity-read barrier inside the real provider and
  inject failure at every actual publication statement. Memory-provider races
  do not establish D1 atomicity for head, views, rosters, receipts or versions.

No deployment or production integration was performed. These blockers are not
waived by successful fixture tests.

Test command: node --test tests/classes-data/contracts/*.test.js tests/classes-data/save/*.test.js
Existing shared package/workflow files untouched. See the PR validation summary
for the executed test count and results.
