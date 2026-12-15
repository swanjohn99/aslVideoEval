# Linked Assignment Splitting (GitHub #390)

## 1. Purpose, scope, and relationship to `#380` and `#381`

This document specifies the technical architecture for replacing student-level immutable assignment version pinning ([#380](https://github.com/swanjohn99/aslVideoEval/issues/380)) with browser-driven splitting of locked Library-linked assignments ([#390](https://github.com/swanjohn99/aslVideoEval/issues/390)).

- **Single snapshot invariant:** Every class assignment occurrence in `class_blobs` has **one** instructional snapshot. There are no immutable Library version tables, no per-student version pointers, no student-side latest-Library lookups, and no Studio-only synchronization requirement.
- **Authoritative business rules:** [Application business rules](business-rules.md#assignment-student-lists-and-versions)
- **Architecture & storage rules:** [Software design guidelines](software-design-guidelines.md)
- **Prerequisite already on `main` (`#380` ACL):** Per-assignment relational ACLs (`class_blob_assignment_restrictions`, `class_blob_assignment_grants`, `class_blob_memberships.assignment_access_revision`) and the shared two-column Student Access dialog already landed in [Assignment student access](assignment-student-access.md) and [`9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzz_assignment_student_access.sql`](../migrations-personal/9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzz_assignment_student_access.sql).
- **Explicit prerequisite (`#381` Phases 3–5):** Currently on `main`, [`web/teaching-library.js`](../web/teaching-library.js), [`web/unit-library.js`](../web/unit-library.js), and `saveLibraryEntryContent` in [`web/app.js`](../web/app.js#L2659-L2705) still persist against legacy `/api/teaching-library` ([`cloudflare/shared-content.js`](../cloudflare/shared-content.js)), while [`cloudflare/library-blobs.js`](../cloudflare/library-blobs.js) and [`reconcileClassAgainstLibraries`](../shared/classes-data/library-model.js#L645-L969) have zero callers in `web/`. **#381 Phases 3–5** (local-first `library_blobs` stores, shared Library/Studio authoring, Link/Copy instantiation, and piggybacked reconciliation in [Shared Library Interface](shared-library-interface.md)) must land first or together with #390's worker/reconciliation PRs so splitting operates on `library_blobs` rather than deprecated tables slated for removal.
- **No changes to lesson behavior:** Lesson video replacement and discussion threads keep their existing rules in [Shared Library Interface](shared-library-interface.md#library-edits-removals-and-deletion-impact).

---

## 2. Protected content allowlist, local Boolean, and `definition_revision` alignment

### Exhaustive protected-content allowlist
Only changes to the following four categories across an assignment's entire instructional collection trigger a split when a linked occurrence is locked:

1. **Rich-text teacher instruction boxes (`item.comments` text/instruction objects):** Adding, editing, or deleting any box, including embedded `<a href>` links and embedded rich-text attachments (`shared/classes-data/comment-rich-text.js` — images, PDFs, audio).
2. **Instructional images:** Adding, replacing, or removing any image embedded in teacher instruction boxes or legacy rich-text descriptions.
3. **Instructional videos:** Adding, replacing, or removing any teacher instruction video object (`asset_id` across multi-object `item.comments`, plus timestamped instructional notes attached to instructional videos).
4. **Quiz questions:** Adding, editing, or deleting quiz questions, including prompt text, options, and checkpoint timing (`timestamp_ms` / `timestamp`), across both schema representations currently used in the repository:
   - `item.assessment.questions` / `entry.quiz.questions` ([`shared/classes-data/instructional-content.js`](../shared/classes-data/instructional-content.js))
   - Timestamped `comment_kind: 'question'` entries in `item.comments` ([`web/unit-discussion.js`](../web/unit-discussion.js))

Transitional legacy fields (`item.description` and `item.asset_id`) remain covered by the classifier until fully retired into `item.comments`, without reintroducing legacy singleton prompt fields on new assignments.

### Explicit exclusions
Everything outside the four categories above is excluded and **never** triggers a split:
- `status: 'draft'` teacher instructional comments (invisible to students in [`projectStudentStudyComments`](../shared/classes-data/class-projection.js#L13-L28))
- Pure array reordering of instructional items or choices without content changes
- Standalone quiz answer-key (`correct_choice`) or scoring-config edits
- `title`, `publication_state`, `starts_at`, `ends_at`, `grace_days`, `closes_at`, `close_origin`
- `expected_response_format`, `response_mode`, `response_mode_override`, `continuous_recording`, `timed_recording`, `time_limit_seconds`, `max_attempts`
- Assignment ACLs, tags, favorites, student submissions/comments, teacher feedback/evaluations
- Incidental timestamps (`created_at`, `updated_at`), author display metadata, upload state, cache metadata, and no-op saves

### Local Boolean classifier & snapshot comparator (`shared/classes-data/`)
Create **one** shared pure classifier/comparator module in `shared/classes-data/` reused by all Library edit routes and the browser background worker (never duplicated in UI controllers or sent to D1):

1. **Normalized protected projection (`extractProtectedInstructionSnapshot`):** Projects only the four normalized allowlisted categories (sorting/canonicalizing order-insensitive keys and stripping excluded fields, draft instructions, `correct_choice`, and incidental metadata).
2. **Editor fast-path Boolean (`protectedContentChanged`):** Computed locally from the committed pre-edit Library entry vs. the committed post-edit Library entry after save. An edit reverted before save or a no-op yields `false`.
   - The Boolean is strictly browser-local (editor -> IndexedDB intent -> browser background worker). It is **never** stored in D1, included in API save payloads, or accompanied by stored protected-content hashes.
   - `false` skips splitting for pure Library-local edits (`tags`, `favorite`), while non-protected propagating fields (`title`, `expected_response_format`) still run ordinary in-place reconciliation.
   - A pending `true` request for a Library item cannot be cleared by a subsequent `false` save.
3. **Authoritative snapshot comparison:** Before splitting any class occurrence, the browser worker compares the class occurrence's committed protected projection against the latest committed Library entry's protected projection using `extractProtectedInstructionSnapshot`:
   - Handles `A → B → A` edits before sync: a class still on `A` sees matching protected snapshots and does **not** split; a class already on `B` sees a mismatch and follows lock rules.
   - Handles cold IndexedDB, browser storage loss, or a second teacher device where the local Boolean does not exist: revision mismatch fetches changed Library entries and applies the exact same local comparison.

### Aligning `definition_revision` (`protectedAssignmentBody` in `shared/classes-data/model.js`)
Currently [`protectedAssignmentBody`](../shared/classes-data/model.js#L98-L111) hashes the entire `assessment` object (including `response_mode`, recording/attempt limits, and `correct_choice`) and the raw `comments` array in array order (including `created_at`, `updated_at`, `author_name`, and `question.correct_choice`). That causes non-protected Library updates (`expected_response_format`, `correct_choice`, box reordering) to change `definition_revision`, triggering spurious `409 VERSION_MISMATCH` failures in [`validateAssignmentParticipation`](../cloudflare/response-comment-blobs.js#L131-L135) / [`saveStudentResponse`](../cloudflare/response-comment-blobs.js#L464-L468) and blocking offline students unnecessarily.

Before activating splitting, update `protectedAssignmentBody` (and therefore `definition_revision`) to hash the exact same normalized Section 1 allowlist used by `extractProtectedInstructionSnapshot` (plus `type`), so `definition_revision` changes if and only if protected student-visible instructional content changes.

---

## 3. Unified durable participation & lock tracking prerequisite

### Gaps on `main`
Today, participation tracking is split across two D1 tables with gaps:
- [`class_assignment_activity`](../migrations-personal/0133_class_assignment_activity.sql#L4-L8) and `saveTeacherClass` (`activityGuardSql`) track started/submitted counts **only** from `assignment_response_blobs`.
- In Studio ([`web/unit-discussion.js`](../web/unit-discussion.js)), student assignment responses and discussion comments ([`saveStudentLessonComments`](../cloudflare/response-comment-blobs.js#L1172-L1237)) and Studio quiz checkpoint answers ([`submitCheckpointAnswer`](../web/unit-discussion.js#L489-L541)) write **only** to `lesson_student_comment_blobs`—no `assignment_response_blobs` row exists until a teacher replies.
- [`mountStudentQuiz`](../web/quiz-student.js#L21-L230) does not call `markStarted` when beginning a quiz; it creates a row only upon submitting the first checkpoint (`submitQuizCheckpoint`).
- [`loadTeacherAssignmentAccess`](../cloudflare/class-blobs.js#L1111-L1156) joins from `class_blob_memberships`, omitting retained participation from students removed from the class.

### Required prerequisite fixes (PR 2)
Under the confirmed product rule, **any** saved assignment response, quiz checkpoint answer, or student comment in the assignment thread locks the assignment and places/keeps that student in cohort `S`:

1. **Record start atomically across all paths:**
   - Inside `saveStudentLessonComments` (when the target item in the class is an `assignment`), atomically `INSERT OR IGNORE INTO assignment_response_blobs` in the same `db.batch` as the comment write (triggering `class_assignment_activity` automatically).
   - Call `studentResponseStore.markStarted` when starting a quiz in `web/quiz-student.js` and `web/unit-discussion.js` (and continue marking on written focus, video recording/upload start, quiz checkpoint, and timed evaluation start).
2. **Targeted participation query for splitting (`hasRetainedWork` + `S`):**
   - When the browser worker prepares a split for affected assignment IDs (or checks locks), query a targeted teacher endpoint (batched by `class_id` and affected `assignment_ids`, zero full-class-tree reads) returning:
     - `retained_participant_ids` across **`assignment_response_blobs` UNION `lesson_student_comment_blobs`** for `(class_id, assignment_id)` without inner-joining `class_blob_memberships` (so pre-existing rows and removed students' work always lock the assignment).
     - Current authorized enrolled roster `A` (`class_blob_memberships` + `class_blob_assignment_restrictions` / `class_blob_assignment_grants`).
   - Do **not** rely solely on `class_assignment_activity` or `loadTeacherAssignmentAccess` to decide lock state if pre-existing `lesson_student_comment_blobs` rows exist.

---

## 4. Application-wide browser background worker & Activity Center

### Independence from Studio & entry points
Because teachers commonly edit Libraries directly without opening Studio, create an application-wide browser sync service initialized from **Classes** ([`web/classes.html`](../web/classes.html)), **Library** ([`web/library.html`](../web/library.html)), and **Studio** ([`web/index.html`](../web/index.html)):

- **Scope of Library types:** Trigger on acknowledged saves of `'assignment'`, `'unit'`, and `'class'` entries in `library_blobs`. Owned assignments inside Unit Library and Class Library entries (matched via `template_slot_id` and `source_chain`) follow the exact same protected-change classification and split rules as direct `library_id` assignments.
- **Durable local intent (pre-save → post-ack):**
  1. Persist local sync intent in account-scoped IndexedDB (library entry ID, library type, `protectedContentChanged` Boolean, target `revision` / `save_id`, and pre-allocated stable `operation_id`) **before** sending the Library save request.
  2. Save via `PUT/POST /api/classes-data/teacher/library/:entryId`.
  3. Only after authoritative server save acknowledgment, notify/wake the background worker (`BroadcastChannel` + local wake). If the save fails, discard or mark failed without propagating; if the acknowledgment is ambiguous/lost, resolve against `GET /api/classes-data/teacher/library/revisions` / `entry` before processing.
- **Teacher Classes IndexedDB target (`teacherClassNamespace`):**
  - The background worker operates on the authoritative Teacher Classes workspace store (`teacherClassNamespace`, `environment: 'staging-classes2'` in [`web/classes-data/workspace-store.js`](../web/classes-data/workspace-store.js)), serialized per class via `withClassLock` and committed through [`createClassBlobController`](../web/classes-data/class-blob-controller.js)—**not** the read-only `teacher-studio` cache ([`web/classes-data/teacher-studio-store.js`](../web/classes-data/teacher-studio-store.js)).
  - **Tab coordination:** When a Classes tab holds the workspace editor lock, coordinate via `BroadcastChannel` so Classes refreshes clean state and commits through the shared controller; when no Classes tab is active, the background worker commits clean active classes directly through `createClassBlobController` (which enforces per-class `withClassLock`).
  - **Cold IndexedDB bootstrap:** On a new device or cleared browser storage where Teacher Classes IndexedDB is empty, download `active = 1` classes via `/api/classes-data/teacher/classes/revisions?active=1` and `/teacher/classes/:classId` (never downloading or modifying archived `active = 0` classes). Note that `active = 1` classes include ended published classes that still have open assignments (highlighted in yellow in Teacher Classes, tracked in a separate PR).
- **Local reverse index & zero redundant writes:**
  - Maintain a browser-local reverse index (`library_id → [{ classId, assignmentId, unitId, slotId }]`) derived from cached active, non-ended classes; invalidate/rebuild on class save or download. Library sync eligibility and the local reverse index MUST exclude any published class whose `course.ends_at != null && course.ends_at <= now`—never rely on `active === 1` alone. Zero reverse index in D1.
  - Store `last_checked_library_revision` in IndexedDB `meta` rather than saving `course.synced_library_revision` into `class_blobs` on unaffected classes. Piggyback on existing `library_revision` in `/teacher/classes/revisions` and `/studio/sync?role=teacher`; fetch only changed Library blobs when `server.library_revision > last_checked_library_revision`.
- **Dirty-class deferral & automatic retry:**
  - If a class record has `rec.dirty || Boolean(rec.outbox)` (unsaved local edits or pending/conflicted outbox), leave its draft completely intact, skip syncing that class, record a per-class pending deferral in Activity Center, and continue syncing other clean active classes.
  - Subscribe to `createClassBlobController` updates so once the dirty class is saved or discarded, the worker reloads latest committed server state, recomputes participation/splits, and automatically resumes sync.
- **Activity Center across pages ([`docs/background-activity.md`](background-activity.md) Stage 3):**
  - Extract `#background-activity` from [`web/index.html`](../web/index.html) into a shared HTML partial (`web/templates/`) mounted in [`web/library.html`](../web/library.html) and [`web/classes.html`](../web/classes.html) (and [`web/student.html`](../web/student.html) if needed for student offline conflicts), reporting queued/processing splits, per-class unsaved deferrals, permanent validation errors, and 24-hour resolved history without D1 requests.

---

## 5. Synchronization & split rules

### Decision matrix for active classes
Skip: (a) inactive classes (`active === 0` or `isInactiveClass(course, now)`), (b) published classes whose class end date has passed (`course.ends_at != null && course.ends_at <= now`) even when they remain `active === 1` due to still-open grace-period assignments, and (c) copied/unlinked assignments (`reuse_mode !== 'link'`). For each linked occurrence in a clean, active, non-ended class whose protected snapshot differs from the latest committed Library entry:

| Class / occurrence | Participation (`hasRetainedWork`) | Cutoff state | Authorized not-started `R` | Action |
| --- | --- | --- | --- | --- |
| Copied/unlinked, inactive (`active === 0`), or ended published class (`course.ends_at <= now`) | Any | Any | — | **No Library synchronization** |
| Linked, active, non-ended | None (`0` started/submitted/commented) | Any | — | **In-place update:** Update instructional snapshot, retain `origId` and ACL |
| Linked, active, non-ended | Present (`≥ 1` retained participant, enrolled or removed) | **Closed** (`closes_at <= now` or inherited effective cutoff `<= now`) | Any (including non-empty) | **Convert to copy only:** Detach `origId` to independent copy (`Selected students = S`), create **no** replacement |
| Linked, active, non-ended | Present (`≥ 1` retained participant, enrolled or removed) | **Open** | Empty (`R = ∅`) | **Convert to copy only:** Detach `origId` to independent copy (`Selected students = S`), create **no** replacement |
| Linked, active, non-ended | Present (`≥ 1` retained participant, enrolled or removed) | **Open** | Non-empty (`R ≠ ∅`) | **Split:** Detach `origId` to independent copy (`Selected students = S`) **and** create sibling linked replacement `newId` (`Selected students = R`) |

### Cohort partitioning & replacement construction
For a locked linked occurrence `origId` at split time `now`:
- Let **A** = currently enrolled students (`class_blob_memberships`) currently authorized for `origId` (all enrolled students if `origId` had no restriction row; granted enrolled students if restricted).
- Let **P** = all `student_id`s with durable participation (`assignment_response_blobs ∪ lesson_student_comment_blobs`) for `(class_id, origId)`. `hasRetainedWork = (P.size > 0)`.
- Let **S** = `A ∩ P` (currently authorized students who started, submitted, or commented).
- Let **R** = `A \ S` (currently authorized students who have not started).

1. **Original assignment (`origId`):**
   - Retains `id: origId`, `group_id`, `version`, original instructional snapshot, all `assignment_response_blobs`, `lesson_student_comment_blobs`, post-lock `lesson_teacher_comment_blobs` clarifications, teacher evaluations/feedback, schedules, and original deadlines.
   - Removes active Library link fields (`library_id`, `reuse_mode`, `source`, `source_chain`, `source_deleted`, `response_mode_override`).
   - Transitions ACL unconditionally to **Selected students** with grants `= S` (if `S = ∅`, e.g. only removed students had work, `origId` has restriction row with 0 grants).
   - Preserves explicit denials: removed or excluded students never receive grants; future class enrollees do not receive `origId` automatically.
2. **Sibling replacement assignment (`newId`, only if open and `R ≠ ∅`):**
   - Pre-assigned fresh UUID `newId` (never [`deterministicOccurrenceId`](../shared/classes-data/library-model.js#L53-L59), which would collide with `origId`).
   - **Sibling UI identity:** Assigned a fresh group (`group_id: newId, version: 1, predecessor_id: null`) so Classes and Studio render it as an independent sibling assignment in the same parent unit rather than nesting under `replacement_children` in [`student-studio-projection.js`](../web/classes-data/student-studio-projection.js#L194-L215).
   - Placed in the same parent class/unit immediately after `origId`, inheriting `title`, `publication_state`, `starts_at`, `ends_at`, origins, `grace_days`, `closes_at`, `close_origin`, recording/time/attempt limits, `response_mode_override`, active Library linkage, and the latest committed Library instructional snapshot. (When individual student accommodations from [#379](https://github.com/swanjohn99/aslVideoEval/issues/379) are added, copy/re-scope applicable accommodations for `R`.)
   - Transitions ACL unconditionally to **Selected students** with grants `= R` (never **All students**). Future enrollees require an explicit teacher grant.
   - Zero responses, quiz answers, comments, clarifications, or feedback are copied to `newId`.

### Linked Unit, Linked Class Template, and `reconcileClassAgainstLibraries` adjustments
Update [`reconcileClassAgainstLibraries`](../shared/classes-data/library-model.js#L645-L969) to prevent template reconciliation from clobbering or deleting split copies:
1. **Slot ownership on copy-only (`R = ∅` or closed):** When `origId` converts to an independent copy with no replacement, it keeps `template_slot_id`. In `reconcileLinkedUnit` and linked-class unit reconciliation, if `existingBySlot.get(slotId)` is already an unlinked independent copy (`!isDirectLink(existing)` and not owned-under-link), treat the template slot as occupied and **leave it untouched** (do not call `reconcileLeaf` over it).
2. **Slot handoff on split with replacement (`R ≠ ∅` and open):** `newId` inherits `template_slot_id` and `source_chain`, while `origId` clears `template_slot_id` so subsequent unit/class template refreshes follow `newId` only.
3. **Preserve unlinked copies in `leftover` loops:** In the `leftover` pruning loops ([`library-model.js:743-752`](../shared/classes-data/library-model.js#L743-L752), [`library-model.js:858-868`](../shared/classes-data/library-model.js#L858-L868)), never mark unlinked independent copies with `source_deleted: true` and never delete them—only template-owned or linked items without an active template slot enter the tombstone/cleanup path.
4. **Published validation errors:** If applying the latest Library snapshot to a `published` occurrence fails [`validateInstructionalContent`](../shared/classes-data/instructional-content.js#L96-L104) (e.g., published quiz whose video or all questions were removed), fail that class cleanly without saving, report an actionable permanent error in Activity Center, and continue syncing other valid classes.

---

## 6. Atomic D1 commit contract & concurrency guards (`cloudflare/class-blobs.js`)

Because [`saveTeacherClass`](../cloudflare/class-blobs.js#L387-L579) writes `class_blobs` while ACLs live in `class_blob_assignment_restrictions`, `class_blob_assignment_grants`, and `class_blob_memberships`, splitting requires **one atomic D1 `db.batch`** so there is never an intermediate state where access is removed before `newId` exists or where both versions are actionable for the same student.

### Retire interim rewrite & extend `saveTeacherClass` binary envelope
1. **Retire interim `assignment_version` rewrite:** Once splitting activates (PR 5), remove the interim `UPDATE assignment_response_blobs SET assignment_version = ...` block ([`class-blobs.js:515-523`](../cloudflare/class-blobs.js#L515-L523)) for protected edits on locked assignments.
2. **Optional bounded `sync_ops` JSON payload:** Extend `POST /api/classes-data/teacher/classes/:classId` with an optional `X-Sync-Ops-Byte-Length` trailing JSON segment (matching the existing `X-Student-Assets-Byte-Length` pattern in [`routes.js`](../cloudflare/classes-data/routes.js#L101-L144)). `sync_ops` carries an array of discrete occurrence actions for that class save:
   - `{ kind: 'in_place_protected', assignment_id }`
   - `{ kind: 'split', assignment_id, replacement_id: newId | null, expected_authorized_ids: [...A], expected_started_ids: [...S] }`

### Server validation & exact-set SQL guards
For each op in `sync_ops`, [`saveTeacherClass`](../cloudflare/class-blobs.js) enforces inside the single `db.batch`:
- **Active & non-ended ownership check:** `active = 1`, `(existingCourse.publication_state === 'draft' || existingCourse.ends_at == null || existingCourse.ends_at > now)`, `teacher_id = owner`, `teacher_revision = base_revision`, `marked_for_deletion = 0` (plus `last_save_id` idempotent replay), so an ended class kept `active = 1` for manual assignment close-out can never be synced or split by Library edits.
- **Document diff verification (Worker):** Decompress `existing.teacher_data` and `incomingCourse`:
  - For `in_place_protected`: verify `assignment_id` existed in `existingCourse` and exists in `incomingCourse`.
  - For `split`: verify `assignment_id` existed in `existingCourse`, its normalized protected snapshot is **identical** in `incomingCourse` (original content preserved), `incoming` node is converted to an unlinked copy, and if `replacement_id` is non-null, it is a brand-new linked assignment in the same unit that did not exist in `existingCourse`.
- **SQL `WHERE` guards on `UPDATE class_blobs`:**
  - For `in_place_protected`:
    - `NOT EXISTS (SELECT 1 FROM assignment_response_blobs WHERE class_id=? AND assignment_id=?)`
    - `AND NOT EXISTS (SELECT 1 FROM lesson_student_comment_blobs WHERE class_id=? AND lesson_id=?)`
  - For `split`:
    - Participation exists: `(EXISTS (SELECT 1 FROM assignment_response_blobs WHERE class_id=? AND assignment_id=?) OR EXISTS (SELECT 1 FROM lesson_student_comment_blobs WHERE class_id=? AND lesson_id=?))`
    - **Exact set equality on `S`** (not merely `COUNT(*)`, which misses a concurrent start + removal): every enrolled member with participation in `assignment_response_blobs ∪ lesson_student_comment_blobs` is in `expected_started_ids`, and every ID in `expected_started_ids` still has participation and membership.
    - **Exact set equality on `A`**: current authorized enrolled members (from `class_blob_memberships` + `class_blob_assignment_restrictions`/`grants`) exactly match `expected_authorized_ids` (no un-reconciled enrollment join/removal or concurrent ACL edit).
- **Gated ACL & sync-counter mutations in the same `db.batch`:**
  - Every restriction upsert, grant insert/delete, and `class_blob_memberships.assignment_access_revision = assignment_access_revision + 1` statement carries `AND EXISTS (SELECT 1 FROM class_blobs WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND last_save_id=?)`.
  - If the conditional `UPDATE class_blobs` affects `0` rows (stale revision, concurrent first start, enrollment change, or ACL edit), **zero** ACL statements commit; the Worker inspects head state for idempotent replay (`last_save_id`) or returns `409 ASSIGNMENT_LOCKED` / `409 SPLIT_CONFLICT` / `409 WORKSPACE_CHANGED` so the browser reloads and recomputes cleanly.
- **Media retention:** Because both `origId` (with its historical media) and `newId` (with updated media) exist in `incomingCourse`, existing `teacher_asset_set_signature` and `asset_set_signature` triggers preserve all historical and new `media_references` atomically with zero extra GC code.

---

## 7. Offline student conflict detection & recovery

### Server & store fixes required on `main`
1. **Close silent-submission loophole in `saveStudentLessonComments`:** Currently [`saveStudentLessonComments`](../cloudflare/response-comment-blobs.js#L1172-L1237) does not accept or check `assignment_version`. When `lessonId` resolves to an assignment, require and validate `assignment_version` against the assignment's current `definition_revision` (returning `409 VERSION_MISMATCH` on mismatch) so offline Studio comments/videos cannot silently submit under changed instructions.
2. **Stop discarding `pending_quiz` on `409`/`403`:** Currently [`flushPendingQuiz`](../web/classes-data/student-response-store.js#L166-L169) deletes `pending_quiz: null` for *any* `4xx` status. Preserve `pending_quiz` in a paused conflict state on `VERSION_MISMATCH` / `NOT_ELIGIBLE` (alongside local written drafts and queued media uploads) so offline quiz answers are never lost.
3. **Orphaned local work after a split:** Because [`written-response.js`](../web/written-response.js#L90) and [`unit-discussion.js`](../web/unit-discussion.js#L214) key local drafts/pending comments by `origId` and `assignmentVersion`, splitting moves the student from `origId` to `newId` and removes `origId` from the student's filtered `student_data`.
   - On reconnect, detect: (a) `definition_revision` mismatch on an unchanged assignment ID (in-place edit), and (b) locally persisted draft/queued upload/quiz work whose `origId` disappeared from `student_data` while `assignment_access_revision` changed (split or revocation).
   - Pause automatic upload/comment/response submission, preserve all local text, quiz answers, and recorded media bytes, and display clear instructions telling the student to contact their teacher.
   - **Teacher resolution & explicit confirmation:** Teachers decide directly using existing controls (granting access back to `origId` and removing from `newId`, or telling the student to use `newId` / updated `origId`, checking for work before revoking access). If the student proceeds under changed instructions (`newId` or updated `origId`), display the latest instructions and require an explicit confirmation click before re-binding/submitting the preserved draft or video. Standard server authorization and deadlines (`effective cutoff`) apply without local-timestamp overrides.

---

## 8. D1 & Worker CPU budget (and student filtered-path impact)

| Operation | Expected D1 / Worker impact |
| --- | --- |
| Library entry save (`library_blobs`) | Existing 1 atomic write; 0 Booleans, 0 hashes, 0 Worker class scans |
| Routine teacher polling (`/teacher/classes/revisions`, `/studio/sync`) | 0 extra D1 reads (reuses `teacher_sync_revisions.library_revision`) |
| Unchanged / copied / archived classes | 0 `class_blobs` writes, 0 `library_blobs` reads |
| Affected locked occurrence pre-check | 1 targeted batch reading authorized roster + `assignment_response_blobs ∪ lesson_student_comment_blobs` for affected IDs only |
| Atomic split commit (`saveTeacherClass`) | 1 `db.batch` updating `class_blobs` + conditional restriction/grant/access-rev updates |

**Important performance trade-off (student filtered path):**
In [`cloudflare/class-blobs.js`](../cloudflare/class-blobs.js), [`loadEnrolledStudentClass`](../cloudflare/class-blobs.js#L745-L769), [`loadEnrolledStudentAssets`](../cloudflare/class-blobs.js#L788-L935), and [`hasAuthorizedStudentClassAsset`](../cloudflare/class-blobs.js#L83-L120) skip decompressing `student_data` **only when the student has 0 denied assignments in the class**. Once any assignment splits (`origId` granted to `S`, `newId` granted to `R`), **100% of enrolled students in that class have at least 1 denied assignment**, moving them off the zero-BLOB-read fast path and requiring gzip decompression of `student_data` on class downloads, `/student/assets`, and `/media/:id` / attachment permission checks.

Before-and-after D1 read/write and Worker CPU benchmarks (including a class with split assignments across realistic class sizes) must be recorded in PR 6 to verify whether filtered-path caching or per-assignment asset scoping is needed.

---

## 9. Incremental implementation order

1. **PR 1 (this document & docs):** Update [`docs/business-rules.md`](business-rules.md), [`docs/shared-library-interface.md`](shared-library-interface.md), create `docs/linked-assignment-splitting.md`, and update [#390](https://github.com/swanjohn99/aslVideoEval/issues/390).
2. **Prerequisite (`#381` Phases 3–5):** Complete `library_blobs` local-first stores, shared Library/Studio authoring, Link/Copy workflows, and piggybacked reconciliation (or merge PR 3–4 cleanly with `#381` Phase 5).
3. **PR 2 (Participation & `definition_revision` alignment):** Atomically create `assignment_response_blobs` start row on assignment comment saves in `saveStudentLessonComments`, wire `markStarted` in `quiz-student.js` and `unit-discussion.js`, add `assignment_version` validation to `saveStudentLessonComments`, and align `protectedAssignmentBody` (`definition_revision`) with the normalized Section 1 allowlist.
4. **PR 3 (Shared classifier + app-wide worker):** Shared pure protected-change classifier/comparator in `shared/classes-data/`, pre-save durable local intent queue, and app-wide browser background worker over `teacherClassNamespace` (initialized from Library, Classes, and Studio).
5. **PR 4 (Occurrence discovery & unlocked sync):** Local reverse index, cold `active=1` bootstrap, unlocked in-place sync, and `reconcileClassAgainstLibraries` copy/slot/UUID fixes across standalone, Unit, and Class Libraries.
6. **PR 5 (Atomic locked splits):** `sync_ops` atomic `db.batch` + exact-set SQL guards in `saveTeacherClass`, retire interim `assignment_version` rewrite on protected edits, closed-assignment copy-only handling, dirty-class deferral/retry, and idempotency/conflict recovery.
7. **PR 6 (UI, offline student recovery, & benchmarks):** Shared Activity Center partial mounted in `library.html` and `classes.html`, `flushPendingQuiz` conflict preservation + orphaned offline work confirmation UI, media retention verification, and before/after D1 & Worker CPU measurements.

## Implementation and local verification (December 14)

The Library save outbox carries the local change hint. The acknowledged change wakes the existing Classes synchronization service. Its revision check also recovers changes when the teacher returns on a different device. An unchanged watermark can still have independently deferred classes. A class worker compares the committed instructions before constructing any replacement. The class outbox freezes the proposed course, generated IDs and binary request together. Until the server acknowledges the save, other views continue to see the committed course.

The teacher participation endpoint accepts up to 500 affected IDs in one class. The class save accepts a JSON tail of up to 90,000 bytes after the asset list, declared by X-Sync-Ops-Byte-Length. Both the preflight read and conditional class write use the same authorized and participating sets. The write checks both directions with SQL EXCEPT. The server validates the preserved original and student projection before applying the class and access updates in one batch. A failed precondition causes a refresh and one immediate recomputation. Later retries run with normal synchronization.

Saved work in Student Studio lists earlier writing, comments, checkpoint answers and retained video references for the current account. Students can review and copy text or explicitly confirm a video submission to the assignment they open. They must consult the teacher and review the latest instructions. Question IDs and answer choices may have changed, so previous quiz answers are available for review and manual entry. The client never guesses a sibling from its title.

### Local filtered-path measurements

Run the Library split test in tests/classes-data/integration/assignment-student-access.test.js with Node 24. The fixture uses the full migration chain in SQLite and one instructional video. It enrolls 30 students, grants 20 access before the split and gives 7 the original and 13 the replacement. The measured baseline precedes the first restriction. Each sample averages 100 calls for a student retaining the original, following one warm-up. All three reads perform zero writes.

| Operation | Baseline SQL statements | After split | Baseline CPU ms | After split CPU ms |
| --- | ---: | ---: | ---: | ---: |
| Class load | 2 | 2 | 0.63 | 6.08 |
| Student asset list | 2 | 3 | 1.09 | 5.16 |
| Media authorization | 1 | 3 | 0.63 | 2.03 |

These are local process CPU measurements and SQL statement counts. They do not measure deployed Worker CPU or billable D1 rows. The class load performs more work even with the same statement count because the filtered path decompresses the class document. Before rollout, compare remote D1 rows and Worker CPU with representative large classes, including repeated media requests. Any future caching must account for membership and assignment access changes. No live deployment or data reset is part of this verification.
