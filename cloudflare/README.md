# Cloudflare personal-account application

The Worker serves the personal account portal and review studio. There are no global administrator, teacher, student, or organization records. A class creator owns and teaches that class; any account can also participate in classes to which its verified email was added. Videos use the private `clipresponse-videos` R2 bucket bound as `VIDEOS`. The standalone Python application keeps its existing school-account behavior.

Public signup verifies an email before accepting the initial password. Verification and password-reset mail uses Resend, while Cloudflare Turnstile protects email-sending forms. Class membership itself never sends mail: creators add an address and share the ordinary signup URL themselves.

Before deployment, create a fresh D1 database named `clipresponse-personal` and a fresh private R2 bucket named `clipresponse-videos`. The deploy workflow pins D1 database `175c18a6-06b5-45bb-8942-165513837d89` and uses the `michelle_cloudflare_token` Actions secret to resolve its Cloudflare account. Also configure `CLIPRESPONSE_APP_ORIGIN`, `CLIPRESPONSE_EMAIL_FROM`, and `TURNSTILE_SITE_KEY` as Actions variables. Set `RESEND_API_KEY` and `TURNSTILE_SECRET_KEY` as Worker secrets. The sender must belong to a domain verified in Resend. The deploy workflow refuses placeholder values and applies only `migrations-personal` to the new database.

## Routes and behavior

- `/`, `/login`, `/signup`, `/verify`, `/forgot-password`, `/reset-password`, and `/classes` serve the cloud-specific account portal.
- `/studio?view=teaching&assignment=<id>` opens an owned assignment. `view=participating` opens a class in which the signed-in account is a member.
- `/api/auth/signup`, `/verify`, `/forgot-password`, and `/reset-password` implement email verification and recovery. Only token hashes are stored; verification expires after 24 hours and reset links after 30 minutes.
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

The deployment workflow builds static assets, requires the `michelle_cloudflare_token` Cloudflare API token, all public authentication variables, and both `RESEND_API_KEY` and `TURNSTILE_SECRET_KEY` as Actions secrets. It uploads the Worker secrets, verifies private R2 configuration, applies the fresh personal-account schema, and deploys. No previous cloud or local accounts, reviews, or media are imported. See [R2.md](../R2.md) for credentials and archive retention.
