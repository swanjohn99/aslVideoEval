# PR 4: Common media deletion service and attachment lifecycle completion

Status: implementation proposal. This replaces the earlier PR 4 proposal and
the tombstone design in the original deduplication specification. Updating this
document does not implement cleanup or authorize a deployment or data reset.

## 1. Scope and shared guarantees

Complete the media deduplication work from PRs 349, 350, 351 and 352 with one
reference-aware canonical deletion service, scheduled retention expiration,
and equivalent upload recovery and cleanup for every supported file type.
Follow [business rules](business-rules.md#shared-media-retention-and-reuse),
[software design guidelines](software-design-guidelines.md), and [R2.md](../R2.md).

Videos, PDFs, images, documents and other attachments receive the same
authorization, retained-reference protection, interruption recovery, expiration
and physical-deletion guarantees. An attachment follows its owning usage's
applicable class retention policy or Library exemption; transfer method and
file type do not exempt abandoned bytes from cleanup. Existing retention
durations and authorized local-cache behavior remain unchanged.
The broader retention-policy redesign is outside this proposal.

Keep the current transfer methods and limits: videos use resumable 10 MiB
multipart uploads up to 2 GiB; rich-text attachments use single PUT up to
50 MiB. All paths use the same fixed-10 MiB content fingerprint and canonical
resolver. Sharing lifecycle guarantees does not require converting PDFs to
multipart uploads or adding a second workflow framework.

Create `cloudflare/media-deletion-service.js` as the sole authority for physical
deletion of canonical media. Reuse existing D1 helpers, reference accounting
and lifecycle observability. Direct deletion elsewhere is limited to durably
fenced, provably unpromoted temporary generation keys. Reuse
`media_temporary_deletions` for that cleanup; add no canonical deletion queue,
reference counter, legacy reconciliation, shadow mode or activation flags.

### Local-only preview thumbnails

Video preview thumbnails are disposable, account-scoped browser cache entries.
Reuse the existing browser renderer and persistent thumbnail cache with
account-scoped keys. Generate them from recordings, uploads or video bytes
already available locally through authorized playback/download. Restore cached
thumbnails after refresh or browser restart; on a new device or a cache miss,
show a placeholder until local source bytes are available. Thumbnail failure
must not block saving, uploading or playing the source video.

List and tile rendering must use cache-only thumbnail lookup. In particular,
change the existing `ensureThumbnail()` path so a missing thumbnail cannot
trigger a source-video download. Keep thumbnail access consistent with the
source's authorized local-cache behavior, release active image URLs on account
changes, and isolate each account's cache and cleanup.

Remove server thumbnail routes, R2 thumbnail writes, remote image/poster URLs,
HEAD/backfill requests and exclusively dependent code and tests. Thumbnails
need no canonical references or server deletion/recovery mechanism. This
clean-slate deployment starts without old R2 thumbnails, so no thumbnail
migration or old-object cleanup pass is required. After cutover, cleared or
evicted local thumbnails can be regenerated from authorized local source bytes.

## 2. Atomic reference tracking and attachment guards

Use the existing indexed `media_references` registry for independently retained
class, assignment, lesson, response, feedback, Library and workflow usages.
Removing or retiring a usage, including replacement, class deletion, retention
expiration and upload abandonment, must update accounting in its owning
revision-guarded D1 statement or batch.

- Check only affected physical objects through indexed joins to `assets`,
  `rich_text_attachments`, references and protected upload/workflow records.
- If protection remains, retain the bytes and clear `unreferenced_at`.
- If the final protection disappears, set `unreferenced_at` only when NULL.
  Apply this to completed objects that never acquire a retained usage as well.
- New logical records and new references to existing logical IDs must
  atomically require a non-retired logical record backed by a `ready` physical
  object, and clear its marker. Enforce this in D1, including class/Library
  copies, attachment references, workflow protection and preflight reuse.
- The current `media_reference_keep_ready` trigger only clears a marker; it
  does not reject references to `deleting` objects. PR 4 must close that gap
  before deletion claims are enabled. A rejected attachment rolls back the
  owning document save and preserves its existing conflict/draft behavior.
- Preserve the unchanged-signature zero-reference-write short circuit on
  ordinary saves. Never recreate expired protection or extend a retention
  deadline merely because text, grades or another reference changed.
- No canonical R2 deletion, global garbage collection or additional JSON
  decompression occurs during a UI operation or reference update.

An upload completion receipt alone does not prove that the destination document
has saved its reference. Protect accepted but unfinished attachment work until
that save succeeds or its existing authorized abandonment/expiry rules apply.
Represent this through the existing workflow/reservation and reference
mechanisms for both videos and single-PUT attachments.

## 3. Scheduled retirement of due usages

Time passing must retire protection without requiring another browser save.
Persist the authoritative per-usage retention deadline in `media_references`
along with a retirement marker, using the already validated source context at
save time. For example, use `expires_at` and `retired_at`; an indefinite Library
usage has no expiration. Unknown accounting must fail closed rather than be
interpreted as an expired or absent usage.

Add a partial due-work index on `expires_at` for non-retired references with a
deadline. Reuse the existing maintenance schedule to process bounded batches
of due references. In one transaction, recheck the source policy/deadline,
retire only those usages, and update the affected objects' markers. Ordinary
source saves retain retirement state while the source still names that usage;
only a deliberate policy change as described below may reactivate it. Source
removal can remove its registry rows.

Deadlines remain per usage, never per shared physical object. Compute them
from the applicable media update and retention policy, not the latest view,
download or feedback-text edit. Deliberate retention-policy changes update the
affected deadline metadata in the same revision-guarded transaction as the
policy save, even when the asset-ID set is unchanged. Do not rebuild membership
rows or change media-update timestamps for that operation.

If an explicit extension makes a usage's deadline future or indefinite, restore
its protection only when its logical record is non-retired and its physical
object is still `ready`. In that same policy transaction, clear the usage's
`retired_at` and the object's `unreferenced_at`. Apply the ready-state guard to
reactivation as well as new references: either the extension protects the ready
object before a deletion claim, or the claim wins and reactivation cannot occur.
Other expired usages remain retired unless the policy change also makes them
eligible. A failed or conflicting policy save changes none of this metadata.

Save the configured policy normally if some affected media is already
`deleting`, has no physical record or is terminally retired, but keep those
usages unavailable. A future configured deadline alone cannot restore access.
Never cancel a deletion claim, restore a deleting generation to ready, or
reattach a terminal logical record. New bytes require a new logical record
under normal authorization.

Authorization, permission responses, downloads and remote preflight reuse must
evaluate the requested usage's current access deadline even before maintenance
runs, and require a non-retired usage and logical record backed by a `ready`
physical object. Another retained class or Library usage protects bytes without
restoring the expired usage's access. Preserve existing authorized local-cache
behavior.

The existence of an `assets` or attachment row retained for history is not by
itself a retained usage. Scheduled retirement must use indexed metadata, without
scanning the registry or decompressing class, response or feedback JSON.
When maintenance first confirms the last expiry, it may start the safety window
at that confirmation time conservatively; it must never backdate the marker
past the disappearance of the last protection.

## 4. Recover and expire temporary uploads for every file type

Reuse video upload/session/workflow tracking and
`attachment_upload_generations`. Add indexed expiration metadata to incomplete
attachment reservations using the existing unfinished-work lifetime rules;
do not infer abandonment solely from R2 object age. Active, accepted or otherwise
protected work remains protected. New attachment attempts must have the durable
activity/fencing information needed to distinguish them from abandoned work.

Track transfer completion separately from destination attachment. A reservation
with `completed_at` set can still protect a canonical object while its owning
document save is pending. Cover its protection transfer and eventual authorized
abandonment as well as incomplete transfers; do not restrict expiration
accounting to `completed_at IS NULL`. A reservation whose generation has become
canonical must release protection through reference accounting and canonical GC,
never through temporary-key deletion.

The scheduled temporary cleanup must cover:

- Abandoned multipart sessions and verified redundant generations.
- Single-PUT reservations whose R2 write succeeded but D1 finalization failed
  and whose client never retries, including PDF uploads.
- Reservations that never wrote any bytes, and completed race-loser generations.

For each expired, unprotected reservation, atomically recheck its current state,
fence all further promotion of that exact generation key, and enqueue the key
in the existing temporary queue only if no physical registry row owns it. A
retry must check the reservation/fence before writing and again before
finalization. An expired or fenced generation cannot be revived; an authorized
new attempt uses a new generation key and retains the user's local source file.

Coordinate cleanup with in-flight PUTs as well as finalization. Do not declare
temporary cleanup complete while a write can still settle and recreate the
object. An expired lease or arbitrary grace period alone is not proof that a
write has stopped. Recovery must ensure any late write remains durably eligible
for another deletion. Test interruption at these boundaries; do not solve the
race by allowing canonical keys into the temporary queue.

While a reservation remains valid, retry R2-success/D1-failure idempotently
using the exact reserved key and verified identity. Once it expires, cleanup
must finish without user interaction. R2 delete failure and D1 acknowledgement
failure remain retryable; deleting an absent key succeeds. Retain promotion
fences for as long as an old request could reuse the key. No bucket listing or
age-only completed-object lifecycle rule is permitted.

## 5. Preserve content validation during no-upload reuse

Preflight must preserve destination-specific validation and acceptance rules,
in addition to ownership, authorization, digest and size checks. An attachment
digest, filename or declared MIME type does not establish that bytes are a
valid evaluated-video upload.

Keep the existing evaluated-video `ftyp` check effective on every completion
path. Reuse evaluated media only when an authorized source establishes the
required prior server validation for those immutable bytes. If that proof is
unavailable, return the normal `upload_required` result and validate through
the existing upload path. Do not add format detection infrastructure solely
to increase preflight hits. An arbitrary PDF or attachment must not become a
committed evaluated MP4 through hash reuse.

## 6. Preserve historical records while releasing physical pointers

Keep mandatory physical pointers for all available completed logical media.
To allow physical-row removal without tombstones, introduce an explicit terminal
media-retirement marker on logical asset and attachment records. Permit
`media_object_id = NULL` only for such retired records; active completed records
must still have a verified pointer. This is a terminal metadata state, not a
legacy compatibility path or a fallback for incomplete uploads.

Update the schema checks and immutable-pointer triggers together. The only
permitted pointer change is from the original physical ID to NULL during final
retirement, guarded by the deleting claim and absence of retained references
or protected work. Retired records cannot be served, reused, reattached or
repointed. New bytes require a new logical record under normal authorization.

Retain logical IDs, filenames, metadata, feedback, timestamps, evaluations,
quiz data and submission history. Preserve foreign keys from historical rows
to logical assets, including `authored_revisions.video_asset_id`; do not cascade
delete history or disable foreign keys to remove physical media. Detaching
expired physical pointers must not rewrite historical JSON documents.

## 7. Scheduled canonical garbage collection and recovery

Run canonical collection once daily through `scheduledCleanup()` while retaining
the existing frequencies for other maintenance. Use only three physical states:
`uploading`, `ready` and `deleting`. Remove `tombstoned`, `tombstoned_at`, tombstone
retention and tombstone pruning from schema, contracts, tests and documentation.

Create the partial candidate index:

```sql
CREATE INDEX media_gc_candidates
ON media_objects(unreferenced_at)
WHERE state = 'ready' AND unreferenced_at IS NOT NULL;
```

Query only objects unreferenced for at least seven days, initially in batches of
100. The safety window is separate from logical access and class retention.
Use indexed existence checks against retained references and protected work;
never examine the whole registry, list the bucket or decompress documents.
Uncertain reference completeness or verification failure retains the object.

For each candidate:

1. In one D1 transaction, recheck the safety window and absence of protection,
   then claim `ready` to `deleting`. Concurrent reference creation must either
   protect the ready object before this claim or fail atomically afterward.
2. Delete the exact immutable R2 key outside the D1 transaction. Identical bytes
   uploaded concurrently must use a different ready generation.
3. After R2 success, atomically retire and detach only the remaining non-live
   logical pointers described above, resolve other non-live physical dependencies
   without deleting history, and remove the physical row. Log success using
   existing lifecycle observability.

If R2 deletion fails, retain `deleting`. If R2 succeeds and D1 fails, also retain
the claim and retry both operations safely. Absent keys count as deleted.
Never restore a deleting object to ready or reuse its immutable generation key.

Use an indexed query to retry deleting objects on the next daily run. Allocate
bounded work to both retries and new candidates; failed rows must not starve
either group or later candidates. Reuse existing timestamps for retry ordering
where sufficient. The deleting state is the canonical recovery mechanism;
successful deletion needs no permanent physical audit row or separate queue.

## 8. Tests and acceptance criteria

Run tests locally or in standalone CI, independently of deployment workflows.
Exercise real route transitions and the complete fresh schema. Explicitly turn
foreign-key enforcement ON after migrations and assert it remains enabled;
an existing migration disables it, so fixture defaults are insufficient.

- Shared bytes across independently authorized classes, Libraries and accounts;
  removal of one usage, removal of the final usage and the seven-day window.
- Video and PDF/other attachment parity for references, Library exemptions,
  replacement, class deletion, logical expiration and physical cleanup.
- PDF uploads below, at and above the 10 MiB hash boundary, multi-chunk PDFs
  through the 50 MiB limit, and rejection above that limit. Verify the same
  fingerprint as identical bytes through multipart; keep transport limits intact.
- R2 upload success followed by D1 failure for both transports: a valid retry
  recovers, and abandonment eventually deletes only the unpromoted generation.
- Active PUT/finalization versus expiry, late PUT completion versus cleanup,
  stale retries after fencing, absent keys and temporary deletion retry failures.
- Pending and accepted-but-unfinished uploads remain protected through the
  destination save; successful source attachment transfers protection atomically.
- Preflight rejects arbitrary attachment bytes as evaluated video, permits
  reuse with sufficient prior validation and preserves normal upload fallback.
- Existing-ID reference insertion versus deletion claim, including attachment
  IDs, document rollback, and identical bytes uploaded during deletion.
- R2 deletion failure, R2-success/D1-failure recovery and bounded retry fairness.
- Foreign-key-safe physical removal preserves logical IDs, historical foreign
  keys, feedback text, timestamps, evaluations and submission metadata. Retired
  logical IDs reject serving, preflight and reattachment.
- Retention expires without user interaction; another class/Library retains
  bytes while the expired usage loses server access. Text-only or unchanged
  reference saves neither renew deadlines nor revive retired usages.
- Explicit retention extensions reactivate eligible expired usages and clear
  physical markers atomically while bytes remain ready, without changing media
  timestamps or rebuilding membership rows. Race extension against deletion
  claim, extend after claim/removal, and fail/conflict the policy save. Access,
  permission and preflight agree with the resulting protection state, and
  unrelated expired usages remain unavailable.
- Local thumbnails survive refresh and browser restart, remain isolated by
  account, and regenerate after cache eviction when source bytes are local.
  Fresh-device and cache-miss lists show placeholders without video downloads;
  thumbnail failures do not block source saves/uploads/playback. No remote
  thumbnail routes, writes, requests or GC dependencies remain.
- Fail-closed reference errors, unchanged-signature zero-write saves, indexed
  query plans, no bucket/global registry scans, no GC JSON decompression, no
  canonical deletion outside the service and no tombstones or legacy queues.

## 9. Implementation order and release gate

Update the relevant technical documents before implementation. PRs 349/351/352
establish the merged server foundation; PR 350 supplies browser preflight and
local deduplication. PR 4 must implement or verify all gaps in this document,
including preflight validation, existing-ID ready-state fencing, attachment
reservation expiry, due-usage retirement, atomic policy-extension protection,
terminal pointer detachment and local-only thumbnails. Do not assume those
guarantees already exist in the earlier PRs.

Enable canonical claims only after the full accounting and race tests pass and
both upload transports have recovery and cleanup coverage. Verify Worker,
schema, browser storage/grant invalidation, stale-client rejection and selected
environment bindings as one coordinated release. Preserve post-cutover work.
Destructive deployment requires explicit authorization for that deployment;
this proposal grants no standing authorization and executes no deployment.
