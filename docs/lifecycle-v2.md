# Lifecycle protocol v2 foundation (PR 1)

The foundation and feature modules are now connected through the application
integration. Activation remains server-authoritative in `lifecycle_policy`.
Content lifecycle rollout now follows [the PRD 7 runbook](lifecycle-rollout.md).
Staging defaults to preview after release verification; maintenance must be explicitly
selected. Production defaults to maintenance and requires completed owner evidence for the exact
release. No automated acceptance suites run in these workflows. The older media
protocol documentation below does not authorize content activation or override
the manual-only acceptance instruction.

| PR | Responsibility | Branch |
|---|---|---|
| 1 | Shared contracts, migrations, test harness | `codex/lifecycle-foundation` |
| 2 | Student final Submit and timed attempts backend | `codex/student-submission-service` |
| 3 | Atomic Done, feedback bindings, durable queued Publish | `codex/review-lifecycle-service` |
| 4 | Manifest verification, upload session recovery | `codex/media-recovery-service` |
| 5 | Persistent browser upload scheduler | `codex/upload-queue-recovery` |
| 6 | Isolated teacher feedback drafts, Done on Play/Seek | `codex/teacher-feedback-controller` |
| 7 | Student draft, Submit, timed-retake interface | `codex/student-submission-controller` |
| 8 | One signed-in active tab per account/browser profile | `codex/single-active-tab` |
| 9 | Route wiring, backward-compatibility cutover, end-to-end tests | `codex/lifecycle-integration` |

## Finality and review rules

Student Submit is final on D1 acknowledgement even while R2 synchronizes. A
pending intent is the sole database record until bytes are ready; it uses the
eventual `submissions.id`. Its teacher projection is non-playable and labeled
**Submitted · video synchronizing**. `submissions.asset_id` remains required.
Ordinary recordings stay private workflows until Submit. Explicit Submit
forfeits unused attempts; the last completed permitted take auto-submits.
Every retake has a new timer, uses the same teacher-video and recording
interface, and preserves completed-take playback.

Done atomically persists the full feedback document for one video. The first
successful Done starts review; an empty Done starts review without writing a
blank feedback item. Subsequent Done calls are allowed. Play or Seek invokes
Done only while the editor is open, and stops if it fails. Unrelated library
saves and background media uploads must not persist feedback.

`review_edit_revision` advances on accepted Done or explicit source reset only.
Media bindings becoming ready must not advance it. Keep the existing render
version/fingerprint independent. An accepted Publish freezes the saved revision,
source asset, feedback snapshot and required binding references, and is
durable across browser closure. It waits for media automatically.
Empty/private-note-only feedback cannot publish. Cancel unfreezes waiting
publication; one pending/blocked publication per review.

## Shared endpoint contracts

Each new mutation has `protocol_version: 2` and a stable
`client_request_id`. Canonical request hashing includes every immutable
field, including the content manifest. `lifecycle_operations` stores an
actor-scoped unique key, request hash, and original acknowledgement.
Identical retries return the original acknowledgement. Key reuse with
different content yields `IDEMPOTENCY_KEY_REUSED`. Keep receipts for the
target lifetime, without arbitrary TTL expiry.

| Method/path | Fields / behavior | Owner |
|---|---|---|
| GET `/api/lifecycle/capabilities` | active protocol; write availability; media and tab requirements | PR 9 |
| POST `/api/student/assignments/:id/submit` | workflow ID/generation; canonical final intent | PR 2 |
| GET `/api/teacher/reviews/:id` | saved review, source asset, edit revision, readiness, publication | PR 3 |
| POST `/api/teacher/reviews/:id/done` | source asset, expected edit revision, complete review document | PR 3 |
| POST `/api/teacher/reviews/:id/publication` | publish acknowledged revision or enqueue pending media | PR 3 |
| POST `/api/teacher/reviews/:id/publication/:publicationId/cancel` | cancel waiting/blocked request | PR 3 |
| POST `/api/teacher/workspace-metadata` | existing workspace revision; library/preferences/session only | PR 9 |
| Existing workflow endpoints | current upload, expiry, part size, verified parts, generation, receipt | PR 4 |

All new routes must use existing authorization, timestamp, content-length,
MIME, feedback, and video-size limits. Saved clip references contain either
`{asset_id}` or `{workflow_id,workflow_generation,attachment_token}`.
Never persist a browser IndexedDB job ID as a server media reference.

The error envelope is `{"error":{"code":"...","message":"..."}}`.
Shared errors: `CLIENT_UPDATE_REQUIRED`, `REVIEW_CONFLICT`,
`SOURCE_CHANGED`, `SUBMISSION_FINALIZED`, `STALE_DESTINATION`,
`PUBLICATION_PENDING`, `REVIEW_PUBLISHED`, `MEDIA_REFERENCE_INVALID`,
`MEDIA_NOT_READY`, `UPLOAD_EXPIRED`, `CONTENT_MISMATCH` and
`IDEMPOTENCY_KEY_REUSED`.

## Media integrity and legacy compatibility

The v2 request fingerprint includes the immutable manifest
`{version:1,part_size:10485760,total_size,sha256_parts}`.
Use `buildContentManifest` for 10 MiB-at-a-time hashing. PR 4 must verify
every accepted part against the corresponding lowercase SHA-256 before
acknowledgement. A mismatched same-size upload fails `CONTENT_MISMATCH`.
Existing maximum-media-size limits still apply.

Migration `0102_lifecycle_foundation.sql` adds lifecycle entities and
backfills all existing submissions as final, ready intents with their
original IDs and assets; published legacy submission/inbox reviews receive
published receipts. Existing review JSON, published flags, render version
and locks remain unchanged. Prior autosaved feedback never implies Done;
new edit revisions start at zero. Legacy direct asset references remain
valid. The existing `0101` media-workflow/destination-head tables still
represent private ordinary drafts: no separate draft table is created.

Existing `9999_microsoft_auth.sql` remains last in migration order.
`lifecycle_policy.active_protocol` is **2** on new installs, and migration
`0104_lifecycle_v2_default.sql` activates existing databases. Obsolete mutation
paths return `CLIENT_UPDATE_REQUIRED`; the schema rejects a protocol rollback.
Browser-folder/local editions must
continue their existing behavior.

## Acceptance and testing

For this content lifecycle release, do not add or run automated suites; follow
the owner manual acceptance record and syntax/build verification in the runbook.
The historical suite entrypoints are `npm run test:lifecycle` and
`npm run test:personal` (retained, not part of PRD 7 acceptance).
`tests/helpers/lifecycle-miniflare.mjs` provides a real D1 test database,
either fresh or seeded at the pre-0102 boundary. The contract fixture is
`tests/fixtures/lifecycle-v2.json`. No v2 endpoint should respond
successfully until PR 9 enables it. PRs 2–8 own feature-specific tests;
PR 9 owns end-to-end acceptance.
