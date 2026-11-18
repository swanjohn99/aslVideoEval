# PR4 · 46-entry application media integration acceptance

This checklist reproduces the 46 media interfaces enumerated for the local-first architecture. **No checkbox is marked passed without browser/runtime verification.** PR4 centralizes the page/session/UI adapters. Durable upload persistence requires PR2; server workflow guarantees require PR1; offline authorization and download leases require PR3. Passing isolated unit tests does not certify the integrated workflows.

## Common expectations for every listed interface

- Record/upload/import first creates a complete local Blob, then uses the account-scoped durable queue with visible retry/discard states. Never describe a queued upload as uploaded to R2/D1.
- Exactly one global **Synchronizing with server** bar per authenticated page; one visible per-player download loading and retry state when a video is fetched.
- A page close during an unsynchronized upload triggers a browser-native warning; signout, account switch, or revocation invalidates playback; authorization audience never widens.
- A complete local file is chosen before the network; concurrent consumers share downloads safely; leases release only when the consumer is finished.
- Timed evaluations, quiz checkpoints, teacher review locks, publication gates, feedback handoffs, library version guards, and export-only composite video semantics remain unchanged.

## Checklist

| # | Interface | Source | Required E2E validation | Result |
|---:|---|---|---|---|
| 1 | Studio — student assignment video | `web/app.js` | Upload via local durable queue; staged item only visible to authorized student/teacher | ☐ E2E |
| 2 | Studio — student recording popup | `web/student-recorder.js` | Recorder finishes a local File before submission | ☐ E2E |
| 3 | Studio — Replace video | `web/app.js` | Preserve replacement lock and pending state | ☐ E2E |
| 4 | Studio — Re-Record | `web/app.js` | Preserve in-progress / replacement permissions | ☐ E2E |
| 5 | Studio — timed evaluation | `web/app.js` | Keep attempt-bound recording and no ordinary upload | ☐ E2E |
| 6 | Studio — pending submission recovery | `web/cloudflare-storage.js` | Legacy pending imported to durable store; retry/discard | ☐ E2E |
| 7 | Student LMS dashboard | `web/lms.js` | Persistent local file immediately visible | ☐ E2E |
| 8 | Student LMS dashboard — retry | `web/lms.js` | Retry persisted upload without losing local media | ☐ E2E |
| 9 | Studio — upload student videos | `web/app.js` | CloudflareStorage upload adapter | ☐ E2E |
| 10 | Studio — Browse for video | `web/app.js` | Store local source before server upload | ☐ E2E |
| 11 | Studio — Record correction | `web/app.js` | Preserve local recording through upload/save failure | ☐ E2E |
| 12 | Studio — Upload correction clip | `web/app.js` | Do not finish feedback on failed upload | ☐ E2E |
| 13 | Studio — timestamped feedback | `web/app.js` | Keep editor and timestamp until save receipt | ☐ E2E |
| 14 | Studio — timestamped feedback library selection | `web/app.js` | Same cached player / asset lease | ☐ E2E |
| 15 | Studio — Library single import | `web/app.js` | Commit selected asset without losing live edits | ☐ E2E |
| 16 | Studio — Library replacement | `web/app.js` | Guard current asset/version during replacement | ☐ E2E |
| 17 | Studio — Library bulk import | `web/app.js` | Rebase asynchronously and preserve foreground edits | ☐ E2E |
| 18 | Studio — Library preview | `web/app.js` | One cached player lease per preview | ☐ E2E |
| 19 | Studio — Library attach as correction | `web/app.js` | Preserve attachment permissions / feedback timing | ☐ E2E |
| 20 | Studio — recording trim | `web/app.js` | Trim local Blob before upload and retain original until confirmed | ☐ E2E |
| 21 | Classes — assignment video upload | `web/cloud-portal.js` | Keep quiz/timed restrictions and local-first flow | ☐ E2E |
| 22 | Classes — assignment video recording | `web/cloud-portal.js` | Record locally and preserve video until save | ☐ E2E |
| 23 | Classes — unit teaching video | `web/cloud-portal.js` | Retain unit access and queue media uploads | ☐ E2E |
| 24 | Classes — edit assignment video | `web/cloud-portal.js` | Don't overwrite newer version | ☐ E2E |
| 25 | Classes — student assignment preview | `web/cloud-portal.js` | Authorized cached playback | ☐ E2E |
| 26 | Unit Discussions — teacher upload | `web/unit-discussion.js` | Preserve post order and retry | ☐ E2E |
| 27 | Unit Discussions — teacher recording | `web/unit-discussion.js` | Preserve local recording until posted | ☐ E2E |
| 28 | Unit Discussions — video feedback upload | `web/unit-discussion.js` | Retain comment draft after failure | ☐ E2E |
| 29 | Unit Discussions — video feedback recording | `web/unit-discussion.js` | Preview locally before posting | ☐ E2E |
| 30 | Unit Discussions — video feedback preview | `web/unit-discussion.js` | Preview local file without server fetch | ☐ E2E |
| 31 | Unit Discussions — comment video playback | `web/unit-discussion.js` | Authorized cached video popup | ☐ E2E |
| 32 | Quiz Editor — teacher video upload | `web/quiz-editor.js` | Keep quiz scope and assignment guard | ☐ E2E |
| 33 | Quiz Editor — video preview | `web/quiz-editor.js` | Cached playback and per-player retry | ☐ E2E |
| 34 | Student — video quiz | `web/quiz-student.js` | Cached playback without bypassing checkpoint gates | ☐ E2E |
| 35 | Studio — teacher main player | `web/app.js` | Local complete asset before play; stale result rejected | ☐ E2E |
| 36 | Studio — student main player | `web/app.js` | Local complete asset before play; stale result rejected | ☐ E2E |
| 37 | Studio — feedback side panel | `web/app.js` | Feedback clip playback lease and text synchronized | ☐ E2E |
| 38 | Studio — separate correction player | `web/app.js` | Mutually exclusive video playback unchanged | ☐ E2E |
| 39 | Studio — video list/sidebar | `web/app.js` | Preview thumbnails and source selection / authorization | ☐ E2E |
| 40 | Studio — unit video player | `web/unit-discussion.js` | Cached player and retry | ☐ E2E |
| 41 | Studio — timed playback | `web/timed-playback.js` | Teacher/student source separate; timestamp handoff unchanged | ☐ E2E |
| 42 | Student dashboard — video history | `web/lms.js` | Local submitted / archive video selectable | ☐ E2E |
| 43 | Studio — Download video | `web/app.js` | Export resolution uses local cached bytes | ☐ E2E |
| 44 | Studio — feedback video export | `web/app.js` | Logical feedback rendered only for download | ☐ E2E |
| 45 | Student/teacher video actions menu | `web/video-actions.js` | Download/replace operations retain access checks | ☐ E2E |
| 46 | Standalone /recorder | `slide-recorder` | PR2 owns retention; PR4 checks served route / build | ☐ E2E |

## Verification commands

```bash
npm ci
npm run check:media:syntax
npm run test:media:integration
npm run test:all
npm run test:cloudflare:browser
npm run build:cloudflare
node --test tests/slide-recorder-route.test.js
```

Verify `dist/slide-recorder/index.html` is served via the production worker's `/recorder` mount after `build:cloudflare`. PR2 owns the separate recorder's catalog, rehydration, and retention.

## Open cross-PR contract blockers

1. **PR1 ↔ PR2 HTTP contract:** PR1 exposes `POST /api/media/workflows/:id/uploads` for reservations and legacy `/api/uploads` byte upload. PR2's transport defaults to `/api/media/uploads/deferred`, `/api/media/uploads/:id/parts`, and `/api/media/uploads/:id/complete`. The APIs must be reconciled in their owning PRs.
2. **Workflow creation:** PR2's queue currently expects a destination and optional `workflowId`, but does not call `beginMediaWorkflow()` itself. PR4 must obtain and persist the canonical workflow ID before the queue attempts a deferred reservation, and interpret committed receipts that may contain `asset_id`, not only `asset`.
3. **PR3 dependency:** PR3's playback manager and offline authorization grants must be merged and inspected to certify offline expiry, URL lease release, and revocation.
4. **Coverage:** The modules, page adapters and unit tests are in PR4; **46/46 integrated browser assertions have not run**, so all entries remain unchecked.
5. **No silent fallback after durable queue activation:** Legacy Cloudflare uploads are supported while PR2/PR3 are absent. Production activation must occur only once the PR1–PR3 contracts are proven interoperable.

## Regression scope

Preserve existing tests for `timed-playback`, `feedback-handoff`, `video-composition`, `quiz-launch-browser`, `slide-recorder-route`, and all browser integration tests. The test-app-gateway workflow includes PR4 session and syntax tests. A green build is necessary but not sufficient to mark the 46-entry list complete.
