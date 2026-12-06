# Classes2 workspace versioning

The main application `DB` stores each teacher's compressed workspaces in
`teacher_workspaces`. The browser owns the model, view, controller, scheduling,
validation, serialization, gzip compression, and part splitting; the Worker
stores opaque binary parts. Each save replaces the targeted workspace.

## Independent active and inactive workspaces

Each teacher has two independently revisioned workspaces in `teacher_workspaces`,
selected by the mandatory numeric `active` column (`PRIMARY KEY (teacher_id, active, part_number)`):

- **Active (`active = 1`):** Draft, current, and future classes. Editable.
- **Inactive (`active = 0`):** Past (ended published) classes. Read-only.

Part zero holds the authoritative `revision`, `last_save_id`, `total_parts`, and
server `updated_at` for each `(teacher_id, active)` workspace. Nonzero parts
share the same revision and part count, with a null save ID. There are no hashes,
separate head tables, receipts, manifests, document descriptors, or historical
BLOBs.

`cloudflare/teacher-workspaces.js` exports:
- `loadTeacherWorkspaceRevisions(database, teacherId)` — reads only part-zero
  metadata (zero BLOB reads) for both `active=1` and `active=0`.
- `loadTeacherWorkspace(database, teacherId, active)` — loads all parts of the
  selected workspace in one primary SELECT and verifies contiguous numbering and
  common revision/count.
- `saveTeacherWorkspace(database, teacherId, active, request)` — saves the
  selected workspace in one D1 batch:
  1. UPSERT part zero with `base_revision + 1`, compressed bytes, `save_id`,
     timestamp, and part count. Database triggers raise `WORKSPACE_CHANGED`
     unless this is revision one of a new `(teacher_id, active)` workspace or
     exactly `OLD.revision + 1` with a new `last_save_id`.
  2. UPSERT every remaining part with the same revision and count.
  3. Delete only surplus parts (`part_number >= parts.length`). Part zero is
     never deleted.

On an error or ambiguous response, `saveTeacherWorkspace` reads part zero from
the primary. If its `revision` and `last_save_id` match the submitted save, it
returns success; if a later save replaced it, it returns `409 WORKSPACE_CHANGED`.

## HTTP endpoints and browser transport

The staging-only routes under `/api/classes-data` use the fixed synthetic owner
configured in `CLASSES_DATA_TEACHER_IDS` (authentication and ownership
enforcement must replace this before production):

- `GET /api/classes-data/status` — returns staging configuration without D1 reads.
- `GET /api/classes-data/teacher/workspace/revisions` — lightweight part-zero
  metadata check returning `{active: {revision, updated_at}, inactive: {revision, updated_at}}`
  with zero BLOB reads.
- `GET /api/classes-data/teacher/workspace?active=1|0` — downloads the full
  compressed binary workspace and `X-Workspace-Revision` header (`204` at revision 0).
- `POST /api/classes-data/teacher/workspace?active=1|0` — uploads opaque binary
  gzip bytes with `X-Base-Revision`, `X-Save-Id`, and `X-Workspace-Part-Sizes`.

A dedicated Web Worker (`web/classes-data/workspace-compression-worker.js`)
validates, serializes, compresses, and splits/decodes JSON. The Worker route
checks byte bounds and gzip framing without decompressing JSON. Normal Save
Workspace saves only `active=1` and never includes, compresses, or uploads
inactive classes.

## Browser-controlled archival transfer

When published classes end (`ends_at <= now`), browser logic transfers them from
the active workspace to the inactive workspace without data loss:

1. Persist the newly inactive classes into `active=0` (using the same storage,
   compression, and versioning functions) and wait for server acknowledgement.
2. Only after `active=0` is acknowledged on the server, strip those confirmed
   class IDs from the active workspace and save `active=1`.

If step 1 fails or the browser is offline, the classes remain in the local
active workspace until transfer succeeds.

## Migrations and staging reconciliation

- `0124_teacher_workspace_versioning.sql` and
  `0125_simplify_teacher_workspace_versioning.sql` are historical applied
  migrations and must not be modified.
- `0126_teacher_workspaces_active.sql` upgrades the 0125 schema to include
  `active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))`,
  `PRIMARY KEY (teacher_id, active, part_number)`, and the `active`-scoped
  part-zero revision triggers.
- `scripts/reconcile-teacher-workspaces-migration.mjs` runs before
  `wrangler d1 migrations apply` in staging deployments: if the staging DB
  already has the verified directly-applied `active` schema and triggers without
  a `0126` ledger row, it records `0126_teacher_workspaces_active.sql` in
  `d1_migrations` so existing active/inactive rows are preserved; fresh databases
  apply `0124`, `0125`, and `0126` in order.
