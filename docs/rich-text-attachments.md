# Rich-text downloadable attachments

Attach file is available in the existing shared structured editor, including
lesson and assignment authoring and all three libraries. Each attachment has
an immutable ID. Raster pictures display inline with a download button; other
attachments are downloads, never players or document previews. New pictures use
the shared worker-backed attachment pipeline described below.

Files are saved in the existing account-scoped IndexedDB media store before
being referenced. A file transport adapter retries pending uploads while the
app is open, on reconnection and after a reload. The existing playback
manager's Blob cache, offline grants, prefetch queue and retention settings
also handle attachment downloads; playback itself is not used. The Worker
serves the stored attachment bytes as application/octet-stream with Content-Disposition:
attachment, only to the owner or a currently authorized member of a class
where the attachment appears in released assignment or lesson content.

The initial transport accepts nonempty files up to 50 MiB (pictures up to 10 MiB). It uses a bounded
single-request upload, not video multipart workflows. Physical deletion of
orphaned R2 attachment objects is intentionally deferred until reference-aware
cleanup is implemented; removing a node never deletes other copies. Portable
library folder import/export rejects attachments rather than silently losing
files; copying inside the application preserves immutable references.
Teacher instructions, student response text and lesson discussion comments
use the consolidated Studio rich-text editor and the same attachment transport.

No schema change is required for image optimization. Run Node and browser
integration tests before merging.

## Automatic picture preparation rollout

This section describes the staged rollout of the confirmed policy. PR 1 adds
an isolated worker and client; PR 2 connects the shared attachment paths.

- PR 1: shared image policy and pure browser-worker preprocessing. The caller
  receives a File and notices, or a typed terminal error; no DOM, storage,
  networking, account state or upload dependencies in the worker. One worker
  per preparation call, terminated on settlement or cancellation; do not
  silently fall back to main-thread encoding. The caller retains its input.
- Raster images are recognized by MIME or filename. Reject SVG, GIF (by MIME,
  filename or GIF87a/GIF89a signature), animated PNG (APNG MIME, extension,
  or PNG animation-control chunk before image data), and undecodable input; other non-images
  pass through unchanged. Fit the long edge to 2560 px
  without upscaling. JPEG quality starts at 0.85. PNG and WebP are encoded as
  PNG to retain transparency; the WebP conversion warns animation may be lost.
  GIF and APNG rejection occurs before decoding and applies only to new
  preparations; existing saved content remains unchanged. Inspect PNG chunk
  headers with bounded reads, without loading pixel data. PR 3 enforces
  GIF and APNG rejection on server upload and dedup preflight. Other supported raster formats become
  JPEG on white. Output extension matches encoded bytes.
- Use native createImageBitmap and OffscreenCanvas.convertToBlob. Decode once,
  encode once at default quality, and only if the result exceeds 10 MiB encode
  once more (JPEG quality 0.425 at the same dimensions; PNG dimensions halved).
  If the second result exceeds the cap, return IMAGE_TOO_LARGE. Decode/encode
  errors are terminal. Release bitmap and canvas resources. The byte limit
  applies to output, not input; browser decode/resource limits may still fail.
- PR 2: wire this client into all rich-text image paths, before immutable
  attachment IDs, hashing, local deduplication and server preflight. Keep
  account and editor ownership checks in the existing local-first pipeline;
  do not create a second uploader. Target-bound durable preparation recovery
  is deferred until the Activity Center recovery controls are available.
- PR 3: enforce the image limit in the server upload and dedup preflight paths,
  classify permanent failures, report them via the existing Activity Center
  and allow actionable recovery without infinite retry. Preserve authorization
  and retention rules. Library portability remains tracked in #354.

Tests for PR 1 use Node for the bounded encoding policy and actual Chromium
module workers for native decoding/encoding, formats, cancellation and errors.
They run in standalone CI, never in the deployment workflow.

## PR 2 integration

Studio uses the consolidated comment editor. Classes and Libraries retain their teaching-description host and node contract; both use CloudflareStorage.saveAttachment and the single worker-backed attachment adapter. New pictures are attachment references, never new inline base64 JPEGs; existing inline JPEGs stay readable. The adapter checks account/session and caller cancellation before staging optimized bytes. All picture/file selection, paste and drop paths share the same pending guard within each host. No image decode or encoding in editors. Image rendering uses the existing authorized Blob retrieval and does not fetch from a side preview. PR 2 alone does not change server enforcement, retry classification, or authorization. A pending preparation before attachment staging is not yet a durable editor job; the original must be selected again if the tab is closed during preparation. PR 3 adds terminal Activity Center reporting. Durable target-bound preparation recovery remains deferred; never silently resume without a target.

## PR 3: authoritative validation and terminal recovery

Validate filename and known byte signatures before accepting direct PUT or canonical reuse; enforce 10 MiB for pictures and 50 MiB for other attachments. Reject GIF, APNG and SVG; check PNG chunk headers before image data. This is format policy, not a full file decoder or malware scanner. Canonical candidates are checked in R2 before a new reference is created; no additional D1 schema. Existing stored content is not rewritten. Unknown binary file types remain downloadable only.

Keep permanent failure metadata on the existing account-scoped attachment media record (not a second queue). Do not retry permanent 4xx errors except transient 408/425/429; pause 401 until a new signed-in session. Missing local bytes and invalid file records require replacement. Preserve local bytes and references; report failures with a stable activity ID and actionable replacement guidance. Network and server failures remain retryable. Preparation reports errors and notices through Activity, but never resumes into a different editor; reselect the original when preparation was interrupted before staging. No automatic replacement or unsafe replay. The current Activity UI is in Studio; Classes/Library still show contextual messages.

## Host pending-state contract (#367)

Both rich-text editors (`createTeachingDescriptionEditor` in `web/teaching-description.js` and `createCommentEditor` in `web/studio-comment-rich-text.js`) share one attachment-preparation pending contract without adding a second upload pipeline:

- `hasPending()`: returns `true` while any picture/file preparation through `storage.saveAttachment` is in progress, and `false` once preparation finishes, fails, or is cancelled.
- `onPendingChange(pending)`: optional callback invoked whenever `hasPending()` transitions between `false` and `true`, including on completion, failure, editor switch, restore, disable, or explicit cancellation.
- `cancelPending()`: increments the editor epoch, aborts the active preparation `AbortController`, and clears the pending state so late completions never insert into another or discarded editor.
- `flush()` (on `createTeachingDescriptionEditor`): returns `false` when preparation is pending (or serialization fails) and `true` otherwise; callers must never treat a skipped flush as a completed save.

Every host that saves, publishes, or copies rich-text content to a Library (`createLessonContentEditor` Save to Library, `createTeachingLibrary` Save / Edit in Studio / Select / Close / `hasPendingWork`, and Studio `unit-discussion.js` Publish / Save Draft / Inline Comment Save / `hasPendingWork`, which also guards `studio-authoring-shell.js` Add to Library and navigation) must:

1. Disable or block save/publish/copy-to-library actions while `hasPending()` is `true` and show visible accessible status/alert feedback (e.g. `Preparing attachments…` in a `role="status"` region and `Files are still being prepared. Finish preparation before saving.` when blocked).
2. Preserve explicit discard, clear, cancel, and editor-switch actions by cancelling in-flight preparation without inserting into a different editor.
3. Restore save availability automatically after preparation succeeds, fails, or is cancelled.
