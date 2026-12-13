# Classes local-first startup and offline shell

- The authenticated account identity is embedded in the `/classes` HTML shell (`<meta name="classes-account">` and `<meta name="classes-user">`) after session verification so IndexedDB and the shared account header hydrate before any workspace API request. Unauthenticated requests redirect to `/login?next=%2Fclasses`.
- Per-class IndexedDB records are hydrated and rendered before contacting the server. See [per-class storage](classes-per-class-storage.md) for persistence and synchronization details.
- Online startup and refresh check `GET /api/classes-data/teacher/classes/revisions` and conditionally download new or changed clean classes. Dirty classes and classes with pending saves retain their local drafts while other classes refresh.
- The shared release guard checks `/api/release` without caching when a new online page opens. Teacher and student Classes Refresh buttons force the same check before ordinary workspace sync. If a newer release is detected, the guard takes over the reload; no extra class sync is started. Offline or unavailable release checks do not discard local work or prevent ordinary refresh behavior. The release endpoint needs no D1 read.
- Offline startup renders locally cached classes without workspace API requests.
- Completed actions autosave the affected class. Offline or failed saves retain local work for reconnect or **Save changes**; conflicts stop automatic saving for that class.
- **Discard local changes and load latest** fetches the selected saved class before replacing its local draft; failed downloads leave unsaved changes intact. Discarding a new, never-saved class removes it locally.
- `scripts/classes-offline-build.mjs` builds a release-hashed asset closure from `classes.html`, CSS links, ES module imports, and dedicated Web Worker URLs (`workspace-compression-worker.js`) into `/classes-offline-sw.js`. Only `/classes` navigations and its static assets (including its Web Worker module imports) are served from Cache Storage; API calls, writes, media, and Studio remain network-only. The former `/classes2` route redirects to `/classes`; the existing IndexedDB namespace is intentionally retained.

## Staging browser verification

1. Open `/classes` online and wait for "Ready for offline workspace editing (page and assets cached)."
2. Go offline, edit a class, and reload; confirm cached assets and the local draft survive without workspace API requests.
3. Reconnect and save pending changes; verify only the affected classes are saved and each accepted save advances its class revision.
4. Refresh unchanged classes; confirm the per-class revisions check skips unnecessary payload downloads.
5. Refresh while one class has a local draft; confirm it is preserved while changed clean classes update.
6. End a published class and save; confirm its per-class active flag changes and it appears read-only in the archive without a transfer between workspace blobs.
7. Create a cross-device save conflict; confirm automatic saving stops for that class and its local draft remains available. Use **Discard local changes and load latest** and verify replacement occurs only after a successful fetch.
8. Open `/studio` and confirm unrelated routes and assets remain unaffected.
9. With the same browser context and a cached release A, deploy release B without resetting data. Open Classes online in a new tab, or click Refresh in an existing tab; confirm the version check detects B and reloads, preserving local drafts. With no new release, verify Refresh syncs normally; offline, verify cached work remains usable.
