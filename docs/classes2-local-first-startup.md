# Classes2 local-first startup (P1)

- The public test teacher identity comes from the HTML shell, not D1. The existing IndexedDB namespace is retained.
- Hydrate and render IndexedDB first. Dirty or pending startup makes zero workspace API requests, even online. Explicit Save workspace retries pending saves. Clean online startup checks current configuration and revision after rendering. Offline startup never tries to read D1.
- Explicit discard remains the only operation that replaces a dirty draft with the latest server workspace.
- Build a release-specific asset closure from HTML, CSS, JS imports and local JS worker URLs. Install the shell and all dependencies atomically via Cache Storage; only Classes2 navigations and its known static assets are intercepted. No API, R2/media, authenticated pages or writes are cached. Old release caches are retained until its service worker is replaced.
- Offline-ready indicator covers workspace UI/assets, not video availability. A successful first online load and service worker install are required. Browser eviction/private browsing can remove cached data. The public staging identity is not suitable for future authenticated mode.

## Staging browser verification (required after deployment)

1. Open Classes2 online and wait for “Ready for offline workspace editing”.
2. In DevTools Network filter /api/classes-data, create/rename a class without saving. Reload online; the local draft must render and there must be zero status, manifest, snapshot or save calls.
3. Set DevTools offline, reload /classes2, expand a class, open an editor, edit and reload again. The HTML/CSS and editor modules must load, the draft must survive, and no workspace API request may occur.
4. Reconnect: the unsaved draft remains local. Click Save workspace and verify revision acknowledgement. Create another edit and explicitly discard; verify latest server data replaces the draft.
5. On a clean online reload confirm cached rendering precedes status/revision check; on a clean offline reload confirm the cached snapshot renders.
6. Open original Classes and confirm unrelated navigation/API requests are not served by the Classes2 cache.
