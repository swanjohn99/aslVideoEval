# Permanent prototype workspace

See [docs/prototype-workflow.md](docs/prototype-workflow.md) for the full `prototype` branch workflow, preflight, and cycle rules.

Infrastructure: [#521](https://github.com/swanjohn99/aslVideoEval/issues/521)
and [#522](https://github.com/swanjohn99/aslVideoEval/issues/522).

Keep this single handover current on prototype; update only changed fields, using short notes and links instead of Git history or logs. The owner cycle workflow records the initial main SHA in its summary and immutable `prototype-base/<main-SHA>` tag. Copy that exact SHA here before exploratory changes.

- Issue / current objective: [#491](https://github.com/swanjohn99/aslVideoEval/issues/491) independent Library copies across Classes and Studio, including busy editors, reader visibility, account switching and Activity recovery. [#622](https://github.com/swanjohn99/aslVideoEval/issues/622) visual review narration across all runner modes in `scripts/browser-test-runner.mjs` and Wiki maintenance guidance in `docs/testing-strategy.md` and `docs/local-staging-browser-tests.md`; [#358](https://github.com/swanjohn99/aslVideoEval/issues/358) bounded-memory, seekable local archive video playback (range-backed SW stream + chunk LRU reader + OPFS/small-Blob fallbacks); [#359](https://github.com/swanjohn99/aslVideoEval/issues/359) archive media fingerprint sealing; [#621](https://github.com/swanjohn99/aslVideoEval/issues/621) local-first instructional Library ZIP import/export (fix focus-refresh drop, stage JSON & videos locally immediately, defer server commit until async media upload completes) + shared optional duplicate detection and same-type ZIP validation across all five libraries; [#626](https://github.com/swanjohn99/aslVideoEval/issues/626) desktop visual audit fixes across 1024–1920px (landing page styling, instructional/response library headers & inputs, Studio breadcrumb/composer/authoring layouts, Teacher & Student Classes responsive headers/menus/columns/node editors, and Welcome/popover/contrast polish); [#572](https://github.com/swanjohn99/aslVideoEval/issues/572) WCAG 2.2 AA accessibility audit baseline, VPAT 2.5 / Trusted Tester register (`docs/accessibility-audit-572.md`, `docs/accessibility-vpat-baseline.md`), shared dialog/quiz/label/focus/shortcut/contrast/target-size/reflow/alt-text fixes, and standalone Chromium behavioral suite (`tests/accessibility-wcag-audit.test.js`); [#366](https://github.com/swanjohn99/aslVideoEval/issues/366) bounded picture decoding (50 MiB / 60 MP input limits, header-sized resize decode, unsupported formats rejected before decode); [#634](https://github.com/swanjohn99/aslVideoEval/issues/634) Activity Dismiss immediately removes focused rows, updates header status, moves focus cleanly, and surfaces storage failures; [#629](https://github.com/swanjohn99/aslVideoEval/issues/629) fix Teacher feedback Save to Library no-op by reconciling stale inner/outer Response Library dialog presentation state, cleaning up failed opens, guarding pending local clips, and surfacing actionable blockers instead of silent returns; [#628](https://github.com/swanjohn99/aslVideoEval/issues/628) embedded Studio Back navigation fix (session-scoped history ownership, stale-entry replacement, and navigation-latch timeout recovery in `web/studio-authoring.js`); [#635](https://github.com/swanjohn99/aslVideoEval/issues/635) quiz authoring redesigned around the shared `#studio-evaluation-panel` sliding side panel (`Questions`, no feedback-library controls), assignment-only destructive `Quiz mode` toggle with confirmation both ways, and exact `Add Quick Question` button; [#368](https://github.com/swanjohn99/aslVideoEval/issues/368) discard attachments cancelled while IndexedDB staging is in flight so the queue never uploads them.
- Initial main SHA: `f354b82bc6ac311712202f8fa0651d0390a98bf1`
- Last synced main SHA: `31efc4dca3991c588c10ef389c69453dd5034d9a`
- Entry points: `web/classes-data/preview.js`, `web/studio-authoring-shell.js`, `web/studio-authoring-quiz.js`, `web/studio-question-controls.js`, `web/unit-discussion.js`, `web/class-organizer-ui.js`, `web/class-archive-format.js`, `web/archive-media-sw.js`, `web/class-archive-playback.js`, `web/class-archive-view.js`, `shared/classes-data/class-archive-integrity.js`, `cloudflare/class-archive-signing.js`, `cloudflare/class-archive.js`, `cloudflare/classes-data/routes.js`, `cloudflare/lms.js`, `web/class-archive-api.js`, `web/library-import-duplicates.js`, `web/teaching-library-transfer.js`, `web/classes-data/library-pending-media.js`, `web/classes-data/library-workspace.js`, `web/classes-data/library-catalog.js`, `web/classes-data/library-classes-controller.js`, `web/class-library-ui.js`, `web/teaching-library.js`, `web/library-page.js`, `web/cloud-portal.html`, `web/cloud-portal.css`, `web/welcome.html`, `web/welcome.css`, `web/welcome.js`, `web/teaching-library.css`, `web/searchable-breadcrumb.js`, `web/style.css`, `web/studio-authoring.css`, `web/unit-lesson-view.css`, `web/templates/studio-authoring.html`, `web/templates/authoring-assessment.html`, `web/classes.css`, `web/classes-workspace.css`, `web/image-optimization.js`, `shared/classes-data/rich-text-attachment.js`, `web/background-activity-ui.js`, `web/app.js`, `web/teacher-studio-evaluation.js`, `web/studio-workspace-responses.js`, `web/studio-authoring.js`, `web/attachment-upload-adapter.js`, `web/browser-media-store.js`.
- Existing implementation / reuse: #635 reuses the exact `#studio-evaluation-panel` sliding side panel (`web/teacher-studio-evaluation.js`, `web/templates/studio-feedback.html`), `#studio-panel-divider` layout/resize/auto-fit (`web/studio-layout.js`), `renderEvaluationMarkers` timestamp strip, `bindAssessmentQuizPanel` / `validateAssessment` (`web/studio-question-controls.js`, `shared/classes-data/instructional-content.js`), and shared `studio-authoring-shell.js` entry points across Classes and Libraries, adding `web/studio-authoring-quiz.js` to coordinate the destructive `Quiz mode` toggle and `Questions` panel mode without feedback-library controls. #621 uses the random-access reader in `web/library-zip.js` and a file-bound metadata check in `web/teaching-library-transfer.js` before editor, catalog or media work. Reuses fixed-stride AES-GCM archive chunk layout (`CHUNK_BYTES` in `shared/media-fingerprint.js`, `createReader`/`header`/`readArchiveMedia` in `web/class-archive-format.js`), module Service Worker registration pattern (`web/help-offline-sw.js`), `visibleAsset` (`cloudflare/lms.js`), `authorizedAttachment` (`cloudflare/rich-text-attachments.js`), `DIGEST_ALG`/`hashChunk` (`shared/media-fingerprint.js`), `ATTACHMENT_MAX_BYTES`/`isAttachmentId` (`shared/classes-data/rich-text-attachment.js`), `storage.saveVideo`/`storage.saveAttachment` (`web/cloudflare-storage.js`), and `library-workspace.js` durable outbox. #366 reuses `blobPictureReader` and the existing worker/client, adding `readPictureDimensions` beside `inspectAttachmentPicture` (no new module, so the existing Chromium worker test's served file list still covers it). #368 reuses `releasePhysical` reference counting in `web/browser-media-store.js` for `discardUnclaimedAttachment`; no new queue, schema or claim state.
- Temporary `PROTOTYPE(#issue):` shortcuts: None.
- Remaining work / blockers: #572 manual AT verification (NVDA, JAWS, VoiceOver) and ASL/timed-evaluation policy sign-off remain open; wire `tests/accessibility-wcag-audit.test.js` into `test:quality:accessibility` during `main` integration. Verify the #621 ZIP rejection matrix during integration. Metadata checks cannot verify unread media payloads. Deflate still buffers one decompressed entry. [#491 local verification](docs/functional-coverage-matrix.md#491-concurrent-additive-library-copies) passed 35 checks across #497, #499 and #501. Owner review remains open. Measure peak memory and verify seeking, cancellation, and offline playback on low-memory devices; re-run Prototype Quality Audit to confirm all suites pass on `prototype` before freeze/integration. #366: no new tests on prototype; at integration add huge-dimension, highly compressed, rotated JPEG, AVIF, malformed-header, over-limit and cancellation fixtures, and measure peak memory on a low-memory Chromebook (unmeasured; browsers may ignore resize hints, so the 60 MP limit is the real bound). #629: no new/edited tests on prototype; at integration add approved RED–GREEN regression coverage (shared with #630) for stale inner-visible/outer-closed recovery, failed open retry, pending local media guard, and reused-clip Save to Library. #628: verified with narrow Node and Chromium diagnostics (stale Forward/reopen, bounded history stack, nested recorder, metadata dialog, read-only, blocked guards); full multi-host Miniflare browser matrix across all Libraries and Classes deferred to #630 / Prototype Quality Audit. #368: no new tests on prototype; at integration add deterministic tests that pause `saveLocal`, cancel (editor and account), resume and trigger a queue scan/reload, asserting no upload, success activity or leftover record, and that shared bytes survive. Gaps are listed in [rich-text-attachments.md](docs/rich-text-attachments.md#staging-ownership-and-cancellation-368).
- Studio coverage (#547–#550): Reuse the embedded viewer and account-scoped playback for saved media and quizzes. Library picker Close and Escape dismiss refresh while Copy and Link remain guarded. Student Access restores focus after member refresh. Submission settings request confirmation before navigating away with edits or a pending write. See [verification and remaining hands-on checks](docs/functional-coverage-matrix.md#studio-viewers-recovery-and-dismissal-547550). Review browser coverage classification and rerun production acceptance before porting.
- Accepted prototype SHA: Not frozen.

Existing rollout, release verification and storage
are reused. No application data reset is authorized by ordinary deployment or
cycle refresh. See [deployment and recovery](docs/prototype-deployment.md).

For refresh, enter the exact accepted prototype SHA in `expected_sha` and the
merged integration PR head in `integrated_sha`. Confirm all work is resolved.
The owner workflow checks ancestry, PR acceptance and open PRs in both
directions, freezes an untagged matching head, verifies an archive and then
updates prototype. A previously reviewed `docs/prototype-integration.json`
on main remains usable with a frozen head and blank `integrated_sha`.
Never open a direct prototype-to-main PR.

### Catch up before starting work

In Actions → Owner prototype cycle → Run workflow, select `main`, choose
`sync` and leave the SHA field blank. This advances an unfrozen prototype
that has no commits outside main and no open pull requests to or from it.
An already current branch can request deployment again. Verify the separate
Deploy isolated prototype run before using the site.

If prototype has unique commits, review and preserve them. For accepted
work, follow the freeze, integration and refresh process above. A missing
record never causes refresh to switch to sync automatically.

### Session startup

On a PC or VM, run `npm run prototype:start` before editing in every session on
the exact local `prototype` branch. Configure that command as the session
startup step in managed prototype workspaces. For the first rollout, use
Owner prototype cycle → sync if the command is missing on an untouched branch.
Use Node 22 and Git 2.38+ with complete history. No npm install is needed.
For private GitHub access, expose a read-only pull request token through
`GH_TOKEN` or `GITHUB_TOKEN`. Git uses its usual credentials.

Start clean. Startup checks freeze tags and open PRs, fetches both tips,
incorporates remote prototype first, then main, and verifies both again.
Fast-forwards and clean merges stay local until publication. On conflicts,
preserve all work, resolve manually and rerun startup. A successful earlier
merge can remain local. Never reset, force push or use the session command
to replace the owner's freeze, integration or refresh steps.

Commit your changes, run `npm run preflight`, then `git push origin prototype`.
If either remote tip changes, rerun startup and preflight. Start again after
each push before further work. The session and successful candidate are
recorded under Git's private directory. The installed pre-push hook acts only
on updates targeting prototype. It rejects an unchecked HEAD, changed tips,
open PRs and frozen work. Existing hooks are preserved. If a hook manager is
in use, integrate the complete shell block from the `hook` constant in
`scripts/prototype-session.mjs` with an independent copy of the pre-push
input before retrying. To uninstall a standalone guard, remove only its own
unchanged pre-push file. These local safeguards cannot intercept direct
filesystem edits, bypassed hooks or remote writes outside this checkout.

For connector-only sessions, read the two live branch SHAs, check the
`prototype-accepted/<prototype SHA>` tag and incoming/outgoing open PRs, and
compare main as base with prototype as head. Require zero commits behind
before editing. If behind, use the owner sync above for untouched work or
the local startup path for divergence. Stop if any check is unavailable or
the branch is frozen. Repeat the checks before publication. If either SHA
changed, resynchronize and rebuild against the new tip. Use an expected-head
non-force update and the hosted validation trailer. Verify the hosted job
for that exact SHA separately from deployment.
