# PR 3 Teacher reconciliation and concurrent saves

## Outcome and ownership

Own cloudflare/classes-data/save/ and tests/classes-data/save/. Depend on PR 1; inject storage and view providers. Implement pure planning, orchestration and a basic synthetic activity command. Use doubles while PRs 2 and 5 develop. Existing UI, routes, migrations and shared build files belong to other PRs.

## Save algorithm

1. Authorize scope and validate protocol and canonical request metadata hash. Look up the receipt before fetching staged bytes or checking current deadlines. Same ID/hash returns its original result; same ID/different hash fails. Only a new command proceeds to actual byte/hash and action validation.
2. Read current head. Set expected_revision = reviewed_revision ?? base_revision and require that exact value to match. Otherwise return WORKSPACE_CHANGED and a read-only immutable descriptor, preserving the local draft. A supplied reviewed revision cannot fall back to a matching base. A save confirmation applies only to the revision reviewed.
3. Diff current and submitted manifests by stable IDs. Capture teacher-wide activity/policy counters and affected class fences before reading activity. Stream each affected class and spill planned output as immutable chunks. Reuse unchanged references. No unbounded whole-workspace parse.
4. Apply the rules below and build student-view inputs through the injected provider. Prepare output hashes, index changes and roster/version records.
5. Publish through storage.commitPlan once. Re-read/replan activity or time conflicts at most twice under the same frozen request. A changed teacher head always surfaces a user conflict. No automatic merge.
6. Return the receipt. Resolve unknown outcome by the same save ID before retrying the same frozen command. A client never invents a fresh ID to retry an unknown accepted save.

Each successful changed save advances the teacher revision once. Only changed classes advance class_revision; identical public bytes retain view_revision. A no-op still writes a scoped receipt but retains workspace revision. Generated version IDs derive from save_id and original identity or are durably bound before commit; replan/replay cannot duplicate replacements.

Large normalized version/roster/index results are staged as inactive generation data through storage. The final commit uses the root pointer and conservative teacher-wide fences. Never divide one logical teacher save into independently visible class commits. Activity on another class can therefore cause a safe internal retry; measure this cost in PR 6.

## Protected content, rosters and deletion

Use current authoritative activity. In the basic prototype a server-accepted started/submitted event protects its original assignment. Offline local work alone does not establish accepted participation. Preserve opaque quiz/timed metadata while deferring specialized semantics.

An instructional edit of protected content creates a new draft version and retains the original definition and work. Creation closes the old version to new submissions. The old list keeps accepted submitters. The new list starts with the teacher's intended audience before closure, excluding prior submitters across the version group. A teacher can explicitly add prior submitters back. Drafts cannot accept activity. Cosmetic and schedule changes follow existing policy and the business rules.

Deleting a parent computes the protected ancestor closure. Keep each locked assignment in its original path and retain every required parent. Delete unprotected sibling branches. No special orphan unit is created. A direct locked-assignment delete returns PROTECTED_DELETION with affected IDs and leaves the draft intact. An omitted protected assignment from a stale snapshot is restored through the same preservation pass. Teacher confirmation cannot erase accepted student work. Cross-class moves are unsupported in this prototype and fail validation.

## Time and archives

Use the existing calendar helpers through a pure adapter. Future schedules preserve local clock times on time-zone change. A default-hour change leaves existing deadlines intact. Manual closes keep their original instant. Ended classes remain readable and read-only for teacher edits, while independent assignment windows can extend past class end.

Browser deadline feedback is advisory. The commit validates time again. A rejection includes affected IDs/current state for draft recovery. If save outcome is unknown, resolve the receipt before reverting anything. An archive transition uses this same guarded publication path and cannot independently rewrite the teacher head.

PR 3 owns the isolated admin archive-reconciliation command. The clock endpoint advances trusted fixture time; the explicit reconcile-archives command then stages and publishes the archive transition through the same save/receipt protocol. Archive reads do not mutate. Run the same reconciliation before a teacher save when elapsed class placement requires it, surfacing the resulting revision mismatch instead of silently applying a draft to an archived class.

## Synthetic activity acceptance

Take a trusted synthetic student plus stable event ID. In one batch check membership, publication, roster, immutable version, current participation window, then insert accepted activity and bump the owning class epoch. Duplicate event with same payload returns original acceptance; different payload conflicts. The test route cannot bypass the command's checks.

Require definition_revision from the view actually read by the student. Test an unlocked teacher edit committing first under the same assignment ID/display version. An event carrying the old definition must fail; after refresh, a new event for the eligible definition may succeed. Keep this separate from the replacement-closes-old-version test.

If a student event commits first, the teacher plan must preserve it and exclude that submitter from the replacement by default. If replacement commits first, a later first submission against the closed old version fails. Membership and roster mutations used for either decision are fenced too. Do not attach real student submissions or media to this test command.

## Required concurrency evidence

Use deterministic barriers. Start first-participation cases with zero prior events. Insert activity before planning, between fence capture and activity read, after activity read, and just before commit. Test both write orders, a revoked membership, changed roster, exact cutoff and class ending during preparation.

Test two teachers' devices saving one base, reviewed override, a third save during manual comparison, duplicate simultaneous finalizations and response loss followed by a newer save. Test mixed protected/unprotected parent deletion, repeated deletion and archive transition while a draft is dirty. Fail each commit statement in turn and verify no partial head, view, roster, receipt or version publication.
