# Classes2 whole-workspace binary save (experimental)

The existing synthetic Classes2 workspace can opt into the v2 browser-owned snapshot protocol. The legacy Classes page and default v1 transport are unchanged. Do not enable this path for real student or teacher data: it does not run the v1 server-side lifecycle reconciliation, student projections, or submission-policy protections.

## Flow
1. Browser persists the working draft in IndexedDB. A dedicated module Web Worker serializes the complete workspace, checks UTF-8 length, compresses once, hashes the entire gzip stream with SHA-256, and splits the result into ordered 1,800,000-byte arrays. The buffers are transferred back from the worker.
2. Freeze the binary arrays, checksum, save ID and base/reviewed revision in the existing IndexedDB outbox before sending. Send one application/octet-stream request using a Blob of the ordered parts, with checksum and revisions in headers. No Base64 on the browser-to-Worker network path. Part boundaries are implicit at the agreed fixed byte offsets; the Worker binds those slices directly as D1 BLOBs.
3. The server bounds the compressed stream, checks its gzip header and size trailer, verifies the whole-stream checksum, and inserts generation metadata (also the receipt) and all parts in one D1 batch. A SQL trigger checks the expected revision and write availability inside the same transaction. Any failure rolls back all inserts. Retrying the same save ID and metadata replays the receipt without writing again.
4. Only after matching receipt and refreshed head are durably installed is the local outbox cleared. On read, the browser worker reassembles/decodes the binary response, verifies SHA-256, enforces the decompressed-size bound, and restores the authoritative revision from the server head.

## Initial limits (bytes, decimal)
- Part: 1,800,000.
- Total compressed: 3,600,000 (at most two BLOB rows per save, plus one small metadata/receipt row).
- Uncompressed UTF-8 JSON: 16,000,000. Browser encodes/decodes with this limit. The server intentionally does not decompress or parse JSON; its gzip size trailer check is advisory and is not a defense against malicious gzip streams. The checksum is integrity, not authorization or schema validation.
- Cloudflare documents 2,000,000 bytes per D1 row/BLOB and 128 MB Worker memory per isolate. These are not a total workspace size guarantee: D1 binding serialization, copies, concurrent requests and CPU also matter. See https://developers.cloudflare.com/d1/platform/limits/ and https://developers.cloudflare.com/workers/platform/limits/.

## Verification and activation
Local Node.js 22/SQLite transactional adapter: five tests pass, including an exact 3,600,000-byte gzip payload stored in two full rows and retrieved losslessly, over-limit rejection, revision races, rollback, idempotent receipt replay, checksum rejection and durable outbox recovery. This is not a real Cloudflare D1 throughput/memory benchmark. Run `node --test tests/classes-data/integration/workspace-binary.test.js` or `npm run test:classes-data`.

Before enabling in staging, apply 0002_workspace_binary.sql only to the dedicated Classes2 D1 binding. Verify existing data and backup, then set CLASSES_DATA_BINARY_ENABLED=1 in the isolated staging Worker. Use disposable synthetic data for boundary and concurrent-save tests, measuring actual CPU, duration, errors and memory under Cloudflare's real runtime. Do not raise the limit until that succeeds. Browser end-to-end verification is also required.

The existing legacy head is read until the first binary commit, then the new head is authoritative. A database trigger rejects stale legacy head updates. Do not disable the flag after binary commits without an explicit reverse migration; doing so would show stale legacy data. Historical binary revisions remain available for comparison; retention/GC is a separate future task. Do not expose this path to production.
