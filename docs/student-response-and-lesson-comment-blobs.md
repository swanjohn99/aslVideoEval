# Student Response and Lesson Comment Per-Participant Blobs Design

This document records the agreed technical direction for storing student
assignment responses, teacher feedback, and lesson comments as strictly
single-writer per-participant blobs in D1, extending the same local-first
architecture established in [classes-per-class-storage.md](classes-per-class-storage.md).

All behavior conforms to [business-rules.md](business-rules.md).

---

## Core Principle: Strictly Single-Writer Blobs

Every mutable blob in the system has **exactly one writer**:

| Entity | Key | Blob column | Sole writer | Readers |
|---|---|---|---|---|
| Class | `class_id` | `teacher_data` / `student_data` | Teacher | Teacher / enrolled students |
| Assignment response & feedback | `(assignment_id, student_id)` | `submitted_data` | Student | That student + teacher |
| Assignment response & feedback | `(assignment_id, student_id)` | `teacher_feedback_data` | Teacher | Teacher only (draft/private) |
| Assignment response & feedback | `(assignment_id, student_id)` | `published_feedback_data` | Teacher | Teacher + that student (once published) |
| Lesson teacher broadcast | `lesson_id` | `teacher_comments_data` | Teacher | Teacher + enrolled students |
| Lesson student comments & replies | `(lesson_id, student_id)` | `student_comments_data` | Student | Private: that student + teacher; Public: all enrolled students + teacher |
| Lesson student comments & replies | `(lesson_id, student_id)` | `teacher_replies_data` | Teacher | Private: that student + teacher; Public: all enrolled students + teacher |

Because no two users ever write to the same blob:
- There is **zero multi-writer contention**—including on public lesson discussions.
- Public vs. private lesson discussions use the **exact same storage layout**; privacy is purely a read-scope check, so toggling public ↔ private requires zero data migration.
- Written responses, video quiz answers, and video submission metadata all live inside one student JSON blob per `(assignment_id, student_id)`, replacing separate D1 tables (`written_responses`, `written_response_reviews`, `quiz_answers`, etc.).

---

## 1. Assignment Responses & Teacher Feedback

### Proposed D1 schema (`assignment_response_blobs`)

One row per participating `(assignment_id, student_id)`:

- `assignment_id TEXT NOT NULL`
- `student_id TEXT NOT NULL`
- `class_id TEXT NOT NULL`
- `assignment_version TEXT NOT NULL` — concrete assignment/content revision the student started on
- `started_at INTEGER NOT NULL` — set when the student first interacts with the assignment
- `submitted_at INTEGER` — server-trusted timestamp of the latest accepted submission (`NULL` while only started)
- `student_revision INTEGER NOT NULL DEFAULT 0` — increments on every accepted student submit/checkpoint update
- `teacher_revision INTEGER NOT NULL DEFAULT 0` — increments on every teacher feedback save/publish
- `published_at INTEGER` — set when teacher feedback is published
- `locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1))` — set on the first successful teacher feedback save (including a draft); independent of deadlines
- `submitted_data BLOB` — gzip-compressed JSON of the student's accepted work (`NULL` while only started)
- `teacher_feedback_data BLOB` — gzip-compressed JSON of teacher draft feedback and private notes (never returned to students)
- `published_feedback_data BLOB` — gzip-compressed JSON of sanitized student-visible feedback (written on publish)
- `published_feedback_revision INTEGER` — student-visible version; unchanged by teacher drafts, advances when published bytes change. Student API `teacher_revision` is a compatibility alias for this token; teacher APIs retain the real optimistic write revision.
- `updated_at INTEGER NOT NULL`
- `PRIMARY KEY (assignment_id, student_id)`
- Index on `(class_id, student_id)` for student sync and `(assignment_id, submitted_at)` for teacher inbox/review queries.

### `submitted_data` JSON shape

All student response types for an assignment live inside this single JSON document:

```json
{
  "video": {
    "asset_id": "asset_...",
    "submitted_at": 1765123456789,
    "recording_source": "camera"
  },
  "written": {
    "text": "...",
    "submitted_at": 1765123500000
  },
  "quiz": {
    "answers": [
      {
        "question_id": "q_1",
        "answer": "2",
        "answered_at": 1765123400000
      }
    ],
    "completed": true
  }
}
```

*(Media binaries stay in R2 and are referenced by `asset_id`, with independent access authorization.)*

### Submission workflows

1. **"Started working" signal (no draft storage on server):**
   - Clicking into the written response box, starting a video recording, saving/uploading a video, answering a quiz checkpoint, or starting a timed attempt sends a one-time idempotent request (`INSERT OR IGNORE` into `assignment_response_blobs` with `started_at`, `assignment_version`, and `submitted_data = NULL`).
   - This immediately marks the assignment version as having started student work so teacher edits trigger the versioned replacement flow per [business-rules.md](business-rules.md), without any autosave traffic or server-side draft storage.
2. **Written responses (local draft + explicit Submit):**
   - Drafts are saved locally in browser storage only, tagged with `(account_id, assignment_id, assignment_version)`.
   - Clicking the written **Submit** button updates `written` inside `submitted_data`, stamps `submitted_at`, and increments `student_revision` (guarded by `expected_student_revision`).
   - On a second device with no local draft, opening an already-submitted assignment loads `submitted_data.written.text` into the editor; editing creates a local draft, and clicking **Submit** checks `student_revision` so a stale device cannot silently overwrite a newer submission.
3. **Video responses (Save / Upload *is* Submit):**
   - Clicking **Save / Upload** uploads the video to R2 and submits the video `asset_id` into `submitted_data.video` on `(assignment_id, student_id)`.
   - On assignments with both video and written responses, video Save/Upload and written Submit operate independently on their respective fields in `submitted_data`.
4. **Video quizzes (Edpuzzle-style checkpoints):**
   - Playback pauses at each checkpoint until the student clicks **Submit** for that checkpoint.
   - Submitting a checkpoint locks that question's answer, appends it to `submitted_data.quiz.answers` on `(assignment_id, student_id)`, increments `student_revision`, and unlocks the next segment of video.
   - When the final checkpoint is submitted, `submitted_data.quiz.completed` becomes `true`.
5. **Timed evaluations:**
   - Starting a timed attempt requires being online and continues to record attempt start time and attempt count server-side so timers and attempt limits cannot be bypassed by clearing local storage or switching browsers.
6. **Offline drafts & version conflict recovery:**
   - Ordinary written and quiz work can proceed offline in browser storage.
   - On reconnect, if the teacher updated or replaced the assignment while the student was offline, the version mismatch is detected via `assignment_version`, the student's local draft is preserved on-device, and the UI prompts the student to review/copy their work into the updated version.
7. **Teacher feedback & publication:**
   - Teacher draft feedback and private notes are written only to `teacher_feedback_data` (bumping `teacher_revision`).
   - Starting evaluation sets `locked = 1` on `(assignment_id, student_id)` so the student can no longer overwrite `submitted_data`.
   - Publishing copies the sanitized student-visible feedback into `published_feedback_data` and sets `published_at`.
   - Even if a student is later removed from the class, they retain read access to their own `(assignment_id, student_id)` `submitted_data` and `published_feedback_data`.

---

## 2. Unified Lesson & Assignment Comment Threads (Public as a Special Case of Private)

Both lessons and class-blob assignments share the same single-writer comment blob tables (`lesson_id` holds either a lesson ID or an assignment ID). Assignment threads pass `?private=1` (`forcePrivate: true`) so they are always strictly private per student.

### Instructional material versus discussion

The agreed target model (December 10, 2026) preserves two logical collections, both using the same comment schema:

- Instructional comments live in the item definition in the class BLOB (or the corresponding Library definition). For an assignment, teacher text/video instructions and their timed annotations are protected when the first student starts working; teachers may deliberately delete an instruction, but not add, edit or change the publication state of instructions. Subsequent teacher additions are discussion clarifications or replies, not modifications to the locked definition. Library reuse includes instructional material, not class-specific discussion.
- Independent discussion remains in the existing single-writer teacher comments, student comments and teacher replies BLOBs. Draft lesson/Library instructional authoring and published lesson discussion retain their existing lifecycle and permissions.

Every video comment instance (instruction, student response, public/private lesson comment, feedback, or reply) may have timed text/video comments. Authorized assignment instructional videos may also have timed quiz questions; lessons cannot have quizzes. The logical view may expose a nested timed-comments array, while the physical representation can retain flat stable parent/target IDs across authorized BLOBs. Do not attach context-specific comments to the globally reusable asset ID, or collapse distinct writers into a shared mutable BLOB. The same model, timeline, and rendering logic applies to all video purposes. Question keys, drafts, private replies and version-protected material must retain their existing security boundaries.

Item visibility is independent of whether any comments or assets exist. Lesson and assignment Studio listings must apply the same publication/ancestor filters; scheduling affects participation. The current legacy item-level description, primary asset, pending job and synthetic prompt paths are to be migrated, not removed before their content and references are safely preserved. See [class architecture](class-architecture.md) for the target and migration boundary.

### D1 schema (`cloudflare/response-comment-blobs.js`)

1. **Teacher class-wide comments (`lesson_teacher_comment_blobs`):**
   - `lesson_id TEXT PRIMARY KEY`
   - `class_id TEXT NOT NULL`
   - `teacher_id TEXT NOT NULL`
   - `revision INTEGER NOT NULL DEFAULT 0`
   - `comments_private INTEGER NOT NULL DEFAULT 0`
   - `teacher_comments_data BLOB NOT NULL` — gzip-compressed JSON array of class-wide teacher comments
   - `updated_at INTEGER NOT NULL`

2. **Per-student comments and attached teacher replies (`lesson_student_comment_blobs`):**
   - `lesson_id TEXT NOT NULL`
   - `student_id TEXT NOT NULL`
   - `class_id TEXT NOT NULL`
   - `student_revision INTEGER NOT NULL DEFAULT 0`
   - `teacher_revision INTEGER NOT NULL DEFAULT 0`
   - `student_comments_data BLOB` — gzip-compressed JSON array of that student's comments (text responses, video responses, redo videos, self-annotations, and locked quiz checkpoint answers)
   - `teacher_replies_data BLOB` — gzip-compressed JSON array of teacher replies attached to specific `target_comment_id`s in `student_comments_data` (with optional `timestamp` and `asset_id` for timed video/text feedback)
   - Teacher timed evaluations are independent of ordinary replies. The existing teacher-owned compressed document accepts legacy reply arrays or `{replies: [], evaluations: [{target_comment_id, feedback: []}]}`. The `/evaluations` save route changes only the target video's original Evaluation entries, with the same teacher revision guard and atomic assignment lock. No evaluation is written to student-owned data or rendered as a regular reply. Only the target student receives published, sanitized evaluation entries. Instructional video feedback lives directly in the video comment's `feedback[]` and travels with class and Library content. The [Teacher Studio — Timestamped Evaluation](teacher-studio-timestamped-evaluation.md) specification defines the shared evaluation UI and playback controller: Student Studio uses read-only mode with authorized published entries, no private notes or mutations; authorized Teacher Studio uses editable mode and the existing explicit-save workflow. This is a presentation change, not a new storage or API contract.

   - `updated_at INTEGER NOT NULL`
   - `PRIMARY KEY (lesson_id, student_id)`
   - Index on `(lesson_id)` for public/teacher fetches and `(class_id, student_id)` for student sync.

### Comment & reply item fields

- **Top-level / child comment (`teacher_comments_data` and `student_comments_data`; instructional comments use the same logical contract):**
  - `id`, `body`, `asset_id` (optional video), `timestamp` (nullable non-negative seconds), `created_at`
  - `status`: `'draft' | 'published'` (defaults to `'published'`)
  - `parent_comment_id`: nullable ID linking a timed comment to the specific parent video comment instance, or linking a student's locked checkpoint answer to a teacher's timestamped quiz question comment; cross-writer replies retain their authorized `target_comment_id` relationship.
  - `comment_kind`: `'text' | 'video' | 'question'`
  - `question` (optional, when `comment_kind === 'question'`): `{prompt, choices, correct_choice}` — `correct_choice` / `correct_answer` are stripped server-side before returning to students
- **Teacher reply (`teacher_replies_data`):**
  - `id`, `target_comment_id`, `timestamp` (nullable seconds on the student's video), `body`, `asset_id` (optional video reply), `status` (`'draft' | 'published'`), `created_at`

### Universal Draft/Publish & Visibility Rules

- **Server-side visibility filtering (`loadLessonComments`):**
  - Authors always see their own `draft` and `published` comments/replies.
  - Other participants only see `published` items; switching a published comment or reply back to `draft` hides it from other participants on their next refresh.
  - Student reads strip private quiz answer keys (`correct_choice`, `correct_answer`) from teacher `question` comments.
- **Private thread (`comments_private = 1` or `?private=1` for assignments):**
  - Student reads: published `teacher_comments_data` + their own `(lesson_id, student_id)` row (all own comments + published `teacher_replies_data`).
  - Teacher reads: all own `teacher_comments_data` + all `lesson_student_comment_blobs` rows (published student comments + all own `teacher_replies_data`).
- **Public lesson (`comments_private = 0`):**
  - Enrolled student reads: published `teacher_comments_data` + all `lesson_student_comment_blobs` rows (published comments/replies from others + all of their own comments).
  - Teacher reads: same as private.
- **Toggling privacy:** Flipping `comments_private` on a lesson immediately changes which rows students are authorized to read—no rows are moved, rewritten, or lost.

---

## 3. Sync & Bandwidth Efficiency

- **Revision-based incremental sync:** Just like `class_blobs`, lightweight metadata endpoints return `(id, student_revision, teacher_revision, published_at)` with zero BLOB reads; clients only download blobs whose revision changed since their last IndexedDB cache update.
- **Composite Studio sync & warm authorization cache:** Active Studio tabs aggregate class, response, and comment revisions through `GET /api/classes-data/studio/sync` with strong `ETag` / `304 Not Modified` responses, focused-tab adaptive polling, and isolate-level zero-BLOB visibility caching in `authorizeLessonReader`. See [Studio live synchronization](studio-live-sync.md).
- **Optimistic concurrency per writer:** Every write checks `expected_revision` (and an idempotency `client_request_id` for retries) so a stale tab/device cannot silently overwrite a newer save from the same user on another device.

---

## 4. Unified Studio 3-Panel Thread & In-Place Authoring

- **Left panel (`web/app.js`, `web/classes-data/teacher-studio-store.js`, `web/classes-data/student-studio-projection.js`):**
  - Shows one tile per lesson or class-blob assignment (rather than separate per-student submission tiles).
  - Teacher Studio loads both published and draft classes, units, lessons, and assignments from `teacher_data`; Student Studio remains strictly restricted to published items.
- **Center panel (`web/unit-discussion.js`, `web/quiz-core.js`):**
  - Selecting a text comment (including the opening teacher prompt) displays formatted text; selecting a video comment loads that video along with its timestamped markers and comments.
  - Published `comment_kind === 'question'` comments on authorized assignment instructional videos (never lessons) enforce Edpuzzle-style checkpoint gating for students (`extractVideoQuestionCheckpoints`, `nextUnansweredQuestion`, `clampQuizSeek`): seeking is clamped at the next unanswered checkpoint, playback pauses for answer submission, and submitted answers are persisted as locked student comments (`parent_comment_id = question.id`).
  - Teachers author non-linked pre-lock lesson/assignment instructional content (videos, text, and timestamped quiz checkpoints) directly in Studio via `createTeacherStudioStore.saveItemContent()`, which routes through the shared local-first class-blob controller (`web/classes-data/class-blob-controller.js`: `Edit → IndexedDB → Outbox → D1 → Acknowledge`) with per-class locking and two-way `BroadcastChannel` sync with Classes, blocking ended classes and linked Library items (`READ_ONLY`). Item titles and `draft` ↔ `published` controls remain exclusively in Classes (and Library titles/options in Library, synced with Studio via `clipresponse:teaching-library:sync`).
  - **Lossless Evaluation ↔ Edit mode switching (`web/unit-discussion.js`, `web/studio-draft-state.js`, `web/app.js`):** Entering edit mode (via **Edit prompt** or Classes's **Edit in Studio** deep link `/studio?view=teaching&tab=...&edit=1&from=classes`) persists any in-progress composer draft locally (`localStorage`) and snapshots the active evaluation context (focused student submission, playback timestamp, `replyTarget` and composer context). Saving prompt changes keeps the teacher in edit mode so timestamped notes/quiz checkpoints can be added immediately; clicking **Return to evaluation** / **Done editing** guards unsaved prompt edits and restores the snapshotted evaluation context, while **Back to Classes** returns to `/classes` when opened from Classes. A `beforeunload` guard protects unsubmitted composer drafts and unsaved prompt edits.
- **Right panel (`web/unit-discussion.js`, `web/studio-discussion-order.js`, `web/unit-lesson-view.css`):**
  - Teacher instructions (prompt, stored instructional material and explicitly authored instructions) occupy the first, locally collapsible group in every assignment and lesson. Both teacher and student Studio show a permanent first-row toolbar (Refresh, Lesson, Assignment, Left, Right), outside the scrolling content list, including when an item is expanded. The side controls set the wide-screen panel position; narrow screens retain the stacked layout. Isolated draft/library views keep their dedicated discussion controls. Assignments pin the collapsible “Teacher instructions” label and a teacher-only Add instruction button beside the label when the panel is wide enough, wrapping beneath it when needed (visible only when instructions are expanded), above the scrollable content; “Student Submissions” separates instructions from the submission groups. Lessons use “Comments” without a privacy badge. Teacher assignment/private lesson discussions group student responses with deliberate review completion; public lessons show chronological independent comments and one-level replies. No author filter or sorting selector. Add instruction, Add comment and Reply are distinct composer actions; explicit instruction creation is disabled after the assignment locks, including queued uploads; ordinary comments remain separate. Locked instruction deletion advances the assignment definition token and response version metadata atomically without changing submitted work or feedback.
  - Playing a timestamped teacher video reply opens an overlay player (`[data-reply-overlay]`) over the right panel with a Close button to return to the comments thread.

Assignment student comment threads use the same permanent `assignment_response_blobs.locked` flag. A nonempty teacher reply save (including timestamped feedback or draft replies) commits the lock atomically with the reply. Opening or canceling the composer does not lock anything. Students cannot modify any submission for that assignment after the lock; ordinary lesson comments are unaffected. The comment revision manifest exposes the student's lock without requiring a feedback BLOB read.

### Synchronization invalidation contract

A cache revision describes a change to the consumer's data or access, not every row update. Student response sync advances for student submission/version/timing/lock changes, publication changes, and response creation/deletion. Private teacher feedback edits do not invalidate the student cache unless they also change the lock. Compare `published_feedback_revision` (not the teacher write revision) in IndexedDB; the legacy alias supports already-loaded clients. Publication versions may jump to the next teacher write version to avoid collisions across deployments. The migration invalidates existing response caches once and includes a compatibility trigger for publication by an older Worker during rollout. Asset and workflow revisions use the independent per-class and owner counters from migration 0139; archived-class revisions check actual relevant field changes. Access and retention changes remain invalidating.


### Formatted comments and attachments

Studio instruction comments, discussion comments and teacher replies use optional `rich_text` nodes with a plain `body` compatibility projection. The compact side panel shows at most three lines and 180 characters, plus picture/PDF/audio counts, without loading files. The center renders formatted text and raster pictures, with download controls for audio and PDFs. The same editor is used for new and existing comments. The Studio center has one text panel and one shared rich-text viewer/editor for instruction records, responses, comments and replies in both roles. The synthetic opening description uses the same read-only renderer with an allowlisted legacy-node adapter (including existing inline JPEGs and file attachments), not an independent Studio renderer. The existing revision-checked save callbacks and local drafts remain outside the view component; legacy descriptions stay read-only. Quiz prompts and the existing video workflow retain their separate semantics.

The pencil or center Edit button is available only where the current author can edit; locked instruction definitions, participation boundaries, drafts and privacy retain their existing restrictions. Save first persists a local edit record; the side and center project it immediately. The active item retries queued edits on reopening, reconnect and attachment readiness. Revision checks and an original-content fingerprint prevent silently replacing a changed comment. Cancel discards the local edit. The class store retains its existing IndexedDB/outbox mechanism.

Pictures (JPEG/PNG/WebP/GIF, up to 10 MB), PDF and supported audio (up to 50 MB) reuse the account-scoped attachment upload/cache adapter. Files remain in R2; neither binary data nor permanent public URLs enter comment BLOBs. New uploads are staged locally; a document save waits for readiness. Videos remain in the existing video pipeline. No SVG/HTML or arbitrary rich HTML is rendered.

Migration 0141 atomically maintains published discussion attachment references with the corresponding comment BLOB revisions. The Worker validates attachment owner, filename, size and readiness, and authorization rechecks membership, publication and private-thread scope. Moving a comment to draft or deleting it removes its published references, without immediately deleting the immutable R2 object. Published study comment attachments reuse the class asset projection. The side-panel projection is never persisted separately.

Manual acceptance before deployment: test teacher/student editing, private/public lesson and assignment visibility, unauthorized and draft attachment reads, attachment-only comments, old plain text, video captions, interrupted uploads, offline/reopen/reconnect saves, revision conflicts, draft/publish and removal. The repository's existing deployment test configuration is unchanged.
