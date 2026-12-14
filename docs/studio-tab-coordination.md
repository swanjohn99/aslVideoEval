# Studio Tab Ownership and Cross-Tab Coordination

This document describes the technical architecture for single-active-Studio tab ownership, cross-tab handoff, modern Studio busy guards, and companion navigation between Studio, Classes, and Libraries.

## History and references

- **PR #159** — Restricted the exclusive single-tab Web Lock to Studio routes (`/studio`, `/student`) so Classes, Libraries, and other companion tools can remain open concurrently.
- **Commit `6473401`** — Introduced named-window reuse (`clipresponse-studio`) and same-target detection for **Edit in Studio** launches.
- **PR #266 (merge `d23c8b4`)** — Added `web/studio-tab.js` using Web Locks discovery (`navigator.locks.query`) and `BroadcastChannel` handoff with cached `WindowProxy` focus and `canNavigate` busy protection.
- **Issue #394** — Tracked inconsistencies across entry points, account scoping, window-name timing, startup races, focus verification, and missing modern Studio pending-work/recording guards.

## Ownership and lock model

`web/studio-tab.js` remains an acyclic leaf module with no imports from `web/app.js`, `web/lifecycle-app-gate.js`, or `web/active-app-session.js`.

- **Authoritative active Studio lock:** `clipresponse:active-app:v1:<encodeURIComponent(accountId)>` (managed by `createActiveAppSession` in `web/active-app-session.js` and `runGuardedLifecycleApp` in `web/lifecycle-app-gate.js`). Acquired exclusively (`ifAvailable: true`) after `/api/auth/status` and `/api/lifecycle/capabilities` verification before Studio controllers boot.
- **Non-blocking launch coordination lock:** `clipresponse:studio-launch:v1:<encodeURIComponent(accountId)>` (used by `openStudioTab` during cold launches). When acquired (`ifAvailable: true`), the launcher opens the named window synchronously to preserve user gesture activation and holds the launch lock briefly until a `'studio-ready'` broadcast arrives from the new Studio tab, a bounded timeout (`launchHoldMs`) expires, or `pagehide` fires. A second concurrent launcher that sees the launch lock held does not call `window.open`; it waits briefly for `'studio-ready'` (bounded by `launchHoldMs`) and hands off over `BroadcastChannel`. Rapid clicks inside the same launcher tab are additionally serialized per window via an in-memory `WeakMap`.
- **Window name (`clipresponse-studio`):** Never claimed unconditionally at module evaluation. `listenForStudioTabRequests` calls `claimStudioWindowName` only when `isActiveOwner()` holds, and `releaseStudioWindowName` clears `window.name` (when it equals `clipresponse-studio`) on `listenForStudioTabRequests().close()`, `runGuardedLifecycleApp` blocked-tab fallback, `pagehide`, unexpected lock loss, and sign-out.

## Cross-tab handoff protocol (`clipresponse:studio-tab:v1`)

1. **Exact account scoping:**
   - `hasActiveStudioLock({ locks, accountId })` requires a non-empty `accountId` and checks only `clipresponse:active-app:v1:<encodeURIComponent(accountId)>` (returning `null` when `accountId` is missing or `locks.query` is unavailable rather than matching another account's lock).
   - `listenForStudioTabRequests` verifies `isActiveOwner()`, requires non-empty `requestedAccount === currentAccount` on both sender and receiver, and validates same-origin Studio targets via `isAllowedStudioTarget`.
2. **Canonical routes and same-target matching:**
   - Canonical allowed Studio paths: `/studio`, `/studio/`, `/student`, `/student/`, and `/index.html` on the same origin. `/student` normalizes to `view=participating`.
   - `isSameStudioTarget` compares `view`, normalized `tab` (`lessons` inferred from `unit_lesson`; `assignments` inferred from `assignment` when `tab` is omitted by callers such as Student Classes), `class`, `unit`, `unit_lesson`, `assignment`, and `library_entry`/`library_type`, while ignoring transient launch flags such as `edit` and `from`.
   - While the embedded Teacher Response Library dialog is open in Studio, `app.js` temporarily replaces `location` with `/library?type=response` and records `responseLibraryReturnUrl`. The Studio listener supplies `getCurrentHref` from `responseLibraryReturnUrl` so same-target and generic-return checks see the underlying Studio route.
   - Generic return (`preserveTarget: true` on bare `/studio` or `/studio?view=...`) focuses the active Studio tab without reloading or changing its current item whenever the requested role matches (even when `canNavigate()` is false). Explicit item or role changes remain subject to `canNavigate()`.
3. **Acknowledgement and honest focus semantics:**
   - Receiver checks same-target/preserve match first (`status: 'focused'`, `sameTarget: true`), then checks `canNavigate()` (`status: 'busy'`), and otherwise calls `win.location.assign(data.url)` *before* posting `status: 'navigated'` (or `status: 'error'` if navigation throws).
   - `focusCachedStudioTab` and the receiver report `focused: true` only when focus is corroborated (`document.hasFocus()` on the target tab, visible/hidden state transition, or caller losing `document.hasFocus()`). When automatic foregrounding is unverified, `openStudioTab` reports a calm non-error manual-switch status message.
   - If the active lock is held and `BroadcastChannel` times out (`timeoutMs` default `800ms`), `openStudioTab` always emits `{ status: 'locked', isError: true }` (even if a cached `WindowProxy` exists) and never spawns a second Studio window.
   - Stale cached `WindowProxy` references (closed, cross-origin, or navigated away from Studio routes and not hosting the embedded Response Library) are evicted before reuse.
   - When popup blocking prevents `window.open('', 'clipresponse-studio')`, `openStudioTab` defaults to reporting `{ status: 'popup-blocked', isError: true }` without replacing the caller's unsaved Classes/Library page (`allowSameTabFallback` remains opt-in).

## Modern Studio busy guard and companion navigation

- **`hasPendingStudioWork` in `web/app.js`:** Unifies legacy studio state (`renderTask`, `exportJobs`, `publishingReviews`, `cloudReviewWrites`, `savedCount < editCount`, `busy`, `studioTransition`, `teacherRecorderActive`, `feedbackDraft`, `teacherFeedbackTransition`) with modern Studio state: `unitDiscussion.hasPendingWork()` (comment/instruction posting, `checkpointSubmitting`, `reviewsSaving`, active editing, unsaved composer drafts, and `teacherEvaluation.hasPendingWork()`), `unitDiscussion.isRecording()`, open recorder/upload-confirmation dialogs (`dialog[open].unified-record-dialog`, `dialog[open][data-pending-work="1"]`, `#record-dialog`), open/dirty embedded Teacher Response Library (`#shared-response-library-dialog`, `sharedResponseLibrary.hasPendingWork()`), active written-response dirty/submitting state (`[data-session-dirty="1"]`, `[data-submitting="1"]`, `[data-pending-work="1"]`), and active quiz checkpoint entry/submission (`[data-quiz-unsaved="1"]`, `[data-quiz-submitting="1"]`).
- Shared across `listenForStudioTabRequests({ canNavigate })`, `switchStudioView()`, and `beforeunload` in `web/app.js` (and `unitDiscussion`'s `beforeunload` handler).
- **Companion navigation from Studio:** Navigating out of Studio via top-bar **Classes**, the Studio **Library** dropdown (`target="_blank" rel="noopener"`), or `unitDiscussion` **Back to Classes** / **Back to Library** opens Classes or Library in a separate tab (reusing named companion tabs without reloading when already at the destination URL) so the active Studio tab remains open with its state preserved.

## External caller consolidation (PR 2)

- **Preflight and link helpers in `web/studio-tab.js`:**
  - `requestExistingStudioTab({ checkOnly: true })` and `canNavigateExistingStudioTab(url, options)` probe an active Studio owner over `BroadcastChannel` (`'focused'`, `'busy'`, or `'ready'`) without calling `focus()` or `location.assign()`, returning `false` when Studio is busy with pending work or locked without acknowledging.
  - `bindStudioLink(element, options)` intercepts unmodified primary clicks on Studio anchors (skipping middle/modifier clicks and non-`_self` targets) and delegates to `openStudioTab`.
- **External account-menu mode switching (`web/account-menu.js`):**
  - When no custom `onSwitchMode` handler is supplied, `mountAccountMenu` routes mode switches through `persistAccountMode(..., { reuseStudioTab: true, allowSameTabFallback: true, accountId, onStatus })`.
  - When `reuseStudioTab` targets a Studio URL for an active account, `persistAccountMode` runs `canNavigateExistingStudioTab` **before** calling `PUT /api/lms/studio-view`, refusing to mutate server preference if an existing Studio tab is busy or unreachable. Onboarding redirects (`/invite?...`) and non-`reuseStudioTab` callers keep direct `location.assign`.
- **Consolidated external entry points:**
  - `web/classes-data/preview.js`: `#classes-back` (dynamic `/studio` vs `/studio?view=participating`), `.portal-topbar a.brand`, and `mountAccountMenu` share `reportStudioStatus`, `preserveTarget: true`, and `allowSameTabFallback: false`.
  - `web/class-library-ui.js` & `web/library-page.js`: shared instructional Library `Edit in Studio` calls `onOpenStudio` (which preflights via `canNavigateExistingStudioTab`, releases the Library workspace lock, pauses the Library page behind a `Resume Library` notice, and hands off via `openStudioTab`) or falls back to `openStudioTab`; `normalizeStudioTarget` / `isSameStudioTarget` compare `library_workspace` and `library_node` for nested Library entries; standalone Response Library close (`onClose`) and `#teaching-library-page .library-brand` call `openStudioTab` / `bindStudioLink` with `preserveTarget: true` and `allowSameTabFallback: false`; `mountAccountMenu` surfaces errors via `notify`.
  - `web/app.js`: embedded Response Library modal clicks on `.library-brand` close `sharedResponseLibrary` cleanly in-page rather than navigating away to `/`.
  - `web/class-invitation.js`: `#open-class`, `.invite-back`, `mountAccountMenu`, and the already-member redirect use `openStudioTab` / `bindStudioLink` with `allowSameTabFallback: true`.
  - `web/grant.js`: `.portal-topbar a[href="/studio"]`, `.portal-topbar a.brand`, and `mountAccountMenu` share `bindStudioLink` and `#error` status reporting (`preserveTarget: true`, `allowSameTabFallback: false`).
- **Dead code removal:** Removed unused `studentClassRow` and its exclusive helpers (`focus`, `mark`, `expander`, `itemsFor`) from `web/class-browser.js`.
- **Browser test coverage:** Real multi-tab Chromium coverage lives in `tests/studio-tab-browser.test.js` (`window.open`, `navigator.locks`, `BroadcastChannel`, simultaneous launch race, blocked retry recovery, `persistAccountMode`, `bindStudioLink`, and cross-account isolation).

