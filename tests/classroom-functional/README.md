# Classroom functional browser evidence

Run `node --test tests/classroom-functional-browser.test.js` after `npm ci` and `npx playwright install chromium`. The integration owner adds this file to `test:classroom:browser`, preserving the existing classroom journey and job name.

The test starts the unmodified local Worker with isolated D1/R2 state and synthetic teacher/student/classmate sessions. Classes, unit and assignment creation/publication, coupon enrollment, the existing-member Studio opening, Student Studio Add response/upload/Use video, Teacher Studio Add feedback/Done/Publish and Student Studio feedback review all use real rendered production controls. The video is generated from a canvas with native MediaRecorder; no camera, live account or staging resources are used. Accepted server state is read independently through authenticated HTTP routes; teacher feedback is never posted by a test-only adapter.

Assertions cover enrollment count after reopening an invitation, a published and remotely accepted video response, draft feedback and private-note exclusion from student bytes, explicit teacher publication, retained video/feedback after all contexts close, read-only authorized student feedback, classmate DOM and HTTP privacy, and teacher-only note preservation. Fresh contexts retain only authentication cookies, not the old IndexedDB or tabs. The supported submission here is an assignment video-comment thread, with its production timestamped evaluation contract.

## Explicit remaining gaps

Class-blob written responses have a server feedback endpoint, but no supported browser authoring panel: `syncWrittenReviewPanel` in app.js excludes class-blob assignments, and legacy written-review endpoint strings have no corresponding current Worker route. The existing classroom journey tests that written-response server feedback contract through HTTP. This new test does not pretend that contract has a rendered teacher editor, introduce a test-only adapter, or implement a new UI. Keep class-blob written-response teacher authoring as a P0 product gap requiring a separately scoped change.

These tests use Chromium and dev-only synthetic session creation, so they do not verify identity-provider sign-in screens, other browser engines, physical cameras or Deaf/older-teacher usability. The synthetic media tests do not replace real-device review. Mapped business rules remain independently subject to server authorization and retention checks.

## Test effectiveness

A disposable archived checkout was changed at the actual Worker `visibleEvaluations` decision from `return isTeacher?entries:...` to `return true?entries:...`. The otherwise unchanged full browser journey exited 1 at `ERR_ASSERTION: draft evaluation must not reach student bytes` (`true !== false`, 130.247 seconds under concurrent filesystem load). This is an authorization/publication projection failure, not a syntax, import, network or harness failure. The source checkout remained unchanged. Reproduction: archive the candidate into a disposable directory, install its locked dependencies, make that single decision change in `cloudflare/response-comment-blobs.js`, then run the focused browser command above; it must fail at the draft-byte assertion.

No blanket retries or arbitrary sleeps are used. The video submission awaits its actual authenticated POST result with an explicit upload-operation deadline, followed by the rendered published article. Synthetic video generation advances native animation frames and releases its stream tracks. Existing-member invitation handling observes the production Studio popup instead of assuming a nonexistent status message.

## Confirmed editor correction

A real Studio run exposed a metadata race: Add feedback opened a blank evaluation, then a loaded-metadata refresh reconciled that unsaved entry against accepted feedback and hid it because it was not yet saved. The controller regression failed before the correction at the blank-panel visibility assertion (16 passed / 1 failed); after the correction all 17 timestamped-evaluation tests passed, including a separate check that a genuinely removed saved entry still closes.

The minimal correction in `web/teacher-studio-evaluation.js` reuses the prior accepted entries to distinguish a saved selection from a newly opened blank draft. Metadata refresh preserves the new editable selection; loss of edit permission and removal of accepted feedback retain their existing fallback. No save, student lock, new UI or persistence mechanism is introduced. The full browser journey explicitly dispatches `loadedmetadata` after Add feedback and checks editor visibility before typing. It also compares fresh-session video bytes with the original upload, rather than only retaining an asset identifier.

The existing context-refresh block is isolated in one private helper because adding the necessary guard directly to the already complex `open` function raised its cyclomatic metric to 31. With that focused extraction, `open` measures 22 and the new helper measures 10; the unchanged Phase 2 comparison reports no new complexity findings. This is part of the regression correction, with no scanner suppression or threshold change.

## Final local validation

All checks below passed; tests reported zero failures, skips or cancellations. The final source includes the extracted refresh helper and deterministic metadata event.

| Command | Result | Wall runtime |
| --- | --- | --- |
| `npm ci` | 386 locked packages installed | 26 seconds |
| `npx playwright install chromium` | Passed | 16.767 seconds |
| `node --test tests/classroom-functional-browser.test.js tests/teacher-feedback-timestamp.test.js` | 18/18 passed | 88.854 seconds |
| `npm run test:classroom:browser` | Existing journey 1/1 passed | 61.959 seconds |
| `npm run test:quality:accessibility` | 1/1 passed; existing broader axe findings remain advisory | 45.749 seconds |
| `npm run acceptance -- 83f461c40a274fa8c60091bada3d035b0f682008` | 120 baseline tests and all ten static scanners passed | 409.156 seconds |
| `npm run test:quality` | 44/44 passed | 44.524 seconds |
| `npm run build:cloudflare` | Recorder TypeScript/Vite and complete static Worker build passed | 47.412 seconds |
| `git diff --check` | Passed | 0.177 seconds |

The current advisory union found no newly introduced or critical findings. Existing `ws` 8.21.0 high advisory 1251030 and dependency-cruiser's `semver` 7.8.1 moderate advisory 1253088 remain visible. No dependency upgrade or audit suppression was applied in P.
