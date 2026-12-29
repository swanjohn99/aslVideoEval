# Permanent prototype workspace

See [docs/prototype-workflow.md](docs/prototype-workflow.md) for the full `prototype` branch workflow, preflight, and cycle rules.

Infrastructure: [#521](https://github.com/swanjohn99/aslVideoEval/issues/521)
and [#522](https://github.com/swanjohn99/aslVideoEval/issues/522).

Keep this single handover current on prototype; update only changed fields, using short notes and links instead of Git history or logs. The owner cycle workflow records the initial main SHA in its summary and immutable `prototype-base/<main-SHA>` tag. Copy that exact SHA here before exploratory changes.

- Issue / current objective: Publish draft ancestors and enforce editable paired class dates up to six calendar months. [#660](https://github.com/swanjohn99/aslVideoEval/issues/660) · class invitation enrollment confirmation; [#661](https://github.com/swanjohn99/aslVideoEval/issues/661) · centralize instructional tree permissions ([instructional-permissions.js](shared/classes-data/instructional-permissions.js)), enable **View in Studio** for materialized linked leaves in editable Classes, enforce parent-first **Detach** with inherited-lock indicators, and associate selected quiz instruction video with `assignment.asset_id`. · Follow-up to #549: fix false feedback recovery conflicts. · [#673](https://github.com/swanjohn99/aslVideoEval/issues/673) (follow-up to [#672](https://github.com/swanjohn99/aslVideoEval/issues/672), prerequisite to reconnecting deferred features) · prevent silent overwrite of newer student submissions and teacher feedback during offline recovery. · Studio Local-First Consolidation Phase 2: repair discussion controller and written composer draft wiring, and establish shared `local:<mediaId>` playback and pending-media resolution foundation ([docs/studio-local-first-phase-2.md](docs/studio-local-first-phase-2.md)). · Studio Local-First Consolidation Phase 3: local-first student submissions (immediate video acceptance & local playback, crash-safe `acceptMedia` intent recovery & pin protection, local-first `student-response-store` outbox, independent written drafts, truthful delivery status). · Studio Local-First Consolidation Phase 4: consolidated local-first sync primitives (`local-first-sync.js`), shared `domain-pending:` media pin retention, local-first lesson discussions in `comment-controller.js` & `unit-discussion.js` (immediate video comment acceptance, independent per-scope revision queues, optimistic projection, edit/delete, Saved Work discard), and server-side per-format student comment authorization. · [#674](https://github.com/swanjohn99/aslVideoEval/issues/674) · warn before editing started Classes assignments (**Edit** and **Edit in Studio**) and atomically split access without closing the original or interrupting participating students.
- Initial main SHA: 6a5798d43bf55338840d138d13719435fd500a20.
- Last synced main SHA: de70ffd6c9f8b8fa62d38f225736adeddb7f2423.
- Entry points: [instructional-permissions.js](shared/classes-data/instructional-permissions.js), [instructional-tree.js](web/classes-data/instructional-tree.js), [instructional-actions.js](web/classes-data/instructional-actions.js), [preview.js](web/classes-data/preview.js), [classes-authoring-source.js](web/classes-data/classes-authoring-source.js), [Library controller](web/classes-data/library-classes-controller.js), [class-library-ui.js](web/class-library-ui.js), [studio-authoring-shell.js](web/studio-authoring-shell.js), [studio-authoring-quiz.js](web/studio-authoring-quiz.js), [studio-question-controls.js](web/studio-question-controls.js). [Evaluation](web/teacher-studio-evaluation.js). #673: [student-response-store.js](web/classes-data/student-response-store.js), [teacher-feedback-controller.js](web/teacher-feedback-controller.js), [unit-discussion.js](web/unit-discussion.js), [response-comment-blobs.js](cloudflare/response-comment-blobs.js), [lms.js](cloudflare/lms.js). Phase 2–4 local-first student submissions & lesson discussions: [local-media.js](web/local-media.js), [local-first-sync.js](web/classes-data/local-first-sync.js), [browser-media-store.js](web/browser-media-store.js), [library-pending-media.js](web/classes-data/library-pending-media.js), [studio-draft-state.js](web/studio-draft-state.js), [comment-controller.js](web/classes-data/comment-controller.js), [cloudflare-storage.js](web/cloudflare-storage.js), [media-session.js](web/media-session.js), [student-response-store.js](web/classes-data/student-response-store.js), [unit-discussion.js](web/unit-discussion.js), [written-response.js](web/written-response.js), [saved-work.js](web/saved-work.js), [studio-policy.js](shared/classes-data/studio-policy.js), [response-comment-blobs.js](cloudflare/response-comment-blobs.js). #674: [assignment-split-policy.js](shared/classes-data/assignment-split-policy.js), [assignment-sync.js](cloudflare/assignment-sync.js), [class-blobs.js](cloudflare/class-blobs.js), [classes-adapter.js](web/classes-data/classes-adapter.js), [assignment-splits.js](web/classes-data/assignment-splits.js), [preview.js](web/classes-data/preview.js), [node-editor.js](web/classes-data/views/node-editor.js).
- Existing implementation / reuse: Classes previews descendant conflicts on Done and applies confirmed class or unit date resets within one patch. Class schedule validation is shared by the editor, workspace and class blob save. Unrelated saves retain legacy dates. Teacher Classes adds the resulting class status to restricted filters after additions and lifecycle edits, preserving All. #661 reuses `detachLinkInPlace`, the existing embedded read-only Studio viewer (`mountAuthoring` with `readOnly: true`), and removes duplicate `isDirectLink`/`isLinkedNode` predicates across `library-model.js`, `node-editor.js`, `render-model.js`, `classes-adapter.js`, `library-catalog.js`, `library-classes-controller.js`, and `class-library-ui.js`; quiz video fix preserves existing publication validation in `shared/classes-data/instructional-content.js`. Feedback recovery reuses the shared media journal and canonical JSON; checks only affected entry IDs, retains legitimate conflicts and server save guards. #673 persists `expected_student_revision` and causal `depends_on_request_id` in `student-response-store.js` (pausing conflicted chains into `review[]` for `saved-work.js`), checks persisted `baselineRevision` and exact `pendingRequest` payload/scope signatures in `teacher-feedback-controller.js`, and exposes `last_student_request_id`/`last_teacher_request_id` from `assignment_response_blobs` for reliable lost-ack receipt verification. Studio Phase 2 repairs `unit-discussion.js` → `cloudflare-storage.js` → `comment-controller.js` initialization (`resolveDiscussionCommentController`), aligns `unit-discussion.js` with `studio-draft-state.js` (including attachment-only `rich_text` drafts, `studentId` isolation, `assignmentVersion`, timestamp conversion, and preserving written drafts across video acceptance), and extracts `web/local-media.js` from `library-pending-media.js` for immediate `local:<mediaId>` playback, non-blocking pending-media checks, and missed-notification recovery over existing `still-media-*` events. Studio Phase 3 extends `createPendingMediaResolver` to distinguish uploading/failed/unavailable states while preserving Library behavior, protects `student-submission:` pins from `evictDisposableMedia({allowCompleted: true})` with atomic `releaseDraftAttachment`, makes `student-response-store.js` local-first with per-assignment independent flushing, `subscribePendingMediaSync`, startup `recover()` over `acceptMedia` `studioIntent`s, and Activity reporting, and wires immediate crash-safe video acceptance (`acceptStudentVideoSubmission`, preserving original request/comment/video-instance/media/journal identity across store-write retries and constructing canonical `scope: 'class'` owners via `buildStudioRecordOwner`) and truthful delivery statuses (`resolveStudentSubmissionDeliveryState`) in `unit-discussion.js`, `written-response.js`, and `saved-work.js` (with confirmed explicit discard of preserved review items releasing media pins). Studio Phase 4 extracts shared local-first primitives into `web/classes-data/local-first-sync.js` (`createStableOperationId`, `buildStudioRecordOwner`, `acceptStudioVideoMedia`, `recoverStudioMediaIntents`, `releaseMediaAttachmentIfUnused`, `resolveQueuedEntryMedia`, `applyCommentOperations`, `computeQueuedRevisionLink`, `advanceRevisionedQueue`, `detectLostAcknowledgement`, `partitionConflictedChain`, `resolveCommentDeliveryState`), adapts `student-response-store.js` and `unit-discussion.js` to reuse them, replaces hardcoded pin checks in `browser-media-store.js` with shared `DOMAIN_MEDIA_PIN_PREFIX` (`domain-pending:`) + `isProtectedDomainPin`, extends `comment-controller.js` with per-scope (`teacher`, `student:<id>`, `replies:<id>`) revision-safe outbox queues, optimistic local projections, lost-ack receipt verification, `lesson-comment` intent recovery, and Saved Work discard, wires immediate local video acceptance (`acceptLessonVideoComment`) and local-first edit/delete/replies in `unit-discussion.js` and `saved-work.js`, and fixes per-format student comment authorization in `studio-policy.js` and `cloudflare/response-comment-blobs.js` (`verifyStudentCommentParticipation` / `assertStudentCommentFormatPermissions`) while exposing author-scoped `last_*_request_id` receipts. #674 shares `partitionAssignmentAudience` and `isAssignmentOpenForSplit` in `shared/classes-data/assignment-split-policy.js` across Library splits, direct Classes splits, and server validation; extends `loadParticipation`, `validateSync` (`direct_split`), `syncGuard`, and `accessStatements` in `cloudflare/assignment-sync.js` and guards unlinked in-place protected edits in `cloudflare/class-blobs.js`; reuses `freezeLibrarySync` / `editAndCommitClass` in `web/classes-data/classes-adapter.js` for atomic splits with `SPLIT_CONFLICT` retry and `protectedContentChanged` at save. Assignment video authorization adds `canReadAssignmentVideo` in `response-comment-blobs.js` (wired into `visibleAsset` in `lms.js`), reusing `media_references` (`assignment_response` and `assignment_published_feedback`), `collectRecordAssetIds(..., {publishedOnly: true})`, and `authorizeThreadReader` (without requiring a `lesson_student_comment_blobs` row) to authorize both teacher playback of published student submissions and student playback of published teacher feedback across download and cached-permission routes.
- Temporary `PROTOTYPE(#issue):` shortcuts: None yet.
- Remaining work / blockers: Reconcile the old expectation that unit Publish All leaves the class start blank in tests/classes-data/integration/classes-ui.test.js at integration. #661: existing tests `tests/red-green/viewer-linked-547.test.js` (line 14) and `tests/functional-domain/classes-readonly-view-in-studio.test.js` (line 55) assert that `resolveClassesAuthoringSource` rejects linked or archived-class leaves in an editable tab; #661 intentionally resolves them with `readOnly: true` for **View in Studio**, so those two assertions require explicit owner approval to adapt at integration. Standalone fast tests in `tests/classes-data/integration/instructional-permissions.test.js` and `tests/classes-data/integration/quiz-video-association.test.js` pass; representative browser acceptance scenarios await the full Prototype Quality Audit. Evaluation recovery: full quality audit to verify idle stale snapshots, unrelated edits, key ordering, text-only conflict and true same-entry conflict; existing tests unchanged. Phase 5+ local-first consolidation: teacher feedback persistence rewrite (Phase 5), instructions & Libraries (Phase 6), and cached loading / offline startup (Phase 7) remain for subsequent sessions. #674: existing tests expecting direct replacement to close the original (`tests/functional-sync/authoring-quizzes-protection.test.js`, `tests/red-green/studio-authoring-quizzes-cutover.test.js`) remain untouched and will need owner-approved adaptation at integration.
- Accepted prototype SHA: Not frozen.

No exploration has started. Existing rollout, release verification and storage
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
