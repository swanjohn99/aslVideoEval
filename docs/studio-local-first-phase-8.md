# Studio Local-First Phase 8 — Cleanup, Audit & Verification (#682)

Starting `prototype` baseline: `7e746d87aa7afbca2cddebb2f4c33826a646eaac` (includes `origin/main` `37926a5b`).

## 1. Active-path audit and removal decisions

| Candidate | Current owner | Decision | Rationale |
| --- | --- | --- | --- |
| `web/assignment-draft-controls.js` | Superseded by `studio-authoring-editor.js` / `node-editor.js` | **Removed** | Zero production, test, or script callers. |
| `web/assignment-response-policy.js` | Superseded by `shared/classes-data/studio-policy.js` | **Removed** | Zero production, test, or script callers. |
| `web/ordinary-submission-contract.js` | Superseded by `student-response-store.js` & `cloudflare/response-comment-blobs.js` | **Removed** | Zero production, test, or script callers. |
| `web/student-class-preferences.js` | Superseded by `student-classes-view.js` & `shared/classes-data/class-projection.js` | **Removed** | Zero production, test, or script callers. |
| `enqueueComment` / `commentQueueAvailable` in `web/media-session.js` | Superseded by `comment-controller.js` and `teacher-feedback-controller.js` | **Removed** | Zero production or test callers. |
| `savePendingComposerVideo` foreground `awaitSynced` branch in `web/unit-discussion.js` | `unit-discussion.js` | **Removed** | Eliminated latent foreground upload wait; all canonical video intents accept locally. |
| `handleFeedbackButtonClick` embedded branch in `web/unit-discussion.js` | `unit-discussion.js` → `studio-authoring-shell.js` | **Fixed** | Wired `acceptVideo` (`onAcceptTimedInstructionVideo`) so clicking the embedded timed-instruction button uses Phase 6 local-first acceptance instead of falling back to `studioMediaIntents` / foreground `awaitSynced`. |
| `web/studio-media-intents.js` and the evaluation fallback | `unit-discussion.js` supplies `acceptVideo` for student feedback. Editable embedded instructions use `studio-authoring-shell.js`. | **Removed in #685** | File selection and recording use the same local acceptance callback. No second journal, foreground upload wait or evaluation retry button. |
| `web/comment-sync.js` and worker publication | `classes-data/comment-controller.js` owns lesson mutations. Assignment feedback belongs to `teacher-feedback-controller.js`, instructions to `classes-data/instructional-media-sync.js`. | **Removed in #685** | No current producer. Removed the worker publisher, retry RPC, broadcast channel, upload metadata, comment pin and activity branch. |
| `web/lesson-content-editor.js` | Studio authoring shell and discussion composer for instructions, `classes-data/response-inline-editor.js` for Response Library | **Removed in #685** | Only test imports and the syntax script remained. Removed editor-only CSS. |
| `web/media-sync-ui.js` | `media-session.js` snapshots and `background-activity.js` / `background-activity-ui.js` | **Removed in #685** | No live mount, including dynamic imports. Removed progress CSS and preserved player loading and retry styles. |

### Cutover evidence and remaining callers (#685)

Audited integrated prototype `27893c49` and main `46861cb7`. Main still contained older writers. The [last successful production promotion](https://github.com/swanjohn99/aslVideoEval/actions/runs/45073103793) at `bebf37bf` used `clipresponse:review-draft:v1:` keyed by review and source asset. It had no worker comment publication or `studio-media` journal. The [content-addressed cutover](../R2.md#clean-slate-deployment-and-single-runtime-contract) covers that earlier storage. Historical prototype data needs no migration. This cleanup performs no reset or deletion of stored data. Recheck the deployed revision if an intermediate main build is promoted before integration.

- Removed the Phase 5 v2 localStorage import, key scan and migration signatures. The Phase 5 store recovers accepted media and queued edits from IndexedDB. The separate synchronous `createReviewDraftStore` and controller API remain imported by `lifecycle-client.js`. Retire them only after its review, save and deferred Done callers move off that API. The lifecycle caller passes review/source IDs while the controller requires class/assignment/student IDs. This pre-existing mismatch is outside the Studio migration and is not evidence of a working v2 import.
- Removed Phase 6 recovery and pin release for historical `studio-media` instruction targets. Keep `instruction-media` acceptance, source matching, persisted tokens and domain pins while an interruption can separate media acceptance from the Classes or Library write. Keep shared `studioIntent` attachments while any domain needs that recovery. A successful upload alone cannot release a domain pin.
- `media-session.js` loads the worker client, which constructs the module worker via `new URL`. It still forwards `acceptMedia`, upload retry, discard and progress. The worker reports confirmed asset IDs. Domain controllers handle publication, authorization failures, conflicting revisions and replay. The discussion retry control still retries domain operations.
- Removed both retired imports from `studio-shell-assets.js`. Classes and Library generate their dependency lists at build time. The preload test builds both workers and verifies cache rotation. Phase 7 verifies the Studio shell against its actual imports and worker dependencies. Prototype deployment requires `package.json` to match reviewed main. The standalone `check:media:syntax` command on prototype still lists three removed files and cannot run as written. During main integration, carry over the script change from `0508404a` to replace `comment-sync.js`, `media-sync-ui.js` and `lesson-content-editor.js` with `classes-data/local-first-sync.js`, `teacher-studio-evaluation.js` and `classes-data/instructional-media-sync.js` respectively. Prototype preflight checks changed JavaScript directly.

### Coverage moved in #685

| Former dependency | Current checks under `tests/` |
| --- | --- |
| Evaluation journal | `functional-domain/evaluation-media-recovery.test.js`, `functional-sync/evaluation-reconcile-preload.test.js` and `red-green/evaluation-media-recovery.*` exercise local recording/upload, recovery and shell assets. Phase 5 covers private drafts, outbox replay, request identity, stale revisions and conflicts. Phase 6 scenario 21 retries an interrupted patch exactly once. |
| Worker-owned publication | `comment-sync.test.js` exercises captured reply targets, timestamp, retry, rejection and pin ownership. `media-sync-worker-client.test.js`, `background-activity.test.js` and the media session case in `functional-domain/vpi-prototype-coverage.test.js` cover RPC, activity and restored job identity. |
| Lesson editor and progress UI | `functional-domain/rich-text-pending-save-guard.test.js` and `red-green/367-block-host-save-pending-attachments.*` cover pending, failed and switched attachments. `local-first-video-interfaces`, `media-app-integration`, `playback-speed`, `teaching-rich-description` and `video-cache-playback` cover current recording, activity, editing, playback and permission paths. |

## 2. Classification of remaining foreground network waits

- **Kept by business requirement:**
  - Authentication & session verification (`/api/auth/status`, `lifecycle-app-gate.js` with bounded timeout fallback for cached offline shells).
  - Authorization & media grant checks (`/api/media/cached/:id/permission`, `visibleAsset`, `canReadAssignmentVideo`, `canReadCommentVideo`).
  - Timed-start / continuous recording evaluation start and submission locks (`uploadStudentVideo` with `evaluationAttemptId` in `web/app.js`).
  - Protected assignment participation checks (#674) when online; offline edits defer verification and revalidate online before commit, and locally staged split replacements short-circuit `readAssignmentParticipation` (`6c78a811`).
  - First-time cold downloads when local cache has no synced projection or no cached media blob.
- **Removed / non-blocking:**
  - Video acceptance in Studio (student submissions, lesson discussions, teacher general/timed feedback) and instructional authoring (Classes, all four instructional Libraries, timed instructions, Teacher Response Library) never waits on foreground R2 upload completion.

## 3. Browserless verification summary

- **Passing suites:**
  - `tests/studio-local-first-phase-8.test.js` (3/3 pass): removed legacy modules/paths, embedded Studio timed-instruction button `acceptVideo` wiring, and cross-account `canReadAssignmentVideo` authorization (student submission → teacher playback, published general & timed feedback → owning student playback, private draft denial, unrelated account denial, retired reference denial, soft-deleted class denial).
  - Phase 2 (`studio-local-first-phase-2.test.js`), Phase 3 (`studio-local-first-phase-3.test.js`, `studio-local-first-phase-3-followup.test.js`), Phase 5 (`studio-local-first-phase-5.test.js`, `studio-local-first-phase-5-corrective.test.js`), Phase 6 (`studio-local-first-phase-6.test.js`, `studio-local-first-phase-6-corrective.test.js`, `studio-local-first-phase-6-final.test.js`, `studio-local-first-phase-6-ui-permission.test.js`), and Phase 7 (`studio-local-first-phase-7.test.js`, `studio-local-first-phase-7-corrective.test.js`) all pass.
- **#685 follow-up:** The Phase 4 changes landed separately in #684 (`27893c49`). The focused Node 26 run passed 249 tests including those Phase 4 suites and the generated shell checks. The worker hydration case passed separately. The Response Library Chromium attachment check and rapid checks also passed. Node 22 cancelled four Phase 7 corrective cases after the stalled status test lost its event-loop handle. The wider VPI suite still has unrelated account, quiz and old Library failures. These results do not establish full PR acceptance.

## 4. Browser-only verification checklist (not claimed from browserless tests)

Perform in real browsers (including Chromebook) at integration:
1. **Offline reload & cached shells:** Initialize `/classes`, `/library`, and `/studio` online, wait for SW control, close all tabs, and reopen offline with empty and populated caches (see `docs/studio-local-first-phase-7.md`).
2. **Cross-account real playback:** Submit a student assignment video offline, reload, reconnect, sync, then open the submission in a separate browser profile/account as the authorized teacher (no student-local media) and verify playback without `"Access to this video is no longer authorized."`; confirm unrelated account and revoked grant deny playback.
3. **Embedded Studio timed instructions:** Click the timed-instruction button in Classes and all four instructional Libraries offline, accept a recorded/uploaded video, verify immediate local card playback, reload, and verify background commit on reconnect.
4. **Protected assignments (#674):** Reopen a staged split replacement after reload via **Edit in Studio**, make a follow-up edit, reconnect after participation changes, and verify original assignment preservation and audience split.

## 5. Follow-up & policy notes

- **`CODEMAP.md` (#669):** Intentionally not modified in this commit because `scripts/deployment-policy.mjs` still rejects `CODEMAP.md` on prototype deploys until #669 lands on `main`.
- **#675:** *Create draft copy* action for all-students-submitted assignments remains open and out of scope.
