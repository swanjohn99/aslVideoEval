# Studio Authoring as an instructional workspace child

Status: target design and migration plan; runtime unchanged by this document. Existing Studio and workspace rules apply until their corresponding implementation PR is accepted. Start each PR from current main, not the closed PR #428.

## Objective

Classes and each of the four instructional Libraries own a persistent workspace. Edit in Studio opens an integrated Authoring child in the originating tab. Regular Studio remains an independent Evaluation/Participation workspace. Reuse the same multimedia components; do not boot two Studio applications. Teacher Response Library is out of scope.

## Audit of main

- [Classes launcher](../web/classes-data/preview.js#L430) constructs a Studio URL, rejects conflicts/rejections, requires online saving of dirty, pending or new classes, then calls openStudioTab. Same-tab authoring must replace this launch, not simply change window.open to location.assign.
- [Class/Unit Library tree](../web/class-library-ui.js#L81) already accepts an onOpenStudio callback with entry and node context; audit standalone Lesson/Assignment Library and embedded picker callers too. The [Library handoff design](shared-library-interface.md) pauses the manager and releases its ownership to let standalone Studio acquire it. [Studio Library initialization](../web/app.js#L216) acquires libraryLockPrefix, creates another workspace, refreshes and reads the entry. The embedded child must instead borrow the authorized parent workspace without reacquiring its lock or creating a second store.
- [Standalone Studio](../web/app.js) is approximately 6,483 lines, with top-level DOM bindings, global mutable state and guarded initialization. Do not import this entry point into Classes or Library. Existing renderUnitDiscussion, renderAssignmentDiscussion, renderDraftDiscussion and Library rendering paths mount [unit-discussion.js](../web/unit-discussion.js#L169), which has a destroy lifecycle and existing save callbacks. It currently mounts teacher evaluation and other participation capabilities; passing isTeacher or isDraftIsolated alone is not a safe authoring boundary.
- [Teacher Studio content saves](../web/classes-data/teacher-studio-store.js#L424) share the class-blob controller but have their own controller-facing patch path, including ended-class, linked ancestry, assignment protection and pending comment checks. Extract/reuse the actual mutation and validation logic, not a copied implementation. The [Classes adapter](../web/classes-data/classes-adapter.js) owns local edits, autosave and conflict recovery. Existing instructional comment/media persistence can differ by target; inventory stored instruction comments vs published discussion comments, media upload finalization, quiz checkpoints, draft and Library saves. Do not flatten them into a single new persistence mechanism. Check actual store namespaces and accepted-vs-working projection in code; historical documentation is not proof of isolation.
- [Studio coordination](studio-tab-coordination.md) uses account-scoped active-app Web Locks, launch reservation, BroadcastChannel and focus fallback. Preserve it for evaluation and student navigation. [Classes startup](classes-local-first-startup.md) and [Library ownership](shared-library-interface.md#single-editor-workspace-alignment) describe saved-only readers; the four Library reader rollout remains pending. Classes offline build currently excludes Studio. Inspect both offline build closures, dynamic imports, CSS, Workers and release version behavior before claiming offline authoring.

## Target user behavior

- Authoring is teacher-only: edit existing eligible lesson/assignment instructional video, rich text, recordings and assignment quiz checkpoints, using existing permission and business rules. Classes/Library retain tree, title, scheduling, access, publication and configuration controls.
- Keep parent mounted and inert/hidden while authoring; preserve expanded tree, selection, scroll, filters, search and unsaved/pending work. A clearly labeled Back to Classes/Library and browser Back return to the original context without a document reload. Guard active recording, unsaved composer and pending foreground operations; background durable uploads remain owned by their existing services. Browser reload recovers only state supported by durable local storage; never claim an in-progress recording survives a reload.
- Evaluation/Participation opens only saved, authorized published content; retains student submissions, discussions, feedback and existing student functionality. Authoring must not fetch/render student submissions or initialize evaluation-only services. Existing ordinary teacher discussion/reply actions remain available in Evaluation. Existing instructional edit entry points in Evaluation must be inventoried and migrated to the authorized source workspace or gated by the same resource ownership; final target is instructional editing only in Authoring, without losing existing permission-eligible actions. Until cutover preserve legacy paths and protect any overlapping writers.
- When Authoring saves, existing accepted-update sync reconciles Evaluation in place, preserving active selection, playback and unsaved feedback. Never publish a working draft into evaluation/student projections; do not retarget feedback to a replacement assignment. Existing class and assignment protection, linked ancestry, version splitting, quiz rules, authorization and server atomicity remain authoritative.
- Distinguish modes by explicit text labels and shared palette styling, not color alone. Use existing UI design guide; large labeled back control, focus management and keyboard navigation.

## Ownership and lifetime

Retain the current lock names for Classes and the four Library types. One editor each, saved-only extra tabs; do not make authoring available from a reader. Retain current active-app lock identity for Evaluation across teacher/student roles. No renamed competing lock namespace or global Studio lock for Authoring. A child keeps its parent lock and uses the existing account context; it does not authenticate or boot a standalone lifecycle gate again.

Before mutation, acquire a browser-managed exclusive resource lock with a stable canonical key (proposed prefix clipresponse:studio:authoring:v1:). Resolve account plus actual owned document and node identity, including class ID/item ID or Library type/entry ID/nested node ID. Use unambiguous encoding. Identical writable sources must resolve to the same lock; a copy has its own identity. Links continue to be read-only occurrences; source editing uses its actual Library owner. Do not silently bypass a lock on unsupported browsers. Release on orderly child exit, account change, disposal and browser context destruction; ensure async save/recording callbacks cannot mutate a closed or wrong-account editor. Parent lock stays held; evaluation remains independent. No Web Lock is cross-device authorization; retain revision/permission guards. Lock ordering is parent then resource; never wait while holding a conflicting resource or reacquire the parent's exclusive lock. No new persistent lock table, timers or server coordination.

## Composition and save boundary

Compose a small workspace-level navigation/lifecycle owner using existing controllers. Parent and Authoring are sibling views of the same owned workspace; lower-level player, recording, editor, quiz and comment modules stay independent. Avoid cyclic dependencies and avoid introducing a second general-purpose store. Prefer a root-scoped mount/dispose contract and explicit capabilities/dependencies over global document selectors, duplicate IDs or hidden full application boots. Start by using the existing discussion component where safe; extract only the necessary functionality.

Authoring resolves the latest eligible node from the parent working state. Completed actions use the parent's per-class or per-entry autosave/IndexedDB/outbox pipeline with existing revisions, retry identity, atomicity and reconciliation. No implicit network save merely to enter or leave the child, including newly created local items when supported; rejected/conflicted documents keep their existing recovery policy and are not silently edited over. Preserve separate comment/media contracts and existing permission/participation checks, including fresh authoritative checks where required. Offline editing means locally durable authorized operations only; an unavailable protection check must not become permission to modify a locked assignment. Existing background worker and queued-upload ownership must not be duplicated.

## Mandatory HTML-first composition

The embedded Authoring interface must be delivered as static HTML in the original workspace document, not constructed at runtime by JavaScript. This is an architectural requirement, not an optional performance optimization. Follow the existing [HTML-first design guidelines](software-design-guidelines.md#shared-html-partials-for-classes-and-libraries).

- Author the shared Studio markup in authoritative `web/templates/*.html` partials. Reuse existing partials where possible and extract existing static Studio markup where necessary. Assemble snapshots into `web/classes.html`, `web/library.html` and, for genuinely shared components, `web/index.html` at build time with the existing HTML partial system. Do not duplicate hand-maintained markup across the five workspaces.
- The initial Classes/Library HTML contains the complete Authoring shell, including labeled mode header, Back control, breadcrumb, player host, instructional list, text/video/recording controls, quiz/editor hosts and loading/empty/error states. Keep the inactive shell hidden and inert. Use CSS for layout and mode styling; do not mount a hidden standalone Studio or a second account header.
- JavaScript binds behavior and data to existing root-scoped DOM hooks: selection, text content, safe rendering of user-authored rich text, media sources, permissions, visibility, event handlers, state and synchronization. For data-dependent repeated rows and conditional structures, clone native HTML `<template>` elements and bind values. Do not build predictable panels, toolbars, dialogs or editor shells through `innerHTML`, markup strings, `createElement` trees, runtime HTML downloads, or a new rendering framework. Existing specialized dynamic media/editor internals may remain where intrinsically required; do not use them as a justification for generating the workspace shell.
- On entry, activate the existing shell and bind the selected item; on exit, dispose item-specific services and restore the existing parent. Preloading means loading required CSS/module assets, not generating markup or initializing an additional application.
- Reuse scoped data hooks and unique live IDs, including label/ARIA references. Authoring and its parent share one document; hidden controls must not be focusable. Evaluation uses the same static component partials where appropriate without including Authoring-only controls in its active interface.
- Perform markup extraction in a behavior-preserving, independently reviewed step before wiring new functionality where practicable. Run `npm run html:sync`, commit the generated page snapshots, and require `npm run html:check`, existing HTML integration checks and hosted Cloudflare build. Add regression coverage that examines the unexecuted HTML source/DOM for the shell and verifies same-document transitions, shared template synchronization, no runtime shell fetch/construction and no duplicate IDs. Runtime tests must also exercise actual controls and lifecycle, not merely match source text. Do not change protected test expectations or quality baselines without the existing review process.

## Preloading and resource budget

Keep parent startup responsive. Deliver the complete static Authoring shell in the initial Classes/Library HTML via the existing partial build; preload/import side-effect-free authoring module graph after initial interaction readiness (idle with bounded fallback if appropriate). Cache the required asset closure for offline Classes/Library startup, including dynamic imports and Workers where needed. Actual mount happens only when entering. Do not initialize hidden players, recorder, workers, polling, evaluation queries, camera/microphone or download video merely to preload. Fetch/load selected media on demand. Dispose owned media, object URLs, listeners, timers and focus traps on exit. Keep parent state but suspend unnecessary hidden rendering/polling; preserve necessary synchronization and pending-save processing. Target zero additional authentication, class/Library document fetches or D1/R2 operations solely to switch views. Legitimate content saves, authorization checks, media access and synchronization are not zero-cost; measure rather than assume.

## Incremental PR sequence

1. Prerequisite: finish and verify independent Classes/four Library editable vs saved-only reader policy. Preserve existing locks and CI; coordinate with current implementation work rather than reusing PR #428. No dependency on cross-tab focus.
2. Extract shared static HTML partials and test a minimal root-scoped instructional component and explicit authoring capability contract from existing discussion paths. Initially preserve UI behavior and current standalone callers. Prove mount/dispose and unchanged evaluation behavior. Inventory save paths, dependency edges and actual browser asset closure.
3. Wire Classes Authoring child for eligible lessons/assignments through existing Classes state/save controller. Add parent retention, back navigation, resource lock and mutation gate before enabling real editing. Preserve draft, media and assignment safeguards. No forced save or extra app boot solely for navigation.
4. Wire all four Library types, including nested owned nodes and direct entries, through authorized existing Library workspace. Retain parent lock; remove transfer/reacquire path only when all callers are migrated. Cover link/copy distinctions and replacement/splitting.
5. Complete separation of Evaluation and Authoring, including legacy instructional edit entry points, direct URLs and role/account changes. Retain valid evaluation/student launches and response Library modal. Delete obsolete authoring-only tab handoff, resume controls and dead code only after verifying remaining callers.
6. Preload side-effect-free modules and extend offline asset closure; measure cold/warm startup, transition network calls and mount/dispose resource use. No schema or new API proposed.

Every PR adds its focused mandatory regression coverage as part of the change, not as a final cleanup step. Keep rollout documentation and business rules synchronized per PR; do not claim a target rule is already implemented.

## Mandatory evidence

Use existing acceptance jobs, test inventory, and protected-code audit. Do not weaken existing tests, exclusions, coverage thresholds or scanner baselines. Where a protected test legitimately needs changing because an approved rule changes, identify and show the exact changes for owner review. Use isolated synthetic accounts/storage; no destructive staging tests or deployment.

- Real multi-page Chromium: five editor workspaces + Evaluation may coexist; duplicate workspace reader cannot launch editing or mutate; duplicate instructional resource is rejected; different eligible items in independent owned workspaces may edit; lock release/reload/account separation. Test simultaneous launch, unsupported lock behavior and no duplicate parent lock.
- Real browser navigation: tree expansion, filter, search, scroll, local unsaved/pending state restored on Back and browser Back; repeat enter/exit; new local item; refresh/reopen recovery; canceled navigation with unsaved recording/composer.
- Evaluation in another tab: same and different assignments; active selection, playback and unsaved feedback preserved while accepted instruction changes reconcile. No student-submission request from Authoring. No accidental navigation/reload of Evaluation.
- Persistence: actual parent controller, offline edit/reconnect, lost ACK, conflict/rejection, stale participation, started-assignment protection, Library links/splitting, media outbox and quiz edits. Assert persisted data and no unauthorized mutation, not only DOM hiding.
- Lifecycle and performance: no repeat auth or class/Library fetch solely for navigation, no duplicated background services, camera/mic never started by preload, resources disposed, cold and warm asset behavior. Check offline closure and release update with relevant supported browser engines. Run existing coverage/mutation/quality checks and Cloudflare build in hosted PR acceptance. Report exact candidate/base, run links, observed counts, failures and limitations. Never merge a missing or failing gate.

No runtime change, performance measurement, browser proof or deployment is part of this design-only PR.

## #470 acceptance plan

The owner selected “Approve these scenarios for #470” in the implementation conversation. The approval covers the following incremental scenarios. Existing tests remain unchanged. No merge or deployment is included.

| Journey and risk | Expected result | Mandatory PR evidence planned |
| --- | --- | --- |
| Initial load and keyboard access | Shared static shell, unique IDs, inert until mounted, explicit capabilities, focus restored | Browserless HTML and policy assertions, Chromium controls and disposal |
| Five editors alongside Evaluation | Readers cannot launch or mutate, canonical keys exclude duplicate writers, release on exit, reload and account change | Unit keys and Chromium multi-page ownership |
| Teacher navigation | Both Back paths preserve context and guard drafts, saves and recordings, without extra requests or leaks | Chromium navigation and lifecycle counts |
| Save and recover | Parent controller preserves drafts, quizzes and media after disconnect, lost acknowledgments and conflicts. Enforce permissions, links, copies, splitting and protected work | Controller and persistence integration, three-engine offline cache and recovery |
| Published changes | Evaluation keeps selection, feedback and playback. Students see accepted published content only | Chromium cross-tab and projection tests |

### Implementation checkpoint on #449 main (5ae806e7)

The initial HTML now includes the shared inert shell. The question partial and composer labels are shared with standalone Studio. The isolated mount contract takes an owned source, a current authorization callback and explicit actions. A parent must resolve the canonical document and node before entry and recheck authorization at commit. The component never boots a controller. Local Chromium measured zero requests during two direct mount/dispose cycles after module load. This excludes parent startup, media and saves. Cold and warm application timings, memory and offline recovery remain unmeasured.

The #449 reader implementation supersedes the pending rollout note in the historical audit. The next increment must connect the Classes launchers and protect overlapping standalone writers. The current launchers, legacy direct routes, parent save paths and offline module graphs remain unchanged. See the [coverage register](functional-coverage-matrix.md#470-studio-authoring).

### #470 · Cancel Authoring when the parent loses ownership

Pass the parent lifetime as parentSignal. Aborting it cancels an outstanding lock request or disposes the active child, aborts actions and releases the source. The parent retains control of its own workspace lock.

### #470 · Restore parent visibility, keyboard focus and scroll

Supply parentRegions outside the child and the invoking element as returnFocus. Only a successful source lock suspends these regions. Disposal and failed entry restore their original hidden and inert values without remounting the workspace.

### #470 · Keep recordings, drafts and pending saves open on Back

The labeled Back action reads pendingWork() on each attempt. Recording, foreground saving and dirty composer state each have a specific visible message. Resolve the work and retry. Forced parent teardown still releases ownership. Browser history is a separate increment.

### #470 · Guard browser Back in the embedded editor

Pass historyWindow for same-document navigation. The labeled button requests one traversal. The popstate listener rechecks pending work before exit, reinstating the child entry if blocked. Disposal removes the listener. If forced teardown occurs while the child entry is current, neutralize its state and traverse back to the parent unless a Back traversal is already pending. No draft data is put in history; a neutralized forward entry can still exist because browser history entries cannot be deleted directly. The owner approved a native Chromium regression for forced teardown and the next Back, plus a Node regression for an already pending traversal.

### #478 · Expose a saved-only Teacher Studio snapshot

This slice implements the approved **Save and recover** and **Published changes** scenarios above, at the store boundary only. The owner approval recorded in the #470 acceptance plan covers those outcomes. No launcher or Evaluation caller changes in this PR.

| Risk / expected outcome | Evidence and rationale |
| --- | --- |
| Unsaved edit, pending deletion, or new local class leaks into an accepted view | Integration: hydrate and sync real class-store records, compare default and accepted snapshots, check saved instructional asset references and retention of local work. |
| Rejected, conflicted or unconfirmed save changes the accepted view | Integration: freeze actual outboxes, drive the existing sync/controller with controlled transport outcomes, assert saved snapshots remain unchanged and the outbox remains recoverable. |
| Acknowledged update or deletion is missed | Integration: successful receipts advance the saved revision or remove the record; both hydrate and sync expose the result. |
| Extra downloads, lost metadata or unintended publication filtering | Integration: compare metadata, member counts and asset cache; assert unchanged warm sync call counts, retain saved draft classes and historical accepted course records. |

Use `tests/functional-sync/teacher-studio-accepted-snapshot.test.js` (Functional policies and authorization, also selected by coverage) and `tests/red-green/studio-accepted-snapshot.test.js` (Red-green regression evidence and accumulated proofs). These use the real workspace record and controller APIs with isolated memory storage and controlled transport, not a simulated browser. No new browser-dependent behavior is introduced; cross-tab Evaluation reconciliation, selection/playback preservation, actual IndexedDB durability, permissions, accessibility and launcher integration remain covered by the broader plan or pending.

Implementation: `createTeacherStudioStore.hydrate({acceptedOnly:true})` and `sync({acceptedOnly:true})` select `saved` even when a class has dirty working data or is marked for deletion. An explicit `saved:null` omits a working-only creation. Historical course-only records represent accepted downloads/acknowledged commits (verified in the pre-shared-store implementation at 55b880a's parent); retain that fallback only when the saved field is absent. No global change to `recordCourse`, no publication filtering at this boundary, and no change to transport, pending-outbox flush, acknowledgement, metadata or revision handling. In a conflict, the view reflects the last locally accepted snapshot, not an unverified working copy or a newly fetched conflicting revision. The default remains unchanged until separately approved caller migration.

### #479 · Show only accepted class content in Evaluation

This slice implements the approved **Published changes** and **Save and recover** scenarios at the `CloudflareStorage` Evaluation read boundary, building on #478.

| Risk / expected outcome | Evidence and rationale |
| --- | --- |
| Local teacher edits to a published item leak into Evaluation during online sync, offline hydration, or transient-error fallback | Storage integration: `tests/functional-sync/evaluation-accepted-content.test.js` and `tests/red-green/evaluation-accepted-content.test.js` exercise `CloudflareStorage.loadTeacherClassBlobs` across online sync, warm `activeOnly` sync, explicit `sync:false`, offline connectivity, HTTP 503, and network errors with distinct working/saved descriptions. |
| Saved or newly accepted drafts appear in ordinary Evaluation browsing | Storage integration: assert `projectTeacherStudioData` continues to filter out saved and newly accepted draft classes and draft items while exposing acknowledged published updates. |
| Authorization denial (`403`) silently falls back to cached data | Storage integration: assert HTTP 403 rejects directly without cached fallback or marking connectivity offline. |
| Legacy explicit draft lookups break or leak working data into Evaluation | Storage integration: assert `findTeacherDraftTarget` reads the local working view via `teacherClassStore.hydrate()` with zero network requests after `loadTeacherClassBlobs`, and subsequent Evaluation reads remain accepted-only. |

Implementation: `CloudflareStorage.loadTeacherClassBlobs` passes `acceptedOnly: true` to `teacherClassStore.sync` and both `teacherClassStore.hydrate` paths (offline/`sync:false` and transient-error fallback), keeps the `< 500` error rethrow and `projectTeacherStudioData` publication filter intact, and drops `lastTeacherSnapshot`. `findTeacherDraftTarget` hydrates directly from `teacherClassStore.hydrate()` so explicit legacy draft lookups retain their intended working view without reusing Evaluation's accepted-only snapshot or leaking working edits into Evaluation. Cross-tab live playback reconciliation remains deferred.

### #470 · Render the embedded instruction list from supplied content (#482)

The parent maps its already-authorized, ordered instruction comments through
`authoringInstructionRows(items)` in `web/studio-authoring-instructions.js`.
This pure mapper reuses the shared `commentPreview` helper and carries only the
comment ID, a numbered text/video label and plain-text preview. Load it with the
other Authoring modules before entry; no media or submission data is loaded.
Pass the resulting rows as optional `instructions` to `mountAuthoring`, and
provide `actions.select({id, signal, active})` if selection is available.
The shell clones its native row template, presents an explicit empty state for
an empty supplied array, and scopes handlers and rows to the mount lifetime.
Omitting the list keeps existing scaffold-only mounts working. The parent owns
authorization, resolving a selected ID and any playback or editing that follows.

The previously approved [#470 scenarios](#470-acceptance-plan) (initial keyboard
access and teacher navigation) and the explicit #482 expected behavior cover
this slice. Native Chromium directly mounts the real shell to test safe text,
order, IDs, accessible names, keyboard activation, teardown/reentry and zero
requests after module preparation. Focused domain tests cover preview mapping
and the selection capability. Launcher wiring, media playback, saves and
published projections remain separate increments.

### #470 · Resolve a Classes item from current working state (#476)

The legacy row and node-editor launchers now share a Classes source resolver. It resolves the account, class, unit and actual lesson/assignment occurrence in the current editable dashboard, rejects deleted or moved paths, inactive classes, linked ancestry and rejected/conflicted saves, and identifies copies and local revision-zero drafts without network I/O. The source is a canonical identity only; it does not grant permission to modify protected instructions.

The legacy standalone Studio launch remains in service. It saves a dirty/pending/new class as before when online, then re-resolves the same path and account after save, constructs the URL from current objects, and declines to launch if the target is no longer eligible or the save remains unconfirmed. Embedded mounting and mutation capabilities remain deferred.

This slice maps to the owner-approved #470 save-and-recover and workspace ownership scenarios. Functional domain covers deleted/moved nodes, kinds, linked ancestry versus copies, local drafts, rename identity, owner changes, recovery and the retained legacy save policy. The Classes and Library browser regressions job selects the native test that exercises both real launch controls, observes the existing launch API and supplies a controlled save completion that removes the selected item. The test-first [hosted RED run](https://github.com/swanjohn99/aslVideoEval/actions/runs/50398866369) recorded the expected named assertion (three launches instead of two). The test does not exercise actual tab activation, which remains covered by the existing Studio coordination tests. No new API, persistence mechanism, or protected-test changes.

### #470 · Extract the Classes instructional patch rules (#480)

`web/classes-data/classes-instructional-patch.js` isolates the pure in-memory update rules for an already authorized class item (`assertInstructionalPatchAllowed` and `applyInstructionalPatch`), and `createTeacherStudioStore.saveItemContent` calls it inside the existing class-blob transaction. Transport, authorization, dirty-record guards, ended-class checks, linked-library ancestry checks, assignment `definition_revision` calculation, and commit ordering remain in `teacher-studio-store.js`.

This slice maps to the owner-approved #470 **Save and recover** scenario and preserves existing behavior identically: `description`, `asset_id` clearing versus replacement (`video_replaced_at`), defensive cloning of comments and rich text, invalid `comments` and missing `appendComment.id` rejections, `unchanged: true` replay detection without a second write, and pre-transaction rejection of Classes-owned `title`/`publication_state` edits. No new quiz fields, endpoints, or write paths are added.

Evidence uses a truthful `refactor` declaration (`tests/red-green/classes-instructional-patch.json`), characterization tests through `saveItemContent` (`tests/functional-sync/teacher-studio-save-item-content.test.js`), and focused domain tests for the extracted module (`tests/functional-domain/classes-instructional-patch.test.js`), both selected by Functional policies and authorization and functional coverage. Embedded Classes persistence wiring, quiz edits, media finalization, and Evaluation cutover remain separate increments.

### #470 · Build the prompt and study-comment list for Authoring (#483)

`authoringItemInstructions(item)` in `web/studio-authoring-instructions.js` is a pure adapter that projects an owned Classes or Library lesson/assignment into its optional opening prompt (`__prompt__` from `description`/`description_rich` or `asset_id`/`video_asset_id`) followed by its own study comments (`item.comments`). It reuses `commentPreview` and `commentAttachments` from `shared/classes-data/comment-rich-text.js`, stays independent of Evaluation initialization and storage, preserves teacher-visible drafts, stable IDs and stored ordering, deduplicates prompt and comment IDs, rejects linked Library occurrences while accepting copied Library content, and excludes discussion replies, submissions, feedback and quiz answers.

`mountAuthoring` in `web/studio-authoring.js` now accepts an optional `item` input alongside the existing `instructions` list contract. When `instructions` is omitted and `item` is supplied, it adapts the item through `authoringItemInstructions` and `authoringInstructionRows` before binding the existing shell list; switching source items disposes the prior mount, drops old rows and selection handlers, and binds only the new item's rows. Explicit `instructions` and scaffold-only mounts keep their existing behavior. No writes, player activation or live launcher changes are included.

This slice maps to the owner-approved [#470 acceptance plan](#470-acceptance-plan) (initial keyboard access and teacher navigation) and the explicit #483 expected behavior. Pure domain tests cover blank, text-only and video prompts, copied and nested Library content, duplicate IDs, teacher drafts, exclusion of unrelated discussion records and `mountAuthoring`'s `item` input. A native Chromium proof verifies that mounting with an owned item populates its rows and switching source items drops old rows and selection without loading Evaluation or making network requests. Live launcher wiring, media playback, persistence and Evaluation reconciliation remain deferred.

### #470 · Reject linked Library targets and resolve owned source IDs (#477)

`web/classes-data/library-catalog.js` now checks link/copy semantics from `shared/classes-data/library-model.js` before matching `nodeId` in `libraryNode`, rejecting linked targets matching the requested ID and linked unit ancestry while preserving copied nodes and general-purpose lookup of owned Library roots and units. `resolveLibraryAuthoringSource({accountId, entry, nodeId})` resolves only direct `lesson`/`assignment` entries and owned `lesson`/`assignment` descendants from the entry tree, returning `{kind, node, source: {accountId, workspace: entry.library_type, documentId: entry.id, nodeId: node.id}}` using the saved document type rather than route aliases or nested item types. `libraryStudioUrl(entry, node)` applies the same validation against the owned document tree and rejects detached caller-supplied objects while keeping the existing eligible `/studio?...` URL format and tab coordination unchanged.

This slice maps to the owner-approved [#470 acceptance plan](#470-acceptance-plan) (five editors alongside Evaluation and save/recover link/copy ownership) and the explicit #477 scope. Focused domain tests (`tests/functional-domain/library-authoring-source.test.js`) cover all four Library roots, linked targets matching the requested ID, linked unit ancestry, copied nodes, detached caller objects, route aliases, missing IDs and distinct entry IDs via `authoringKey`. The standalone proof (`tests/red-green/library-authoring-source.test.js`) fails on base and passes on the candidate with identical assertions. No fetch, write, lock acquisition, launcher cutover or picker rewrite is included.

### #470 · Extract the Library instructional patch rules (#481)

`web/classes-data/library-instructional-patch.js` isolates the blob Library clone, owned-node lookup (via `libraryNode` from `web/classes-data/library-catalog.js`), and allowlisted instructional patch rules (`title`, `description`, `asset_id`, `comments`, `quiz`, explicit clears, deep copies, and `video_replaced_at` replacement/clear semantics) into `patchLibraryEntryContent(document, patch, {nodeId, now})`. `saveLibraryEntryContent` in `web/app.js` delegates to it while retaining `studioBlobLibrary.save`, `studioBlobLibrary.get`, `projectBlobLibraryNode`, notifications, recovery, and the separate legacy `/api/teaching-library/` branch unchanged.

This slice maps to the owner-approved [#470 acceptance plan](#470-acceptance-plan) (**Save and recover** link/copy ownership and persistence boundaries) and preserves existing behavior identically: only the selected owned node inside a cloned document is patched; sibling nodes, tags, document revision, and configuration stay untouched; non-allowlisted and inherited fields cannot patch a link or ancestor; and rejected lookups throw before any workspace save occurs. No new store, lock transfer, or launcher cutover is introduced.

Evidence uses a truthful `refactor` declaration (`tests/red-green/library-instructional-patch.json`), focused domain plus caller-level workspace tests (`tests/functional-domain/library-instructional-patch.test.js`, selected by Functional policies and authorization and functional coverage), and a native Chromium test (`tests/functional-sync/browser/library-instructional-patch-browser.test.js`, selected by Offline recovery and mapped in `scripts/coverage/browser-only.json` for owner review of the two `web/app.js` entrypoint wiring lines). Embedded Library authoring wiring, lock borrowing, and legacy route removal remain separate increments.

### #470 · Connect Classes to embedded Authoring and protect saves (#510)

`web/classes-data/preview.js` now wires both the row `Edit in Studio` button and the node-editor `Edit in Studio` button through the same launcher boundary (`launchClassesAuthoringSource` in `web/classes-data/classes-authoring-source.js`). When staged with `?authoring=embedded`, launching resolves from the current working state (including revision-zero drafts) without forcing a save, mounts `<section data-authoring>` via `mountAuthoring` with the parent signal, instruction list, focus restoration, and both guarded Back paths (Back button and browser Back), and disposes immediately on ownership loss, account change, or pagehide. Default live `/classes` navigation retains the existing complete Studio editor until the remaining authoring composers are wired.

`createClassesAdapter` in `web/classes-data/classes-adapter.js` exposes `patchInstructionalContent(target, patch, options)`, routing authorized patches through the serialized queue, `classes-instructional-patch.js`, `definitionRevision`, IndexedDB, outbox, and autosave. It preserves retry identity, pending work, conflicts, rejection recovery, and linked ancestry restrictions, rechecks ownership/account/session activity after async work, and keeps protected assignment writes disabled unless verified unlocked (never inferring permission from a cached zero-start count).

To prevent simultaneous legacy instructional writes while embedded Authoring holds the `clipresponse:studio:authoring:v1:` resource lock, `web/studio-authoring.js` exports `isAuthoringLocked`, which blocks simultaneous `saveItemContent` writes in `web/classes-data/teacher-studio-store.js` and draft resolution (`findTeacherDraftTarget` in `web/cloudflare-storage.js`, covering all `web/app.js` direct URLs including URLs without `edit=1`), while preserving ordinary Evaluation, feedback, and student access.

Remaining to activate in the next two PRs:
1. Wire the rich-text, video recording/upload, and assignment quiz checkpoint composers plus live participation verification safeguards into the embedded Authoring shell.
2. Wire the four Library workspaces and switch the default Classes/Library launchers over to embedded Authoring once every workflow replacement is complete.

### #470 · Enable rich-text instructions, video playback, upload and recording (#511)

`web/templates/studio-authoring.html` (synchronized into `web/classes.html` and `web/library.html` via `npm run html:sync`) and `web/studio-authoring.css` now include static viewer, editor, action, and pending-upload hosts while preserving all existing inert-shell invariants.

Reusable, workspace-independent modules power non-quiz authoring for Classes and all four Libraries without booting Evaluation or student submission services:
- `web/studio-authoring-mutations.js`: pure add/edit/delete/replace-video patch builders and `finalizeAuthoringVideoJob`, preserving timestamps, immutable fields, `video_replaced_at` semantics, idempotent retry by stable comment ID, and separation from ordinary discussion posts.
- `web/studio-authoring-media.js`: `createAuthoringMediaClient` reuses the shared account-scoped `createMediaSession`, `createAttachmentUploadAdapter`, `bindMediaPlayer`/`clearMediaPlayer`, `local:` IndexedDB playback leases, and `/api/media/cached/:id/permission` authorization without creating `CloudflareStorage`, student stores, or Evaluation controllers.
- `web/studio-authoring-editor.js` and `web/studio-authoring.js`: bind the selected instruction to the viewer and player hosts, reuse `createCommentEditor`, `renderCommentRichText`, `ensureCommentAttachmentsReady`, `recordStudentSubmission` (`unified-recorder.js`), and `openVideoPopup`, connect live `{recording, saving, dirty}` state to both Back button and browser Back (`popstate`) guards, request media devices only on explicit user action, ignore stale callbacks, release tracks/leases/object URLs/listeners on exit, and preserve queued uploads in `mediaSession` on exit.

`web/classes-data/classes-authoring-source.js` exports `supportsEmbeddedClassesAuthoring(resolved)` and `web/classes-data/preview.js` activates embedded Authoring by default for owned Classes lessons (`kind === 'lesson'`), while retaining the existing Studio tab route for Classes assignments (quiz checkpoints and live participation verification remain in the next PR). Staged `?authoring=embedded` continues to open embedded Authoring for both lessons and assignments.

### #470 · Complete assignment quizzes, protected edits and Classes cutover (#512)

#### Shared component boundaries (audit of merged #517 vs regular Studio)
- **Shared static HTML partials**: `web/templates/studio-question.html` (video quiz checkpoint controls) and `web/templates/studio-authoring.html` (embedded shell including the static `[data-authoring-assessment-quiz]` ordinary assignment quiz section) are built once and synchronized into `web/classes.html`, `web/library.html`, and (for `studio-question.html`) `web/index.html` via `npm run html:sync`.
- **Extracted shared question controller**: `web/studio-question-controls.js` extracts `parseQuestionChoices`, `syncQuestionChoicesSelect`, `buildCheckpointQuestionPayload`, and `bindQuestionCheckpointControls` from `web/unit-discussion.js` so both regular Studio and embedded Authoring share one implementation of zero-based choice selection, open-ended handling, and reply/attachment/unlocked-assignment guards. It also provides `normalizeQuizAssessmentQuestion`, `buildQuizAssessmentPatch`, and `bindAssessmentQuizPanel` for ordinary assignment quizzes (`item.assessment` with `type: 'quiz'`, validated by `shared/classes-data/instructional-content.js`), keeping Evaluation-only services out of Authoring and keeping quizzes out of lessons.
- **Shared instructional patch contracts**: Both `web/classes-data/classes-instructional-patch.js` and `web/classes-data/library-instructional-patch.js` now preserve and validate `assessment` on assignments without field loss while rejecting/ignoring quizzes on lessons.
- **Protected edits and authorized replacement**: `createClassesAdapter.patchInstructionalContent` in `web/classes-data/classes-adapter.js` performs fresh participation verification via `readParticipation` (`/api/classes-data/teacher/classes/:id/participation`) for saved assignments. Offline or unavailable/missing checks throw `PROTECTED_WRITE_DISABLED` and leave protected content unchanged. When participation starts between open and save (`retained: true`), in-place edits are refused (`ASSIGNMENT_LOCKED`) unless the teacher authorizes replacement, which closes the started version (`closes_at`, `close_origin: 'manual_close'`) and creates a new draft replacement (`predecessor_id`, `version + 1`, `definition_revision`) with the instructional patch applied.

#### Read-only Classes behavior and Classes cutover
- Both Classes `Edit in Studio` launchers (row `.classes-edit-in-studio` and node-editor `[data-edit-studio]`) now launch same-document embedded Authoring for eligible owned lessons and assignments without forced saves or `openStudioTab` transfers.
- In read-only Classes (duplicate tab, ended/archived class, or blocked save), both `Edit in Studio` launchers remain visible and disabled with an accessible reason (`title` and `aria-description`), direct edit URLs (`?authoring=embedded`) cannot activate Authoring, saved-only browsing stays available, and losing ownership while the node editor is open immediately disables `[data-edit-studio]` and `[data-save]`.
- `web/app.js` guards legacy Classes direct edit URLs (`edit=1` / `from=classes`) and Classes draft fallbacks so standalone Studio remains an accepted-only Evaluation/Participation workspace without activating a duplicate Classes instructional writer.

#### Temporary legacy callers retained for #513 / #514
- Library launchers (`web/library-page.js`, `web/class-library-ui.js`, `web/teaching-library.js`) and `studioLibraryEntry` in `web/app.js` remain active until Library embedded Authoring cutover in #513.
- `studioEditUrl` in `web/classes-data/views/node-editor.js`, `findTeacherDraftTarget` in `web/cloudflare-storage.js`, and legacy `launchClassesAuthoringSource` fallback options remain until final cleanup in #514.

### #470 · Connect all four instructional Libraries and retire the edit handoff (#513)

#### Shared Library Authoring adapter and persistence
- **Shared entry point reused**: Class, Unit, Lesson, and Assignment Libraries mount the exact same `mountAuthoring` shell (`web/studio-authoring.js`), `web/templates/studio-authoring.html` partial, `web/studio-authoring.css`, `bindAuthoringEditor` (`web/studio-authoring-editor.js`), `studio-question-controls.js`, and `createAuthoringMediaClient` (`web/studio-authoring-media.js`) used by Classes. Teacher Response Library (`type === 'response'`) remains outside scope and unchanged.
- **New thin adapter**: `web/classes-data/library-authoring-source.js` mirrors `classes-authoring-source.js` with `libraryStudioDisabledReason`, `libraryAuthoringBreadcrumb`, `loadLibraryAuthoringTarget`, and `saveLibraryAuthoringPatch`. Targets are always resolved from the latest `workspace.get(entryId)` via `resolveLibraryAuthoringSource`, using the owning entry's `library_type` and canonical `node.id`, rejecting linked targets and linked ancestors while allowing independent copies and nested owned lessons/assignments.
- **Parent-owned persistence and lock retention**: Edits route through `patchLibraryEntryContent` + `workspace.save(next)` while keeping the parent Library Web Lock held throughout. Existing frozen outboxes, `save_id` replay after lost acknowledgments, HTTP 409/403/422 conflict/rejection preservation, `protectedContentChanged` propagation, sibling/tag/favorite preservation, `video_replaced_at` replacement semantics, and `onSaved`/`syncLibraryClasses` reconciliation are reused intact. `mountClassLibrary` exposes `syncLocal()` so local saves update the parent list without disturbing search, favorites filter, tree expansion, or scroll.

#### Read-only guards and retired handoff / standalone routes
- **Read-only Libraries**: In every read-only Library tab (and on blocked pending saves), **Edit in Studio** stays visible and disabled with an accessible reason (`title` and `aria-description`) while keeping its exact accessible name `Edit in Studio`. Picker dialogs (`openLibraryPicker`) expose only copy/link actions with no Authoring activation. `Edit in Studio` is no longer disabled solely for being offline.
- **Retired callers**: Removed `openLibraryItemInStudio`, `Resume Library` UI, lock transfer/reacquisition, and `canNavigateExistingStudioTab` from `web/library-page.js`; removed the `openStudioTab` import and fallback from `web/class-library-ui.js`; removed `studioBlobLibrary`, `openBlobLibrary`, `saveLibraryEntryContent`, `renderLibraryDiscussion`, `librarySyncChannel`, `notifyLibraryUpdated`, `studioLibraryEntry`, `pendingStudioFromLibrary`, and unused imports from `web/app.js`.
- **Direct URL cutover**: `web/app.js` detects `legacyLibraryEditUrl` (`library_entry`, `library_workspace`, `library_node`, or `from=library`, with or without `edit=1`), strips all Library edit query parameters via `history.replaceState`, shows a calm notice directing teachers to edit from Library, and remains in ordinary Evaluation browsing without acquiring a Library lock or booting a Library workspace. `syncLibraryClasses`, ordinary Evaluation, discussion, Student Studio, Teacher Response Library, and the separate legacy `/api/teaching-library/` server endpoints remain intact.
