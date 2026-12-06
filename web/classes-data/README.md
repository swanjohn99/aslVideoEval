# Classes2 browser

`render-model.js` implements local tree commands and view projections; the shared editors and scheduling controls remain browser-owned. `workspace-store.js` durably stores the draft and frozen binary save in IndexedDB; `classes-adapter.js` coordinates editing, Web Locks, refresh, save, and explicit discard. `preview-transport.js` sends one gzip stream and the ordered part lengths to the Worker; `workspace-compression-worker.js` serializes and compresses the entire workspace. See [workspace versioning](../../docs/classes2-workspace-versioning-migration.md).
