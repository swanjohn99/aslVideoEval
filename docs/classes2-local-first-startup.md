# Classes2 local-first startup and offline shell

- The authenticated account identity is embedded in the `/classes2` HTML shell (`<meta name="classes2-account">` and `<meta name="classes2-user">`) after session verification so IndexedDB and the shared account header hydrate before any workspace API request. Unauthenticated requests redirect to `/login?next=%2Fclasses2`.
- Independent IndexedDB records (`state` for active `active=1`, `inactive` for past `active=0`) are hydrated and rendered before contacting the server.
- Dirty or pending startup and ordinary refresh make zero workspace API requests (no `/status`, no `/revisions`, no workspace `GET`, and no automatic save retries).
- Offline startup makes zero server requests and renders locally cached active and inactive workspaces.
- Clean online startup and refresh perform one lightweight `GET /api/classes-data/teacher/workspace/revisions` metadata check and conditionally download active (`active=1`) and/or inactive (`active=0`) compressed workspaces only when their server revision differs from the locally cached revision.
- Explicit **Discard changes and reload** downloads the latest server active workspace first and replaces local IndexedDB state only after the download succeeds; failed downloads leave unsaved local drafts intact.
- `scripts/classes2-offline-build.mjs` builds a release-hashed asset closure from `classes2.html`, CSS links, ES module imports, and dedicated Web Worker URLs (`workspace-compression-worker.js`) into `/classes2-offline-sw.js`. Only `/classes2` navigations and its static assets (including its Web Worker module imports) are served from Cache Storage; API calls, writes, media, and original `/classes` remain network-only.

## Staging browser verification

1. Open `/classes2` online and wait for "Ready for offline workspace editing (page and assets cached)."
2. Create/edit a class without saving. Reload online; confirm the local draft renders with zero workspace API calls.
3. Switch offline, reload `/classes2`, expand a class, open an editor, edit, and reload again; confirm assets and drafts survive offline with zero API calls.
4. Reconnect and click **Save workspace**; verify revision advances, repeated saves replace rows, and normal saves never upload `active=0` or inactive classes.
5. Verify clean reload performs only `/teacher/workspace/revisions` and skips downloading unchanged active/inactive workspaces.
6. End/close a published class and save; verify `active=0` is saved and acknowledged first, then `active=1` is saved without the ended class, and the past class renders read-only (searchable, expandable, copyable, non-editable).
7. Edit another class and click **Discard changes and reload**; confirm server state replaces local draft only after successful download.
8. Open original `/classes` and confirm unrelated routes and assets remain unaffected.
