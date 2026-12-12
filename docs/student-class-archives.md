# Student class archives — implementation plan

The UI preview is on main; see [preview specification](studio-archive-ui-preview.md) and [legal matters](legal-matters.md). This plan separates the product decision from unapproved legal terms.

## Confirmed product rules (launch subject to legal review)

- An export is a completed, permanent point-in-time snapshot, not a live-class cache. The student can retain their own eligible accepted submissions and returned personal feedback. Include permitted teacher instruction only when the teacher explicitly opts in. Default off; copying a class must not copy the permission.
- The permission is saved in the existing class JSON. Teachers acknowledge their rights/consents and the permanence of already exported copies when enabling it. A later setting change affects new exports only. Never treat a checkbox as a substitute for institutional or participant rights.
- Current class membership, publication and the current saved teacher policy govern acquisition. Student-side cached or unsaved values never authorize an export. Never include other students' discussions, unpublished feedback, quiz questions/keys or private notes. Continue enforcing ordinary live access and offline cache revocation independently.
- An imported archive is read-only, local to its owner, and accessible without current class authorization. A student must authenticate as the original account. It must not enter normal class synchronization, media cleanup or mutation paths. Returning online restores the prior live context. No cloud upload of imported data.
- Distinguish archive mode from connectivity/offline state. Reuse the existing breadcrumb and Studio view where practical, with an amber header and a Back to online mode action.

## PR A — authorization and export projection

Implement an optional strictly Boolean class setting, default off. Do not automatically copy it to a new class. Reuse teacher class save and student projection. Expose an authenticated, current-membership class export manifest endpoint. Derive the structure and instruction permission from the saved teacher document, not client-supplied flags or the potentially stale student projection. Return only explicit allowlisted fields, own submitted data and published personal feedback/comments; omit draft, other-student records and quiz questions. Recheck class revision/membership at completion to reject stale manifests. A manifest is an internal acquisition plan, not a transferable credential or a grant to bypass media authorization. Do not expose any user-facing export or import until packaging and identity checks are complete. Gate server acquisition behind an explicit rollout configuration pending legal review.

## Remaining stages

B: Define a bounded archive file format with account binding and authenticated manifest/integrity verification. Obtain media through existing authorized logical-usage routes; deduplicate within the package, report missing/expired files, stream without reading all media into RAM, and ensure revocation during acquisition cannot grant future downloads. Determine encryption and key recovery with legal review; ordinary ZIP alone cannot prevent extraction.

C: Add browser export/import and persistent account-isolated archive storage independent of disposable cache/cleanup. Validate file structure, signatures, lengths and owner before accepting data. Keep all imported media local, with safe local media serving and no network fallback. Provide remove/import/backup and progress/error controls.

D: Replace temporary sample picker with actual imported archives, reuse the breadcrumb and read-only Studio components against an isolated local data provider. Ensure live controllers cannot write or fetch media while viewing archives; do not fake a live data source. Restore the exact live selection on return. Test across devices, logout, class deletion, permission changes, revoked students, malicious imports and offline sessions.

No implementation stage authorizes production rollout or changes university agreements. Counsel must approve material export rights, privacy restrictions and notices before enabling production exports.
