# Studio Live Synchronization & In-Place Reconciliation

This specification defines how ClipResponse keeps open **Student Studio**, **Teacher Studio**, and **Student Classes** views up to date without manual `F5` reloads while keeping Cloudflare D1 reads minimal and preserving active user work. It requires no D1 schema migrations, no Durable Objects, and no WebSockets.

See also: [Application business rules](business-rules.md#automatic-synchronization-in-studio-and-classes), [Studio comment synchronization](studio-comment-sync.md), and [Student response and lesson comment blobs](student-response-and-lesson-comment-blobs.md).

---

## 1. Architecture Overview

Automatic synchronization combines three layers:

1. **Zero-BLOB authorization cache (`cloudflare/response-comment-blobs.js`, `cloudflare/d1-metrics.js`):** Repeated warm checks in `authorizeLessonReader` read metadata only (`0` compressed `class_blobs` BLOB bytes on cache hits) while still validating live enrollment, deletion, teacher ownership, and `student_revision`.
2. **Composite sync endpoint (`GET /api/classes-data/studio/sync` in `cloudflare/classes-data/routes.js`):** Aggregates class revisions, student response/asset revisions, and optional active lesson/assignment comment revisions into a single request with strong `ETag` / `304 Not Modified` support and server-controlled `X-Poll-Interval` cadence (`STUDIO_POLL_SECONDS`).
3. **Focused-tab adaptive poller & non-destructive reconciliation (`web/studio-live-sync.js`, `web/app.js`, `web/unit-discussion.js`):** Runs periodic checks only when a user is actively looking at open, live content; backs off exponentially when unchanged; pauses automatically on idle, recording, blur/hidden, or offline; and patches state/DOM in place without discarding drafts or interrupting media playback.

---

## 2. Backend Composite Sync Endpoint

### Request

```http
GET /api/classes-data/studio/sync?role=student|teacher[&class_id=<id>&item_id=<id>][&private=1][&active=1|0]
```

| Parameter | Required | Validation & Behavior |
| --- | --- | --- |
| `role` | Yes | Must be `'student'` or `'teacher'` (`400 INVALID_REQUEST` otherwise). |
| `class_id`, `item_id` | Paired | Both must be supplied together or omitted together (`400 INVALID_REQUEST` if only one is passed). When present, also loads `loadLessonCommentRevisions(env.DB, owner, itemId, classId, { forcePrivate })`. |
| `private` | No | `private=1` sets `forcePrivate = true` for the comment revision lookup. |
| `active` | No | Teacher mode only: `active=1` restricts class revisions to active classes (`active=0` to inactive; omitted returns all). |

### Response Shapes (`200 OK`)

**Student role (`role=student`):**

```json
{
  "role": "student",
  "classes": [
    {
      "class_id": "...",
      "active": 1,
      "revision": 12,
      "assets_revision": 4,
      "updated_at": 1765640000000
    }
  ],
  "own_assets_revision": 3,
  "responses_sync_revision": 8,
  "comments": { "accessible": true, "...": "..." },
  "poll_interval": 30
}
```

**Teacher role (`role=teacher`):**

Reads `loadTeacherSyncRevisions(env.DB, owner)` **before** `loadTeacherClassRevisions(env.DB, owner, { active })` and `readCommentManifest` to preserve snapshot ordering for `assets_revision` and `inactive_classes_revision`:

```json
{
  "role": "teacher",
  "classes": [
    {
      "class_id": "...",
      "active": 1,
      "revision": 12,
      "student_revision": 9,
      "updated_at": 1765640000000,
      "member_count": 24,
      "activity": {}
    }
  ],
  "assets_revision": 5,
  "inactive_classes_revision": 2,
  "comments": { "accessible": true, "...": "..." },
  "poll_interval": 30
}
```

**Scoped `comments` field (when `class_id` & `item_id` are supplied):**
- When accessible: `{ accessible: true, ...manifest }` (`teacher_revision`, `comments_private`, `locked`, `student_revisions[]`, etc.).
- When access is denied or the item was deleted/unpublished (`401`, `403`, or `404` from `loadLessonCommentRevisions`): `{ accessible: false, status }`. The outer `/studio/sync` request still returns `200` / `304` so the client can reconcile revoked access in place without treating class sync as failed. Unexpected errors return `503 RETRYABLE`.

### ETag / 304 & Response Headers

- The server computes a SHA-256 hex `ETag` (`"<sha256>"`) over the sync payload (`poll_interval` is excluded from the digest so cadence updates do not alter data identity).
- If `If-None-Match` matches the computed `ETag` (handles weak `W/` prefixes, comma-separated tag lists, and `*`), the Worker returns `304 Not Modified` with a `null` body.
- Every `200` and `304` response carries:
  - `Cache-Control: private, no-store`
  - `ETag: "<sha256>"`
  - `X-Poll-Interval: <seconds>`

---

## 3. Zero-BLOB Isolate Authorization Cache

In Cloudflare Workers, each request wraps `env.DB` with per-request D1 instrumentation (`instrumentD1`), creating a fresh wrapper object per request and per `.withSession(...)` call.

- **`cloudflare/d1-metrics.js`:** Exports `RAW_DB = Symbol('d1-raw-db')` and preserves `[RAW_DB]: rootDb` across `instrumentD1()` and `withSession()` calls so all wrappers for a Worker isolate's `DB` binding share the same `WeakMap` cache identity.
- **`cloudflare/response-comment-blobs.js`:** Maintains a per-DB bounded LRU map (`STUDENT_CLASS_VISIBILITY_CACHE`, `MAX_CACHED_STUDENT_CLASSES = 200`) in `authorizeLessonReader` keyed by `${classId}:${student_revision}` -> `Map<itemId, { assignment, commentsPrivate }>`, derived via `buildVisibilityMap(course)` using state-based `isPublished(course, unit, item)`.
  - **Cold cache miss:** Executes 1 query selecting `b.teacher_id, b.student_revision` plus `CASE WHEN b.teacher_id=? THEN NULL ELSE b.student_data END AS student_data`, gunzips once for students, and populates the LRU entry. Teachers skip `student_data` completely.
  - **Warm cache hit:** Executes 1 metadata-only query (`SELECT b.teacher_id, b.student_revision ...`) without touching `student_data` BLOB columns, reading **0 BLOB bytes** while still checking live membership, `marked_for_deletion = 0`, teacher ownership, and matching `student_revision`. If `student_revision` advances, the cache loads the new revision cleanly.
- **Item-level comment privacy fix:** Both `loadLessonCommentRevisions` and `loadLessonComments` combine `item.comments_private` (from `authorizeLessonReader`) with `assignment || forcePrivate || teacherMeta?.comments_private`.

---

## 4. Client Adaptive Sync State Machine (`web/studio-live-sync.js`)

`createStudioLiveSync` governs background and foreground synchronization with strict visibility, focus, activity, and target-mode gates:

### Default Constants

| Constant | Default | Purpose |
| --- | --- | --- |
| `DEFAULT_POLL_SECONDS` | `30` | Fallback base interval if `X-Poll-Interval` is not yet received (`clampPollSeconds` clamps positive values to `10..3600` seconds; `<= 0` sets `0`, disabling polling). |
| `MAX_POLL_SECONDS` | `240` | Maximum exponential backoff interval (`4` minutes). |
| `BACKOFF_JITTER_RATIO` | `0.15` | `+/-15%` random jitter factor (`0.85..1.15`) to avoid thundering-herd alignment. |
| `DEFAULT_IDLE_MS` | `600_000` | `10` minutes without user activity pauses periodic polling until interaction. |
| `DEFAULT_FOCUS_COOLDOWN_MS` | `5_000` | Deduplicates `focus`, `visibility`, and `wake` checks against the same target URL within `5` seconds. |

### Strict Gating (`canRunNow` & `canPoll`)

- **`canRunNow(target)`:** Checks `target` is non-null, `started && !stopped`, `!authPaused`, `doc.visibilityState === 'visible'`, `doc.hasFocus() !== false`, `nav.onLine !== false`, `!isIdle()`, and `!target.isRecording`.
- **`canPoll(target)`:** Requires `canRunNow(target) && target.mode === 'active' && serverPollSeconds > 0`. Whenever any gate turns false (`blur`, `visibilitychange -> hidden`, `offline`, recording start, idle, `401`/`403`, or switching to `event_only`/`null`), pending timers are cleared immediately.

### Backoff, Events & Release-Guard Boundary

- **Adaptive exponential backoff:** `min(maxPollSeconds, serverPollSeconds * 2^min(unchangedStreak, 3))` (`30s -> 60s -> 120s -> 240s` cap when `serverPollSeconds = 30`) with `+/-15%` jitter. Every `304`, unchanged `200`, or transient error increments `unchangedStreak` (capped at `8`).
- **Backoff resets to base (`30s`):** Reset when `onSync` reports `{ changed: true }`, on user activity (`pointerdown`, `keydown`, `input`, `scroll` via `handleActivity`, rescheduling only if timer was stopped or remaining wait exceeds `serverPollSeconds`), on `focus` / `visibility` / `online` / `targetChanged()`, on `trigger('reexpand' | 'manual' | 'online')`, and on `noteManualRefresh()`.
- **Idle auto-pause & wake check:** After `DEFAULT_IDLE_MS` (10 min) of inactivity, `canRunNow()` becomes `false` and stops timers; the next user interaction detects `wasIdle` and runs `runCheck('wake')`.
- **Per-target `ETag` cache:** Bounded LRU map (`50` entries max) keyed by full sync URL, invalidated for that target URL on `noteManualRefresh()`.
- **Auth pause (`401`/`403`):** Sets `authPaused = true` and stops all timers until explicit user interaction (`focus`, `visibility`, `online`, `handleActivity`, `trigger`, or `noteManualRefresh`).
- **No `/api/release` calls from background polling:** `studio-live-sync.js` never requests `/api/release`. Only explicit user Refresh controls (`#studio-panel-refresh`, etc.) invoke `refreshWithReleaseCheck`.

### Target Selection Rules (`getStudioLiveSyncTarget` in `web/app.js`)

| Studio Context | Mode | Periodic Polling | Event Checks (`focus` / `visibility` / `online` / `reexpand`) |
| --- | --- | --- | --- |
| Active student or expanded teacher viewing open published lesson / class-blob assignment | `active` | Yes (`30s -> 240s` backoff) | Yes |
| Closed item (`item.closed`), ended/inactive class (`active === 0` / `status === 'ended'` / `ends_at < now`), historical assignment review (`historical_review`), empty unit context (`studioEmptyContext`), or collapsed Teacher Studio compact panel (`teacherCompactNavigation() && !teacherContentExpanded`) | `event_only` | No (`timer === null`) | Yes (`toggleTeacherContent` calls `studioLiveSync.trigger('reexpand')` on expand) |
| Student local archive (`archiveViewing`), draft isolation (`studioDraftTarget`), Library item (`studioLibraryEntry`), empty workspace (`emptyClassesMode()`), active legacy teacher feedback modal / render / publish transitions, browser-folder mode (`!cloudStorage`), or missing workspace | `null` | No | No |

Active recording (`isRecording: true`) suspends both periodic timers and checks whenever `teacherRecorderActive`, `unitDiscussion.isRecording()`, `teacherEvaluation.isRecording()`, an open `.unified-record-dialog`, or `#record-dialog` is active. Passive `focus` and `visibility` listeners in `web/app.js` delegate to `studioLiveSync.trigger(reason)` when `studioLiveSync.handlesPassiveSync()` is true.

---

## 5. Store & Cross-Tab Reactivity

- **Zero-network store revision checks (`matchesSyncRevisions`):**
  - `createStudentStudioStore.matchesSyncRevisions(remoteClasses, ownAssetsRevision)` verifies class count, `revision`, `active`, loaded `course` payloads, and `assets_revision_key` against IndexedDB.
  - `createTeacherStudioStore.matchesSyncRevisions({ classes, assets_revision, inactive_classes_revision, activeOnly })` checks pending outbox items, `assets_revision`, `inactive_classes_revision`, per-class `revision`/`active`/`member_count`/`updated_at`, and per-class `activity` summaries (preserving dirty/outbox class drafts unless enrollment or `updated_at` changed).
  - `handleStudioLiveSync` triggers `refreshCloudWorkspace({ reason: 'sync' })` only when `matchesSyncRevisions` returns `false`.
- **Manifest-driven discussion sync (`web/classes-data/comment-controller.js`):**
  - `synchronize` accepts an optional validated `manifest` (`options.manifest`) from `/studio/sync` and skips the extra `/comments/revisions` request, returning `{ state, changed }` (`load()` preserves `{ ... }.state` compatibility; `sync()` exposes `{ state, changed }`).
- **Response store events & cross-tab sync (`web/classes-data/student-response-store.js`):**
  - `getKnownSyncRevision()` lets `handleStudioLiveSync` call `studentResponseStore.sync()` only when `data.responses_sync_revision` changes.
  - `subscribe(listener)` + `BroadcastChannel` (`student-responses-changed`) notify mounted response views across tabs/panes on `sync()`, `getResponse({ refresh: true })`, `markStarted()`, `submitWritten()`, `submitVideo()`, and `submitQuizCheckpoint()`.

---

## 6. Non-Destructive In-Place UI Reconciliation

| Module | What Updates In Place | Protected State & Edge Cases |
| --- | --- | --- |
| `web/unit-discussion.js` | `loadComments({ silent, manifest })` and `updateEntry(next)` update headers, schedule locks/windows, instruction text/video, stage text/video, comment threads, markers, and timeline. | Preserves comment list `scrollTop`, unsaved composer/reply drafts, active editing, active recordings (`commentRecordingActive` / `teacherEvaluation.isRecording()`), and playing video unless `asset_id` changed. If `focusedComment` disappears, calls `resetStageToPrompt('The comment you were viewing is no longer available.')`; if an open `[data-reply-overlay]` video reply is removed, calls `closeReplyOverlay()` and shows `'This video reply is no longer available.'`. `409` on `postPending` reloads comments in place while keeping the local draft. |
| `web/app.js` | `applyCloudWorkspaceInPlace(fresh)` updates workspace state, `unitLessons`, `assets`, selection paths, and `unitDiscussion.updateEntry(nextEntry)` without calling `applyWorkspace(fresh)` / `pausePreview()`. | Rebases unsaved local workspace edits via `rebaseMediaWorkspace`; blocks destructive fallback `applyWorkspace()` during passive/sync refreshes while student dialogs, pending discussion work, or editable inputs are active; `#studio-panel-refresh` syncs responses and calls `pane.refreshWriting()` alongside `refreshCloudWorkspace()`. |
| `web/written-response.js` | Subscribes to `studentResponseStore` in `mountBlobWrittenResponse` and hydrates updated submission/lock/feedback state. | Never overwrites `input.value` when the student is actively typing in the `<textarea>` (`document.activeElement === input` and `local !== null`), preserving local drafts. |
| `web/quiz-student.js` | Subscribes to `studentResponseStore` in blob quiz mode; updates answered checkpoints (`answered`), `quizLocked`, and rendered `[data-quiz-feedback]` status. | Preserves active checkpoint question submission (`answering`); updates controls when locked and refreshes progress cleanly if an answer synced from another tab. |
| `web/student-assignment-review.js` | `verify({ force })` polls `/api/student/assignments/:id/review` on `focus`/`visibilitychange` (`5s` dedup) and `online` (`force: true`), diffing against `renderedSnapshot`. | Defers remount via `pause`/`ended` listeners if any review `<video>` is currently playing; clears review in place on `401`/`403`/`404`. |
| `web/teacher-studio-evaluation.js` | Tracks `recording` around `recordStudentSubmission` and exposes `isRecording()`. | Prevents background sync checks from running while a teacher is recording timed evaluation feedback. |
| `web/classes-data/student-classes-view.js` | Silently syncs classes and personal tags on `focus` and foreground `visibilitychange` (`15_000` ms `maxAgeMs`, `silent: true`). | Suppresses loading/error banners on background foreground checks so visible state updates quietly, and detaches all listeners cleanly on `pagehide` / `close()`. |

---

## 7. Configuration & Operational Controls

Configure the base polling interval in `wrangler.jsonc` (`vars.STUDIO_POLL_SECONDS`) or Cloudflare Worker environment variables:

```jsonc
"vars": {
  "STUDIO_POLL_SECONDS": "30"
}
```

- **Default:** `30` seconds (backing off `30s -> 60s -> 120s -> 240s` when unchanged).
- **Minimum / maximum clamped server values:** `10` to `3600` seconds.
- **Emergency kill switch (event-only mode):** Set `STUDIO_POLL_SECONDS` to `"0"` in Worker settings. `/studio/sync` immediately sends `X-Poll-Interval: 0`, stopping all periodic timers on active clients while keeping `focus`, `visibility`, `online`, `reexpand`, and manual refresh functional without a client code deploy.

Because warm comment authorizations skip D1 BLOB reads (`authorizeLessonReader`), focused-tab gating eliminates background/idle/blur tabs, `ETag`/`304` avoids resending unchanged JSON, and inactive/closed/collapsed targets use `event_only` mode, D1 row-read overhead remains small even during active school hours.

---

## 8. Automated Verification

Run the sync and reconciliation test suites and client syntax checks:

```sh
node --test \
  tests/classes-data/integration/studio-sync.test.js \
  tests/studio-live-sync.test.js \
  tests/studio-in-place-refresh.test.js

npm run check:media:syntax
```
