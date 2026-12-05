# PR 1 Shared contracts and executable examples

## Outcome and ownership

Define protocol version 1 so PRs 2–6 can work independently. Own shared/classes-data/contracts.js, codec.js and model.js, tests/classes-data/contracts/, and tests/helpers/classes-data-contracts.js. Implement pure model validation, shared codecs, examples and in-memory provider doubles. This PR does not wire the running app.

## Logical model

Use UUIDs for new IDs and deterministic namespaced fixture IDs. Preserve identity across saves. Workspace fields are schema_version, teacher_id, revision, ordered classes and archive_catalog_revision. Each class contains id, revision, title, publication_state, timezone, deadline_time, starts_at, ends_at, tags, favorite and ordered units. Each unit contains id, title, publication_state, starts_at, ends_at and ordered items.

Each lesson/assignment has id, type, title, publication_state, rich-text description, asset_id and schedule metadata. A basic assignment also carries group_id, version, predecessor_id, due_at, grace_days, closes_at, close_origin and submission_student_ids. Preserve unknown supported assignment-type fields through the adapter without exercising specialized behavior. Reject arbitrary unknown top-level schema keys. Immutable version definitions and accepted activity remain separate from the editable tree. Membership is authoritative server state outside the teacher document.

Distinguish display version from definition_revision, the immutable hash of the instructional definition. Even an unlocked in-place edit changes definition_revision. Every synthetic event carries assignment_id, version, definition_revision, client_event_id and expected participation/policy revision. Accept only the definition currently eligible for that student. A loaded old prompt cannot submit to a changed definition merely because its ID stayed the same.

Arrays define authored order. Preserve the current label/favorite ownership rules. Distinguish an omitted action field from explicit null. Publication and published ancestors control reading. Current time and eligibility control participation. Future published bodies are visible to enrolled students. Private teacher/quiz fields and personal activity never enter shared views.

## Split storage representation

Present a logical JSON tree to callers. Store immutable canonical UTF-8 JSON documents, split into ordered raw-byte chunks of at most 1,000,000 bytes. GZIP each chunk independently and hash its raw bytes with SHA-256. An individual class, unit or description can cross chunks. A chunk is a transport fragment, not standalone JSON. Boundaries may bisect UTF-8 characters, so decoding joins verified byte streams with a streaming UTF-8 decoder.

A DocumentDescriptor contains doc_id, kind, raw_bytes, raw_sha256 and ordered ChunkDescriptors. A ChunkDescriptor contains ordinal, chunk_id, raw_bytes, gzip_bytes and raw_sha256. Chunk IDs are scoped to the teacher and content hash. A generation references separate working-class, archived-class, catalog and structural manifest documents. Catalogs/manifests split into pages of at most 256 references. The small mutable teacher head contains only revision, generation_id, manifest_root_id and archive_catalog_revision.

Also retain teacher-wide activity_epoch and policy_epoch on the head as conservative O(1) commit fences. Each accepted activity or relevant access/policy mutation increments them atomically. Class epochs remain useful for planning and diagnostics. This deliberately trades more internal retries for bounded atomic publication.

Every head/comparison response supplies a bounded root descriptor, including root hash and descriptor-page references, so a client can bootstrap without guessing chunk counts. GET /documents/:docId returns an authorized descriptor page of at most 256 chunk references and continuation descriptors. Continuations pin generation_id and document hash. Catalog pagination similarly pins generation and access revision. A changed authorization fails the request; a changed teacher head does not alter an immutable owner comparison.

Document identity and entity IDs survive page splitting. A generation head selects all immutable data for one saved workspace. Never mix pointers from two generations. Full logical snapshot saving may reuse identical chunks, but the frozen manifest describes the complete intended workspace. No client delta application or automatic merge is required.

Raw digest and raw length define chunk identity. GZIP bytes and lengths can vary by encoder. When raw content matches an existing chunk, reuse its server-stored encoding and return that descriptor. gzip_bytes is observed transport metadata and is excluded from logical request identity. Verify each supplied compressed stream against the same raw hash/length. Different compressed encodings of identical raw content must not cause SAVE_ID_REUSED.

## Public module ports

Pin the exact argument/result validators, serializable examples and asynchronous behavior in contracts.js. Factories inject dependencies. Pure model functions have no browser globals at import.

| Port | Input | Result |
|---|---|---|
| encodeDocument | async raw bytes | descriptor and async gzip chunks |
| decodeDocument | descriptor, chunk reader, limits | verified async raw bytes |
| validateClass | class record stream, context | normalized records or typed error |
| storage.readHead | actor | TeacherHead |
| storage.readDocument | actor, descriptor | verified async bytes |
| storage.readSave | actor, save_id | receipt, staging status or absent |
| storage.stageChunk | actor, save_id, chunk | immutable chunk receipt |
| storage.stageCandidate | actor, save_id, planned immutable generation records | inactive candidate ID |
| storage.sealCandidate | actor, candidate ID, expected hashes/counts/fences | server-verified sealed candidate |
| storage.readPlanningState | actor, affected IDs | head, class/policy fences, activity, clock |
| storage.commitPlan | actor, plan | CommitReceipt or FenceConflict |
| storage.acceptActivity | actor, ActivityCommand | original/new acceptance or typed conflict |
| storage.changeMembership | fixture admin, scoped MembershipCommand | policy revision and mutation receipt |
| save.planClass | base/submitted records, current state, save_id | planned records, retained IDs, view input |
| views.buildClassView | normalized records, access policy | public document records |
| storage.readAuthorizedViewState | actor, class or history identity, generation token | scoped descriptors, membership/publication, own overlay/history records |
| storage.readArchiveCatalog | actor, pinned generation and page descriptor | authorized title records and next descriptor |
| views.readStudentManifest | actor | access_revision, overlay_revision, class/view descriptors |
| views.readOverlay | actor, access_revision | own activity, eligibility and synthetic returned feedback |
| views.readHistory | actor, assignment_id, version | authorized original descriptor and own artifacts |
| browser.createWorkspaceStore | namespace and dependencies | hydrate, edit, freezeSave, acknowledge, discard |
| browser.createClassesAdapter | store and transport | load, edit, save, refresh, openComparison |

PR 1 supplies doubles for downstream ports and examples of pruned parent branches, version replacement, archived class and read-only comparison. Provider implementations run the same contract suite. PR 3 and PR 5 compose record streams to bound memory when one class is large.

## Wire contract

All endpoints are under /api/classes-data and authorize a server-authenticated actor. Never trust teacher_id or student_id from the payload as authority.

| Method and path | Purpose |
|---|---|
| GET /teacher/manifest | head revision/root, catalog revision and server_time |
| GET /teacher/generations/:generationId | owner-authorized pinned root descriptor for comparison reload |
| GET /documents/:docId/chunks/:ordinal | scoped immutable application/gzip bytes |
| GET /documents/:docId | bounded descriptor page for authorized immutable data |
| PUT /teacher/saves/:saveId/chunks/:chunkId | one bounded gzip chunk, hash and length metadata |
| POST /teacher/saves/:saveId/commit | finalize frozen descriptor and actions |
| GET /teacher/saves/:saveId | receipt, staged status or absent |
| GET /teacher/archives | authorized paged title/date/order catalog |
| GET /student/manifest | access/overlay revisions and authorized class/view heads |
| GET /student/classes/:classId | safe shared document after access check |
| GET /student/overlay | private eligibility, own events and synthetic returned feedback |
| PUT /student/preferences | explicit personal favorite/tag/workspace choices with preference revision |
| GET /student/history/:assignmentId/:version | authorized original and personal-history references |
| POST /test/activity | synthetic started/submitted event |
| POST /test/clock | fixture-admin clock advancement |
| POST /test/reconcile-archives | fixture-admin guarded archive transition |
| POST /test/membership | fixture-admin membership mutation with policy fencing |

CommitRequest fields are protocol_version, save_id, base_revision, reviewed_revision or null, root_descriptor, actions and request_hash. Hash canonical logical fields excluding request_hash and transport-only gzip_bytes metadata at every descriptor level. Descriptors bind actual raw bytes through their hashes. Actions record deliberate publish, close, delete and roster intentions. Invalid actions fail validation.

CommitReceipt fields are save_id, request_hash, committed_revision, generation_id, snapshot_root, reconciliations and accepted_at. Reconciliations carry code and stable entity IDs without personal response bodies. Replay returns the original receipt. Read the latest head separately before applying a recovered receipt.

Bound receipt metadata to 16 KB. reconciliations is either a bounded inline array or {result_descriptor} referencing paged immutable output. Result documents use the same owner-authorized chunk API and retention as the receipt. ActivityCommand contains client_event_id, class_id, assignment_id, version, definition_revision, kind and expected_policy_revision. Its acceptance DTO contains event_id, accepted_at, definition_revision and activity_epoch; identical retries return that DTO. MembershipCommand carries client_operation_id, class_id, student_id, active and expected_policy_revision. Its trusted admin scope is checked separately from body IDs.

Use {error:{code,message,entity_ids,current_revision,retryable}} with optional properties omitted. Pin 409 WORKSPACE_CHANGED, STATE_CHANGED, SAVE_ID_REUSED; 413 CHUNK_TOO_LARGE; 422 INVALID_DOCUMENT, INVALID_SCHEDULE, PROTECTED_DELETION; 403 FORBIDDEN; 503 RETRYABLE. Teacher conflicts include a read-only descriptor for the observed revision. Authorization errors cannot reveal another teacher's head.

Document IDs are locators. Authorize each descriptor and chunk request against its kind and relationship. Teacher workspace/archive/comparison data requires ownership. Shared class views require current membership and publication. Personal history returns only entitled artifacts and version references, never a teacher or whole-class document. After enrollment removal, own submitted work and returned feedback remain readable. Additional access to original instructional bodies after removal remains outside the initial personal-history grant.

For student projection descriptors/chunks, the requested document must be the current view selected by the committed class generation, or an explicitly entitled historical version. Enrollment alone does not authorize a stale projection containing a descendant later moved to Draft. Recheck this relationship per request, including 304.

storage.readAuthorizedViewState also returns the student's preference revision/values. storage.commitStudentPreferences validates that revision, updates private preferences atomically and returns the new revision. Teacher-owned label definitions and class favorites live in teacher generation data. The full catalog/overlay combination supplies dates, tag names, favorite state, replacement relationships and row/status fields consumed by current search/rendering.

## Completion evidence

Verify canonical hashes, UTF-8 split/reassembly, corrupt/truncated gzip, duplicate IDs, omitted/null commands, deeply nested input rejection and error examples. Publish the exact merged contract commit before parallel work starts. In-memory contracts establish interface behavior; actual D1 tests follow in PR 2.

### Shared instructional content and assessment variant

Lessons and assignments share the same instructional content fields: asset_id (stable media reference) and description (structured document with formatted text and embedded image/attachment/video asset IDs). The editable class JSON stores these definitions; actual files stay in media storage. Assignments add exactly one assessment object: type submission with response_mode, continuous_recording, timed_recording, time_limit_seconds and max_attempts; or type quiz with written_response_enabled and timestamped questions. The validator rejects mixed variants. Existing pre-variant definitions retain their original fields and hashes until explicitly migrated. New assessment changes participate in definition_revision and the existing replacement rules. Student projections allowlist public quiz fields and omit correct choices. The isolated preview only accepts synthetic asset references, not production uploads or playback.
