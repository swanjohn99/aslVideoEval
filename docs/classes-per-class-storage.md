# Classes per-class storage, Studio sync, and autosave design

This document records the agreed technical direction for moving Classes from
per-teacher workspace blobs (`teacher_workspaces`) to per-class blobs, sharing
them cleanly with Teacher Studio and Student Studio, and enabling per-class
autosave on completed actions.

## Why per-class blobs

- **Eliminates student duplication and fan-out:** Students enroll in classes
  across multiple teachers. Storing one published projection per `class_id`
  means every enrolled student receives the exact same sanitized blob, and
  client-side IndexedDB composes classes from multiple teachers.
- **Keeps D1 row reads and writes low:** D1 bills per row read/written, not by
  row size. A 30-class teacher refresh reads 30 metadata rows (0 blob reads when
  unchanged); saving a class writes 1 row instead of rewriting all 30 classes.
- **Simplifies archival and sizing:** Once a class ends and all published assignments have closed (including grace periods), archival updates `active = 0` on
  that class row in place—no two-step browser transfer between `active=1` and
  `active=0` blobs, and a single compressed class fits well under D1's row size
  limit without multi-part splitting.
- **Isolates conflicts and enables selective refresh:** Clean classes refresh
  automatically while any dirty class preserves its local draft.

## Proposed D1 schema (`class_blobs`)

One row per `class_id`:

- `class_id TEXT PRIMARY KEY`
- `teacher_id TEXT NOT NULL` (indexed on `(teacher_id)`)
- `active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))`
- `teacher_revision INTEGER NOT NULL`
- `student_revision INTEGER NOT NULL DEFAULT 0`
- `last_save_id TEXT`
- `teacher_data BLOB NOT NULL` — gzip-compressed full class JSON (includes
  drafts, teacher notes, quiz answer keys, favorite, tags)
- `student_data BLOB` — gzip-compressed sanitized published class JSON (`NULL`
  when the class is draft); strips drafts, teacher notes, quiz answer keys, and
  other students' PII/rosters
- `marked_for_deletion INTEGER NOT NULL DEFAULT 0 CHECK (marked_for_deletion IN (0, 1))`
- `updated_at INTEGER NOT NULL`

### Separate teacher and student revisions

- `teacher_revision` increments on every accepted teacher save for that class
  (enforced with `base_revision + 1` and `last_save_id` retry idempotency,
  matching the current `WORKSPACE_CHANGED` / `409` contract).
- `student_revision` increments **only** when `student_data` actually changes
  (e.g., published content changed, or the class was published/unpublished).
  Authoring draft items inside a published class does not bump
  `student_revision`, avoiding unnecessary student re-downloads.
- On teacher save, the browser Web Worker (`web/classes-data/workspace-compression-worker.js`)
  validates the class, computes `active`, builds the sanitized `student_data`
  projection (`projectStudentClass`, serialized with `canonicalJson`), and
  gzips both `teacher_data` and `student_data`. It uploads both compressed
  blobs in a single `application/octet-stream` request delimited by
  `X-Teacher-Byte-Length`, `X-Student-Byte-Length`, and `X-Class-Active`
  headers. The Worker checks header bounds and gzip framing without
  decompressing or parsing JSON at the route boundary. Existing-class saves
  load the authorized class head and activity in one joined SELECT, compare
  compressed student bytes in SQLite without returning the old student BLOB,
  and fetch the old teacher BLOB only when publication/activity requires
  server-side assignment-lock validation. Unchanged student columns are
  omitted from the revision-guarded UPDATE; changed bytes (including NULL
  transitions) advance the student revision. The final atomic assignment-lock
  and asset-set guards remain in place.

### Deletion cleanup

- Confirming deletion of a saved class marks it for deletion and saves that
  class; the Worker verifies `base_revision` and protected-assignment rules,
  clears `student_data` / sets `marked_for_deletion = 1` (or deletes the row
  directly), and cleans up the deleted class row.
- Deleting an unsaved new class (`teacher_revision = 0`) discards it locally
  without contacting the server.

## Teacher Classes & Teacher Studio

- **Teacher Classes (`web/classes-data/workspace-store.js`):** Per-class IndexedDB
  store keyed by `class_id`, holding the teacher's cached `teacher_data`,
  `teacher_revision`, `active`, and local dirty state. Shows drafts, published
  active, and ended inactive classes via `GET /api/classes-data/teacher/classes/revisions`.
  Single-editor-tab per account, origin and browser profile remains enforced (other tabs are read-only and show accepted saved content, not the editing tab's unsaved changes). Reload after the owner closes to obtain edit rights. Class, Unit, Lesson and Assignment Libraries have independent locks with the same duplicate-tab policy; see [Shared Library Interface](shared-library-interface.md). The real multi-tab and storage regressions run in Classroom lifecycle (Chromium) on every PR and merge group.
- **Teacher Studio (`web/classes-data/teacher-studio-store.js`):**
  - Uses its own per-class IndexedDB namespace (`environment: 'teacher-studio'`)
    so Studio stays aligned with saved published state and never collides with
    unsaved local authoring drafts in Classes.
  - Online startup/refresh calls
    `GET /api/classes-data/teacher/classes/revisions?published=1`, which runs a
    zero-BLOB-read metadata query with the same `student_data IS NOT NULL AND
    marked_for_deletion = 0` filter used by Student Studio.
  - Downloads `GET /api/classes-data/teacher/classes/:classId` (`teacher_data`
    blobs, decoded in the Web Worker via `decodeClass`) only when
    `teacher_revision` or `active` changes, preserving quiz answer keys
    (`correct_choice`) for automatic evaluation of student quiz answers.
  - Refreshes indexed published asset metadata via
    `GET /api/classes-data/teacher/assets` (`class_blobs JOIN media_references (source_type = 'class')
    JOIN assets`) and merges with operational review/submission state from
    `/api/state?view=teaching`.
  - Browser-side projection (`projectTeacherStudioData` in
    `web/classes-data/student-studio-projection.js`) projects published classes,
    units, lessons, assignments, quizzes (with answer keys), schedules, and
    replacement versions; Phase 1 hides draft items, with viewing inactive
    assignments and draft assignments planned for Phase 2.

## Student Studio

- Student asset metadata uses an independent browser-generated key: its own
  asset revision and each authorized class ID plus asset revision, not content
  revisions or active status. Actual link, visible metadata and availability
  changes bump only affected counters atomically. No per-student fan-out or
  asset scans on revision checks. Cache the revision snapshot from the asset
  response's own SQL statement, only after success. On known class-scope
  changes with a failed asset request, discard stale metadata and retry.
  Remote media authorization remains unchanged.

- **Per-class IndexedDB store (`web/classes-data/student-studio-store.js`):**
  Keyed by `class_id` across all teachers the student is enrolled with, reusing
  `createIndexedClassStorage` and browser Web Worker gunzip (`decodeStudentClass`).
- **Sync flow:**
  - Online startup/refresh calls `GET /api/classes-data/student/classes/revisions`,
    joining `class_blob_memberships` with `class_blobs` metadata
    (`class_id, active, student_revision, updated_at` where
    `student_data IS NOT NULL AND marked_for_deletion = 0`, zero BLOB reads).
  - Downloads `GET /api/classes-data/student/classes/:classId` (enrollment-gated)
    only for classes whose `student_revision` changed.
  - Evicts from IndexedDB any `class_id` no longer returned (unenrollment,
    unpublish, or class deletion takes effect on reconnect).
  - Archived/inactive classes stop changing `student_revision` and are cached
    locally without repeat downloads.
- **Browser-offloaded media authorization & metadata (`migrations-personal/0129_class_blob_assets.sql`):**
  - On teacher save, the browser Web Worker extracts published `asset_id`s and
    rich-text attachment IDs (`collectStudentAssetIds`), deduplicates and sorts them,
    and hashes their canonical UTF-8 JSON with SHA-256. Classes and Teacher Studio
    send the IDs via `X-Student-Assets-Byte-Length` and the digest via
    `X-Student-Assets-Signature`. The server checks canonical order in one pass and
    independently verifies the digest, then verifies ownership in D1 when needed.
    No student blob decompression is needed for this asset-set operation.
  - **Target instructional model (not yet migrated):** extract video asset IDs and rich-text attachment IDs from published instructional comments and their authorized timed descendants, including resolved linked Library material where applicable. Do not depend on a standalone item-level primary video or description. Preserve separate discussion-media authorization and private/draft/version boundaries; do not grant class-wide asset access merely because an asset is referenced by a private reply. During migration keep legacy references authorized until their replacement comments are verified. See [class architecture](class-architecture.md).
  - Migration `0138_atomic_class_asset_sets.sql` persists only a verified 32-byte
    digest on the class row; transient reconciliation JSON is cleared within the
    same SQL transaction. Matching digests skip all association reconciliation;
    changed sets reconcile only differences through SQL triggers in the same
    revision-guarded write. Missing or foreign IDs are excluded and leave the
    signature unverified for retry. Asset ownership changes or deletion revoke
    affected links and invalidate the signature. Existing rows are verified lazily
    on their next save. Unsigned requests use the same canonical contract on the
    server; malformed or mismatched supplied signatures are rejected before D1.
  - `GET /api/classes-data/student/assets`, `/media/:id`, thumbnails, and
    rich-text attachments authorize via indexed joins across
    `class_blob_memberships`, `class_blob_assets`, and published `class_blobs`.
- **Browser-side projection (`web/classes-data/student-studio-projection.js`):**
  Computes class/unit/lesson/assignment visibility, schedules, quizzes, and
  replacement version nesting locally from cached `student_data` blobs.
- **Per-student operational data stays separate:** Enrollment,
  `submission_student_ids` eligibility, individual extensions, attempts,
  submissions, and returned feedback remain outside `student_data`.

## Per-class autosave and conflict recovery

- **Trigger:** Autosave runs per class on completed discrete actions (clicking
  **Done** in an editor, toggling **Favorite**, **Publish / Unpublish**,
  **Reorder**, **Copy**, or confirming **Delete**)—not mid-keystroke.
- **Offline / failure fallback:** Unsaved classes stay durably in IndexedDB with
  an `Unsaved` indicator and a **Save changes (N)** button; on reconnect, dirty
  classes can auto-sync against their original `base_revision`.
- **Conflict (`409`):** Autosave stops immediately for that class (never
  overwrites or retries against a newer version), preserves the local draft, and
  offers per-class **Discard local changes and load latest** (which downloads
  the latest class first before replacing the local draft).

## Class invitations and student roster

- **D1 tables (`migrations-personal/0128_class_blob_invitations.sql`):**
  - `class_blob_invitations(class_id PRIMARY KEY REFERENCES class_blobs(class_id) ON DELETE CASCADE, code TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))))` — backfilled for existing rows and auto-populated by an `AFTER INSERT ON class_blobs` trigger so every saved or copied class gets a stable, unique 32-hex code while keeping credentials out of ordinary class metadata responses.
  - `class_blob_memberships(id, class_id, email, user_id, created_at)` with `UNIQUE(class_id, user_id)` and `UNIQUE(class_id, email)` and indexes on `(class_id)` and `(user_id)`.
  - `class_blob_invitation_removals(class_id, user_id)` with `PRIMARY KEY (class_id, user_id)`.
  - Deleting a class from `class_blobs` cascades cleanup across all three tables.
- **Dynamic invitation links (no hardcoded worker origin):**
  - `GET /api/classes-data/teacher/classes/:classId/invitation` returns `{url, path}` with `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`. The server derives `url` from `new URL(path, req.url)` rather than hardcoding a worker hostname, and the browser resolves relative `path` (`/invite?code=...`) against `location.origin` when copying to the clipboard.
  - Copy is enabled only online for a clean, saved, published class. The existing owner lookup includes `b.student_data IS NOT NULL` (no extra D1 query); previously shared codes remain stable but reject enrollment while draft. Publication changes update the existing class row and student revision, never membership or removal rows. The existing student revision listing excludes drafts; reconnect evicts hidden class content, and republishing restores access without another enrollment.
- **Shared student acceptance flow (`cloudflare/class-invitations.js`):**
  - `GET`/`POST /api/class-invitations/:code` queries `class_blob_invitations JOIN class_blobs`, decompressing the single class blob to display its title and enforcing publication (`student_data IS NOT NULL`), non-owner check, `lifecycle_policy`, coupon validation, idempotent enrollment, and `class_blob_invitation_removals` blocks.
- **Live accepted student counts and removal-only roster:**
  - `GET /api/classes-data/teacher/classes/revisions` includes an indexed `member_count` per class (zero BLOB reads) so collapsed class rows display live `N student(s)` counts on load and refresh without extra requests.
  - `GET /api/classes-data/teacher/classes/:classId/members` loads the accepted student list for the **Student access** section in the class editor (`web/classes-data/views/class-settings-section.js`).
  - The class editor displays the student access roster first, followed by Content downloads (including the existing rights acknowledgment) and Student video retention as the final settings. This is layout only; class JSON save and membership operations are unchanged.
  - `DELETE /api/classes-data/teacher/classes/:classId/members` (same-origin checked) atomically records removed `user_id`s in `class_blob_invitation_removals`, deletes their `class_blob_memberships` rows, and returns the updated `members` list so the UI count updates immediately.

### Assignment start clock

The Classes assignment schedule editor converts the selected local date and clock to the existing `starts_at` UTC millisecond value using the shared schedule-date utilities. No JSON schema, D1 migration, API, or IndexedDB changes are required. Calendar date selection uses the existing parent-aware default; explicit time edits are validated against exact parent and due boundaries, and unchanged timestamps retain their precision. Student participation uses the existing effective timestamp gates; the future response button includes the local start time. Non-assignment schedule editors remain date-only.
