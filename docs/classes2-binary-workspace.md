# Classes2 whole-workspace binary save (experimental)

## Single-table versioning

The public synthetic staging workspace uses the configured default teacher ID. Production and legacy Classes are unchanged. The isolated CLASSES_DATA_DB remains required; never point the experiment at the primary LMS DB. Real teacher data requires authentication and server-side policy protections.

`teacher_workspaces(teacher_id, part_number, total_parts, revision, compressed_data, updated_at, last_save_id)` holds only the current compressed workspace. Part zero is authoritative for the current revision and save ID; all parts have identical revision, total_parts, updated_at and last_save_id. The legacy teacher_heads revision is used only until the first binary commit.

1. The browser validates the full snapshot, serializes JSON, GZIP compresses in a Web Worker, hashes once and splits into 1,800,000-byte arrays. IndexedDB freezes the compressed bytes, base_revision and UUID save_id before transmission.
2. Send one binary request with base revision and checksum in headers. The Worker verifies compressed size, GZIP header/trailer and whole-stream checksum; it does not decompress.
3. One D1 batch UPSERTs part zero, deletes previous nonzero parts, inserts replacement nonzero parts. A BEFORE INSERT trigger on the part-zero UPSERT requires the existing revision (or legacy bootstrap revision) + 1 and rejects disabled writes. The trigger executes inside the transaction even on the UPSERT conflict path. Failed or stale transactions change nothing. Legacy head updates are fenced after cutover.
4. After successful D1 batch, return save ID, checksum, committed revision and timestamp from that transaction. A matching receipt advances the browser base and clears the IndexedDB outbox; no redownload is needed.
5. If a save acknowledgement is lost, GET by save ID can reconstruct the receipt from current rows. A matching latest ID, base+1 and checksum returns the original receipt without writes. The server reconstructs the checksum from the pinned compressed parts, so a different payload with the same latest ID is rejected. No separate receipt or history table is created. The checksum is not independently persisted: the checksum returned on download is calculated from stored bytes, not compared with a separately stored historical hash.
6. If another save supersedes the last_save_id before an earlier acknowledgement is recovered, the old ID is no longer provable; the old base is stale, so return 409 and retain the local draft. This deliberately provides latest-save idempotency only, not historical receipt replay. Never silently rebase or retry with a new ID.
7. Dirty reloads preserve the local draft. The user may explicitly discard and reload the latest complete snapshot. Historical binary payloads are not available for comparison.

## Limits and rollout

Part limit 1,800,000 bytes; compressed limit 3,600,000 bytes (two rows); uncompressed limit 16,000,000 bytes. No per-save metadata table. Use only disposable synthetic data: the server GZIP trailer check is advisory, and upload integrity is not authentication or schema validation. See Cloudflare D1 and Worker limits for runtime budgets.

The deployment preflight checks the isolated DB identity and adds last_save_id only to a pre-existing empty table lacking it. The repeatable 0002_workspace_binary.sql creates the seven-column table when missing and installs guards. Existing rows lacking IDs require an explicit migration, not automatic deletion. Verify the staging isolated binding before deploying. The latest verified last_save_id column is in the main staging DB, while the previously configured isolated DB is unavailable; this PR does not change bindings or apply remote migrations.

Regression tests cover revision races, same-ID replay, superseded IDs, rollback, shrinking part count, checksum mismatch and retained browser drafts. Run node --test tests/classes-data/integration/workspace-binary.test.js and the broader Classes2 suite. Real Cloudflare and browser end-to-end testing is required before deploying beyond synthetic staging.
