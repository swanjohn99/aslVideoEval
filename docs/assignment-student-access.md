# Assignment student access: storage, authorization, and UI design

## 1. Purpose and authoritative references

This document defines the revised storage schema, server-side authorization model, synchronization rules, and teacher UI design for per-assignment student access across Classes and Studio.

- Authoritative product behavior: [Application business rules](business-rules.md#assignment-student-lists-and-versions)
- Architecture & storage defaults: [Software design guidelines](software-design-guidelines.md)
- Per-class blob & membership model: [Classes per-class storage, Studio sync, and autosave design](classes-per-class-storage.md)
- Accessibility & visual design principles: [UI Design Guide](ui-design-guide.md) and [ui-palette.css](../web/ui-palette.css)

---

## 2. Why relational D1 instead of class JSON or a pure exclusion list

### Why a pure exclusion list (`excludedStudentIds`) is insufficient
A pure exclusion list cannot enforce the confirmed behavior when a new student joins a restricted assignment:
- Under `hasClassAccess && !isExcludedFromAssignment`, a newly enrolled `user_id` is absent from `excludedStudentIds` and automatically gains access.
- Under the confirmed rule, **All students** assignments automatically grant access to newly enrolled students, whereas **Selected students** assignments do **not**—new joiners appear in the assignment's **Student access** list (using their existing class enrollment details) as `No access` until the teacher explicitly grants access.
- Targeting a makeup or differentiated assignment to 1 student in a 30-student class also works naturally with an explicit grant list instead of requiring 29 individual removals and confirmations.

### Why access records belong in relational D1 rather than class JSON
Storing assignment access inside `class_blobs.teacher_data` violates [Software design guidelines](software-design-guidelines.md#4-relational-storage-requires-justification) (*Enrollment and access control -> Relational records*) and introduces concrete failures in the per-class blob architecture:
1. **Shared `student_data` privacy & projection constraint:** Every enrolled student downloads the same pre-compressed `student_data` blob produced by [`projectStudentClass`](../shared/classes-data/class-projection.js). Placing per-student rosters or restriction lists in `student_data` would expose other students' restriction status (PII) and would improperly rely on browser filtering for access control.
2. **D1 BLOB reads on hot paths:** Authorizing lessons, comments, media, and `/studio/sync` would require loading and gunzipping `teacher_data` blobs instead of using zero-BLOB-read SQL checks.
3. **Save conflicts and read-only ended classes:** Mutating one student's assignment access would rewrite the class definition JSON, collide with unsaved local authoring drafts (`409 WORKSPACE_CHANGED`), and fail in ended/inactive classes that lock structural edits in [`render-model.js`](../web/classes-data/render-model.js).
4. **Automatic isolation on Copy and Library saves:** Keeping assignment access in separate relational tables keyed by `(class_id, assignment_id)` means copying a class/assignment or saving to a Library automatically starts with zero restriction rows (`All students`), with no JSON scrubbing required, and `ON DELETE CASCADE` handles class deletion automatically.

---

## 3. D1 schema, invariants, and retiring `submission_student_ids`

### Proposed D1 tables and columns
Key all access rows by authenticated `user_id` (not membership row `id` or email) to match session auth (`user.id`) and `assignment_response_blobs.student_id`:

```sql
-- Presence of a row means "Selected students" mode; absence means "All students" (default).
CREATE TABLE class_blob_assignment_restrictions (
  class_id TEXT NOT NULL REFERENCES class_blobs(class_id) ON DELETE CASCADE,
  assignment_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (class_id, assignment_id)
);

-- Explicit student access grants for restricted ("Selected students") assignments only.
CREATE TABLE class_blob_assignment_grants (
  class_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (class_id, assignment_id, user_id),
  FOREIGN KEY (class_id, assignment_id)
    REFERENCES class_blob_assignment_restrictions(class_id, assignment_id)
    ON DELETE CASCADE
);

CREATE INDEX idx_assignment_grants_user
  ON class_blob_assignment_grants (user_id, class_id);

-- Per-student invalidation counter for zero-BLOB-read /studio/sync and /student/classes/revisions.
ALTER TABLE class_blob_memberships
  ADD COLUMN assignment_access_revision INTEGER NOT NULL DEFAULT 0;
```

### Cleanup and lifecycle invariants
- **Default state (zero rows):** New assignments, assignment copies, class copies, and new assignment versions create **no** rows in `class_blob_assignment_restrictions` or `class_blob_assignment_grants`.
- **Class deletion:** Deleting a row from `class_blobs` cascades to `class_blob_assignment_restrictions` and `class_blob_assignment_grants`.
- **Student removed from class:** Add an `AFTER DELETE ON class_blob_memberships` trigger to delete matching `(OLD.class_id, OLD.user_id)` rows from `class_blob_assignment_grants` so unenrolled accounts do not linger in grant counts or regain stale grants. (Class enrollment removal continues to preserve `assignment_response_blobs` and `lesson_student_comment_blobs` per [Class invitations and enrollment](business-rules.md#class-invitations-and-enrollment).)
- **Assignment deleted in Classes:** In [`saveTeacherClass`](../cloudflare/class-blobs.js), when `deletedIds` is non-empty, delete matching `(class_id, assignment_id)` rows from `class_blob_assignment_restrictions` in the same save batch (cascading any grants). Started assignments remain protected by `ASSIGNMENT_LOCKED`.
- **Draft / Republish & Linked Library updates:** Publication toggles and Library syncs do not touch restriction or grant rows, so access settings stay intact across `Draft` -> `Published` transitions and linked Library updates.
- **Ended / Inactive classes:** Teachers cannot change assignment access on ended (`active = 0`) classes; the server rejects access mutations on inactive classes with `409` / `403` `READ_ONLY`.

### Retiring legacy `submission_student_ids`
Replace the unused inclusion-list field `submission_student_ids` so there is a single source of truth:
- Remove `submission_student_ids` from the canonical schema/model and edit commands across [`shared/classes-data/model.js`](../shared/classes-data/model.js), [`web/classes-data/render-model.js`](../web/classes-data/render-model.js), [`shared/classes-data/library-model.js`](../shared/classes-data/library-model.js), and [`web/classes-data/student-studio-projection.js`](../web/classes-data/student-studio-projection.js).
- Replace the `submission_student_ids` check in [`cloudflare/response-comment-blobs.js`](../cloudflare/response-comment-blobs.js) with the relational `class_blob_assignment_restrictions` / `class_blob_assignment_grants` authorization check.
- **Migration pitfall:** Existing saved `class_blobs` documents already store `submission_student_ids: []` (which passes `definition_revision` checks via `protectedAssignmentBody` exclusion, though `model.js` keys validation rejects unknown keys if removed abruptly). Read normalization must silently strip/ignore legacy `submission_student_ids` on load (in `decodeClass`, `saveTeacherClass`, and `library-model.js`) and omit it when saving new documents.

---

## 4. Server-side authorization contract and touchpoints

### Canonical authorization predicate
For an authenticated `user_id`, `class_id`, and `assignment_id`:

```text
hasAssignmentAccess =
  hasClassAccess(class_id, user_id)
  AND (
    NOT EXISTS restriction(class_id, assignment_id)
    OR EXISTS grant(class_id, assignment_id, user_id)
  )
```

In SQL against D1 (zero BLOB reads):

```sql
EXISTS (
  SELECT 1
  FROM class_blob_memberships m
  JOIN class_blobs b ON b.class_id = m.class_id
  WHERE m.class_id = ?
    AND m.user_id = ?
    AND b.student_data IS NOT NULL
    AND b.marked_for_deletion = 0
)
AND NOT EXISTS (
  SELECT 1
  FROM class_blob_assignment_restrictions r
  WHERE r.class_id = ?
    AND r.assignment_id = ?
    AND NOT EXISTS (
      SELECT 1
      FROM class_blob_assignment_grants g
      WHERE g.class_id = r.class_id
        AND g.assignment_id = r.assignment_id
        AND g.user_id = ?
    )
)
```

For any `(class_id, user_id)`, the set of **denied** `assignment_id`s is simply:

```sql
SELECT r.assignment_id
FROM class_blob_assignment_restrictions r
WHERE r.class_id = ?
  AND NOT EXISTS (
    SELECT 1
    FROM class_blob_assignment_grants g
    WHERE g.class_id = r.class_id
      AND g.assignment_id = r.assignment_id
      AND g.user_id = ?
  )
```

### Enforcement across every server surface

1. **Class blob delivery ([`loadEnrolledStudentClass`](../cloudflare/class-blobs.js)):**
   - Query the denied `assignment_id` list for `(class_id, user_id)` (zero BLOB reads when empty).
   - **Fast path (no denied assignments in class):** Return the pre-compressed shared `b.student_data` bytes directly without decompression.
   - **Filtered path (≥ 1 denied assignment in class):** Gunzip `b.student_data`, remove items in `unit.items` whose `id` is in the denied set, and re-gzip the filtered JSON for the response.

2. **Sync metadata ([`loadEnrolledStudentClassRevisions`](../cloudflare/class-blobs.js), [`/student/classes/revisions`](../cloudflare/classes-data/routes.js), and [`/studio/sync`](../cloudflare/classes-data/routes.js)):**
   - Return `m.assignment_access_revision` on every class entry in `loadEnrolledStudentClassRevisions` (and `/studio/sync?role=student`) alongside `b.student_revision`.
   - Changing assignment access bumps `m.assignment_access_revision` **only** for the affected `(class_id, user_id)` membership row(s), so unaffected students do not re-download the class blob or re-fetch assets.

3. **Submissions, quiz checkpoints, and discussion comments ([`cloudflare/response-comment-blobs.js`](../cloudflare/response-comment-blobs.js)):**
   - **`validateAssignmentParticipation` & `verifyStudentCommentParticipation`:** Check the relational restriction/grant state for `(class_id, assignment_id, student_id)` and throw `403 NOT_ELIGIBLE` (or `403 FORBIDDEN`) when denied.
   - **`studentWriteGuard`:** Include the `NOT EXISTS (restriction without grant)` predicate inside the atomic `INSERT` / `UPDATE` statements in `markAssignmentStarted`, `saveStudentResponse`, and `saveStudentLessonComments` (checking for `item_id` when writing comments) so a concurrent teacher revocation cannot race with a late submission or comment save.
   - **`authorizeLessonReader`:** Keep the existing class-wide `STUDENT_CLASS_VISIBILITY_CACHE` (`buildVisibilityMap`) unchanged so `student_data` is never cached per-student. When `found.assignment === true` for a non-teacher viewer, execute the zero-BLOB-read restriction/grant check against D1 before returning access (throwing `403 FORBIDDEN` if denied). Because `canReadCommentVideo` and [`authorizedAttachment`](../cloudflare/rich-text-attachments.js) delegate to `authorizeLessonReader`, assignment discussion videos and discussion attachments inherit this isolation automatically.

4. **Instructional media & rich-text attachments ([`visibleAsset`](../cloudflare/lms.js), [`loadEnrolledStudentAssets`](../cloudflare/class-blobs.js), and [`authorizedAttachment`](../cloudflare/rich-text-attachments.js)):**
   - **Preserve `media_references` and canonical GC:** Do **not** alter `media_references` (`source_type = 'class'`) or canonical media retention triggers.
   - **Fast path:** Whenever the student has zero denied assignments in `class_id`, use the existing indexed `media_references(source_type = 'class')` join with zero BLOB reads.
   - **Filtered path (≥ 1 denied assignment in `class_id`):** Load `b.student_data` for that class, strip denied `assignment_id`s from `unit.items`, and compute [`collectStudentAssetIds`](../shared/classes-data/class-projection.js) on the student's accessible published content.
     - Assets used exclusively in denied assignments are omitted from `/student/assets` and return `403` on `/media/:id`, `/api/media/cached/:id/permission`, `/api/attachments/permission/:id`, and `/api/attachments/:id`.
     - Shared assets also referenced by a lesson or an accessible assignment in the same class remain authorized, preserving independent usage access per [Shared media retention and reuse](business-rules.md#shared-media-retention-and-reuse).
   - **Asset revision key:** Include the student's `assignment_access_revision` (or sum/tuple per class in `class_asset_revisions`) in the `/student/assets?asset_revisions=1` revision snapshot so access changes cleanly invalidate cached student asset metadata.

5. **Student class archives ([`loadClassArchiveManifest`](../cloudflare/class-archive.js), [`projectClassArchive`](../shared/classes-data/class-archive-projection.js), and [`/student/archives/finalize`](../cloudflare/classes-data/routes.js)):**
   - Query the student's denied `assignment_id` list and `m.assignment_access_revision` inside the same `db.batch` snapshot as `classSql`.
   - Strip denied assignments from `unit.items` (and filter any stray responses/threads for denied assignments) inside `projectClassArchive` before collecting `manifest.asset_ids`.
   - Include `m.assignment_access_revision` alongside `b.teacher_revision` in the manifest/finalization check (`/student/archives/finalize`) and fail with `409 ARCHIVE_CLASS_CHANGED` if access changed concurrently during export preparation.

---

## 5. Atomic permanent deletion on access removal

Per [Application business rules](business-rules.md#assignment-student-lists-and-versions), removing a student's access to an assignment permanently deletes their work for that assignment (no retention of submission, assignment comments, quiz progress, or teacher feedback/evaluations).

### Single-batch execution
When a teacher confirms removing one student (`user_id`)—or all students (`remove_all`)—from `(class_id, assignment_id)`:

1. **Preconditions & guards:** Verify class ownership (`b.teacher_id = ? AND b.marked_for_deletion = 0`), active/editable class (`b.active = 1`), and that `assignment_id` exists as an assignment in the class (or check via saved `teacher_data` once on mutation).
2. **Execute atomically via `db.batch`:**
   - **Ensure restriction row:** `INSERT OR IGNORE INTO class_blob_assignment_restrictions(class_id, assignment_id, updated_at) VALUES (?, ?, ?)`.
   - **Snapshot other members on `all` → `selected` transition:** If no restriction row existed prior to this mutation (when removing a single student from `all` mode), insert all *other* currently enrolled `class_blob_memberships.user_id` rows for `class_id` into `class_blob_assignment_grants`.
   - **Revoke grant:** Delete the removed `user_id` (or all rows for `(class_id, assignment_id)` on `remove_all`) from `class_blob_assignment_grants`.
   - **Permanently delete student work:**
     - `DELETE FROM assignment_response_blobs WHERE class_id = ? AND assignment_id = ? AND student_id = ?` (or all `student_id`s for `(class_id, assignment_id)` on `remove_all`).
     - `DELETE FROM lesson_student_comment_blobs WHERE class_id = ? AND lesson_id = ? AND student_id = ?` (or all `student_id`s for `(class_id, lesson_id)` on `remove_all`).
   - **Invalidate student sync:** Increment `class_blob_memberships.assignment_access_revision = assignment_access_revision + 1` for the affected `(class_id, user_id)` row(s).

### Automatic D1 trigger cascading
Deleting rows from `assignment_response_blobs` and `lesson_student_comment_blobs` automatically runs existing D1 `AFTER DELETE` triggers without extra application code:
- [`0130_response_and_comment_blobs.sql`](../migrations-personal/0130_response_and_comment_blobs.sql): `media_ref_assignment_response_delete`, `media_ref_assignment_teacher_feedback_delete`, `media_ref_assignment_published_feedback_delete`, `media_ref_lesson_student_comment_delete`, and `media_ref_lesson_teacher_reply_delete` release those `media_references` rows so unreferenced files follow normal 7-day canonical GC without touching shared usages.
- [`0141_studio_comment_attachments.sql`](../migrations-personal/0141_studio_comment_attachments.sql): `studio_attachment_student_delete` cleans up `lesson_comment_attachment_refs`.
- [`0133_class_assignment_activity.sql`](../migrations-personal/0133_class_assignment_activity.sql): `trg_assignment_response_activity_delete` decrements `students_started` and `students_submitted` in `class_assignment_activity` (note: if all started students are removed, `students_started` returns to `0` and the assignment is no longer delete-locked).
- [`0136_d1_read_efficiency_followup.sql`](../migrations-personal/0136_d1_read_efficiency_followup.sql): `student_response_sync_delete` bumps `student_response_sync_revisions` so the student's response store detects the deletion on next sync.
- [`0137_student_thread_reviews.sql`](../migrations-personal/0137_student_thread_reviews.sql): `comment_review_activity_delete` decrements pending/reviewed/unknown counts in `class_comment_review_activity` for Teacher Studio.

### Concurrency safety
- If a student attempts to start, submit, or post a comment concurrently while the teacher removes access, `studentWriteGuard` fails the insert/update (`changes = 0`) and returns `409 REVISION_CONFLICT` / `403 NOT_ELIGIBLE` so orphaned work cannot be written after removal.
- Returning the updated `members` list and activity counts from the `PUT` response ensures Classes updates immediately without stale counts.

---

## 6. Teacher API endpoints

All teacher endpoints validate session auth, class ownership (`teacher_id = owner`), and non-deleted state; mutating endpoints also enforce same-origin (`Origin` header) and reject ended (`active = 0`) classes.

1. **Class student access endpoints (`GET/DELETE /api/classes-data/teacher/classes/:classId/members` and `POST /api/classes-data/teacher/classes/:classId/members/restore`):**
   - **`GET .../members`:** Update [`loadTeacherClassMembers`](../cloudflare/class-blobs.js) to `LEFT JOIN users u` for both `class_blob_memberships` (`members`, active access) and `class_blob_invitation_removals` (`removed_members`, previously removed/blocked students), returning `{ class_id, editable, members, removed_members }` with `display_name: u.display_name || null`, `email`, and `user_id` (`members` retains `id` and `created_at`).
   - **`DELETE .../members`:** Accepts `{ membership_ids }` or `{ user_ids }`, enforces same-origin (`Origin`) and active class (`active = 1`, rejecting ended classes with `403 READ_ONLY`), atomically records `class_blob_invitation_removals`, deletes `class_blob_memberships` (cascading assignment grants via trigger and decrementing `member_count`), and returns `{ class_id, removed, editable, members, removed_members, assignment_access }`.
   - **`POST .../members/restore`:** Accepts `{ user_ids }`, enforces same-origin (`Origin`) and `active = 1` (`403 READ_ONLY`), and restores only accounts present in `class_blob_invitation_removals` (no manual add-by-email). Atomically inserts back into `class_blob_memberships` (incrementing `member_count` via existing trigger and restoring `All students` assignment access while leaving `Selected students` assignments as `No access` until explicitly granted) and deletes matching rows from `class_blob_invitation_removals`. Returns `{ class_id, restored, editable, members, removed_members }`.

2. **Read assignment student access (`GET /api/classes-data/teacher/classes/:classId/assignments/:assignmentId/access`):**
   - Zero class BLOB read in the normal case (reads `class_blobs` head, `class_blob_assignment_restrictions`, `class_blob_memberships LEFT JOIN users`, `class_blob_assignment_grants`, and `assignment_response_blobs` / `lesson_student_comment_blobs` activity flags for that `assignment_id`).
   - Returns:
     ```json
     {
       "class_id": "...",
       "assignment_id": "...",
       "mode": "all",
       "editable": true,
       "members": [
         {
           "user_id": "...",
           "display_name": "Alex Johnson",
           "email": "alex@example.com",
           "has_access": true,
           "has_activity": false,
           "started_at": null,
           "submitted_at": null
         }
       ]
     }
     ```
   - `has_activity` is true if the student has either an `assignment_response_blobs` row (`started_at`/`submitted_at`) or published/draft assignment comments in `lesson_student_comment_blobs`, so the UI confirmation accurately warns whenever work will be permanently deleted.

3. **Mutate assignment student access (`PUT /api/classes-data/teacher/classes/:classId/assignments/:assignmentId/access`):**
   - Enforces same-origin (`Origin`) and `active = 1` (`403 READ_ONLY` if ended), and validates that `:assignmentId` is an assignment in the class's saved `teacher_data`.
   - Supports explicit discrete actions in the JSON request body:
     - `{ "action": "set_mode", "mode": "all" }`: deletes the restriction row (cascading grants) and increments `assignment_access_revision` for enrolled students who previously lacked grants. Never deletes student work.
     - `{ "action": "set_mode", "mode": "selected" }`: creates the restriction row and snapshots all currently enrolled members into `class_blob_assignment_grants` (non-destructive transition; new future joiners start with `has_access: false`).
     - `{ "action": "grant", "user_id": "..." }`: verifies the target `user_id` is currently enrolled in `class_id`, inserts into `class_blob_assignment_grants` (ensuring `selected` mode), and increments `assignment_access_revision` for that `(class_id, user_id)`.
     - `{ "action": "remove", "user_id": "..." }`: executes the atomic removal batch in Section 5 for that student.
     - `{ "action": "remove_all" }`: transitions to `selected` mode with zero grants and atomically deletes all `assignment_response_blobs` and `lesson_student_comment_blobs` for `(class_id, assignment_id)` while bumping `assignment_access_revision` for all enrolled members (shortcut for targeting 1–2 students in a large class).
   - Returns the refreshed `{ class_id, assignment_id, mode, editable, members, activity, assignment_access }` payload.

4. **Lightweight summary on `GET /api/classes-data/teacher/classes/revisions` and `/studio/sync?role=teacher`:**
   - Include a zero-BLOB-read, zero-`class_blob_memberships`-scan per-class summary of restricted assignments (`assignment_access: { [assignment_id]: grant_count }` from indexed SQL over `class_blob_assignment_restrictions` LEFT JOIN `class_blob_assignment_grants`) so assignment rows in Classes can render `All N students` vs. `5 of 6 students` immediately without fetching every assignment's access list upfront.

---

## 7. Client synchronization and eviction requirements

1. **Class blob & media invalidation ([`web/classes-data/student-studio-store.js`](../web/classes-data/student-studio-store.js) & [`web/cloudflare-storage.js`](../web/cloudflare-storage.js)):**
   - Track `assignment_access_revision` alongside `revision` (`student_revision`) and `active` per class in IndexedDB and in `matchesSyncRevisions(...)`.
   - Include `assignment_access_revision` in `assetKey(...)` / `classAssetKey(...)` so `readAssets()` refreshes automatically when access changes, even if `student_revision` did not change.
   - When `syncUnlocked` evicts a class or updates `meta.assets` and previously known asset IDs are no longer in the authorized set, invoke [`evictMedia`](../web/cloudflare-storage.js) on the removed IDs so cached downloads, blob URLs, local thumbnails, and offline grants are removed.

2. **Response store eviction on permanent deletion ([`web/classes-data/student-response-store.js`](../web/classes-data/student-response-store.js)):**
   - Currently, `sync()` in `student-response-store.js` only upserts records returned in `remoteList` and never clears `server` records absent from `remoteList`.
   - On a full (non-`classId`, `complete === true`, non-`unchanged`) response sync, clear the `server` snapshot (and `pending_start`/`pending_quiz` if no longer accessible) for any local `assignmentId` not present in `remoteList`—while preserving unsent written/local drafts for manual recovery if needed.
   - When `flushPendingStart` or `flushPendingQuiz` receives a `4xx` error (`403 NOT_ELIGIBLE` / `404`), stop automatic retries cleanly and notify the student while keeping any local written draft intact.

3. **Live Studio fallback ([`web/app.js`](../web/app.js) & [`web/studio-live-sync.js`](../web/studio-live-sync.js)):**
   - When `handleStudioLiveSync` or `refreshCloudWorkspace` detects that the currently viewed assignment disappeared from `classes_participating` or `data.comments.accessible === false` returns `403`, show a clear status notification (*"Access to this assignment was removed."*) and fall back cleanly to the unit/class overview without discarding unrelated unsaved drafts.

---

## 8. Teacher UI design (`Classes`)

Designed for older, Deaf, and non-technical teachers per [UI Design Guide](ui-design-guide.md), reusing semantic light tokens from [`web/ui-palette.css`](../web/ui-palette.css) and existing dialogs in [`web/classes-data/preview.js`](../web/classes-data/preview.js) and [`web/classes-data/views/class-settings-section.js`](../web/classes-data/views/class-settings-section.js):

### Shared Option 3 dedicated two-column panel (Classes & Assignments)
- **Why separated from Edit Class / Edit Assignment:** In [`node-editor.js`](../web/classes-data/views/node-editor.js), Edit Class and Edit Assignment settings save on **Done** and discard on **Cancel**, whereas student removals/restores and assignment access changes take effect **immediately** on the server (including permanent deletion when removing a student's assignment work). Separating student access into a shared dedicated Option 3 two-column `<dialog>` (`student-access-dialog.js`) keeps both Edit dialogs concise and eliminates `Cancel`/`Done` ambiguity.
- **Entry points for both Classes and Assignments:**
  - **Row button next to Schedule/Date:** Class rows show `N students` (`All` / count of enrolled students); assignment rows show `All N students` / `All students` or `G of N students`. Clicking either button opens the dedicated two-column panel directly.
  - **`More ▾` menu item:** Both Class and Assignment `More ▾` menus include **Student access**.
  - **Inside Edit Class / Edit Assignment:** Both dialogs include a compact one-row **Student access** summary callout with **`Manage student access…`**, opening the dedicated modal cleanly without losing unapplied draft changes.

### Layout, controls, and visual accessibility
1. **Top context bar:**
   - **For Assignments:** Two explicit radio cards (**All enrolled students** vs. **Selected students only**) plus a **`Remove all students`** shortcut button (when access > 0 in editable classes) and a visible **`Changes apply immediately`** badge. Switching from **All enrolled students** to **Selected students only** preserves access for currently enrolled students while new future joiners start in the left column (**No access**).
   - **For Classes:** Header summary (`N enrolled student(s) · R removed`), invitation-link guidance note (*"New students join using the invitation link. Removing a student blocks rejoining via that link and preserves past submissions."*), and a direct **`Copy invitation link`** button (enabled when published and saved cleanly).
2. **Two-column visual split (`No access` left | `Has access` right):**
   - **Left column (`No access` / `Removed`):** Soft rose header (`#fdf2f2`) showing count (`No access · N students`), independent search box (`Filter no-access students…`), alphabetical list of blocked, newly joined, or previously removed students with **`Grant →`** primary buttons (no confirmation needed to grant or restore).
   - **Right column (`Has access`):** Soft green header (`#eef8f1`) showing count (`Has access · N students`), independent search box (`Search active students by name or email…`), alphabetical list of active students (plus `Started` / `Submitted` pills on assignments) with **`← Remove`** danger-outline buttons.
   - Stacked cleanly into a single scrollable column on narrow mobile viewports (`≤ 760px`).
3. **Readable student rows (full contrast):**
   - Show **full-contrast display name and email** on every row (never dim excluded or removed student names to low-contrast grey; identify two students with the same name immediately by email).
   - Use generous (~36–40px) bordered buttons and standard accessible modal focus management (`<dialog>` with **Close** button at top and bottom).
4. **Explicit confirmation dialogs:**
   - **Granting / restoring access:** Immediate, no confirmation popup.
   - **Removing access from a class:** Confirmation dialog noting the student loses online class access and cannot rejoin via the invitation link, while past submissions and returned feedback remain preserved.
   - **Removing access from an assignment (no started/submitted work):** Confirmation dialog stating the student will immediately lose access to view and submit this assignment.
   - **Removing access from an assignment (student has `Started` or `Submitted` work):** Explicit destructive warning naming the student and confirming that removing access **permanently deletes** their existing submission, assignment comments, quiz progress, and teacher feedback for this assignment, and that granting access again later cannot recover deleted work.
   - **`Remove all students` (assignment shortcut):** Confirmation dialog listing how many students with existing work will have it permanently deleted.
5. **Non-ideal and read-only states:**
   - Show clear plain-English notices when the class or assignment is not yet saved online (*"Save this class before managing student access."*), when offline (*"Go online to view and manage student access."*), when 0 students match an empty class/removed state, and when viewing an ended/inactive class (read-only notice; `Grant →`, `← Remove`, `Remove all students`, and mode controls disabled).

---

## 9. Verification plan for implementation

When implementing this design, verify all of the following with automated tests and browser checks:
1. **D1 schema & relational invariants:**
   - New assignment, copied assignment, copied class, and new assignment version start with 0 restriction/grant rows (`mode: 'all'`).
   - Saving to a Library strips/omits any access state; linked Library updates preserve existing assignment restriction/grant rows.
   - Deleting an unstarted assignment cleans up restriction and grant rows; deleting a class cascades all rows; removing a student from a class removes their assignment grants while preserving their `assignment_response_blobs`.
   - `Draft` -> `Published` preserves restriction/grant rows.
2. **New-student enrollment semantics (1A):**
   - Student enrolling after restriction is enabled does not gain access to `selected` assignments, appears as `No access` in the teacher modal with their `display_name` and `email`, and automatically accesses `all`-mode assignments.
3. **Full server-side read/write isolation (1B):**
   - Denied student receives filtered `student_data` without the restricted assignment; permitted students still receive the fast-path `student_data`.
   - Denied student receives `403` on `/student/responses/:id/start`, `/student/responses/:id`, `/lessons/:id/comments`, `/lessons/:id/comments/revisions`, `/studio/sync` item comments, `/media/:id`, `/api/media/cached/:id/permission`, `/api/attachments/permission/:id`, and `/api/attachments/:id`, and sees restricted assignments omitted from `/student/assets` and class archive manifests (`loadClassArchiveManifest`).
   - Shared assets referenced by both a denied assignment and a lesson or accessible assignment remain accessible; assets exclusive to denied assignment(s) are blocked.
   - Concurrent `assignment_access_revision` changes abort archive finalization with `409 ARCHIVE_CLASS_CHANGED`.
4. **Atomic permanent deletion & concurrency (1C):**
   - Confirmed removal deletes `assignment_response_blobs` and `lesson_student_comment_blobs`, releases exclusive `media_references` via triggers without removing shared references, updates `class_assignment_activity` and `class_comment_review_activity`, bumps `assignment_access_revision` and `student_response_sync_revisions`, and restores delete-ability if all started students were removed.
   - Granting access later starts fresh with no prior submission, comment, or feedback restored.
   - Racing `saveStudentResponse` / `saveStudentLessonComments` against removal is rejected atomically by `studentWriteGuard`.
5. **Browser sync, eviction, and teacher UI:**
   - Revoked student syncs on `assignment_access_revision` change, evicts the assignment, cached response server state, and exclusive cached media/grants, notifies cleanly if open, and preserves unsent local drafts without retrying `403`s.
   - Teacher UI enforces confirmation on removal (with destructive warning when activity exists), no confirmation on grant, readable contrast, search filtering, non-ideal states, and read-only ended-class behavior.
