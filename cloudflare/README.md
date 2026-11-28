# Cloudflare personal-account application

The Worker serves the personal account portal and review studio. There are no global administrator, teacher, student, or organization records. A class creator owns and teaches that class; any account can also participate in classes to which its verified email was added. Videos use the private `clipresponse-videos` R2 bucket bound as `VIDEOS`.

Google is the only sign-in provider. The first successful Google sign-in creates an account using the verified email and name; later sign-ins use Google's stable subject ID. Class membership itself never sends mail: creators add an address and share the ordinary signup URL themselves. Email/password signup, Resend, and Turnstile are shelved in a separate draft PR.

Before deployment, the new Cloudflare account must contain a D1 database named `clipresponse-personal` and a private R2 bucket named `clipresponse-videos`. The deploy workflow pins D1 database `175c18a6-06b5-45bb-8942-165513837d89` and uses the `michelle_cloudflare_token` Actions secret to resolve its Cloudflare account. Only `migrations-personal` is applied.

## Google sign-in setup

1. Create an OAuth client with application type **Web application** in [Google Auth Platform](https://console.cloud.google.com/auth/clients). Configure its audience and branding; for an external app in Testing, add the people who will test sign-in.
2. Register the authorized redirect URI formed from your app origin followed by `/api/auth/google/callback`, for example `https://lms.visiblyed.com/api/auth/google/callback`. The app uses a server redirect flow with the `openid email profile` scopes.
3. Add repository Actions variables `GOOGLE_CLIENT_ID` (the public OAuth client ID) and `CLIPRESPONSE_APP_ORIGIN` (the app's HTTPS origin, for example `https://lms.visiblyed.com`, with no path). The domain must point to this Worker in Cloudflare before sign-in can work. To change the app URL later, update `CLIPRESPONSE_APP_ORIGIN`, register the matching callback URI in Google, and redeploy.
4. Add the OAuth client secret as repository Actions secret `GOOGLE_CLIENT_SECRET`. The workflow uploads it as a Worker secret. Never commit it or put it in browser code.
5. Push to main or run the deployment workflow. Deployment fails before migrations when required settings are missing.

Google sign-in uses a ten-minute, single-use, browser-bound state, PKCE, and a nonce. The Worker exchanges the code directly with Google and verifies the ID token's RSA signature against Google's keys, issuer, audience, expiry, issue time, verified email, and nonce before creating its seven-day HttpOnly session. Tokens are not stored or sent to the browser.

The additive Google migration preserves existing users, classes, and sessions. An existing account with an authoritative Gmail or Google Workspace email can link on first Google sign-in. An externally hosted email cannot silently claim a pre-existing account. Once linked, a different Google subject cannot claim the account through its email address. Old password routes are disabled and old verification/reset links return to sign-in.

## Routes and behavior

- `/`, `/login`, `/signup`, and `/classes` serve the cloud-specific account portal.
- Unit lessons appear in the Studio teaching view. Each unit has separate lesson and assignment lists. Lessons contain a title, rich description, and optional video.
- Migration `0008_unit_feedback.sql` remains part of the historical schema; migration `0112_unit_content_reset.sql` archives its existing unit videos and discussions.
- Apply `migrations-personal/0009_timed_evaluations.sql` to enable timed assignments. A teacher can attach extra seconds to an assignment video; each participant receives one server-enforced start unless the teacher resets it. The browser downloads the prompt before starting, records equal-width teacher/student panes at native source resolution, expands the student view after the prompt ends, saves the combined capture locally for retry, and uploads it automatically.
- Legacy unit-video and discussion endpoints return unavailable after the reset; their rows remain available through the read-only recovery query while video bytes follow existing retention settings.
- `/studio?view=teaching&assignment=<id>` opens an owned assignment. Bare `/studio?view=participating` opens all videos submitted by the signed-in participant, newest student upload or published feedback first. Its class, unit, and assignment breadcrumb follows the player; choosing an empty assignment adds an upload tile at the top. Adding `class` or `assignment` keeps the class-scoped workspace.
- `/api/auth/google/start` redirects to Google; `/api/auth/google/callback` completes sign-in and opens Review. `/api/auth/status` reports the current user; `POST /api/auth/logout` revokes the current session.
- `/api/lms/dashboard` returns separate `classes_teaching` and `classes_participating` trees. `/api/state` requires an explicit `view=teaching|participating`; only teaching workspaces may save review state.
- `/api/classes`, `/api/units`, `/api/assignments`, and `/api/classes/import` support owned class content. `/api/classes/:id/members` adds normalized email addresses without sending mail; deleting a membership revokes access immediately.
- `POST /api/assignments/:id/evaluation-attempts` atomically claims a timed attempt. Owners can list attempts with `GET` and reset one with `DELETE /api/assignments/:id/evaluation-attempts/:attemptId`. Timed submission uploads require the matching `evaluation_attempt_id`.
- `/api/uploads` starts an authenticated multipart upload. `/:id/parts/:number`, `/:id/complete`, and `DELETE /:id` transfer, complete, or cancel it. Uploads use retryable 10 MiB parts with a 2 GiB file limit. Student videos are saved locally before uploading; interrupted uploads have a Retry upload control after reload.
- Teaching reviews use a persistent **Save / Undo** toggle for the instant student preview. Save and Undo only change the saved preview mode; they never render or replace the uploaded video.
- **Publish** renders the current complete review in the browser, uploads the MP4, and atomically replaces the active submission. The original is deleted after the pointer changes; new publications do not create archive copies. A verified `{submission_id, upload_id}` is required, and stale renders are rejected.
- The published MP4 is copied into the account's regular browser media cache and the prior video cache and thumbnail are removed. Legacy `still-cloud-exports-*` caches are deleted at account initialization. Render and upload require the browser tab to remain open.
- `/media/:assetId` authorizes GET and HEAD requests and supports single byte ranges, suffix ranges, and HTTP 416 for invalid ranges. Bucket objects have no public URLs.

Each account's reusable clip library is private. Participants see only their classes, their current submission video, and clips in their own published feedback. Account-scoped browser caches prevent accidental cross-account playback. Native filesystem operations, automatic cleanup, and physical clip deletion are unavailable in cloud mode. Historical publication access remains unchanged; physical media deletion now follows class-configurable 60-day-default retention. An obsolete 7-day R2 Archive lifecycle rule must be removed before deployment; see R2.md. The static browser-folder edition remains separate.

## Development

Migration `0112_unit_content_reset.sql` archives prior assignments, lessons, and unit videos while preserving submissions and discussions in their original tables. New units start with separate lesson and assignment lists. To inspect archived records, run the read-only [export query](../scripts/export-archived-unit-content.sql) with Wrangler and save the JSON output securely. Asset bytes continue to follow each class's existing video retention period; the export cannot recover expired bytes.

### Teaching library favorites and portable folders

Apply `migrations-personal/0113_teaching_library_favorites.sql` before deploying the favorites UI. Both Lesson and Assignment Libraries store a private favorite flag on each entry. The star saves immediately; Favorites filters the current library and combines with search. `POST /api/teaching-library` accepts an optional boolean `favorite`; `PATCH /api/teaching-library/:id` accepts `{favorite:true|false}` without replacing other fields. GET returns the boolean flag.

Use **Export library folder** in desktop Chrome or Edge and select a destination. A new subfolder contains `library.json` and `media/` videos. All saved entries in the current library are exported, regardless of filters; unsaved editor changes are excluded. Bold, italic, underline, paragraph breaks, and lists are retained in the structured descriptions; embedded images are omitted. Shared videos are written once. A failed export does not publish a catalog, so an incomplete folder cannot be mistaken for a complete library.

Use **Import library folder** to select that subfolder in the matching library. The preview reports skipped titles and missing media before confirmation. Existing titles are skipped, never overwritten. Available videos already owned by the signed-in account are reused; other included videos enter the durable local upload queue, survive reload, and sync to R2. Missing media is reported, and entries with no remaining text or video are skipped. Importing never trusts foreign asset IDs. Video uploads must finish syncing before they are available on another computer.

Use Node.js 22 or newer and current Chrome or Edge.

### Class configuration and reusable Units

Apply `migrations-personal/0123_reusable_teaching_definitions.sql` before deploying the reusable assignment and Unit Library workflows. Assignment Library entries keep response requirements, timed settings, target text, and quiz questions in a versioned definition; participant answers and attempt history remain attached only to class assignments. Portable teaching-library catalogs now use format version 2 for assignment definitions; version 1 catalogs remain accepted with regular-assignment defaults.

`PUT /api/classes/:id/configuration` atomically saves class metadata, schedule/timezone rebasing, archival state, and roster additions/removals. It requires the current `timing_revision`; schedule changes continue to validate descendants and use the existing D1 batch transaction. `GET|POST /api/unit-library`, `PATCH|DELETE /api/unit-library/:id`, and `POST /api/unit-library/:id/insert` manage ordered compositions of ready child entries. `POST /api/unit-library/from-class/:unitId` reuses exact matching child definitions or stages new child records and the composition in one batch. Insertion creates independent class rows and leaves assignment releases and child dates in draft/inherited state. Deleting a child definition removes its composition occurrences while preserving already inserted class content.

```sh
npm ci
npm run build:cloudflare
```

## Deployment

The deployment workflow builds static assets, requires the `michelle_cloudflare_token` Cloudflare API token, the `GOOGLE_CLIENT_ID` and `CLIPRESPONSE_APP_ORIGIN` repository variables, and the `GOOGLE_CLIENT_SECRET` Actions secret. It resolves the app origin from the repository variable, uploads the Worker secret, verifies private R2 configuration, applies the personal-account migrations, and deploys. See [R2.md](../R2.md) for credentials and archive retention.

## Shared authored content (reset rollout)

The reset-only shared-content migration installs immutable documents, quiz sets and authored revisions. `sharedContentEnvironment` selects the effective SQL read projections when that schema is present; the previous schema continues to use its existing routes until the coordinated reset. The projections cover dashboard/Studio, authorization, exports, submission policy and retention reads. `resolveAuthoredRevision` exposes the same resolved content contract. Linked placements read the current Library head; independent placements pin a revision. Lesson destinations expose common fields only, and an assignment reused from a Lesson Library entry gets regular assignment defaults without a quiz, including after copying or deleting its source.

Authored writes send `content: {title, description, asset_id, assignment}`. Reuse sends `source: {mode: "link" | "copy", library_id, revision_id}`. The selected source must still be the current head. Responses include `content_revision_id`, `reuse_mode`, `library_id`, `source` and resolved `content`. Assignment creation requires a persistent `client_creation_id` (also accepts `client_request_id`); retrying the same save returns the original assignment. Content, imported settings and quiz questions commit together. Lesson creation and edits remain in `PUT /api/units/:id/lessons` with the unit's `revision`; edited lessons also supply `content_revision_id`.

Assignment and Library authored edits require `content_revision_id`. Tags and favorites use separate metadata PATCH requests and never advance authored revisions or pin placements. Students send the received `content_revision_id` with quiz answers, timed starts, video acceptance requests and final submission. Teacher-imported responses retain that revision in their workflow request. A stale revision returns 409 and requires reloading.

Each acceptance or Library transition uses one D1 batch. A CHECK-backed assertion makes failed revision comparisons roll back the entire batch. Successful response writes acquire permanent assignment locks in the same transaction. Taking a lock preserves the link; a subsequent Library content Save pins locked assignments before advancing the head. Library deletion pins locked assignments and deletes unlocked linked assignments and linked lessons, including lesson discussions and ordering rows. `GET /api/teaching-library/:id/impact` is read-only; deletion reports actual placement counts using RETURNING rather than D1's trigger-inclusive change count. Unit Library insertion and class copies share the selected revision, document, quiz set and media IDs while creating independent placements.

Run `npm run test:shared-content` for real D1 migration, API, ownership, retry, projection and response-versus-edit race coverage. This PR does not apply the reset migration to a deployed database.
