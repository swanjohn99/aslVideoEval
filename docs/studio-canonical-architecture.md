# Studio Canonical Architecture (Phase 1 Implementation)

This document records the implemented canonical non-quiz Studio architecture, the inventory of removed legacy implementations, the documented integration points for deferred features, and storage reset requirements for cutover.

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
  - Fields: `id`, `owner`, `authorId`, `authorRole`, `purpose`, `videoInstanceId`, `timestampMs`, `content`, `status`, `createdAt`, `updatedAt` (optional `endTimestampMs`, `category`, `label`, `privateNote`).
  - Active purposes: `timedInstruction` (targets an instructional video placement) and `timedFeedback` (targets a student `videoSubmission` video placement). `quizQuestion` is reserved and rejected at write boundaries until Phase 2.
  - `privateNote` is available on teacher-owned `timedFeedback` annotations. A note alone is saved in the teacher document and has no student-visible timestamp. `projectAnnotationForStudent` omits the field and drops annotations with no public content. A legacy `private_note` on an otherwise canonical annotation is read as the same teacher-only field and normalized on save. This does not migrate pre-v2 feedback without a canonical video target.
  - Millisecond timestamps (`timestampMs`) are converted to seconds only at the player boundary (`convertMsToSeconds` / `convertSecondsToMs`).

## 2. Centralized Policy (`shared/classes-data/studio-policy.js`)

`evaluateStudioPolicy(context)` and `assertStudioActionAllowed(policy, actionName)` provide the single decision path for visibility, enablement, and accessible reasons across both frontend controls and backend command validation.

## 3. Storage Ownership & Locking

Separate D1 and IndexedDB storage ownership is preserved without schema resets:

- **Class & Library blobs** (`class_blobs`, `library_blobs`): own `instruction` Comments and `timedInstruction` Annotations; validated by `shared/classes-data/model.js` and `shared/classes-data/library-model.js`; remapped with fresh IDs and `videoInstanceId`s on copy/instantiation via `remapInstructionalRecords`.
- **Assignment responses & feedback** (`assignment_response_blobs`):
  - `submitted_data`: `{ schemaVersion: 2, comments: Comment[], quizAnswers?: QuizAnswer[] }` (`writtenSubmission`, `videoSubmission`, `studentTimedComment`, and locked canonical `quizAnswers`).
  - **Explicit video quiz submission**: `patch.quizAnswer` appends a locked individual answer while preserving `started_at` and leaving `submitted_at = null`. Finalization uses the standalone `patch.submitQuiz: true` operation within the same response patch queue (causally ordered behind pending `quizAnswer` patches), validated centrally via `shared/classes-data/quiz-submission.js` (`evaluateQuizCompletion`, `validateQuizAnswer`, `computeQuizLifecycleState`, `computeQuizCorrectness`) and `shared/classes-data/studio-policy.js` (`answerQuizQuestion`, `submitQuiz`). Teacher evaluation boundaries (`loadTeacherAssignmentResponses`, `loadTeacherStudentResponse`, `saveTeacherFeedback`) hide and reject unsubmitted canonical quizzes (`submitted_at IS NULL`) while assignment protection (`assignment-sync.js`, `class_assignment_activity`) continues to key off `assignment_response_blobs` existence / `started_at`. After server-confirmed submission (`submitted_at != null`), student response reads/receipts include server-derived `quiz_correctness` (`{ [questionId]: { isCorrect } }`, never `correctOptionId` or scores).
  - `teacher_feedback_data`: `{ schemaVersion: 2, comments: Comment[], annotations: Annotation[] }` (`generalFeedback`, `timedFeedback`). For submitted canonical quizzes, overall text/video feedback uses `generalFeedback` Comments with `parentId === assignmentId`, and optional written-answer feedback reuses `timedFeedback` Annotations carrying `questionId` with fixed `videoInstanceId` and `timestampMs` inherited from the published written `quizQuestion` (server-enforced; MC targets and timestamp modifications are rejected).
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

## 5. Documented Integration Points for Deferred Features

1. **Video Quiz Subsystem (Authoring, Student Playback, Scoring, Attempts)**:
   - `shared/classes-data/studio-records.js`: `validateAnnotation` reserves `'quizQuestion'` (currently rejected at `validateAnnotation`).
   - `shared/classes-data/studio-policy.js`: `quizMode` and `addQuizQuestion` return disabled decisions with `DEFERRED_QUIZ_REASON`.
   - `web/studio-authoring-quiz.js`: `mountAuthoringQuiz` preserves approved UI controls in a disabled state.
   - `web/quiz-student.js` (`mountStudentQuiz`) and `web/quiz-teacher-answers.js` (`mountTeacherQuizAnswers`): render deferred status notices without calling retired `/api/assignments/.../quiz` endpoints.
   - `web/quiz-core.js`: retained unreferenced in runtime to preserve the protected `tests/quiz-core.test.js` prototype control until Phase 2.
2. **Teacher Feedback Library Integration**:
   - `web/studio-workspace-responses.js`: defines `FEEDBACK_LIBRARY_DEFERRED_REASON` for the disabled controls.
   - `web/teacher-studio-evaluation.js`: `#studio-evaluation-editor-library` and `#studio-evaluation-feedback-save-library` remain in the approved `#feedback-panel` template and are disabled.
2. **Student Class Archive for Affected Content**:
   - `shared/classes-data/class-archive-projection.js`: `projectClassArchive` throws `ARCHIVE_DEFERRED` (`STUDENT_ARCHIVE_DEFERRED_REASON`).
   - `cloudflare/class-archive.js`: `loadClassArchiveManifest` throws `503 ARCHIVE_DEFERRED`, preserving `resolveArchiveMediaDescriptors` and `verifyArchiveFinalizeMedia` for Phase 2.

## 6. Remaining Limitations & Storage Reset Requirements

- **No storage reset performed**: Existing prototype D1 rows (`class_blobs`, `library_blobs`, `assignment_response_blobs`, `lesson_teacher_comment_blobs`, `lesson_student_comment_blobs`) containing retired pre-v2 blobs are incompatible with the zero-backward-compatibility validators and must be cleared or provisioned in a fresh isolated prototype namespace under a separately approved reset operation before live use.
- **Existing tests untouched**: Per repository safeguards, no existing test files were modified. Shape-sensitive tests targeting retired structures (listed in the Phase 1 audit register) will require owner-approved updates during production integration / VPI.
- **Standalone legacy `web/app.js` / `web/written-response.js` non-blob paths**: Non-`class_blobs` fallback branches outside the rewritten Studio subsystem remain isolated; all `class_blobs` Studio paths use the canonical v2 model.
