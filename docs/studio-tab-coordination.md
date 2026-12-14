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

## Follow-up scope (PR 2)

PR 2 completes consolidation of remaining direct external Studio links (`Classes ×`, `class-invitation.html`/`class-invitation.js`, `grant.html`/`grant.js`, standalone Response Library close in `web/library-page.js`, brand `/` links, `account-menu.js` external mode switching, and removing the unused `studentClassRow` helper in `web/class-browser.js`), plus multi-page Playwright tests and staging verification.
