# Startup and reconnect on prototype

## Dependency audit

Studio used a synchronous teacher class refresh and could consume an outstanding metadata promise during workspace loading. Both roles now request local projections first. A successful sync timestamp distinguishes an empty workspace from first use. Only a missing online projection requires the initial class download. Operational metadata refresh runs separately. Teacher Evaluation reads accepted records, while embedded authoring uses the parent workspace. Identifiers from a missing link survive the initial projection until refresh or deliberate navigation.

Classes uses the existing account lock and hydrates before background autosave and revision reads. Library manifests track completed reads even at revision zero. Class, Unit, Lesson, Assignment and Response entries remain in their own stores. Embedded editors use the parent's authorization and local documents. Offline opening depends on the parent having initialized and the required assets being present.

Online identity and lifecycle checks remain startup dependencies. Studio, Libraries and cached Classes workspaces all share the same connectivity classification and require a matching verified offline account marker plus embedded identity before allowing offline fallback. When a verified matching offline account is present while `navigator.onLine` reports true, startup identity/capability checks are bounded by `STARTUP_AUTH_TIMEOUT_MS` (5 seconds, vs. the 30-second default control-plane timeout) so unreachable or stalled servers fall back cleanly without hanging. Authoritative 401/403 responses, server HTTP errors, missing markers, logout and account mismatches never fall back to cached access. Release checks are independent of Studio and Library hydration. New sign-in, timed starts, protected split verification, first downloads and renewal of expired media access require the server.

## Recovery ownership

- The shared connectivity monitor bounds control requests, distinguishes HTTP responses from transport failures, shares active probes and backs off while unreachable. A verified transition wakes domain work. Per-resource runners collapse bursts and retain one subsequent pass. Requests for independent domains do not share a queue.
- The existing media session owns uploads. Studio starts response, discussion and feedback recovery under its account lock. Each store still owns durable operations, receipts, pins, ordering and conflict review. Teacher submission snapshots stay in the teacher feedback scope. Saved Work reads domain state.
- Studio can borrow available Classes and Library editor locks for pending work. An open owner keeps its own recovery responsibilities. Instruction recovery uses existing authoring patches and verification. A closed browser does no work. A busy lock can defer recovery until a later wake or reopen.
- Cached playback uses the existing local lease and offline grant. Online revalidation can revoke playback. No catalog-wide media download is scheduled. Ordinary reconciliation can be deferred during capture, editing, dialogs and playback.

## Release and browser verification

The existing builder produces Classes and Library workers. Studio imports the built release ID in a module worker. Refresh studio-shell-assets.js when its dependency graph changes. The browserless test compares it with the same builder using index.html as input. Canonical routes are /classes, /library and /studio. API responses and media bypass the shell. Studio installation validates HTML and asset releases. Classes and Library retain the existing generated installation and navigation checks. Explicit reload can contact the server. Browser storage eviction or a missing account marker can require an online visit.

Run the browserless suite with `node --test tests/studio-local-first-phase-7.test.js` alongside the earlier domain suites. It exercises production boundaries with controlled promises and generated workers. It does not establish end-to-end rendering or real browser lifecycle behavior.

At integration, verify the following in real browsers, including a Chromebook.

1. Initialize each canonical route online, wait for control, close all tabs and reopen offline with empty and populated caches. Check templates, recording, compression workers and embedded editors. Repeat with a lost marker, logout, a second account and a revoked grant.
2. Hold auth, metadata and class responses separately. Check the first usable screen, deep links, rapid changes, timestamp, rate, selection, expanded panels, scroll and unsent text during reconnect.
3. Interrupt each domain during upload and after acceptance. Reopen a different assignment, restore connectivity and verify one receipt and correct Activity and Saved Work states. Exercise lock contention, closing the owner, sleep and back-forward restoration.
4. Install release A, interrupt B midway and check A still opens. Complete B, activate and reload. Verify all asset headers agree, redirects never install login HTML, and Cache Storage contains no API responses.
