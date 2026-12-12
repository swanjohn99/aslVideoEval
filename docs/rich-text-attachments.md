# Rich-text downloadable attachments

Attach file is available in the existing shared structured editor, including
lesson and assignment authoring and all three libraries. Each attachment has
an immutable ID. New pictures use authorized attachment references and render inline with a download control; other files render as downloads, not players or document previews. Existing bounded inline JPEG nodes remain readable.

## Automatic picture optimization

Use one browser-side optimizer before attachment persistence and fingerprinting. Decode raster inputs, preserve aspect ratio, never upscale, and use a 2560-pixel longest edge. Start JPEG encoding at quality 0.85 (browser canvas normally writes 96 DPI metadata; pixel dimensions, not DPI, control screen detail). Preserve PNG transparency using PNG output; progressively lower JPEG quality and then shrink dimensions until the result is at most 10 MiB. For PNG, shrink dimensions as needed. GIFs within the byte limit retain animation; oversized GIFs use an optimized still and the editor reports that conversion. Unsupported/corrupt images or browser resource failures can still report errors. The output filename, MIME, size and actual bytes agree. Store and hash the optimized bytes only, never the original. Use existing authorized attachment retrieval for new teaching images and preserve existing inline nodes on read. Portable library export continues to reject attachment references until it supports their bytes. No database or media protocol changes are required.

Files are saved in the existing account-scoped IndexedDB media store before
being referenced. A file transport adapter retries pending uploads while the
app is open, on reconnection and after a reload. The existing playback
manager's Blob cache, offline grants, prefetch queue and retention settings
also handle attachment downloads; playback itself is not used. The Worker
serves original bytes as application/octet-stream with Content-Disposition:
attachment, only to the owner or a currently authorized member of a class
where the attachment appears in released assignment or lesson content.

The transport accepts nonempty non-image files up to 50 MiB and new raster image attachments up to 10 MiB. It uses a bounded
single-request upload, not video multipart workflows. Physical deletion of
orphaned R2 attachment objects is intentionally deferred until reference-aware
cleanup is implemented; removing a node never deletes other copies. Portable
library folder import/export rejects attachments rather than silently losing
files; copying inside the application preserves immutable references.
Studio rich-text comments use the same attachment transport and image optimizer; their existing permissions and document-save rules remain unchanged.

Deploy the new personal D1 migration before serving the new client. Run local
Node tests and browser integration tests against staging before merging.
