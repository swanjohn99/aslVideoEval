# Cloudflare personal-account application

The Worker serves the personal account portal and review studio. There are no global administrator, teacher, student, or organization records. A class creator owns and teaches that class; any account can also participate in classes to which its verified email was added. Videos use the private `clipresponse-videos` R2 bucket bound as `VIDEOS`. The standalone Python application keeps its existing school-account behavior.

Google is the only sign-in provider. The first successful Google sign-in creates an account using the verified email and name; later sign-ins use Google's stable subject ID. Class membership itself never sends mail: creators add an address and share the ordinary signup URL themselves. Email/password signup, Resend, and Turnstile are shelved in a separate draft PR.

Before deployment, the selected Cloudflare account must contain a D1 database named `clipresponse-personal` and a private R2 bucket named `clipresponse-videos`. Put that database's ID in the `CLOUDFLARE_D1_DATABASE_ID` Actions variable. The workflow uses the `CLOUDFLARE_R2_STORAGE_TOKEN` Actions secret and selects the account with `CLOUDFLARE_ACCOUNT_ID` when configured. Only `migrations-personal` is applied.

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
- `/studio?view=teaching&assignment=<id>` opens an owned assignment. `view=participating` opens a class in which the signed-in account is a member.
- `/api/auth/google/start` redirects to Google; `/api/auth/google/callback` completes sign-in and opens Review. `/api/auth/status` reports the current user; `POST /api/auth/logout` revokes the current session.
- `/api/lms/dashboard` returns separate `classes_teaching` and `classes_participating` trees. `/api/state` requires an explicit `view=teaching|participating`; only teaching workspaces may save review state.
- `/api/classes`, `/api/units`, `/api/assignments`, and `/api/classes/import` support owned class content. `/api/classes/:id/members` adds normalized email addresses without sending mail; deleting a membership revokes access immediately.
- `/api/uploads` starts an authenticated multipart upload. `/:id/parts/:number`, `/:id/complete`, and `DELETE /:id` transfer, complete, or cancel it. Uploads use retryable 10 MiB parts with a 2 GiB file limit. Student videos are saved locally before uploading; interrupted uploads have a Retry upload control after reload.
- `/api/teacher/submit-evaluated` accepts `{submission_id, upload_id}` for a completed current export. It delivers the evaluated video and locks participant resubmission without publishing draft feedback. Delivery is idempotent.
- `/api/teacher/publish` accepts `{submission_id}` to publish Ready or Exported feedback. Participants then receive public notes and attached clips; private review notes are excluded. Archive publications using an evaluated `upload_id` remain supported.
- `/media/:assetId` authorizes GET and HEAD requests and supports single byte ranges, suffix ranges, and HTTP 416 for invalid ranges. Bucket objects have no public URLs.

Each account's reusable clip library is private. Participants see only their classes, their own original/evaluated videos, and clips in their own published feedback. Account-scoped browser caches prevent accidental cross-account playback. Native filesystem operations, motion tracking, Python cleanup, and legacy server exports are disabled in cloud mode. Python server mode and static browser-folder mode remain separate.

## Development

Use Node.js 22 or newer and current Chrome or Edge.

```sh
npm ci
npm run build:cloudflare
```

## Deployment

The deployment workflow builds static assets, requires the `CLOUDFLARE_R2_STORAGE_TOKEN` Cloudflare API token, the `CLOUDFLARE_D1_DATABASE_ID`, `GOOGLE_CLIENT_ID`, and `CLIPRESPONSE_APP_ORIGIN` repository variables, and the `GOOGLE_CLIENT_SECRET` Actions secret. It selects the original account with `CLOUDFLARE_ACCOUNT_ID` when configured, uploads the Worker secret, verifies private R2 configuration, applies the personal-account migrations, and deploys. See [R2.md](../R2.md) for credentials and archive retention.
