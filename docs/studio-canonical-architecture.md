# Studio Canonical Architecture (Phase 1 & Phase 2 Canonical Quizzes)

This document records the implemented canonical Studio architecture—including canonical video and non-video quizzes—the inventory of removed legacy implementations, the remaining deferred integration points, and storage reset requirements for cutover.

## 1. Canonical Data Model (`shared/classes-data/studio-records.js`)

All Studio content is represented by two strictly allowlisted, JSON-native record types (`RECORD_SCHEMA_VERSION = 2`):

- **`Comment`**:
  - Fields: `id`, `owner`, `authorId`, `authorRole`, `purpose`, `content`, `status` (`draft | published`), `parentId`, `videoInstanceId`, `timestampMs`, `createdAt`, `updatedAt` (optional `authorName`).
  - Purposes: `instruction`, `discussion`, `writtenSubmission`, `videoSubmission`, `studentTimedComment`, `generalFeedback`.
  - Shared `content` value: `{ richText: RichTextNode[], videos: VideoPlacement[] }` where each `VideoPlacement` has an immutable `instanceId` and authorized `assetId` (plus optional `title`, `caption`, `trim`, `overlay`, `durationMs`).
  - **Separate video and text invariant**: No `Comment` may combine non-empty `content.richText` with `content.videos.length > 0`; video and text instructions, responses, comments, and replies are authored, stored, and viewed separately.
  - `writtenSubmission` and `videoSubmission` are independent entries; each redo appends a new `Comment` with a fresh `id` and fresh `videoInstanceId`.
  - `generalFeedback` requires `parentId` referencing an existing published `writtenSubmission` or `videoSubmission` and forbids `videoInstanceId` / `timestampMs`.
- **`Annotation`**:
  - Fields: `id`, `owner`, `authorId`, `authorRole`, `purpose`, `videoInstanceId`, `timestampMs`, `content`, `status`, `createdAt`, `updatedAt` (optional `endTimestampMs`, `category`, `label`, `privateNote`, `question`).
  - Active purposes: `timedInstruction` (targets an instructional video placement), `timedFeedback` (targets a student `videoSubmission` video placement), and `quizQuestion` (canonical quiz question on assignments only).
  - For video quizzes (`assessment.quiz_kind === 'video'`), every `quizQuestion` Annotation requires a `videoInstanceId` referencing an instructional `VideoPlacement` in `item.comments` and a mandatory non-negative millisecond `timestampMs`.
  - For non-video quizzes (`assessment.quiz_kind === 'non_video'`), `quizQuestion` Annotations set `videoInstanceId: null` and `timestampMs: null`, requiring no video.
  - `question` payload (`shared/classes-data/quiz.js`): `{ format: 'multiple_choice' | 'written', options?: [{ id, text }], correctOptionId?: string | null, points, mandatory, order }`. Stable option `id`s are used for both storage and scoring (never array indices).
  - `privateNote` and `question.correctOptionId` are teacher-private and stripped by `projectAnnotationForStudent`.
  - Millisecond timestamps (`timestampMs`) are converted to seconds only at the player boundary (`convertMsToSeconds` / `convertSecondsToMs`).

### Canonical Quiz Guarantees (`shared/classes-data/quiz.js`)

- **One canonical question representation**: `Annotation` (`purpose: 'quizQuestion'`) in `item.annotations`.
- **One authoritative question lookup**: `listQuizQuestions(item, options)` / `findQuizQuestionById(item, questionId, options)`.
- **One student answer-storage mechanism**: `assignment_response_blobs.submitted_data.quiz` (`{ attemptId, attemptNumber, startedAt, expiresAt, completedAt, answers, score }`), written through the existing revision-checked, `client_request_id`-idempotent `saveStudentResponse` / `student-response-store.js` outbox.
- **One scoring implementation**: `scoreQuizAttempt(questions, answers, { teacherGrades })`. Student responses sanitize `submitted_data.quiz` via `projectQuizStateForStudent` so scores and answer keys are never disclosed until teacher publication.
- **One attempt-management implementation**: `class_blob_assignment_attempts` via `startStudentAssignmentAttempt` / `loadStudentAssignmentAttempts` (unified across recording submissions and quizzes).
- **Published video quiz validation**: `validateInstructionalContent` resolves attached instructional videos directly from canonical `item.comments` via `resolveVideoPlacement`, eliminating the legacy missing-video false positive.

## 2. Centralized Policy (`shared/classes-data/studio-policy.js`)

`evaluateStudioPolicy(context)` and `assertStudioActionAllowed(policy, actionName)` provide the single decision path for visibility, enablement, and accessible reasons across both frontend controls and backend command validation.

## 3. Storage Ownership & Locking

Separate D1 and IndexedDB storage ownership is preserved without schema resets:

- **Class & Library blobs** (`class_blobs`, `library_blobs`): own `instruction` Comments and `timedInstruction` Annotations; validated by `shared/classes-data/model.js` and `shared/classes-data/library-model.js`; remapped with fresh IDs and `videoInstanceId`s on copy/instantiation via `remapInstructionalRecords`.
- **Assignment responses & feedback** (`assignment_response_blobs`):
  - `submitted_data`: `{ schemaVersion: 2, comments: Comment[] }` (`writtenSubmission`, `videoSubmission`, `studentTimedComment`).
  - `teacher_feedback_data`: `{ schemaVersion: 2, comments: Comment[], annotations: Annotation[] }` (`generalFeedback`, `timedFeedback`).
  - `published_feedback_data`: server-computed sanitized projection from the same accepted transaction (`projectCommentForStudent`, `projectAnnotationForStudent`), never trusting a separate client snapshot.
  - Locking: meaningful teacher feedback (`comments.length > 0` or any meaningful annotation) atomically sets `locked = 1`; blank saves never lock; deletion never automatically unlocks.
- **Lesson discussions** (`lesson_teacher_comment_blobs`, `lesson_student_comment_blobs`): own `discussion` Comments and teacher replies (`replies`) with separate revisions.
- **IndexedDB epochs**: bumped (`workspace-store.js` schema `4`, `comment-controller.js` schema `2`, `student-response-store.js` schema `2`, `teacher-feedback-controller.js` `clipresponse:review-draft:v2:`) to isolate canonical browser caches from retired data.
- **Media references** (`cloudflare/media-references.js`): collects canonical `assetId` from `VideoPlacement` alongside `asset_id` and rich-text `attachment:` nodes.

## 4. Removed Legacy Implementations

- **Deleted modules**:
  - `shared/classes-data/video-feedback.js` (`validateVideoFeedback`, `publicVideoFeedback`)
  - `web/studio-authoring-instructions.js` (`authoringItemInstructions`, `authoringInstructionRows`)
- **Retired runtime structures removed from rewritten modules**:
  - `legacyAssessmentFields`, `hasLegacyAssessment`, `quizVideoAssetId` fallback scanning, `assessment.questions`
  - `normalizeLegacyAssignmentDates`, `legacyPromptFields`, `legacyAssignmentBody`, `submission_student_ids`
  - Singleton `submitted_data.written` / `submitted_data.video` slots and `patch.quiz` in `response-comment-blobs.js` and `student-response-store.js`
  - Legacy lesson reply `/evaluations` endpoint, `teacher_evaluations`, `teacher_replies`, `target_comment_id`, `parent_comment_id`, `comment_kind`, `replyStudentId`, `is_study_material`, nested `target.feedback`, and `/api/feedback/videos` paths in `unit-discussion.js`, `comment-controller.js`, `comment-sync.js`, `studio-discussion-order.js`, `studio-authoring-mutations.js`, `studio-authoring-shell.js`, and `response-comment-blobs.js`.

- **Removed legacy quiz tables, readers, and stubs (Phase 2)**:
  - Dropped legacy `quiz_questions` and `quiz_sets` tables and triggers via `migrations-personal/9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz_drop_legacy_quiz_tables.sql` (`quiz_answers` and `effective_quiz_questions` were previously dropped).
  - Removed legacy `quiz_questions` SQL reader and `doc.quiz` converter from `cloudflare/library-blobs.js` (`backfillLegacyTeachingLibraries`).
  - Removed `quiz_set_id: null` from `cloudflare/shared-content.js` projection output.
  - Replaced deferred stubs in `web/studio-authoring-quiz.js`, `web/studio-question-controls.js`, `web/quiz-student.js`, and `web/quiz-teacher-answers.js` with canonical implementations.
  - Test-pinned legacy shims retained unreferenced in runtime pending owner-approved test updates at VPI: `web/quiz-core.js` (pinned by protected prototype control `tests/quiz-core.test.js`) and `web/assignment-quiz-controls.js` (pinned by `tests/assignment-quiz-controls.test.js`).

## 5. Documented Integration Points for Remaining Deferred Features

1. **Teacher Feedback Library Integration**:
   - `web/studio-workspace-responses.js`: defines `FEEDBACK_LIBRARY_DEFERRED_REASON` for the disabled controls.
   - `web/teacher-studio-evaluation.js`: `#studio-evaluation-editor-library` and `#studio-evaluation-feedback-save-library` remain in the approved `#feedback-panel` template and are disabled.
3. **ZIP Import / Export for Affected Instructional Libraries**:
   - `web/teaching-library-transfer.js`: `assertLibraryZipEnabled(libraryType)` gates `exportLibraryZip`, `preflightLibraryZip`, `previewLibraryZip`, and `importLibraryZip` for `class`, `unit`, `lesson`, and `assignment` with `ZIP_TRANSFER_DEFERRED` (`ZIP_TRANSFER_DEFERRED_REASON`), while keeping `web/library-zip.js` container infrastructure intact.
4. **Student Class Archive for Affected Content**:
   - `shared/classes-data/class-archive-projection.js`: `projectClassArchive` throws `ARCHIVE_DEFERRED` (`STUDENT_ARCHIVE_DEFERRED_REASON`).
   - `cloudflare/class-archive.js`: `loadClassArchiveManifest` throws `503 ARCHIVE_DEFERRED`, preserving `resolveArchiveMediaDescriptors` and `verifyArchiveFinalizeMedia` for Phase 2.

## 6. Remaining Limitations & Storage Reset Requirements

- **No storage reset performed**: Existing prototype D1 rows (`class_blobs`, `library_blobs`, `assignment_response_blobs`, `lesson_teacher_comment_blobs`, `lesson_student_comment_blobs`) containing retired pre-v2 blobs are incompatible with the zero-backward-compatibility validators and must be cleared or provisioned in a fresh isolated prototype namespace under a separately approved reset operation before live use.
- **Existing tests untouched**: Per repository safeguards, no existing test files were modified. Shape-sensitive tests targeting retired structures (listed in the Phase 1 audit register) will require owner-approved updates during production integration / VPI.
- **Standalone legacy `web/app.js` / `web/written-response.js` non-blob paths**: Non-`class_blobs` fallback branches outside the rewritten Studio subsystem remain isolated; all `class_blobs` Studio paths use the canonical v2 model.
