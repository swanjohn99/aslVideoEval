# Rich-text downloadable attachments

Attach file is available in the existing shared structured editor, including
lesson and assignment authoring and all three libraries. Each attachment has
an immutable ID and is rendered as a download button, never as a player or
document preview. Insert image retains its existing compressed-image behavior.

Files are saved in the existing account-scoped IndexedDB media store before
being referenced. A file transport adapter retries pending uploads while the
app is open, on reconnection and after a reload. The existing playback
manager's Blob cache, offline grants, prefetch queue and retention settings
also handle attachment downloads; playback itself is not used. The Worker
serves original bytes as application/octet-stream with Content-Disposition:
attachment, only to the owner or a currently authorized member of a class
where the attachment appears in released assignment or lesson content.

The initial transport accepts nonempty files up to 50 MiB. It uses a bounded
single-request upload, not video multipart workflows. Physical deletion of
orphaned R2 attachment objects is intentionally deferred until reference-aware
cleanup is implemented; removing a node never deletes other copies. Portable
library folder import/export rejects attachments rather than silently losing
files; copying inside the application preserves immutable references.
Teacher feedback, student response text and lesson discussion comment fields
are not yet structured rich-text editors and are outside this initial change.

Deploy the new personal D1 migration before serving the new client. Run local
Node tests and browser integration tests against staging before merging.


## Automatic picture preparation rollout

This section describes the confirmed target behavior; PR 1 adds an isolated,
tested worker and client only. Existing editor and upload behavior above is
unchanged until integration.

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
  headers with bounded reads, without loading pixel data. PR 3 must enforce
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
  account and editor ownership checks and durable pending originals in the
  existing local-first pipeline; do not create a second uploader.
- PR 3: enforce the image limit in the server upload and dedup preflight paths,
  classify permanent failures, report them via the existing Activity Center
  and allow actionable recovery without infinite retry. Preserve authorization
  and retention rules. Library portability remains tracked in #354.

Tests for PR 1 use Node for the bounded encoding policy and actual Chromium
module workers for native decoding/encoding, formats, cancellation and errors.
They run in standalone CI, never in the deployment workflow.
