# Cloudflare school application

The Worker serves the school portal and review studio, with D1 for accounts and review metadata and the private `asl-lms` R2 bucket bound as `VIDEOS`. Browser MP4 rendering and Chrome export storage stay on the teacher's device. The deployed app does not call the Python server.

- `/`, `/login`, `/setup`, `/admin`, `/teacher`: school portal.
- `/studio?assignment=<id>`: teacher review studio.
- `/student`: the shared studio in student mode, including student-only Archive entries.
- `/api/lms/dashboard`, `/api/state`: role-filtered course and review data.
- `/api/uploads`: start a typed multipart upload; `/:id/parts/:number`, `/:id/complete`, and `DELETE /:id` transfer, attach, or cancel it.
- `/api/teacher/publish`: publish an already-uploaded current Chrome export, archive the original for the student, and lock the review.
- `/media/:assetId`: authenticated video reads, HEAD authorization, and byte-range playback.

Account APIs retain the existing login, administrator setup, password changes, account creation, and resets. Course creation/import, enrollment, roster CSV import, draft/library saves, and metadata trimming run in the Worker. Native file operations, motion tracking, and Python cleanup are unavailable in cloud mode.

The deploy workflow prepares static assets in Cloudflare mode, verifies private R2 access and archive retention, applies D1 migrations, and deploys using the root Wrangler configuration. The scheduled handler runs hourly. Initial administrator setup still needs to be completed before sharing a fresh instance publicly.

See [R2.md](../R2.md) for permissions, archive behavior, deployment requirements, and the manual acceptance checklist. Automated tests were deliberately not added or run for this rollout; core checks remain available as a manually dispatched workflow.
