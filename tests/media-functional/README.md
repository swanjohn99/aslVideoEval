# Media lifecycle evidence for issue #416

These tests execute the production recorder, playback manager and cached player. They use generated media, isolated local pages and simulated Chromium devices. They do not contact a live service or use a physical camera/microphone.

## Prior coverage and exact gaps

- `tests/camera-recorder.test.js` already verifies pause timing and stop-while-paused with a fake MediaRecorder. R adds callback detachment, stale stop after disposal, fresh-take recovery and borrowed-track ownership assertions.
- `tests/playback-manager.test.js` already verifies authorization/cache decisions and URL lease reference counts. R adds repeated combined player/manager disposal with observable timer and subscription ownership, plus late transport completion after destruction.
- `tests/cached-player.test.js` uses a fake video element for loading, clearing, revocation, account change and retry. R adds real HTMLVideoElement decoding, seek events, browser decode errors and rendered Retry controls.
- `tests/shared-recorder-integration.test.js` mostly uses source assertions and extracted VM callbacks. R mounts the actual `recordCameraVideo` dialog and exercises its real controls with native MediaRecorder and fake devices.

## Assertions

| Layer / test | Observable result |
| --- | --- |
| Unit: disposed recorder callbacks | All MediaRecorder property handlers detached; a late old stop cannot finish the new take; only the new take completes. Borrowed tracks are not stopped by the primitive. |
| Unit: empty capture recovery | Empty capture invokes the real error path without completing; disposal permits a valid next take. |
| Unit: repeated disposal | Each mount acquires a URL, error listener and grant timer. Repeated destroy releases each lease, timer, invalidation callback and upstream subscription exactly once; disposed callbacks no longer fire. |
| Unit: late download | Destroy aborts the consumer; a late transport result cannot save bytes or install a source/URL. |
| Chromium: recorder Save/retake/close | Real dialog requests video without audio, records and stops; owned tracks end, native video plays and seeks. A failed Save retains the exact File and preview URL for explicit retry. Retake revokes the old preview; closing each mount releases URLs, elapsed intervals and beforeunload handlers. A fresh navigation has no stale dialog. |
| Chromium: failure and permission races | Camera denial exposes recovery; Record again reconnects. Closing an active recording or a dialog whose getUserMedia call is pending ends all owned tracks, removes the view and clears global resources. |
| Chromium: cached playback lifecycle | Rendered Retry recovers from a controlled transport error. Native decoding/play/seek work with generated WebM. Clear during a pending source transition prevents stale installation and persistence. A corrupt source triggers the real media error path and releases its URL; another valid source recovers. Repeated mount/destroy detaches the video error listener, clears source/URLs and unsubscribes the manager. |

The fixture first asserts live tracks, active preview URLs/listeners and an elapsed timer, so an always-empty resource counter cannot establish a passing cleanup result. Test waits use dataavailable, ended, seeked, track readiness and rendered states. There are no arbitrary sleeps or automatic test retries.

## Commands and integration

```powershell
npm ci
npx playwright install chromium
node --test tests/media-functional/*.test.js
```

The integration owner wires this command into the standalone **Media lifecycle (Chromium)** PR/merge-group job. Browser dependencies stay outside browserless acceptance. Existing check names, deployments and branch protection are not changed by R. Component PRs reference #416 without closing it.

Initial measured evidence on Node 24.20: unit **4/4 passed**, no skips, 605 ms; corrected native browser suite **3/3 passed**, no skips, 34.428 seconds. The first browser run exposed the fixture's own temporary decode listener remaining in its resource counter; the helper now removes that listener explicitly. This was not a production defect, and no application code changed.

Two copied-source adverse probes independently exited 1 with actual assertion failures: removing recorder callback detachment, and removing manager subscription release. Originals remained unchanged. These are deliberate test-effectiveness probes, not discovered application defects or a broad mutation score.

## Limits

Native coverage is Chromium only. Fake devices do not establish real hardware permission prompts, unplug behavior, audio quality, codec availability on Safari/Firefox, driver failure, mobile background restrictions or long recordings. Canvas-generated video is test-local; media bytes are not checked into Git. MediaRecorder's primitive borrows its stream; resource ownership is tested in the actual dialog that acquires it. Local transport/cache boundaries in playback tests are controlled in memory, so these cases do not prove server authorization, upload acceptance, IndexedDB/OPFS durability or a full Studio navigation journey. P owns the classroom/Studio journey; O owns browser storage recovery. The Slide Recorder and extension capture runtimes remain separate gaps.

## Final focused result

Final combined R command passed **7/7**, zero failures/skips/cancellations, in **67.858 seconds** under concurrent Windows filesystem load. The scoped Node-only unit coverage run passed4/4 (902ms):

| Loaded source only | Lines | Branches | Functions |
| --- | ---: | ---: | ---: |
| camera-recorder.js |92.31%|77.78%|66.67%|
| cached-player.js |61.84%|60.42%|50.00%|
| playback-manager.js |83.43%|54.94%|73.91%|

These percentages cover only imports exercised by R’s unit tests. They omit unexecuted files and all native Chromium execution; they are neither whole-application coverage nor the integration ratchet. L owns zero-inclusive base/head measurement. Focused lint scanned11 changed/untracked files with zero new findings, and staged diff check passed. Mandatory aggregate, quality fixtures, classroom and accessibility results are collected separately before publication.

Publication browser recheck (same source): media7/7 passed, zero skips (27.708s); existing classroom1/1 passed, zero skips (52.565s); accessibility1/1 passed, zero skips (54.962s). Accessibility retained the existing advisory empty-card contrast and brand/account label findings. The final aggregate and quality results are recorded below.


## Publication validation

| Command | Result | Wall time |
| --- | --- | ---: |
| `npm ci` and Chromium install | Passed at checkpoint; unchanged tree | Recorded separately |
| `npm run acceptance -- 83f461c40a274fa8c60091bada3d035b0f682008` | 120 baseline tests + all ten static scanners passed | 281.612s |
| `npm run test:quality` | 44/44 passed, zero skips | 75.262s |
| `node --test tests/media-functional/*.test.js` | 7/7 passed, zero skips | 28.205s |
| `npm run test:classroom:browser` | Existing classroom 1/1 passed, zero skips | 56.666s |
| `npm run test:quality:accessibility` | 1/1 passed, zero skips | 58.682s |
| `git diff --check` | Passed | — |

Dependency comparison reports zero new findings, retaining existing `ws` advisory 1251030 (high) and nested `semver` advisory 1253088 (moderate). The existing axe contrast/name findings remain advisory. No production build is affected by R test/documentation additions; combined build verification belongs to the integration owner.

To reproduce the two adverse probes, use a disposable source copy: remove `old.onstop = old.onerror = old.ondataavailable = null;` from camera-recorder.js, or remove the two upstream unsubscribe calls from playback-manager.js. Run `node --test tests/media-functional/lifecycle.test.js`; each probe exits1 with the corresponding resource-release assertion failure. Never apply these mutations to accepted application source.
