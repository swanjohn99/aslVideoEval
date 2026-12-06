# Classes2 workspace versioning

The main application `DB` stores each teacher's complete compressed workspace
in `teacher_workspaces`. The browser serializes, compresses, and splits the JSON;
the Worker stores opaque bytes. Each save replaces the full workspace.

## Single-table design

Part zero holds the authoritative `revision`, `last_save_id`, `total_parts`, and
server `updated_at`. Other parts have the same revision and part count, with a
null save ID. There are no hashes, separate head tables, receipts, or historical
payloads in the current schema.

`cloudflare/teacher-workspaces.js` exports `loadTeacherWorkspace(database,
teacherId, active)` and `saveTeacherWorkspace(database, teacherId, active, request)`. Its caller
must authenticate the teacher and enforce access before supplying that ID.
The staging-only `/api/classes-data/teacher/workspace` GET/POST route uses this module directly with `active=1`. The mandatory numeric flag selects an independently revisioned workspace: 1 for editable classes, 0 for past read-only classes. Every storage query and conflict target includes the flag. Inactive transfers, revision-only HTTP checks, and separate browser caches are follow-up work. The fixed synthetic teacher ID replaces authentication only in staging.

A request contains `base_revision`, a fresh `save_id`, and ordered nonempty
`Uint8Array` parts. Parts are at most 1,800,000 bytes to leave metadata room
below D1's row limit. Revision zero means no saved workspace. A new request
must use a new save ID; retries must keep the exact ID, base revision, and bytes.
Content mismatch detection for a reused ID is intentionally outside this scope.

The save executes one D1 batch:

1. UPSERT part zero with `base_revision + 1`, compressed bytes, save ID, time,
   and part count. Database triggers raise `WORKSPACE_CHANGED` unless this is
   revision one of a new workspace or exactly the next revision of an existing
   workspace. A new revision must have a different save ID.
2. UPSERT every remaining part with the same revision and count.
3. Delete only surplus parts. Part zero is never deleted by the save operation.

The first statement aborts stale batches; a later failure rolls back everything.
A successful save requires no separate revision SELECT, receipt INSERT, or head
UPDATE. A one-part save uses one UPSERT plus one surplus DELETE, which normally
matches no rows. Each overlapping part is updated rather than deleted/reinserted.

On an error or ambiguous response, read part zero from the primary. If its save
ID and revision match the submitted ID and `base_revision + 1`, return success.
If another save has replaced it, return a conflict rather than claim to know the
older request's outcome. No historical retry receipts are retained. Other
database errors remain errors. Load all parts with one SELECT and verify common
revision/count and contiguous numbering before returning bytes to the browser.

## Conflict behavior

Only one tab per browser profile edits. Other tabs display saved server data
read-only; no transfer of an unsaved draft is required. Web Locks and
BroadcastChannel coordination belong in the browser integration.

An outdated save returns `409 WORKSPACE_CHANGED`. Keep the existing editor
contents available for ordinary copying and offer **Discard local changes and
load latest**. Fetch successfully before discarding. There is no merge UI or
automatic retry against a newer revision. The browser adapter implements that UI; no comparison or save-anyway operation remains.

## Migrations and direct staging changes

`0124_teacher_workspace_versioning.sql` is historical: it was already applied
to staging. Do not edit it or remove its ledger entry. The ordered follow-up
`0125_simplify_teacher_workspace_versioning.sql` adds `last_save_id`, carries
over the latest receipt ID where one exists, drops the obsolete guard and two
tables, and installs the part-zero revision guards. Payload bytes are preserved.

Fresh databases apply both migrations and finish with one table. Existing
staging databases apply only 0125. A direct connector application must apply its
SQL and insert the exact filename in `d1_migrations` in one transaction. Normal
deployment then skips it; no repeated ALTER or DROP occurs. After an uncertain
result, inspect the ledger and schema before retrying.

Resolve the deployed `clipresponse-staging` Worker's main `DB` binding and ignore
`CLASSES_DATA_DB`. Verify table/trigger definitions, migration ledger, payload
count, and foreign keys afterward. Staging must remain
`lifecycle_rollout.stage='preview'` and `lifecycle_policy.writes_available=1`.
This additive-column/removal migration needs no Worker deployment or maintenance
mode because the existing routes do not use these obsolete metadata tables.

The staging table was subsequently changed directly to use PRIMARY KEY (teacher_id, active, part_number), with a scoped first-revision guard. The storage functions now require that schema. The tests mirror the deployed schema; recording a new repository migration and reconciling its staging ledger entry remain separate deployment work. Do not replay the old schema over the updated staging table.

## Validation

Run `node --test tests/teacher-workspace-versioning.test.js`. Tests exercise the
actual storage functions against Miniflare D1: full replacement and surplus
cleanup, concurrent saves, stale and ambiguous retries, later-error rollback,
upgrade from the former schema, invalid input, snapshot validation, and the
absence of extra application read/metadata statements on successful saves.

On December 5, 2026, 0125 was applied through the connector to staging's main DB
(`3ed72422-476b-4ec5-9a74-1ddf60867ac5`) with its migration ledger entry. Readback
confirmed one workspace table, both revision guards, no obsolete metadata
tables, and clean foreign keys. A remote stale-save probe rolled back all its
parts, leaving no probe data. Staging remained in preview with writes enabled.

## Browser transport

A dedicated Web Worker validates, serializes and compresses the JSON. The HTTP body is one binary gzip stream with browser-defined part lengths in `X-Workspace-Part-Sizes`, `X-Base-Revision`, and `X-Save-Id` headers. The route bounds the byte lengths and checks gzip framing without decompressing or inspecting business data. The temporary envelope is 3.6 MB compressed / 16 MB JSON. GET returns the entire compressed snapshot and its revision (204 at revision zero). An acknowledged save advances the local revision without a second download. Dirty and pending workspaces skip ordinary refresh. A new IndexedDB namespace isolates the incompatible former document-protocol outbox; no automatic migration of synthetic legacy drafts is attempted. Historical applied main-DB migrations 0124 and 0125 remain intact; the old isolated storage migration is removed. The original Classes page is unchanged.
