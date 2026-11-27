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
