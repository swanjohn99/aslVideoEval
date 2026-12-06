# Classes2 per-class storage, Studio sync, and autosave design

This document records the agreed technical direction for moving Classes2 from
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
- **Simplifies archival and sizing:** Ending a class updates `active = 0` on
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
- On teacher save, the Worker decompresses only that single saved class (when
  published) to build `student_data` server-side, guaranteeing at the server
  boundary that drafts, teacher notes, and quiz answer keys cannot leak to
  students.

### Deletion cleanup

- Confirming deletion of a saved class marks it for deletion and saves that
  class; the Worker verifies `base_revision` and protected-assignment rules,
  clears `student_data` / sets `marked_for_deletion = 1` (or deletes the row
  directly), and cleans up the deleted class row.
- Deleting an unsaved new class (`teacher_revision = 0`) discards it locally
  without contacting the server.

## Teacher Classes & Teacher Studio

- **Shared IndexedDB store:** Keyed by `class_id`, holding the teacher's cached
  `teacher_data`, `teacher_revision`, `active`, and local dirty state (plus the
  last saved snapshot when dirty so Studio can stay aligned with saved state).
- **Teacher Classes:** Shows drafts, published active, and ended inactive
  classes. Single-editor-tab per browser profile remains enforced (other tabs
  are read-only).
- **Teacher Studio:** Reads the exact same cached `class_id` records and
  programmatically hides drafts (showing published active + inactive classes),
  combined with separate operational APIs for submissions, attempts, and
  feedback.
- **Sync flow:** Clean online startup/refresh runs one metadata query
  (`SELECT class_id, active, teacher_revision, updated_at WHERE teacher_id = ? AND marked_for_deletion = 0`),
  downloads only changed `class_id`s, and evicts removed `class_id`s from
  IndexedDB while leaving any dirty local class untouched.

## Student Studio

- **Per-class IndexedDB store:** Keyed by `class_id` across all teachers the
  student is enrolled with.
- **Sync flow:** Online startup/refresh checks current enrollments joined with
  `class_blobs` metadata (`class_id, active, student_revision, updated_at`
  where `student_data IS NOT NULL AND marked_for_deletion = 0`).
  - Downloads `student_data` only for classes whose `student_revision` changed.
  - Evicts from IndexedDB any `class_id` no longer returned (unenrollment,
    unpublish, or class deletion takes effect on reconnect).
  - Archived/inactive classes stop changing `student_revision` and are cached
    locally without repeat downloads.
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
