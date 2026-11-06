# Cloudflare school application

The Worker serves the school portal and review studio. D1 stores accounts, course structure, enrollment, review documents, teacher libraries, upload sessions, and revisions. Videos use the private `asl-lms` R2 bucket bound as `VIDEOS`. Editing, physical clip trimming, thumbnails, and MP4 rendering run in the browser. No Python server is needed for the Cloudflare application.

## Routes and behavior

- `/` remains the public homepage. `/login`, `/setup`, `/admin`, and `/teacher` serve the school portal.
- `/index.html?assignment=<id>` opens the teacher review studio; `/studio` remains a compatible alias. `/student` opens the student studio.
- `/api/lms/dashboard` and `/api/state` return role-filtered classes and studio documents. Teacher saves use optimistic revisions and return HTTP 409 for stale workspaces. Class changes, enrollment, student replacement, delivery, and publication invalidate stale saves.
- `/api/teacher/classes`, `/units`, `/assignments`, `/enroll`, and `/import-course-package` support class management and normalized imports. Imports validate the entire hierarchy before a transactional D1 batch; bounded JSON inserts avoid a query for each assignment.
- `/api/admin/roster` accepts CSV with `username,display_name,role` and an optional per-row password. Password resets invalidate existing sessions.
- `/api/uploads` starts an authenticated multipart upload. `/:id/parts/:number`, `/:id/complete`, and `DELETE /:id` transfer, complete, or cancel it. Uploads use retryable 10 MiB parts with a 2 GiB file limit. Student videos are saved locally before uploading; interrupted uploads have a Retry upload control after reload.
- `/api/teacher/submit-evaluated` accepts `{submission_id, upload_id}` for a completed current export. It delivers the evaluated video and locks student resubmission without publishing draft feedback. Delivery is idempotent.
- `/api/teacher/publish` accepts `{submission_id}` to publish Ready or Exported feedback. Students then receive public notes and attached clips; private instructor notes are excluded. Existing archive publications using an evaluated `upload_id` remain supported.
- `/media/:assetId` authorizes GET and HEAD requests and supports single byte ranges, suffix ranges, and HTTP 416 for invalid ranges. Bucket objects have no public URLs.

Each teacher's reusable clip library is private. Students see only enrolled assignments, their own original/evaluated videos, and clips in their own published feedback. Account-scoped browser caches prevent accidental cross-account playback. Native filesystem operations, motion tracking, Python cleanup, and legacy server exports are disabled in cloud mode. Python server mode and static browser-folder mode remain separate.

## Development and validation

Use Node.js 22 or newer and current Chrome (or Edge for normal use). The browser test uses installed Chrome, or `ASL_TEST_BROWSER` for an explicit executable.

```sh
npm ci
npx playwright install --with-deps chrome
npm run test:core
npm run test:cloudflare
npm run test:cloudflare:integration
npm run test:cloudflare:browser
npm run build:cloudflare
```

The integration fixture runs the actual Worker in workerd with disposable local D1/R2 bindings. It creates an administrator with the original account migration before applying later migrations, verifying that the account and live session survive. The browser test creates a class and enrollment, interrupts/retries a student upload across reload, records and physically trims feedback, reloads, previews, exports, delivers the MP4, publishes feedback, and verifies student isolation.

## Deployment

The single deployment workflow runs JavaScript, D1/R2, Chrome, and Python LMS/R2 checks before touching remote resources. It builds static assets in `cloudflare` mode, verifies private R2 configuration, applies additive migrations, and deploys the root Wrangler configuration. Local builds and binding data are ignored by Git.

Existing accounts, password hashes, and sessions are preserved. Migration `0003_delivery.sql` backfills delivery/lock metadata for existing published evaluations. No local Python accounts, reviews, or media are imported. See [R2.md](../R2.md) for credentials and archive retention. Complete initial administrator setup before sharing a fresh instance publicly.
