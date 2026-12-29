# Studio Local-First Consolidation — Phase 2: Wiring & Shared Media Foundation

This document records the Phase 2 wiring repairs, the shared local-media foundation (`web/local-media.js`), recovery boundary guarantees, remaining gaps, and explicit integration instructions for Phase 3 (student submission local-first consolidation).

## 1. Repaired Wiring Contracts

### Discussion Controller Initialization
- `web/unit-discussion.js` exports `resolveDiscussionCommentController({storage, userId, isTeacher, request, embedded})`.
- When `storage.getCommentController` is available and `storage.user?.id` matches `userId`, it calls `storage.getCommentController(Boolean(isTeacher), requester)` (passing both role and JSON requester), and tracks `owned: false` so `destroy()` does not close the shared storage-owned controller.
- When `storage` is absent, lacks `getCommentController`, or belongs to a different account, it creates a scoped fallback `createCommentController({accountId: userId, isTeacher: Boolean(isTeacher), request: requester})` with `owned: true`.
- `web/cloudflare-storage.js` `getCommentController(isTeacher, request)` defaults `request` to a JSON-header wrapper over `this.request` if omitted, keeps separate controllers per boolean role (`teacher` vs `student`), and closes/clears all controllers on `setUser()` account switch.
- `web/classes-data/comment-controller.js` validates `typeof request === 'function'` on construction.

### Written Composer Draft Persistence
- `web/unit-discussion.js` integrates directly with `web/studio-draft-state.js` (no parallel draft store):
  - Storage instance: Web Storage (`options.draftStorage ?? globalThis.localStorage`), never `CloudflareStorage`.
  - Target identity (`composerDraftTargetId`): scopes by `[class_id, item_id, role, normalizedPurpose, studentId, parentId, videoInstanceId]` and combines with `userId` via `composerDraftKey(userId, targetId)`.
    - Distinct `studentId` isolates one student's teacher feedback/reply draft from another student's context.
    - `videoSubmission` and `editingRecord` intents return `null` so video-only submissions and in-place edits never overwrite or clear independent written drafts.
  - Field contract: uses `rich_text` (snake_case) with plain `body` projection; converts `capturedMs` ↔ `timestamp` (seconds) + `captured` boolean at the boundary; persists `assignmentVersion` on assignments and `replyTarget` only when unsaved content exists.
  - Attachment-only drafts: `studio-draft-state.js` uses `hasRichTextContent()` from `shared/classes-data/studio-records.js` in both `hasUnsavedComposerDraft()` and `saveComposerDraft()`, so attachment-only `rich_text` drafts persist and trigger `hasPendingWork()`.
  - Video independence: submit handlers only call `clearActiveDraft()` when `hasText` is true; video-only acceptance preserves any independent written draft.
  - Cancellation: `Cancel reply` clears the previous reply draft target and persists remaining editor content under the non-reply target.

## 2. Shared Local-Media Foundation (`web/local-media.js`)

Single local media reference contract reused across Studio, Media Session, CloudflareStorage, and Library:

- **Reference helpers**: `LOCAL_MEDIA_PREFIX` (`'local:'`), `ATTACHMENT_ID_PREFIX` (`'attachment:'`), `isLocalMediaId`, `toLocalMediaRef`, `parseLocalMediaId`, `isAttachmentNode`, `collectLocalMediaRefs` (handles both `asset_id` and canonical `assetId`, plus `attachment:` nodes), `rewriteLocalVideoIds` (rewrites both `asset_id` and `assetId`), and `extractConfirmedAssetId` (reads `asset_id`/`assetId`, `asset`, `receipt`, `result`, and `browser-media-store`'s `job.outcome` / `committed_receipt` shapes).
- **Immediate local playback**:
  - `readLocalMediaBlob(localRef, {session, owner, expectedOwner})` and `acquireLocalMediaUrl(localRef, {...})` read directly from `browser-media-store` with account ownership verification and zero network calls.
  - `mediaSession.acquireUrl('local:<mediaId>')` and `bindMediaPlayer` bypass remote authorization and `deferDownload`, enabling immediate playback even while uploads are indefinitely stalled or offline.
  - `CloudflareStorage` reuses `lifecycle.localBlob`/`lifecycle.localUrl` when present and falls back to `local-media.js` / `mediaSession.acquireUrl` otherwise.
- **Non-blocking pending-media resolution**:
  - Extracted from `web/classes-data/library-pending-media.js` (which now delegates to `createPendingMediaResolver`).
  - `resolveMedia(entry, {wait: false})` inspects only local IndexedDB state (`media`, `jobs`, `assetAliases`) and **never waits for network completion**.
  - `resolveMedia(entry, {wait: true})` supports background sync / Library commit by retrying failed video jobs, awaiting `session.awaitSynced(jobId)`, and waking/awaiting `attachmentUploads`.
- **Notifications & missed-notification recovery**:
  - Reuses existing events (`MEDIA_SYNC_EVENTS`: `still-media-synced`, `still-video-saved`, `still-media-cache-changed`) with additive structured `detail` (`accountId`, `jobId`, `mediaId`, `localId`, `assetId`, `attachmentId`, `status`).
  - `subscribePendingMediaSync({storage, session, owner, onEvent, eventTarget})` listens to those events, `online`, and `session.subscribe`, filtering by `accountId`.
  - `reconcile(entry)` queries durable IndexedDB state directly (`resolveMedia(entry, {wait: false})`), recovering cleanly after missed notifications, tab reload, or reconnect.

## 3. Recovery Guarantees & Remaining Gaps

| Boundary | Existing Atomic Mechanism | Recovery Behavior | Remaining Gap for Phase 3+ |
| --- | --- | --- | --- |
| Media bytes persistence | `browser-media-store.saveLocal` (`['media', 'jobs', 'local_blobs']`) | Atomic single-DB transaction. Interrupted pre-commit writes nothing; post-commit bytes are durable under `account:mediaId`. | None at media layer. |
| Upload-job + target journal | `uploadManager.enqueue` (idempotent by `clientRequestId` + `clientFingerprint`) and `browser-media-store.acceptMedia` (`['media', 'jobs', 'drafts']`) | Atomic single-DB transaction pinning `upload:` and `attachment:` pins and recording `drafts.attachments[token]`. Retry with same request ID is idempotent; conflicting payload throws `IDEMPOTENCY_KEY_REUSED`. | Callers using `saveVideo`/`enqueue` without `acceptMedia` do not write a `drafts` attachment entry. |
| Media persistence → domain-record persistence | Separate IndexedDB databases (`clipresponse-media-content-addressed` vs domain stores such as `student-response-store`, `comment-controller`, `workspace-store`) | No cross-DB atomic transaction exists. | Phase 3+ domain stores must: (1) pin `mediaId` (`addPin`) until domain sync succeeds so retention cannot evict bytes after `completeJob` drops the `upload:` pin; (2) write durable intent/outbox entries with deterministic `client_request_id`s (or pair with `acceptMedia` `studioIntent`); (3) reconcile orphaned accepted intents on startup. |
| Upload completion → domain-record sync | `browser-media-store.completeJob` (`['jobs', 'media', 'assetAliases', 'local_blobs']`) and `markAttachmentSynced` (`['media']`) | Atomically records `job.outcome`, `media.status = 'synced'`, and `assetAliases[owner:assetId] -> mediaId`. `createPendingMediaResolver` + `subscribePendingMediaSync.reconcile()` recover server IDs even if live events were missed. | Domain outboxes (student submission Phase 3, teacher feedback, lesson discussion) must wire `subscribePendingMediaSync` to wake their flush loops on media sync and reconnect. |

## 4. Phase 3 Integration Instructions (Student Submission Local-First Rewrite)

When implementing Phase 3 on top of this foundation:

1. **Stage video locally without blocking UI on network**:
   - Persist video bytes + upload job locally via `storage.saveVideo(...)` (or `mediaSession.saveLocal` + `mediaSession.acceptMedia` with a deterministic `client_request_id`), yielding `local:<mediaId>` (`toLocalMediaRef(mediaId)`) and `job_id`.
   - Do **not** call `storage.mediaSession.awaitSynced(jobId)` in the foreground submit handler (`unit-discussion.js` `savePendingComposerVideo()`). Accept locally immediately and render `local:<mediaId>` directly in the stage player via `storage.bindPlayer(player, localRef)`.
2. **Pin media until domain sync acknowledges**:
   - Call `mediaSession.store.addPin(mediaId, 'student-response:' + clientRequestId, accountId)` before or alongside enqueueing the `student-response-store` patch, and `removePin` only after the server acknowledges the submission patch (or the user discards it).
3. **Resolve pending media in `student-response-store.js` before network dispatch**:
   - Replace the ad-hoc `resolveLocalAsset` callback with `createPendingMediaResolver({storage})`.
   - In foreground/opportunistic flush checks, call `resolveMedia(patch, {wait: false})`. If `!result.ready`, keep the patch queued (do **not** stall foreground operations or drop #673 `expected_student_revision` / `depends_on_request_id` causality).
   - When `result.ready` is `true`, send `result.entry` (which has both `assetId` and `asset_id` rewritten to confirmed server asset IDs and all `attachment:` nodes verified synced).
4. **Wake flush on media sync, reload, and reconnect**:
   - Attach `subscribePendingMediaSync({storage, onEvent: () => store.sync()})` in the student session lifecycle, and run `reconcile` on startup/reconnect so submissions whose media finished uploading while offline or in another tab flush automatically.
5. **Preserve written draft independence & #673 protections**:
   - Keep `studio-draft-state.js` as the sole written composer draft store; video submission acceptance must continue leaving written drafts untouched (`hasText === false`).
   - Preserve `expected_student_revision`, `depends_on_request_id`, `last_student_request_id` lost-ack verification, and `review[]` conflict preservation in `student-response-store.js`.
