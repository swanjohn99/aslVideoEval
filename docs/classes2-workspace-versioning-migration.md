# Classes2 workspace versioning migration

Apply `migrations-personal/0124_teacher_workspace_versioning.sql` to the main
application `DB` binding. This is a fresh start using `teacher_workspaces`, with
no dependency on the former Classes Data experiment or its database. It creates
the payload table if absent and adds metadata and retry receipts for full
compressed workspace replacements. It does not add a
save route, change browser behavior, or activate concurrency protection by itself.

## Stored data

- `teacher_workspaces` continues to hold the complete compressed JSON, split into
  zero-indexed parts. No deltas or historical payloads are stored.
- `teacher_workspace_heads` holds one authoritative revision and part count per
  teacher. Revision zero with zero parts represents a workspace not yet saved.
- `teacher_workspace_saves` retains successful save IDs, SHA-256 request hashes,
  base/result revisions, and server timestamps. Keep receipts while retries are
  accepted; this migration defines no automatic expiry or history UI.

The migration backfills heads without touching payload bytes. It fails if an
existing workspace has mixed revisions, inconsistent part counts, missing parts,
or invalid metadata. Inspect and repair those rows before retrying.

## Contract for the later save implementation

The browser serializes, compresses, and splits the whole workspace. The Worker
authenticates the teacher, validates request limits/part metadata, and computes
the request hash over a defined encoding of the base revision, part boundaries,
and compressed bytes. It does not decompress, compare, or merge JSON. Never trust
a browser-provided hash as the sole verification of request contents.

First look up `(teacher_id, save_id)`. A matching hash returns the original saved
revision even if newer saves exist. A different hash rejects reuse of that ID.

Execute the following in **one `DB.batch()` transaction**, on the main `DB` binding:

1. Insert an initial head `(teacher_id, 0, 0, server_time)` with `ON CONFLICT DO
   NOTHING`. Existing heads must never be reset.
2. Insert a plain receipt with `base_revision`, `revision = base_revision + 1`,
   `save_id`, verified hash, and server time. The revision guard aborts the whole
   batch on a stale revision. Do not use `INSERT OR IGNORE` or `REPLACE` here.
3. Delete all existing parts for this teacher and insert every replacement part,
   each with the resulting revision, identical total part count, and server time.
4. Update the teacher's head to the resulting revision, part count, and time.

Validate a positive part count and complete numbering before submitting the batch.
Do not split these steps across requests or independently committed batches.
Receipts become durable only when all parts and the head commit. A later failure
must roll back the initial receipt and every payload change.

On any ambiguous response or duplicate-ID race, recheck the receipt and its hash
before returning a conflict or retrying. Retries reuse the exact frozen request
and save ID. Never automatically rebase an outdated full replacement.

Read the head and ordered parts in one consistent database snapshot. Verify the
part count and common revision before returning data. The browser decompresses
the payload. `409 WORKSPACE_CHANGED` preserves the editor contents for copying
and offers **Discard local changes and load latest**; fetch successfully before
discarding. Same-browser extra tabs display the server version read-only, using
Web Locks for exclusive editing and BroadcastChannel for saved-version notices.

## Applying and verifying staging

Resolve the deployed `clipresponse-staging` Worker's main `DB` binding;
ignore `CLASSES_DATA_DB` and do not select a database only by name. Apply
the complete SQL file in one transactional D1 query. Read back both table schemas
and the guard trigger, and check `PRAGMA foreign_key_check`. Compare pre/post part
counts. Verify the main database's `lifecycle_policy.writes_available=1` and
`lifecycle_rollout.stage='preview'`.

This is a one-time ordered migration, not an idempotent setup script. After an
uncertain result, inspect the schema before retrying. No Worker deployment or
maintenance mode is required for this additive migration. When applying directly
through the connector, record `0124_teacher_workspace_versioning.sql` in the
existing `d1_migrations` ledger in the same transaction, after the schema SQL.

## Validation

Run `node --test tests/teacher-workspace-versioning.test.js`. The four D1 tests
cover fresh installation, complete replacement with fewer parts, stale-save and
later-error rollback, retry receipt lookup, teacher isolation, existing payload
backfill, and rejection of incomplete existing parts.

Applied through the Cloudflare connector on December 5, 2026 to the deployed
staging `DB`: `3ed72422-476b-4ec5-9a74-1ddf60867ac5`. Schema and migration ledger
readback passed; foreign-key checks were clean; stage remained `preview` with
writes enabled. A direct stale-save probe rolled back its head, parts, and receipt,
leaving no probe rows.

The broader `tests/lifecycle-migrations.test.js` suite returned two passes and six
failures involving a missing `effective_assignments` view. The fresh-install
failure was also reproduced with this migration removed, confirming a baseline
fixture issue; it is outside this schema-only change.
