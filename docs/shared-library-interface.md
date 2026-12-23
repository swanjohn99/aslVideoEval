# Shared Library Interface for Classes, Units, Assignments, and Lessons

Teachers use the same tree, controls, and editing workflow across **Classes** and the **Class**, **Unit**, **Assignment**, and **Lesson** Libraries. They can reuse teaching material without carrying a previous class's student work or administration into the next one. The **Teacher Response Library** remains separate.

## What gets saved where

- **Use one class document with two kinds of fields on each node.** Keep reusable instructional content and class settings together in the class's existing D1 document (`class_blobs`) and browser IndexedDB cache. The field-ownership boundary governs what is included when exporting via **Add to Library**; it does not require two storage records per node.
- **Keep student work separate.** Enrollment, discussions (`lesson_teacher_comment_blobs`, `lesson_student_comment_blobs`), attempts, submissions (`assignment_response_blobs`), and teacher feedback stay in their existing records. Only the class and occurrence identities connect them to the teaching material.

### Example · Saving a unit from ASL 101

| Data in ASL 101 | Saved Unit Library entry | Remains in ASL 101 |
| - | - | - |
| Greetings unit and owned lessons | Independent instructional copy | Original teaching material |
| Linked assignment | Direct reference to its Library source | Existing link and local settings |
| Instructions, quiz questions, video and attachment references | Reusable content with authorized media references | Original content and media access |
| Expected response format | Reusable default | Existing setting or override |
| Dates, grace period, publication, eligibility, recording and attempt limits | Omitted | Unchanged |
| Discussions, student submissions and feedback | Never included | Existing separate records |

- **Add to Library.** The browser walks the selected branch, copies only allowed reusable fields, assigns fresh `id` and `slot_id` identities to owned nodes, and stops at each live link (preserving its direct link reference). The server validates exported fields (rejecting Classes-only settings), ownership, link targets, and media/attachment permissions before saving a new independent Library document. Invalid exports are rejected without modifying the class or losing the local draft.
- **Later saves follow ownership.** Editing ASL 101 saves its class document (`class_blobs`). Editing the exported unit saves the Unit Library entry (`library_blobs`). Saving a Library copy leaves the original independent. A linked item follows its source and keeps its own class settings.

## Shared interface and tree rules

- Give teachers the same controls for browsing, expanding, creating, editing, and rearranging items at every applicable level.
- Show only the controls that apply in each workspace. For example, teachers can expand a saved unit or class template and manage its lessons and assignments in place.
- **Choose Link or Copy at every level.** This includes starting a class from a Class Library template, adding a unit to a class, and adding lessons or assignments to a parent (in Classes or inside a Class/Unit Library).
- **Give each class its own identity.**
  - **Link** keeps the template's instructional tree read-only and follows its updates while the class is active. A linked root Class retains its own `id`, editable class `title`, `tags`, `favorite`, `timezone`, `deadline_time`, comment preferences, retention policy, export setting, and administration controls.
  - **Copy** gives the class an editable tree and preserves nested links.
  - Both start in `draft` with null dates, `grace_days: 0`, independent publication, schedules, enrollment, and student work.
- **Allow repeated links with stable opaque occurrence IDs.** Keep existing single-column `assignment_id` and `lesson_id` primary keys in D1 (`assignment_response_blobs`, `lesson_teacher_comment_blobs`, `lesson_student_comment_blobs`). Give template children stable `slot_id`s inside Library documents, and give every instantiated occurrence in a class a unique opaque occurrence `id` (generated as `'occ:' + sha256(classId + ':' + parentOccurrenceId + ':' + slotId).slice(0, 32)` or a UUID). Week 1 and Week 15 can link the same assignment in the same unit with independent schedules, eligibility, attempts, submissions, and feedback, and moving or detaching an occurrence preserves its `id` and student work without any D1 primary-key migration.
- **Linked nodes are always read-only for instructional content.** Teachers edit shared content at its original source. Class settings belong to the class and remain editable separately. When a node is read-only because an ancestor Unit or Class is linked, the UI identifies which linked ancestor controls it and provides navigation to the source or an explicit detach option on that ancestor.
- **Show the relationship during selection and after adding the child.** Explain both choices in plain language in the picker and keep the selected relationship label visible on the child row in the tree. **Link** is disabled for unsaved local-only Library entries (`revision === 0`) so classes never persist dangling server references; **Copy** remains available offline from cached/local entries.

| Choice | What the parent stores | Effect of editing the original |
| - | - | - |
| Link | Reference (`library_id`, `source_chain`, `template_slot_id`) + local class settings | The linked child reflects the change while the class is active. |
| Copy | An independently editable child (preserving nested links inside it) | The copy stays unchanged. |

- **Preserve child relationships when copying a parent.** At each level, keep links pointed at the same originals and make fresh copies of independent children. For example, copying Greetings keeps Introducing Yourself linked and gives the new unit its own editable Record a Greeting assignment.
- **Convert one link into an independent copy (`Detach`).** Where the target itself is the linked node inside an editable context (including a root Class linked to a Class Library template, a linked Unit inside an editable Class, or a linked Lesson/Assignment inside an editable Unit), detach the selected link in place. Preserve occurrence IDs, nested relationships, class settings, `definition_revision`, and student work.
- **Keep new children and independent copies inside their parent.** A lesson created inside Greetings appears only in that unit unless the teacher explicitly saves it to the Lesson Library.

## Reuse and inactive classes

- **Freeze inactive classes automatically.** `class_blobs.ends_at` tracks each class's end timestamp. A published class past `course.ends_at` that still has open published assignments (for example, an active grace period or manual close pending) remains `active = 1`—highlighted in yellow in Teacher Classes (separate PR) to remind teachers to close those assignments manually—while Library reconciliation and [#390](https://github.com/swanjohn99/aslVideoEval/issues/390) splitting skip it once `course.ends_at <= now`. Once all published assignments are closed (`effectiveClassInactivationAt <= now`), the hourly `scheduledCleanup` cron transitions `active = 0` and strips live Library link pointers (`freezeClassLinks`) into a self-contained snapshot **without altering `definition_revision`**. Library updates and deletions never change archived or post-end-date snapshots. Authorized media, active grace periods, and individual extensions continue working unchanged.
- **Keep direct Copy from Inactive + Save to Class Library.** Teachers can directly copy an inactive class in Classes (with `copyClass` clearing `starts_at`, `ends_at`, origins, `grace_days`, `closes_at`, and publication status so the new class starts in `draft`), or save an inactive class to the Class Library first as a reusable template.
- **Keep semester data in Classes.** Exclude enrollment, eligibility, submissions, discussions, feedback, schedules, publication status, `allow_content_export`, and closures from templates and copies.

## Controls by workspace

Only **Classes** shows administration controls. Apply the same rule to every row, including children inside a saved unit or class template. Each action still depends on item type, link state, permissions, and locks.

| Controls | Classes | Class & Unit Libraries | Assignment Library | Lesson Library |
| - | - | - | - | - |
| Search, tags, favorites | Yes | Yes | Yes | Yes |
| Create, edit, duplicate, delete | Yes | Yes | Yes | Yes |
| Expand and rearrange children | Yes | Yes | — | — |
| Add from Library (Link / Copy) | Yes | Yes | — | — |
| Add to Library | Yes | Owned children | — | — |
| Make independent copy (Detach) | Yes (linked root/unit/item) | Yes (linked children) | — | — |
| Edit in Studio | Yes (editable items) | Yes (owned nested items) | Yes | Yes |
| Expected response format | Yes (with Library inherit/override) | Yes (assignment rows) | Yes | — |
| Recording restrictions, time limits, attempt/retry limits | Yes | — | — | — |
| Publication status | Yes | — | — | — |
| Schedule and grace period | Yes | — | — | — |
| Student eligibility | Yes | — | — | — |
| Close for Submission | Yes | — | — | — |
| Enrollment and invitations | Yes | — | — | — |

## Linked content and interim student-work rules

- **New children arrive as drafts.** When a Library unit or class template gains a child, active classes linked to that unit/template receive the new child as `draft` with null dates. Students cannot see it until the teacher publishes it and its ancestors are published.
- **Keep class settings editable.** Publication, schedules, grace periods, eligibility, recording restrictions, time limits, and attempt/retry limits belong to the class. Reconciling a Library update preserves all class settings.
- **Only expected response format travels with an assignment as a Library default.** Linked assignments store a nullable `response_mode_override` (`null` = inherit from Library). Editing recording rules or max attempts without changing response format leaves `response_mode_override: null`.
- **Interim in-place assignment edits (until [#390](https://github.com/swanjohn99/aslVideoEval/issues/390) PR 5 lands):** Before linked-assignment splitting activates (superseding [#380](https://github.com/swanjohn99/aslVideoEval/issues/380)'s student-level version pinning):
  - Instructional, quiz, and setting edits apply in place on active classes (updating `assignment_response_blobs.assignment_version` atomically on `saveTeacherClass` rather than blocking with `409 ASSIGNMENT_LOCKED` or creating replacement assignments). Once #390 PR 5 lands, protected Library edits on locked linked occurrences split per [Linked Assignment Splitting](linked-assignment-splitting.md) rather than rewriting `assignment_version` over started work.
  - Deleting an assignment with started students remains blocked in Classes (`409 ASSIGNMENT_LOCKED`).
  - When recording quiz checkpoint answers, the server snapshots `question_prompt` and `selected_choice_text` into `submitted_data.quiz.answers` so teacher review remains readable even if a question is edited or removed later.
- **Keep recording rules and attempts independent.** Relaxing a recording restriction or increasing the time limit never grants another attempt or resets attempt history.

## Library edits, removals, and deletion impact

- **Warn at the source with local impact counts.** Compute distinct affected active classes and assignment occurrences directly from the teacher's synced active classes in IndexedDB (**0 extra D1 reads**), excluding inactive classes, independent copies, and published classes whose `course.ends_at <= now` (even if kept `active = 1` due to open assignments). Reusable Library entries have no Archive action.
- **Lesson video replacement.** Allow replacing a lesson instructional video without checking for student comments. A general warning explains that existing timestamps may lose context. Student/teacher discussion messages remain visible, with old timestamps detached at playback time (never seeking in the replacement video and never mutating single-writer `lesson_student_comment_blobs`).
- **Lesson discussion cleanup.** Removing a lesson from a class (either directly in Classes or via Library Unit/Template reconciliation) atomically deletes its rows in `lesson_teacher_comment_blobs` and `lesson_student_comment_blobs` inside `saveTeacherClass` (and `deleteTeacherClass` deletes all comment blobs for the class), releasing `media_references` immediately.
- **Deletion policy for linked assignments & parent containers:**
  - When a Library assignment is deleted (or removed from a linked Unit/Template):
    - On the **server**, `markAssignmentStarted` and first-save `saveStudentResponse` (when no `assignment_response_blobs` row exists yet) run 1 indexed PK check against `library_blobs` for the item's `library_id` / `source_chain` (0 extra reads for unlinked assignments or already-started students) and reject unstarted starts immediately.
    - During **browser reconciliation**, active occurrences with `students_started === 0` are removed automatically; occurrences with `students_started > 0` convert in place to `source_deleted: true` tombstones (preserving parent unit shells, blocking new starts, and letting already-started students finish against the last available class content and media).

## Shared storage and browser-piggybacked synchronization

Use the Classes local-first architecture across all five workspaces:

- **D1 storage (`library_blobs`):** Modeled on `class_blobs`, storing one gzipped JSON document per top-level Class template, Unit, Assignment, or Lesson (`entry_id`, `owner_id`, `library_type IN ('class','unit','assignment','lesson')`, `revision`, `last_save_id`, `data BLOB`, `updated_at`, `asset_set_signature`, `asset_set_pending_ids`), with `media_references` triggers (`source_type = 'library'`, `expires_at = NULL`). Drops legacy unique-title and non-empty-unit restrictions.
- **Reused Library media retention (`media_reference_deadline`):** When a `'class'` or `'class_teacher'` reference is inserted for an asset that currently has an active `'library'` reference, expiry is anchored to `MAX(media_updated_at, now) + video_retention_days * 86400000` so >60-day-old Library videos do not expire immediately upon reuse in a new class.
- **Browser IndexedDB & per-workspace single-editor locks:** Reuse `workspace-store.js`, `class-blob-controller.js`, and `workspace-compression-worker.js` with per-library namespaces (`library-class`, `library-unit`, `library-assignment`, `library-lesson`) and per-workspace `createActiveAppSession` locks. Duplicate Library tabs mount a saved-only reader; see [single-editor workspace alignment](#single-editor-workspace-alignment).
- **Piggybacked polling (`teacher_sync_revisions.library_revision`) — zero extra D1 reads:**
  - `library_blobs` writes/deletes atomically increment `teacher_sync_revisions.library_revision`.
  - Both `/api/classes-data/studio/sync?role=teacher` and `/api/classes-data/teacher/classes/revisions` already read the single `teacher_sync_revisions` row; selecting `library_revision` adds **0 D1 row reads**.
  - **Local watermark & per-class dirty deferral:** Track the last checked `library_revision` in browser IndexedDB metadata (`meta`) rather than writing `synced_library_revision` back to `class_blobs` on unaffected classes (avoiding redundant D1 class writes whenever unrelated Library entries change). Dirty or conflicted classes skip reconciliation until they are clean and never mark newer Library revisions as already applied; see [Linked Assignment Splitting](linked-assignment-splitting.md) for the app-wide worker, per-class deferral queue, and locked-assignment splitting rules.
  - **Tab coordination:** When a Library save completes, it notifies open tabs via `BroadcastChannel`. Only the tab holding the **Classes** workspace lock writes reconciled `class_blobs` (if no Classes tab is open, the app-wide background worker reconciles and saves clean active classes through `createClassBlobController` with Activity Center reporting). On subsequent Teacher Classes, Library, or Teacher Studio polls, if `server.library_revision` advances past the local watermark, the browser fetches only changed Library entries, runs `reconcileClassAgainstLibraries()` (splitting locked linked assignments per [#390](https://github.com/swanjohn99/aslVideoEval/issues/390)), and saves only affected clean active classes.
  - **Cross-unit template move conflicts:** If a linked Class Template moves an item between units in a way that violates `validateScheduleHierarchy` for a class's explicit dates, reconciliation marks that class with a visible `SCHEDULE_CONFLICT` warning rather than silently moving/truncating dates or failing silently.
  - **Known interim staleness window:** Because student browsers cannot write `class_blobs`, if a teacher edits a Library entry and closes all browser tabs before client reconciliation saves an affected class, active class content on the server remains at its prior snapshot until the teacher's next open session (while Library deletion still blocks new student starts immediately via the server check above).

## Single-editor workspace alignment

Status: shared reader implementation, focused storage/controller assertions and a native Chromium regression suite added; hosted verification and remaining edge cases are pending. PR #428 was closed unmerged.

- **Ownership:** Retain the existing Web Locks names and account/origin/browser-profile scope. Classes uses `clipresponse:classes2:` with its namespace key; the four Library types use `libraryLockPrefix(type)` with the authenticated account ID. Acquire before initializing write-capable state. Map the legacy route names to their canonical types (composition = unit; unit = lesson). Distinguish genuine contention from unsupported/error/lost ownership; fail closed for writes. Release on teardown, and reacquire on reload. Preserve existing Studio handoff and account checks; only the owner may initiate an instructional editing handoff.
- **Implementation:** `library-page.js` distinguishes contention from failed/unsupported ownership; `library-workspace.js` projects accepted records for readers and uses an in-memory manifest view without shared writes. `class-library-ui.js` retains navigation and disables mutations. The catalog makes its non-owned workspaces readers and acquires the destination editor gate briefly for explicit exports; a busy destination rejects the export. Classes reconciliation uses the same accepted reader path instead of changing Library cache records.
- **Reader contract:** On contention, mount the existing manager as read-only, with clear status, normal search/expansion/source browsing and Refresh. Omit or disable all content mutations, including creation, copy into the current workspace, renaming, tags/favorites, detach/reorder, deletion, discard/retry, and Edit in Studio. Enforce the same restriction at the operation boundary, including direct invocation and asynchronous continuations. Do not start Library reconciliation or pending-save recovery from the duplicate reader. Do not alter the independent Classes background reconciliation mechanism for legitimate owners.
- **Saved-only data:** Reuse existing per-entry revision and accepted bytes, not a new storage schema. A clean saved entry is visible; a pending update or deletion exposes only its last accepted snapshot; a new revision-zero local entry is invisible. Readers must never surface pending metadata, local draft content or unaccepted linked sources. If accepted bytes are unavailable, use the existing authorized read path online; offline, report unavailable rather than revealing a draft. Online refresh may compare the existing manifest and read changed saved entries into reader-local memory; no shared record/meta writes, outbox retries, or synchronization watermark changes from the reader. Offline refresh preserves the latest complete online manifest snapshot in the open reader, including additions and deletions; before the first successful online refresh it reads the available accepted cache snapshots. Do not add polling or new server endpoints for ownership.
- **Cross-type access:** A catalog can read accepted sources of another type without owning that editor; permission to mutate or flush one type is not permission to mutate or flush another. Preserve legitimate export, picker and Studio authoring flows by auditing their actual ownership and pending-save boundaries. A read-only source picker can supply saved content to a separately authorized destination editor. Keep ordinary authorized background reconciliation and server revision/authorization checks intact.
- **Delivery:** Documentation alignment is merged; this increment implements shared enforcement and focused tests. Real multi-tab Chromium tests now enter the mandatory browser job in this increment. Complete the remaining coverage and acceptance evidence before merging. Keep each PR independently consistent and accepted. No deployments, new D1 tables, API routes, or speculative lock/storage abstractions. See [testing strategy](testing-strategy.md#instructional-workspace-ownership-regression-plan) and [coverage matrix](functional-coverage-matrix.md#teacher-saves).

## Eight resolved logical traps (verified invariants)

1. **Link metadata excluded from `definitionRevision`:** `library_id`, `reuse_mode`, `source`, `template_slot_id`, `source_chain`, `source_deleted`, and `response_mode_override` are excluded from `protectedAssignmentBody()`, so detaching a link or freezing an inactive class during an active grace period never breaks `assignment_version` checks.
2. **Immediate start block on deleted Library assignments:** `markAssignmentStarted` and first-save `saveStudentResponse` check `source_deleted` and `library_blobs` existence via 1 indexed PK query for linked items.
3. **Local sync watermark + per-workspace tab lock:** Unchanged classes never incur D1 `class_blobs` writes on unrelated Library edits; only the Classes lock holder (or the background worker when no Classes tab is active) reconciles and saves affected clean `class_blobs`.
4. **Tombstone retention in linked containers:** Vanished linked/template children convert to `source_deleted: true` when `students_started > 0`, preserving parent unit shells and started student work.
5. **No offline links to unsaved Library entries:** `Link` requires `revision >= 1`; `Copy` stays available offline.
6. **Reused Library media retention:** `media_reference_deadline` anchors class usage expiry for Library-linked assets to reuse time (`MAX(media_updated_at, now)`).
7. **Linked Class detach & cross-unit move handling:** Root linked Classes support editable `title`/settings, in-place detach, and explicit `SCHEDULE_CONFLICT` surfacing if a template move conflicts with class dates.
8. **Expected response override & quiz snapshots:** `response_mode_override` distinguishes inherited vs. overridden defaults; `submitted_data.quiz.answers` snapshots prompt and option text at answer time.

## Deferred

- [Assignment access control and student-level version pinning · GitHub #380](https://github.com/swanjohn99/aslVideoEval/issues/380): Per-assignment relational ACLs shipped in [Assignment student access](assignment-student-access.md); the student-level immutable version-pinning proposal is superseded by [Browser-driven splitting of locked linked assignments · GitHub #390](https://github.com/swanjohn99/aslVideoEval/issues/390) ([Linked Assignment Splitting](linked-assignment-splitting.md)).
- [Individual assignment accommodations · GitHub #379](https://github.com/swanjohn99/aslVideoEval/issues/379) tracks per-student overrides to attempts, recording restrictions, and time limits.

## Implementation phases

1. **Phase 0 — Documentation & Tracking:** Update `docs/business-rules.md`, commit `docs/shared-library-interface.md`, open umbrella GitHub tracking issue.
2. **Phase 1 — Domain Contracts, Trap Fixes & Pure Library Model:** Update `shared/classes-data/model.js`, `instructional-content.js`, `class-projection.js`, `assessment-editor.js`, `render-model.js` (`copyClass`), and create `shared/classes-data/library-model.js` with comprehensive unit tests.
3. **Phase 2 — Additive D1 Migration, `library_blobs` API, Cron Inactivation & Server Guards:** Add `9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzz_shared_library_blobs.sql`, `cloudflare/library-blobs.js`, `/api/classes-data/teacher/library/*` routes, `class-blobs.js` updates (ends_at, lesson comment cleanup, interim in-place assignment edits, `inactivateEndedClasses`), `lms.js` cron wiring, `response-comment-blobs.js` start block & quiz snapshots, and Miniflare/SQLite tests.
4. **Phase 3 — Local-First Browser Store & Offline Shell:** Per-library IndexedDB stores, `class-blob-controller.js` / `workspace-compression-worker.js` support, per-workspace tab locks, and `/library` offline shell + account meta injection.
5. **Phase 4 — Shared Tree UI, Controls Matrix & Studio Handoff:** Shared tree controls across all 5 workspaces, Studio authoring for nested owned children inside Class/Unit Libraries, and detached-timestamp playback on lesson video replacement.
6. **Phase 5 — Reuse Workflows & Piggybacked Reconciliation:** Add to Library, Add from Library (Link/Copy), Detach, direct Inactive Copy, local deletion impact preview, and piggybacked reconciliation across `/studio/sync` and `/teacher/classes/revisions`.
7. **Phase 6 — Measure, Roll Out & Cleanup:** D1 metrics audit (`d1-metrics.js`), full test suite (`npm run test:all`), staging verification, and dead-code removal of superseded legacy teaching-library routes/UI.

## HTML-first shared shell (PR 2)

The Lesson, Assignment and Teacher Response Libraries use one inert native HTML template in `web/templates/teaching-library.html`, assembled into `web/library.html` and Studio's `web/index.html`. The existing controller clones it once on first use and binds the original controls. The shared tag picker remains on its existing renderer until the separate popover migration; confirmation dialogs and repeated result rows are also unchanged. No runtime HTML fetch, API changes or new storage operations. Run `npm run html:sync` after editing the partial. Keep IDs unique in each mounted page, preserve account-menu relocation/restoration, modal ownership, editor state, and media playback lifecycle.

## HTML-first Unit Library and shared popovers (PR 5)

The Unit Library dialog, composition cards and child checkboxes use `web/templates/unit-library.html`. The Lesson/Assignment/Teacher Response library controllers clone the existing link-or-copy and assignment-impact dialog structures from `library-confirmation-dialogs.html`; dialogs remain mounted under `document.body`, with their existing form submission and close semantics. Classes and Libraries share `collection-tag-picker.html` for automatic/manual popovers and inline settings. Assign instance-specific IDs, label associations, popover mode and dynamic text in the shared controller. The current selection state, focus restoration, draft/rollback behavior, confirmation and API operations remain unchanged. No new runtime template requests. Dynamic tag chips, filtering and library result rows remain controller-owned; the organizer date-filter popover is part of PR 7.

## Class Library browser rollout — first usable increment

The Class Library is available at `/library?type=class` and from Teacher Classes and the teacher Studio Library dropdown. Teachers can save a class's current instructional tree (including an inactive class) as a reusable template, browse and expand its outline, rename or delete templates, and start a new draft through the Class Library picker. The browser uses the existing per-entry gzip BLOB endpoints with revision guards; it does not create another D1 table. The source class is not modified. The new draft enters the normal Classes local workspace and Save changes flow, with a new identity and account scheduling defaults; no roster, submissions, feedback, dates or prior publication state are copied.

This increment is deliberately online-only for Library reads/writes. It uses the existing export/instantiate domain functions and resolves nested Library references before materializing a fully independent snapshot (no live links are introduced by the new draft). Root Link, live nested-link preservation, shared in-place template tree authoring, and offline Library editing remain follow-ups to browser reconciliation and the shared tree rollout. The picker explains why Link is unavailable rather than advertising live updates that are not wired yet. Existing template references that cannot be resolved fail visibly without creating a partial draft. No existing lesson, assignment, unit or response Library routes are changed.


## Phase 3 — Browser storage and offline startup

Each of the four Library types has its own account/origin-scoped IndexedDB namespace and `libraryEntries` store, separate from Classes. The store keeps gzip snapshots, base revisions, dirty intent and a frozen save ID/payload until acknowledged. Refresh downloads changed entries only; dirty or conflicted records survive a server refresh, including source deletion. A per-type manifest watermark is advanced only after successful refresh. Local drafts are saved before network writes; retry reuses the frozen request. Conflicts are retained rather than overwritten. Library mutation and synchronization are serialized per workspace; the existing Classes lock is unchanged.

The standalone Class Library uses this controller for cached browsing, rename, delete and retry on reconnect. The other three Library types use the same storage and codec, warm their blob cache online and can browse cached titles offline; their legacy online editors remain unchanged until the shared tree UI migration. Teacher Response Library stays network-only. No live-link reconciliation is introduced here.

The staging Library offline worker has its own scope/cache family, and precaches the release-matched shell and static dependencies; API and media requests remain network-only. An embedded authenticated account plus the last verified local account marker is required offline. Online startup and reconnect verify identity, lifecycle capabilities and release before syncing. Sign-out clears both shell cache families and the offline account marker, not IndexedDB drafts. Offline Library media playback is not guaranteed.


## Phases 4–5 — shared authoring and reuse

All four instructional Library routes now mount the same tree manager, controls,
local-first workspace and picker. Classes uses the same catalog, Library domain
operations, native controls and Studio handoff. Teacher Response Library retains
its separate editor. The old instructional managers are no longer mounted on
standalone Library routes; their remaining legacy callers and storage cleanup
belong to Phase 6.

Owned trees support creation, renaming, duplication, ordering, removal, tags,
favorites, expected response formats, exports and nested Studio editing. Library
editors do not offer class administration. Classes can Link or Copy at the root,
unit and item levels, export branches, and Detach in place. Copies preserve nested
direct links; occurrence IDs and class settings survive detach. Inactive classes
retain their direct Copy and export actions while their content stays read-only.
Linked ancestry blocks instructional edits and points to the controlling source.

The shared picker hydrates account-scoped cached entries before refreshing.
Unaccepted local entries cannot be linked or exposed to a different workspace's source picker; accepted cached copies remain usable offline.
Unsent offline Library edits can be coalesced. Pending records retain their last accepted compressed bytes so offline reuse of nested links never exposes an unaccepted source edit. Once a request has been attempted,
its save ID and bytes stay frozen until acknowledged or explicitly resolved;
conflicts and rejections preserve local work. Nested Studio edits acquire the same Library workspace gate, save the complete parent document, and retain its normal pending/conflict handling. Opening Studio from the manager preflights any active Studio tab before releasing the Library gate, pauses the Library tab behind a `Resume Library` notice, and hands off via `openStudioTab` so an existing Studio tab can acquire the Library gate cleanly without losing unsaved Studio work.

A `video_replaced_at` marker on instructional content distinguishes older
item-level timestamps after a video replacement. It is carried through Library
materialization and authorized student projections. Playback labels old or
orphaned timestamps as detached and never seeks the replacement video. Discussion
messages and single-writer student comment blobs are not rewritten.

### Revision-driven reconciliation

Both teacher revision transports preserve the piggybacked `library_revision`.
Classes checks this against IndexedDB metadata, fetches one Library manifest and
only changed documents, and reconciles clean active classes through
`createClassBlobController`. Only changed class content is saved. Dirty or
conflicted classes are deferred in local metadata and retried at the same Library
revision after resolution. Schedule conflicts retain the existing class, record
a local warning and display it beside that class. Started assignments whose
source disappears remain tombstones; unstarted occurrences are removed. Ended
classes are skipped, including grace-period snapshots.

Acknowledged Library saves notify Classes through an account-scoped channel.
When no Classes editor holds the gate, Library and Teacher Studio can temporarily
acquire that same gate and run the shared Classes controller. Teacher Studio uses
its existing `/studio/sync` counter to wake this process. Library drafts are never
propagated: reconciliation reads authoritative saved data when a Library record
has a local outbox. Failed downloads do not advance the reconciliation watermark.
The later #390 splitting workflow and Activity Center integration remain separate.

Delete confirmations use saved active Classes in the account-scoped IndexedDB
cache, count distinct classes and assignment occurrences, and label potentially
stale counts. A missing/unreadable cache is reported as unavailable. No deletion
impact request reads D1.

Validation commands: `npm run test:all`, `npm run test:library:shared`, and
`npm run build:cloudflare`. Phase 6 staging rollout, availability verification,
metrics and legacy storage cleanup remain outstanding; no deployment or data
reset is performed by this change.


## Phase 6 — rollout and cleanup gates

An additive migration snapshots owners with legacy instructional entries into a durable rollout queue. The first Library manifest for a queued owner attempts that owner's migration; scheduled cleanup also attempts a small batch of queued owners, oldest attempt first. Existing blob entries win over legacy data. A durable deletion receipt prevents a deleted blob from being resurrected by a retry; guarded inserts check the receipt in the same SQL statement. Failures leave owners queued for retry and do not silently declare completion. Owners with no legacy data are not queued. The existing Studio and Classes sync polls remain unchanged (no additional Library query); the explicit Library manifest has one indexed queue lookup. Migration is not run by ordinary sync polls.

The staging verification must use existing data without a reset, verify preview availability, check all four manifests and their revision counter, and report measured D1 query/read/write/unmeasured headers. CI runs the full suite and shared Library browser coverage. A backfill completion marker and preserved legacy data are not proof that old routes are unused: retain legacy tables, media references and routes while shared-content, media authorization or old Studio callers still depend on them. Only remove them in a separately verified cutover after inventorying all remaining callers and confirming data preservation. Do not use destructive reset as migration evidence. A legacy blob deleted before the new receipt migration cannot be inferred from current rows alone; check historical records before rollout if such deletes occurred.

## Concurrent additive Library copies (#491)

Status: owner approved the `#491` testing matrix and Decisions #1 (nested links) and #2 (draft sources) during `#494` planning (2026-12-18). Part 2/10 ([#494](https://github.com/swanjohn99/aslVideoEval/issues/494)) exposes `prepareLibraryCopy` in `shared/classes-data/library-model.js`. Decision #5 remains pending before production test changes; Decisions #3 and #4 are approved. Remaining ticket references ([#496](https://github.com/swanjohn99/aslVideoEval/issues/496), [#497](https://github.com/swanjohn99/aslVideoEval/issues/497), [#500](https://github.com/swanjohn99/aslVideoEval/issues/500), [#501](https://github.com/swanjohn99/aslVideoEval/issues/501)).

### Architectural boundary

- **Exclusive editor ownership stays intact for general mutations.** Only the single active editor holding `libraryLockPrefix(type)` (`clipresponse:library-workspace:<type>:`) may edit, rename, reorder, detach, delete, or discard existing entries in that Library workspace.
- **Narrow insert-only exception (`addCopy`).** Strictly additive, independent copies (`base_revision === 0`, fresh unique `id` and child `slot_id`s, never overwriting existing entries, parent metadata, or ordering) may be committed concurrently from Classes, embedded Studio, or another instructional Library without acquiring the destination's exclusive editor lock and without flushing unrelated pending drafts.
- **Scope exclusions.** The **Teacher Response Library** (`web/response-library-adapter.js`, which still enforces case-insensitive unique titles) and **Library folder import/export** (`web/shared-library-operations.js`) remain unchanged and outside #491.

### Traced current paths (Classes, Studio, Libraries, catalog, outbox, server)

| Layer | Current implementation | Findings for #491 |
| --- | --- | --- |
| Pure copy model (`shared/classes-data/library-model.js`) | `prepareLibraryCopy(source, kind, { title, allocate, tags, favorite })` reusing `exportBranchToLibrary` + `validateLibraryEntry` (#494) | Always allocates fresh root `id` and child `id`/`slot_id` (ignoring any caller `id`), sets `revision: 0`, strips `FORBIDDEN_LIBRARY_FIELDS` and per-class `feedback`, preserves `asset_id`/attachment IDs and live nested links, allows duplicate titles, leaves source data unchanged, and rejects unsupported/mismatched sources and direct-linked non-class roots. |
| Classes callers (`web/classes-data/preview.js`, `web/classes-data/classes-adapter.js`) | `Save to Class Library` and `Add to Library` call `adapter.librarySource(id)` then `libraries().save(exportBranchToLibrary(...))` | `libraries()` mounts all four types as readers (`canWrite` omitted) with `canExport: canEdit`. `adapter.librarySource()` reads `rec.working` when no `rec.outbox` is active and throws when a save is pending. `Save to Class Library` unconditionally alerts server success regardless of whether the write remained `pending` locally. |
| Instructional Library callers (`web/library-page.js`, `web/class-library-ui.js`) | `catalog` sets `canWrite: kind => kind === blobType && owns()`, `canExport: owns`; nested owned nodes call `catalog.save(exportBranchToLibrary(node, kind))` | Cross-type exports (`class` → `unit`/`lesson`/`assignment`, `unit` → `lesson`/`assignment`) fail whenever the destination Library tab holds its exclusive editor lock. |
| Studio callers (`web/app.js`, `web/studio-authoring.js`) | Evaluation `#feedback-save-library` targets Teacher Response Library (out of scope); standalone `studioBlobLibrary` edits an existing entry under `libraryLockPrefix`; embedded `#470` Authoring (`web/studio-authoring.js`) does not yet wire live Add to Library callbacks | Eligible Studio Add to Library actions will route through the shared additive copy operation once wired in #502, preserving active Studio drafts and return context without navigation or implicit saves. |
| Catalog gate (`web/classes-data/library-catalog.js`) | `catalog.save(entry)` acquires temporary `createActiveAppSession({ prefix: libraryLockPrefix(type) })` when `!canWrite(type)` | Rejects with `"Close the other editor for this Library before adding content."` when busy; closes the temporary workspace immediately, so offline/failed copies are never retried until the destination Library is opened by an editor. |
| Workspace storage, outbox & refresh (`web/classes-data/library-workspace.js`, `web/classes-data/library-reconciliation.js`) | Per-type IndexedDB `libraryEntries` store serialized by short-lived `withClassLock(namespace, 'library-workspace', fn)`; durable per-entry `outbox` with frozen `save_id` and gzip bytes; `BroadcastChannel` notifications (`clipresponse:library:<ns>` and `clipresponse:library-saved:<accountId>`) | `refresh()` deletes clean records absent from the fetched manifest and overwrites `meta.library_revision` without guarding against an older in-flight manifest arriving after a newly committed `D` (#495). `library-page.js` does not subscribe to live Library notifications, and `class-library-ui.js` rebuilds the list via `entries.replaceChildren()`, resetting focus/scroll/open controls (#500). |
| Activity Center (`web/background-activity.js`) | `library-workspace.js` reports `'library-save:' + id` (`queued`, `waiting`, `error`, `success`) | No retry action is wired to the frozen outbox record from Activity Center, and UI callers do not distinguish locally persisted pending copies from server-confirmed saves (#499). |
| Server persistence (`cloudflare/library-blobs.js`, `cloudflare/classes-data/routes.js`, D1 triggers) | `PUT /api/classes-data/teacher/library/:entryId` (`base_revision === 0`, `X-Save-Id`, `X-Library-Type`) validates entry, `verifyLinkTargets`, `verifyOwnedMedia`, inserts into `library_blobs`, updates `media_references` (`source_type = 'library_blob'`), and increments `teacher_sync_revisions.library_revision` | On lost acknowledgement, replaying the same `(entry_id, save_id, library_type)` at `base_revision === 0` is idempotent while `revision === 1` with matching `owner_id`, `library_type`, and `last_save_id`. Colliding `save_id`, mismatched `library_type`, other-owner `entry_id`, replay after a later edit (`revision > 1`), and replay after deletion all return `409 WORKSPACE_CHANGED`. Additive D1 table `library_deleted_entries` (`migrations-personal/9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz_library_deleted_entries.sql`) with `AFTER DELETE` / `BEFORE INSERT` triggers on `library_blobs` atomically prevents resurrecting deleted IDs or re-registering their media (#496). |

### Where saved-only readers and unsaved edits live

- **Saved-only readers:**
  1. **Duplicate Library tabs (`web/library-page.js` → `web/classes-data/library-workspace.js`):** When `session.acquire` is blocked, `canWrite` is `false`. `createLibraryWorkspace` reads `acceptedRecord(rec)` (requiring `revision >= 1` and using `rec.accepted_bytes` when `rec.outbox` is present) before the first online refresh, and keeps subsequent online manifests in an in-memory `readerSnapshot` without writing to IndexedDB, flushing outboxes, or advancing shared metadata.
  2. **Cross-type catalog readers (`web/classes-data/library-catalog.js`):** All non-owned Library types (all four types in Classes; the other three types in a Library tab) use `canWrite: () => false` and read only accepted snapshots for pickers, `getAccepted()`, and dependency walks.
  3. **Classes reconciliation reader (`web/classes-data/library-reconciliation.js`):** `readSavedType()` opens a temporary read-only `createLibraryWorkspace` (`canWrite: () => false`) to project accepted Library entries without touching Library cache or outboxes.
- **Unsaved edits:**
  1. **Library workspace outbox (`libraryEntries` IndexedDB store):** Completed Library editor mutations persist `{ revision, bytes, deleted, status, attempted, accepted_bytes, outbox }` per entry until server acknowledgement or explicit conflict/rejection discard.
  2. **Library UI state (`web/class-library-ui.js`):** In-memory `catalog`, `pending` map, `expanded` set, `search.value`, `favoritesOnly`, active focus, scroll offset, and open dialogs/prompts.
  3. **Classes workspace (`web/classes-data/classes-adapter.js` & `workspace-store.js`):** Per-class `rec.working` (with `rec.dirty`, `rec.outbox`, and `rec.saved`).
  4. **Embedded Studio Authoring (`web/studio-authoring.js`):** In-memory unsaved instruction drafts, active recordings, and in-flight saves (`pendingWork`) held prior to committing to the parent workspace.
- **Save and Discard invariant (target behavior):** Starting from `A, B, C`, if a teacher edits `A` to `A*` while an independent copy adds `D`, the committed Library holds `A, B, C, D` and the working copy holds `A*, B, C, D`. Saving the workspace commits `A*` without losing `D`; discarding `A*` reloads `A` without erasing `D`; committing `D` never implicitly saves `A*`.

### Owner decisions

| Topic | Tickets affected | Current state / tension | Decision / status |
| --- | --- | --- | --- |
| 1. Nested links | #494, #501, #502 | `exportBranchToLibrary` preserves direct nested links (`reuse_mode: 'link'`, `library_id`); `verifyLinkTargets` rejects saves (`403`) if a referenced target was deleted before sync. | **Approved (2026-12-18):** Preserve live nested links (reuse existing `exportBranchToLibrary` behavior; allocate fresh wrapper `id`/`slot_id`, keep `reuse_mode: 'link'` and `library_id`; reject missing/unaccepted targets at sync/validation). |
| 2. Draft sources | #494, #501, #502 | Classes `adapter.librarySource()` exports `rec.working` (including unsaved edits) when no `outbox` is active and throws when a save is pending; Library UI exports the rendered working entry; Studio Authoring drafts live in memory. | **Approved (2026-12-18):** Copy current working state without implicitly saving the source (matching existing `librarySource`/UI behavior; strip class-only fields). |
| 3. Reader visibility | #497, #500 | Current single-editor policy (`docs/business-rules.md`, [Saved-only data](#single-editor-workspace-alignment)) forbids saved-only readers from showing `revision === 0` local-only entries. | **Approved (2026-12-21, prototype session):** Editors show locally queued copies immediately, with pending status and editing blocked until acknowledgement. Saved-only readers show the copy only after server acknowledgement. Activity Center reports progress in either mode. |
| 4. Retry after deletion (and later edit) | #496 | **Resolved (owner approved during #496):** Return `409 WORKSPACE_CHANGED` when replaying a frozen `base_revision === 0` create after a later edit (`revision > 1`) or later deletion, backed by additive D1 table `library_deleted_entries` + `AFTER DELETE` / `BEFORE INSERT` triggers (`migrations-personal/9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz_library_deleted_entries.sql`). | Resolved. |
| 5. Existing busy-Library test | #501 | `tests/red-green/classes-busy-library-export.test.js` (and `.json`) asserts Classes `Save to Class Library` fails with `"Close the other editor for this Library"` when the Class Library is open. `tests/functional-domain/library-catalog-ownership.test.js` tests `catalog.save()` (which stays editor-gated if `addCopy()` is separate). | **Pending:** Grant explicit owner permission before revising/replacing `tests/red-green/classes-busy-library-export.test.js` in #501 (retaining negative coverage for unauthorized edits/deletes), and note that #501 will also require an owner-authored exact-head/base PR original-test exception comment for the base test lane. |


### Prototype implementation (#497, #499, #501)

The prototype uses the existing per-entry outbox with an insert-only `addCopy` marker. The source gate authorizes local acceptance; the account/lifecycle gate authorizes server replay. The destination editor lock is not acquired. Activity Center startup/reconnect and retry scan only pending additive outboxes, using the original entry and save IDs. Open Libraries subscribe to copy-specific notifications and preserve existing card nodes; readers project accepted snapshots only. Classes and eligible nested Studio authoring use the copy preparation path without saving the source workspace. Open Studio instruction edits must be finished before copying, so an unfinished form is not silently omitted. Production native-browser recovery/visibility evidence and the original-test exception are deferred to the main-based port.
