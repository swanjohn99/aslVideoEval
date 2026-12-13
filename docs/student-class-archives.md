# Student class archives — implementation plan

The UI preview is on main; see [preview specification](studio-archive-ui-preview.md) and [legal matters](legal-matters.md). This plan separates the product decision from unapproved legal terms.

## Confirmed product rules (launch subject to legal review)

- An export is a completed, permanent point-in-time snapshot, not a live-class cache. The student can retain their own eligible accepted submissions and returned personal feedback. Personal-work export is always available to eligible authenticated enrolled students. Include permitted teacher instruction only when the teacher explicitly opts in and service-side teacher-content export is enabled. Default off; copying a class must not copy the permission.
- The permission is saved in the existing class JSON. Teachers acknowledge their rights/consents and the permanence of already exported copies when enabling it. A later setting change affects new exports only. Never treat a checkbox as a substitute for institutional or participant rights.
- In the teacher class editor, place **Content downloads** after the Student access roster and before **Student video retention**, with the existing notice and conditional rights acknowledgment together. Both settings remain at the bottom of Student access; roster loading or availability does not affect these controls.
- Current class membership, publication and the current saved teacher policy govern acquisition. Student-side cached or unsaved values never authorize an export. Never include other students' discussions, unpublished feedback, quiz questions/keys or private notes. Continue enforcing ordinary live access and offline cache revocation independently.
- An imported archive is read-only, local to its owner, and accessible without current class authorization. A student must authenticate as the original account. It must not enter normal class synchronization, media cleanup or mutation paths. Returning online restores the prior live context. No cloud upload of imported data.
- Distinguish archive mode from connectivity/offline state. Reuse the existing breadcrumb and Studio view where practical, with an amber header and a Back to online mode action.

## Implementation

- Saved optional Boolean permission, teacher acknowledgment and default-off copy behavior use existing class documents. No D1 migration.
- Authenticated server acquisition reads current membership, saved teacher class revision, and only the requesting student's response and discussion records. When instructional content is requested and permitted, also read class-wide teacher comments from lesson_teacher_comment_blobs, alongside embedded instructions, scoped to published items and deduplicated by comment ID. The allowlisted projection excludes drafts, other participants, private fields and assessment questions. A final membership/revision check seals completed exports. Existing live media permission routes authorize each logical ID; a manifest cannot grant media access.
- The .clipresponse format uses AES-GCM record encryption, a server-authenticated manifest and completion seal, and canonical SHA-256 media fingerprints. Physical bytes are deduplicated within a file. Chromium's file save picker supports sequential writes; browsers without it use a bounded 256 MiB fallback. An unavailable or corrupt required asset fails the export rather than producing a silently incomplete package.
- Import verifies the entire file, the original account, and the completion seal before storing it atomically in a separate account-scoped IndexedDB database. New imports require an online authenticated session; already imported archives can be opened locally in the existing authenticated session without a class membership check. The archive viewer is an isolated read-only Studio-style dialog using the shared searchable breadcrumb, amber header, local media playback and attachment downloads. The live Studio remains in place behind it.
- Retain the original file as a backup. Browser storage is not guaranteed permanent. Deleting imported archives removes only the local copy. No archive content is sent to R2 or D1.

## Rollout and key custody

Set CLASS_ARCHIVE_SECRET as a stable, high-entropy secret (at least 32 characters) in each deployment environment. Do not commit this value. The secret authenticates manifests and derives account-specific encryption keys; losing or changing it prevents re-importing existing files in that installation. Plan key preservation and recovery before launch. CLASS_ARCHIVE_EXPORT_ENABLED=1 enables teacher instructional content acquisition and finalization only; leave unset until legal approval and staging validation. Personal-work exports and finalization do not depend on this flag, but require a configured stable secret and current membership. Existing archive verification does not check that flag or class membership. Encryption reduces casual redistribution, but does not prevent an authorized user extracting, recording or sharing content.

## Known limitations / follow-up validation

- Linked Library instructional definitions are conservatively excluded from this initial projection; the reader indicates the omission. Ordinary published class-native instructions are included if allowed.
- Archived unpublished/deleted item history and legacy records outside the current class-blob model are not included. No attempt is made to export other students' public discussion.
- The archive reader shares breadcrumb controls and Studio styling, not all live player and feedback controllers. Pending independent live uploads can finish while the archive dialog is open; automatic live prefetch is paused. Import stores one encrypted package per snapshot; no cross-package deduplication.
- Validate class/permission changes during export, removed membership, cross-account rejection, offline playback after reloading the application, large videos, browser quota, and desktop/mobile visual behavior before production. Legal review is still required. The export setting does not change existing individual playback download behavior.

No implementation stage authorizes production rollout or changes university agreements. Counsel must approve material export rights, privacy restrictions and notices before production rollout of teacher-content exports.
