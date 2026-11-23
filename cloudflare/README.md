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
- Unit videos appear in the Studio video list alongside assignment submissions. Select a unit video to open its player, timeline, and shared timestamped discussion panel. Its breadcrumb stops at Class → Unit. Teachers can post multiple videos, record a video, or remove a video from this unit view. Legacy `/feedback?class=<id>&unit=<id>&video=<id>` links redirect to Studio and restore the selected video.
- Apply `migrations-personal/0008_unit_feedback.sql` before serving this version. Unit videos are independent of assignment videos and submissions; existing assignment workflows are preserved. Unit links appear in both teaching and participating class trees, including units without assignments.
- Apply `migrations-personal/0009_timed_evaluations.sql` to enable timed assignments. A teacher can attach extra seconds to an assignment video; each participant receives one server-enforced start unless the teacher resets it. The browser downloads the prompt before starting, records equal-width teacher/student panes at native source resolution, expands the student view after the prompt ends, saves the combined capture locally for retry, and uploads it automatically.
- `GET /api/units/:id/feedback` lists authorized unit videos. Multipart uploads use `kind: unit_feedback`, `unit_id`, and `title`; only the class owner can post or remove videos. `GET/POST /api/feedback/videos/:id/comments` reads/posts timestamped text comments, and `DELETE /api/feedback/videos/:id/comments/:commentId` lets authors remove their comments or teachers moderate them. Class members can see each other's comments; this is a shared discussion, separate from private submission feedback. Removing membership immediately revokes API and media access. Removing a video or its unit cascades comments and queues its media for scheduled deletion.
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

### Teaching library favorites and portable folders

Apply `migrations-personal/0113_teaching_library_favorites.sql` before deploying the favorites UI. Both Lesson and Assignment Libraries store a private favorite flag on each entry. The star saves immediately; Favorites filters the current library and combines with search. `POST /api/teaching-library` accepts an optional boolean `favorite`; `PATCH /api/teaching-library/:id` accepts `{favorite:true|false}` without replacing other fields. GET returns the boolean flag.

Use **Export library folder** in desktop Chrome or Edge and select a destination. A new subfolder contains `library.json` and `media/` videos. All saved entries in the current library are exported, regardless of filters; unsaved editor changes are excluded. Bold, italic, underline, paragraph breaks, and lists are retained in the structured descriptions; embedded images are omitted. Shared videos are written once. A failed export does not publish a catalog, so an incomplete folder cannot be mistaken for a complete library.

Use **Import library folder** to select that subfolder in the matching library. The preview reports skipped titles and missing media before confirmation. Existing titles are skipped, never overwritten. Available videos already owned by the signed-in account are reused; other included videos enter the durable local upload queue, survive reload, and sync to R2. Missing media is reported, and entries with no remaining text or video are skipped. Importing never trusts foreign asset IDs. Video uploads must finish syncing before they are available on another computer.

Use Node.js 22 or newer and current Chrome or Edge.

```sh
npm ci
npm run build:cloudflare
```

## Deployment

The deployment workflow builds static assets, requires the `michelle_cloudflare_token` Cloudflare API token, the `GOOGLE_CLIENT_ID` and `CLIPRESPONSE_APP_ORIGIN` repository variables, and the `GOOGLE_CLIENT_SECRET` Actions secret. It resolves the app origin from the repository variable, uploads the Worker secret, verifies private R2 configuration, applies the personal-account migrations, and deploys. See [R2.md](../R2.md) for credentials and archive retention.
