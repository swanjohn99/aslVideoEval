# Durable media workflows — protocol v1

This document is the interface contract for PR1. Fixture: `tests/fixtures/media-workflows-v1.json`. All API routes require the existing authenticated session and same-origin writes. No object key or multipart ID is returned to clients.

## Core rules

1. The caller chooses a stable `client_request_id` (1–100 characters) for **one immutable intent**. Retrying the same request returns the same `workflow.id`, destination generation, and terminal outcome. Reusing a request ID with a different payload produces `IDEMPOTENCY_CONFLICT`.
2. `POST /api/media/workflows` reserves the destination's **latest head generation**. Another workflow for the same destination supersedes this one, even if the earlier one finishes uploading later. A superseded workflow cannot attach media.
3. `POST /api/media/workflows/:id/uploads` creates or finds a short-lived multipart session. A lost response returns the same session; an expired/aborted pending session gets a new upload ID **without changing** `workflow.id` or generation. The original part API is used for bytes.
4. `POST /api/uploads/:uploadId/complete` verifies size and stores the asset; a workflow upload becomes `ready` but **never attaches media** until `POST /api/media/workflows/:id/commit`. The commit operation verifies authorization and destination head in the same D1 transaction as the destination update.
5. `DELETE /api/media/workflows/:id` cancels an uncommitted workflow. Terminal `committed` and `discarded` receipts are idempotent. `GET` and `POST` endpoints return `Cache-Control: private, no-store`.
6. All `/api/uploads` requests **without** `workflow_id` or other new protocol fields keep their original one-step attach-on-complete behavior and original response shape. Protocol v1 is opt-in.
7. Pending projections are metadata only. They never expose an uncommitted asset via `/media/`. `/api/state?view=teaching|participating` and `/api/lms/dashboard` may include `pending_media`, scoped to the current uploader and/or authorized assignment teacher, rechecked against live class ownership/membership.

## Routes and precise shapes

| Method/path | Request JSON | Successful response JSON | HTTP |
|---|---|---|---|
| POST `/api/media/workflows` | Existing `/api/uploads` creation fields plus `client_request_id` | `{"workflow": Workflow}` | 201 first; 200 replay |
| POST `/api/uploads` (opt-in) | Same as workflow begin, plus `client_request_id`; or `{"workflow_id":string}` | `{"workflow_id":string,"upload_id":string,"part_size":number,"expires_at":number,"workflow":Workflow}` | 201 new session; 200 replay |
| GET `/api/media/workflows/:id` | none | `{"workflow": Workflow}` | 200 |
| POST `/api/media/workflows/:id/uploads` | `{}` | `{"workflow_id":string,"upload_id":string,"part_size":number,"expires_at":number}` | 201 new; 200 replay |
| GET `/api/uploads/by-request/:clientRequestId` | none | `{"workflow_id":string,"upload_id":string|null,"status":string}` | 200 |
| PUT `/api/uploads/:uploadId/parts/:partNumber` | raw bytes | Existing `{"etag":string,"partNumber":number}` | 200 |
| POST `/api/uploads/:uploadId/complete` | none | `{"workflow_id":string,"upload_id":string,"bytes_complete":true,"asset_id":string}` | 201 first; 200 replay |
| POST `/api/media/workflows/:id/commit` | `{}` | `{"workflow_id":string,"status":"committed","asset_id":string,"destination_key":string,"generation":number}` | 200 |
| DELETE `/api/media/workflows/:id` | none | `{"workflow_id":string,"status":"discarded"}` | 200 |

`Workflow`: `{"id":string,"client_request_id":string,"kind":string,"destination_key":string,"generation":number,"status":"reserved"|"uploading"|"ready"|"committed"|"discarded"|"superseded"|"expired","upload_id":string|null,"asset_id":string|null,"expires_at":number}`. Timestamps are milliseconds since Unix epoch. `expires_at` for the workflow is 30 days from creation; multipart sessions have a 24-hour lease. Status never moves from a terminal state back to a nonterminal state. Expired workflows retain their request-ID identity as read-only receipts until retention cleanup.

The `POST /api/media/workflows` payload is the existing `POST /api/uploads` payload: `kind` in `submission`, `assignment`, `correction`, `reference`, `evaluated`, `unit_feedback`, `unit_comment`, `assignment_inbox`; `filename`, `mime`, `size`, `metadata`, and the same kind-specific association fields (`assignment_id`, `submission_id`, `unit_id`, `feedback_video_id`, etc.). All original upload validations, actor permissions, timed-evaluation and replacement guards remain in force. Unknown extra fields must not convey authority.

`pending_media` entries: `{"workflow_id":string,"kind":string,"assignment_id":string|null,"destination_key":string,"status":string,"filename":string,"created_at":number}`. No private object key, multipart ID, upload token, or asset ID is included. A student's pending submission is visible to that student and the active class owner, not to other students. Pending instructor-only library/correction/inbox media is visible to the owner only. Assignment media may appear to the authoring teacher until committed; students see only committed assignment assets.

## Error protocol

New workflow endpoints (and `/api/uploads/:id/complete` for workflow-owned uploads) respond with `{"error":{"code":string,"message":string}}`. Defined codes / status:

- `BAD_REQUEST` / 400 — invalid fields, part size, or unsupported operation
- `UNAUTHORIZED` / 401 — no signed-in session (existing worker-level 401 envelope may apply)
- `FORBIDDEN` / 403 — cannot access this workflow or destination
- `WORKFLOW_NOT_FOUND` / 404 — unknown or inaccessible workflow (no existence oracle)
- `UPLOAD_NOT_FOUND` / 404 — unknown or inaccessible upload
- `IDEMPOTENCY_CONFLICT` / 409 — request ID reused for different intent
- `WORKFLOW_NOT_READY` / 409 — commit before verified bytes
- `WORKFLOW_BUSY` / 409 — a multipart reservation is already initializing; retry
- `UPLOAD_EXPIRED` / 409 — multipart lease ended, reserve another without a new workflow
- `WORKFLOW_COMMITTED` / 409 — attempted discard of committed media
- `STALE_DESTINATION` / 409 — a newer workflow owns the destination head, or the legacy destination changed
- `DESTINATION_LOCKED` / 409 — submission locked/published or timed-evaluation state invalid
- `WORKFLOW_DISCARDED` / 409 — mutate a discarded workflow
- `WORKFLOW_EXPIRED` / 410 — workflow lease expired; begin a new intent
- `STORAGE_UNAVAILABLE` / 503 — R2 binding unavailable

Failures must not advance the destination head on replay or expose pending bytes via committed asset endpoints. Concurrent commits must give one canonical committed outcome, never two attachments.

## Destination keys and visibility

`submission:<assignment_id>:<participant_id>`; `assignment:<assignment_id>`; `evaluated:<submission_id>`. Append-only destinations use `reference:<owner_id>:<client_request_id>`, `correction:<owner_id>:<client_request_id>`, `unit_feedback:<unit_id>:<client_request_id>`, `unit_comment:<feedback_video_id>:<client_request_id>`, `assignment_inbox:<assignment_id>:<client_request_id>`. Server derives all keys; the client cannot choose one.

A grant row is only a candidate for projection. It does not override live assignment membership or ownership checks. A revoked member immediately loses pending visibility. A workflow ID can be queried by its original owner after a membership change (for retry receipts), but no pending audience projection or destination commit is allowed without the current destination authorization.

## Fixture expectations

The JSON fixture records full request/response/error bodies with deterministic IDs and timestamps. Treat the examples as protocol golden cases (values are illustrative), not as claims that UUIDs or clocks are fixed in production. Implementers must not infer that `complete` means `committed`.
## Current implementation test matrix

The PR CI test `tests/media-workflows.test.js` covers idempotent begin/replay, destination supersession, multipart session expiry/retry, live authorization projections, discard, locked replacement, assignment/inbox/feedback/comment destinations, concurrent commit receipts, legacy client compatibility, periodic workflow cleanup and races with legacy replacement. The GitHub Actions workflow `test-media-workflows.yml` checks backend regressions and the Cloudflare Worker bundle.
