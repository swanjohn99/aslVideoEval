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
| `web/studio-media-intents.js` (and fallback in `web/teacher-studio-evaluation.js`) | Retained exception | **Kept (test-pinned)** | Referenced by existing tests `evaluation-media-recovery.test.js`, `evaluation-reconcile-preload.test.js`, and `evaluation-media-recovery.json`. Requires owner-approved existing-test edits at VPI to remove. |
| `web/comment-sync.js`, `web/media-sync-worker.js` (`commentPublication`), `web/lesson-content-editor.js`, `web/media-sync-ui.js` | Retained exceptions | **Kept (test/script-pinned)** | Referenced by existing tests (`comment-sync.test.js`, `media-sync-worker-client.test.js`, `background-activity.test.js`, `media-app-integration.test.js`, `rich-text-pending-save-guard.test.js`, etc.) and `package.json` `check:media:syntax`. |
| `web/teacher-feedback-controller.js` (`legacyStorage` migration) & `web/classes-data/instructional-media-sync.js` (`studio-media` intent recovery) | Active VPI migration shims | **Kept** | Covered by Phase 5 & Phase 6 tests and required to preserve existing production drafts/intents across VPI cutover. |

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
- **Pre-existing Phase 4 failures (unrelated to Phase 8, untouched per existing-test approval rules):**
  - 10 assertions across `studio-local-first-phase-4.test.js`, `studio-local-first-phase-4-followup.test.js`, and `studio-local-first-phase-4-corrective.test.js` fail with `Teachers cannot post standalone lesson comments. Reply to a student comment instead.` because #679 intentionally restricted teacher lesson comments to replies. Updating those existing Phase 4 tests requires explicit owner approval.

## 4. Browser-only verification checklist (not claimed from browserless tests)

Perform in real browsers (including Chromebook) at integration:
1. **Offline reload & cached shells:** Initialize `/classes`, `/library`, and `/studio` online, wait for SW control, close all tabs, and reopen offline with empty and populated caches (see `docs/studio-local-first-phase-7.md`).
2. **Cross-account real playback:** Submit a student assignment video offline, reload, reconnect, sync, then open the submission in a separate browser profile/account as the authorized teacher (no student-local media) and verify playback without `"Access to this video is no longer authorized."`; confirm unrelated account and revoked grant deny playback.
3. **Embedded Studio timed instructions:** Click the timed-instruction button in Classes and all four instructional Libraries offline, accept a recorded/uploaded video, verify immediate local card playback, reload, and verify background commit on reconnect.
4. **Protected assignments (#674):** Reopen a staged split replacement after reload via **Edit in Studio**, make a follow-up edit, reconnect after participation changes, and verify original assignment preservation and audience split.

## 5. Follow-up & policy notes

- **`CODEMAP.md` (#669):** Intentionally not modified in this commit because `scripts/deployment-policy.mjs` still rejects `CODEMAP.md` on prototype deploys until #669 lands on `main`.
- **#675:** *Create draft copy* action for all-students-submitted assignments remains open and out of scope.
