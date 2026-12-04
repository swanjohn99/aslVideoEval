# PR 5 Student projections and archive catalogs

## Outcome and ownership

Own cloudflare/classes-data/views/ and tests/classes-data/views/. Depend on PR 1 and inject storage. Export pure public-view builders and authorized read services. PR 7 owns routes, PR 2 owns schema and PR 3 owns transactional publication. Views never independently rewrite the editable teacher head.

## Public views and private overlays

Build immutable class views reused across authorized students. Strictly allowlist fields recursively. Include published structure, approved descriptions, public schedule/response metadata and safe synthetic asset references. Published future and past material is readable. Draft ancestors hide their subtrees.

Exclude private notes/labels, answer keys/solutions, private attachments, student lists and student activity. Validate rich-text nodes and attachment IDs independently. Synthetic assets model ready/pending/failed without R2 calls. An unresolved private asset ID must not become an authorized public URL.

Student eligibility, assignment lists, own submissions and feedback are private overlays. Reading a published version does not require being on its submission list. Participation requires membership, roster and current schedule, enforced by the synthetic acceptance command.

Known dates change participation status, not instructional visibility. A date boundary alone need not rewrite identical shared bytes. The browser may update a cached status locally, while every server participation write checks current time. A late cron cannot cause early acceptance or keep a valid window closed.

## Reads and revocation

Read current membership, publication and view head with primary-consistent ordering. Reauthorize connected reads, including conditional 304 responses. Pin the chosen immutable descriptor. If a stale rebuild races a hide or teacher save, conditional publication must fail. The atomic save is the sole publisher of teacher-derived heads; read services may return retryable failure instead of publishing stale output.

A student chunk request checks that its document is still the active class view or an explicitly entitled history document. Test moving a descendant to Draft between descriptor fetch and a later chunk request, while the student remains enrolled. Reject that stale projection rather than treating membership alone as sufficient.

Student manifest fields include authorized class IDs, view descriptors, access_revision, overlay_revision, server_time and participation boundaries. The freshness token covers membership and publication changes even when teacher content revision is unchanged. Use indexed lookups rather than loading every teacher workspace.

Personal-history access is based on the authenticated student's accepted work and version. After enrollment removal, keep own submissions and returned feedback readable. A personal-history row does not grant all class contents. Downloaded class material remains usable offline until reconnect; connected sync removes unauthorized class material from active caches and retains entitled personal history.

Use the personal_history port and seed synthetic own-work/returned-feedback records. This tests access retention without implementing grading or feedback delivery. Original instructional bodies remain readable to current authorized class members. Removed membership alone grants no additional instructional access beyond the agreed own-artifact history.

## Archives and search

Initially group archives by teacher/year. Use split manifest/document storage so growing archives and individual classes remain accessible. Keep a bounded paged catalog of class/unit/item titles, class dates, order, publication visibility and immutable descriptors. Shared/student catalogs exclude hidden titles and teacher-only fields. Owner catalogs preserve the current Classes search scope.

Owner catalog records plus the private organizer projection also include tag names, favorites, replacement-parent relationships and row/status metadata required by current search. Student preferences remain in their own overlay. Catalog pagination pins its generation and access revision. Searching loaded or indexed data must yield the same matches for tags and replacement children.

Reuse the full class-row search display, including dates already shown. Fetch selected content on open. Do not add a new result format. Archived content stays read-only for instructional edits. Membership, original versions and active independent assignment windows remain valid.

An archive transition publishes workspace root, catalog revision and index/view changes through the same guarded commit as teacher saves. An old dirty teacher draft saving after this transition follows the normal mismatch rule. There is one authoritative snapshot generation.

## Completion evidence

Test published future visibility, draft ancestors, nested private fields/attachments, synthetic pending assets, two students sharing exact class bytes with distinct overlays, revoked membership and personal history, authorized older published versions, 304 revocation, indexed archive descendants, repeated titles, oversized archives and an ended class with still-open work. Include concurrent hide/revoke and teacher save during archive transition.
