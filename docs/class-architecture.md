# Class architecture — ClipResponse

**Scope:** Classes (the experimental, offline-first teacher workspace), with guidance for the eventual consolidation of the original Classes interface.  
**Baseline:** main after [PR #251](https://github.com/swanjohn99/aslVideoEval/pull/251) and [PR #252](https://github.com/swanjohn99/aslVideoEval/pull/252), commit `d2b478c`, December 5, 2026.

This document describes the logical architecture and implementation boundaries. It is intentionally not a second business-rule specification. [Business rules](business-rules.md) remain authoritative for expected product behavior. [Per-class storage](classes-per-class-storage.md) describes the persistence and wire protocol. Source code and executable tests are the primary technical reference. Distinguish implemented behavior from target architecture throughout this document.

## 1. Programming paradigm

ClipResponse uses modular JavaScript (ES modules), plain JSON-compatible objects, functions and factory-created components. It is not built on an object-oriented class hierarchy or a formal MVC framework.

The intended style is **composition with shared domain functions**, not mandatory JavaScript `class` / `extends` inheritance. Logical inheritance means that a specialized entity contains the common fields and reuses the common behavior of its base entity. Plain JSON survives serialization to IndexedDB, compressed workspace documents and network transport without reconstructing JavaScript prototypes.

The goals are DRY (one authoritative implementation of a rule), explicit data contracts, predictable local edits, and small modules whose names and dependencies explain their responsibilities. Do not duplicate functions merely because their callers operate on different node types. Retain separate code when behavior really differs.

## 2. Two different relationships: containment and specialization

Containment describes the actual tree that teachers edit:

```mermaid
flowchart TD
    W[Teacher workspace] --> C[Class]
    C --> U[Unit]
    U --> L[Lesson]
    U --> A[Assignment]
    A --> Q[Quiz assessment]
    A --> S[Submission assessment]
```

A teacher workspace has ordered classes; a class has ordered units; a unit has an ordered mixed collection of lessons and assignments. An assignment is not physically stored inside a lesson. Quiz and submission assessments are alternative inline definitions, not child rows in the Classes tree.

Specialization describes reuse of fields and behavior:

```mermaid
classDiagram
    TreeNode <|-- Class
    TreeNode <|-- Unit
    TreeNode <|-- Lesson
    Lesson <|-- Assignment
    Assignment *-- Assessment : exactly one variant
    Assessment <|-- Quiz
    Assessment <|-- Submission
    Lesson *-- Comment : instructional material
    Lesson ..> Discussion : independent thread
    Discussion *-- Comment
    Comment <|-- TextComment
    Comment <|-- VideoComment
    VideoComment --> MediaReference : video asset
    VideoComment *-- Comment : optional timed annotations
    Comment <|-- QuestionComment
    class TreeNode {
        id
        title
        publication_state
        starts_at
        ends_at
    }
    class Class {
        units
        timezone
        deadline_time
        tags
        favorite
    }
    class Unit {
        items
    }
    class Lesson {
        comments
    }
    class Assignment {
        grace_days
        closes_at
        assessment
        version
        definition_revision
    }
    class Quiz {
        written_response_enabled
    }
    class Submission {
        response_mode
        continuous_recording
        timed_recording
        time_limit_seconds
        max_attempts
    }
```

The class diagram is the agreed target conceptual model (December 10, 2026), not a claim that JavaScript subclasses exist or that the legacy prompt and quiz structures have already been migrated. The implementation uses shared fields, validators, functions and components. Both lesson and assignment are instructional-content nodes. Class membership is authoritative server state, not an editable class-roster field in the teacher JSON.

### Common capabilities

| Capability | Class | Unit | Lesson | Assignment |
|---|---|---|---|---|
| Stable identity, title, rename, edit, delete | Yes | Yes | Yes | Yes |
| Draft, publish, start/end schedule | Yes | Yes | Yes | Yes |
| Expand/collapse and ordered children | Yes | Yes | No | No |
| Publish All | Yes | Yes | No | No |
| Instructional video and formatted text | No | No | Yes | Yes |
| Common comment and timed annotation model | No | No | Yes | Yes |
| Public discussion | No | No | Optional | No |
| Quiz checkpoints, recording restrictions and version protection | No | No | No | Yes |
| Due date, grace, submission cutoff | No | No | No | Yes |

A shared node component and shared lifecycle engine are the target. Today, the common schedule renderer and editor are shared across all four types, but branch/leaf rendering and parts of lifecycle handling remain separate.

## 3. JSON-native domain model

The persisted workspace is a logical tree, not a table per logical entity. The example below illustrates the existing legacy schema, not the target instructional model; see the following section for the replacement. Stable IDs are independent of storage location. Arrays preserve authored order. The browser validates the full contract, including class revision, IDs, types, schedules, assignment versions and allowed fields.

```json
{
  "schema_version": 1,
  "teacher_id": "teacher:example",
  "revision": 1,
  "classes": [
    {
      "id": "class:asl",
      "revision": 1,
      "title": "ASL I",
      "publication_state": "draft",
      "starts_at": null,
      "ends_at": null,
      "timezone": "America/New_York",
      "deadline_time": "16:00",
      "tags": [],
      "favorite": false,
      "units": [
        {
          "id": "unit:one",
          "title": "Fingerspelling",
          "publication_state": "draft",
          "starts_at": null,
          "ends_at": null,
          "items": [
            {
              "id": "lesson:one",
              "type": "lesson",
              "title": "Introduction",
              "publication_state": "draft",
              "starts_at": null,
              "ends_at": null,
              "asset_id": "video:one",
              "description": {
                "type": "doc",
                "content": [
                  {
                    "type": "paragraph",
                    "content": [
                      {
                        "type": "text",
                        "text": "Practice these signs.",
                        "marks": [{"type": "bold"}]
                      }
                    ]
                  },
                  {"type": "image", "attrs": {"asset_id": "image:one"}},
                  {
                    "type": "attachment",
                    "attrs": {
                      "asset_id": "attachment:one",
                      "filename": "Practice sheet.pdf"
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    }
  ]
}
```

This example uses synthetic asset IDs. Real asset access is independently authorized. Dates are UTC epoch milliseconds or null, not date-only strings. Optional origin fields identify publication, scheduled times and manual closures.

### Common instructional content and comments (target)

Teacher timed evaluation: retain the original `makeFeedback()` entry shape (`id`, `start`, `end`, notes and `clips[]`, plus entry status) as optional `feedback[]` on each eligible teacher video comment. Student-video evaluations are stored separately from ordinary replies in the teacher-owned document keyed by target comment ID. Student projection excludes drafts and private notes and authorizes referenced published clips. Existing ordinary timestamped comments remain separate. Deliberate nonempty teacher evaluation saves reuse the existing assignment/student evaluation lock; opening the editor, viewing and passage of time do not set it. Quiz authoring is separate. The [Teacher Studio — Timestamped Evaluation](teacher-studio-timestamped-evaluation.md) specification defines the production UI reference, playback and acceptance criteria; PR #337 restored behavior and PR #341 restored the teacher timeline UI. Both Studio roles must reuse the same evaluation component and playback controller with an explicit read-only capability; students receive only authorized published entries. Student read-only integration now uses the shared evaluation component; authenticated browser verification remains pending. Ordinary comment markers stay separate.


Lessons and assignments use the same JSON-native comment contract, editors, player, timeline, media workflow and projection. The node contains an ordered instructional `comments[]` collection; the separate discussion collections reuse the same logical schema. Text comments carry rich-text bodies and embedded media references. Video comments carry an `asset_id` and can have zero or more timed comments (text, video, and, only for authorized assignment instruction videos, quiz questions). For example, a logical video comment in a lesson:

```json
{
  "id": "comment:video",
  "comment_kind": "video",
  "asset_id": "video:one",
  "status": "published",
  "timed_comments": [
    {
      "id": "comment:note",
      "comment_kind": "text",
      "timestamp": 12.5,
      "body": "Practice these signs."
    }
  ]
}
```

This is a conceptual JSON view, not a new wire contract. A flat list with stable parent IDs or separate single-writer BLOBs may represent the same logical relationship. Timed comments attach to the video **comment instance**, not globally to its asset ID, and preserve the author and permission boundary. A timed video reply can itself be annotated. Keep instructional material (including timed questions) in the version-protected definition; keep independent discussion, submissions and feedback in their existing writer-specific collections. Do not embed another user's mutable feedback in a teacher or student instruction/response BLOB merely to realize nesting.

Resolve common visibility and capabilities once and reuse them across teacher/student Studio, Library, projection and validation. A published item with published ancestors is visible even with no instructional content, before its start and after its end. Isolated draft/Library views are explicit exceptions to the ordinary published dataset. Assignment-only capabilities (quiz, submission restrictions, grace and version locking) are enforced by shared domain validation and server authorization, not just hidden UI controls. Lesson discussion may be public or private; assignment discussion is always private.

Media references are stable asset IDs, not signed URLs or raw binary data. Actual media belongs in R2 and downloaded media in the browser cache. Never store large binary files or base64 media in the class JSON merely to reference them. Preserve existing rich-text attachments and enforce ownership/access across nested comments. Upload tracking belongs to the media workflow/local upload queue, not the item.

**Migration boundary:** the existing item-level `description`, `asset_id`, derived `description_rich` / `instructions` / primary-video aliases, legacy `pending_job_id`, and synthetic `__prompt__` presentation are compatibility structures, not target model fields. Migrate actual text and video prompts losslessly to real instruction comments before removing these paths. Preserve old assignment versions, accepted submissions, original hashes, linked Library semantics, timestamp units, offline drafts, and media authorization. Do not regenerate locked definition hashes or remove old migration history as an incidental cleanup. Quiz and timed recording consumers must resolve the appropriate video comment rather than a standalone primary asset. The migration is not implemented by this documentation change.

### Assignment is a specialization of lesson

In addition to the common instructional fields, the assignment carries its due date, grace days, actual submission cutoff, roster for that version, group ID, version, predecessor ID and definition revision. The class and unit remain its ancestors.

The new assessment contract is a discriminated union: **one assessment object, one type**. New assignments default to a submission assessment in Draft. An assessment type change replaces the object, not merges two incompatible definitions.

Submission assessment example (the value of `assignment.assessment`):

```json
{
  "type": "submission",
  "response_mode": "both",
  "continuous_recording": true,
  "timed_recording": true,
  "time_limit_seconds": 120,
  "max_attempts": 3
}
```

- Response mode: `video`, `written`, or `both`.
- Continuous and time-limited recording are independent options for video responses; either, both or neither may be selected.
- Written-only responses cannot have video recording restrictions.
- Timed recording requires a positive integer time limit. Otherwise the limit is null. Null maximum attempts represents no configured limit.

Legacy quiz assessment example (an alternative value of the same field in the current implementation):

```json
{
  "type": "quiz",
  "written_response_enabled": true,
  "questions": [
    {
      "id": "question:one",
      "timestamp_ms": 15000,
      "type": "multiple_choice",
      "question": "What was signed?",
      "choices": ["Hello", "Goodbye", "Thanks"],
      "correct_choice": 0
    },
    {
      "id": "question:two",
      "timestamp_ms": 42000,
      "type": "written_response",
      "question": "Translate the sentence."
    }
  ]
}
```

Question IDs are unique, timestamps nonnegative and ordered, answer choices distinct, and the optional correct choice is a zero-based index. A published quiz must have an instructional video reference and at least one question (unlike an ordinary published lesson or submission assignment, which can be empty). Draft quizzes may be incomplete. The teacher's answer key must not be included in a future student projection; the former Classes projection is removed. Timestamp bounds against actual video duration and live quiz execution require the media/student integration.

In the target, general explanatory instructions for either assessment type are rich-text instruction comments. Quiz settings remain assessment configuration; question content belongs to timestamped question comments on the appropriate instructional video, not a second authoritative questions array. Preserve existing assessment question IDs, answers, version locks and checkpoint behavior during migration. Here “submission instructions” means the structured response policy, not ordinary lesson text. Do not allow a new assessment to coexist with legacy quiz/response fields or fields from the other variant. Existing legacy assessment definitions keep their original fields and hashes until deliberately migrated.

See [instructional-content.js](../shared/classes-data/instructional-content.js) and [model.js](../shared/classes-data/model.js) for exact validation.

## 4. MVC-inspired responsibility boundaries

MVC (Model–View–Controller) separates responsibilities; it is independent of whether code uses inheritance or composition. Classes is MVC-inspired, but also has an offline workspace adapter and a small opaque binary persistence layer.

```mermaid
flowchart TD
    V[View: tree rows and editors] --> C[Controller: explicit commands]
    C --> M[Local workspace model]
    M --> V
    M --> I[IndexedDB active & inactive stores]
    C --> S[Save / sync adapter]
    S --> W[Web Worker per-class gzip]
    W --> P[Worker revision check & binary persistence]
    P --> D[D1 class_blobs per-class teacher and student payloads]
    V --> R[Media service boundary]
    R --> O[R2 assets / local media cache]
```

The media service path is the intended integration boundary; actual R2 authoring and playback are not wired to the isolated Classes preview.

| Responsibility | Current code |
|---|---|
| Shared domain and record validation | [shared/classes-data/model.js](../shared/classes-data/model.js), [contracts.js](../shared/classes-data/contracts.js) |
| Instructional content and assessment variants | [shared/classes-data/instructional-content.js](../shared/classes-data/instructional-content.js) |
| Tree browser and schedule rendering | [web/class-browser.js](../web/class-browser.js), [web/schedule-summary.js](../web/schedule-summary.js) |
| Node settings dialog & Studio handoff | [web/classes-data/views/node-editor.js](../web/classes-data/views/node-editor.js) |
| Assignment response configuration | [web/classes-data/assessment-editor.js](../web/classes-data/assessment-editor.js) |
| Preview UI and controller orchestration | [web/classes-data/preview.js](../web/classes-data/preview.js) |
| Local commands and render-model transformations | [web/classes-data/render-model.js](../web/classes-data/render-model.js) |
| Workspace state, revision sync, and archival | [web/classes-data/classes-adapter.js](../web/classes-data/classes-adapter.js) |
| Local active/inactive persistence | [web/classes-data/workspace-store.js](../web/classes-data/workspace-store.js) |
| Offline shell registration and build | [web/classes-data/offline-shell.js](../web/classes-data/offline-shell.js), [scripts/classes-offline-build.mjs](../scripts/classes-offline-build.mjs) |
| Preview network transport and compression | [preview-transport.js](../web/classes-data/preview-transport.js), [workspace-compression-worker.js](../web/classes-data/workspace-compression-worker.js) |
| Server binary storage | [teacher-workspaces.js](../cloudflare/teacher-workspaces.js) |

### Dependency rules (target)

- Views render data and emit intentions. They should not make authoritative business-rule decisions or access storage directly.
- Controllers dispatch commands, coordinate workflows and surface errors. They should not reimplement domain rules.
- Domain functions operate on JSON-compatible data and injected inputs such as time. They should not manipulate the DOM, fetch resources or depend on D1 or R2.
- Persistence and transport implement storage, caching, serialization, conflicts and retries. They should not invent academic rules.
- Server authorization, membership, activity, protected-work checks and commit fences remain authoritative even when pure rules are shared with the browser.

The edit dialog is composed in [views/node-editor.js](../web/classes-data/views/node-editor.js): common details and schedule first, then class settings or shared instructional content, followed by assignment assessment and submission deadline (grace and cutoff). The shared schedule uses Due date rather than End date for assignments; the lower deadline section reflects that same control without duplicating it. Sections return changed patches to the existing controller in `preview.js`; no section calls persistence directly. Creation and pencil rename remain name-only. Real media and roster management remain disconnected in the staging preview. Outside the edit dialog, `preview.js` still combines view and controller code; `render-model.js` combines rendering projections and mutations. This is an incremental refactoring opportunity, not evidence of a completed MVC reorganization.

## 5. Shared schedule and lifecycle behavior

PR #250 changed publication to initialize an unset start timestamp only. PR #251 consolidated the date-range display and schedule field selection across class, unit, lesson and assignment. Publishing preserves a previously configured start, including a future date; Draft does not erase it. The underlying timestamp retains its time of day.

All four node types use the common lifecycle controls in Classes. `classesScheduleFields()` selects the same fields for the compact row and edit dialog, and `classesScheduleRange()` displays their calendar dates in the class timezone. Branch and leaf rows share `browserScheduleCell()`; expanded branches keep their date range visible. Classes, units and lessons display start to end; assignments display start to due date, not their submission cutoff. Date-only formatting does not change the stored timestamp. All four node types use `starts_at` and `ends_at` in the class document and student projection. For an assignment, `ends_at` is displayed as **Due date**; it is the same scheduled end field used by other nodes. `grace_days` and `closes_at` remain separate, representing the grace period and actual final submission cutoff. Existing class documents and local drafts with the old `due_at` field are normalized when read; subsequent saves contain only the common field. The previous due date is preserved, not replaced by the final submission cutoff.

Publication controls visibility through all ancestors. `shared/classes-data/scheduling.js` validates scheduled start/end boundaries recursively and supplies effective inherited windows to the browser and Worker. A lesson ends at its effective scheduled end; assignments use the effective due date plus grace, which may extend beyond the unit and class. A manual assignment closure can shorten that window. Teacher schedule edits preserve independently stored dates and recalculate affected derived submission cutoffs. The class save endpoint validates the incoming compressed schedule before accepting it, reusing the decoded teacher document for assignment-lock checks; no new D1 reads are needed. Follow the canonical business rules for the distinction between viewing and participating. Teacher Classes uses the shared grace-aware inactivity predicate for the Published/Inactive filters and the same effective participation windows for amber post-class-end warnings. Class and unit warning counts are derived from the cached class tree, including collapsed branches; a local schedule-boundary refresh recalculates the presentation without D1 requests.

Lifecycle commands now update the local tree. Protected student-work replacement and roster integration are not implemented by the Classes staging binary storage path; the original Classes implementation is unaffected.

## 6. Offline workspace, media and student state

1. A teacher edits a local working tree through explicit commands. Completed actions autosave the affected class; offline or failed saves preserve its local draft.
2. IndexedDB retains the working copy and unsaved draft. The adapter updates the view from local state. Editing one browser tab at a time and cross-device version checks avoid silent loss.
3. The browser validates, serializes and compresses each class independently. D1 stores per-class teacher and sanitized student payloads in `class_blobs`; see the per-class storage design for the protocol.
4. The Worker persists opaque compressed bytes in one atomic revision-guarded D1 batch. The browser accepts only a matching save ID and next revision. Conflicts retain local drafts until explicit discard and reload; there is no comparison or forced overwrite.
5. Student-facing documents are separately projected from published teacher content, with per-student access, eligibility and activity kept separate. Do not deliver the full private teacher workspace to students or merely hide answer keys in their UI.
6. In the intended media integration, binary files are saved locally first, uploaded asynchronously to R2 and resolved through authorized references. A common media service handles caching, upload state, retries, retention, deduplication and access. A text-only edit need not upload a media file. The current isolated preview accepts synthetic references only and does not implement this full upload/playback pipeline.

Assignment attempts, accepted student submissions, membership and teacher feedback are not editable properties of the teacher's instructional definition. They remain independently controlled records, referencing the assignment and version. `definition_revision` hashes instructional content and assessment fields; a meaningful change can require a new immutable definition. The planner preserves existing protected versions and creates a draft replacement when required. Old work remains attached to the original version.

See [Per-class storage](classes-per-class-storage.md) for protocol details and [business rules](business-rules.md) for conflict recovery, publication, archive access and replacements.

## 7. Further consolidation (not yet implemented)

Prioritize small behavior-preserving changes with tests rather than a wholesale rewrite or renaming files just to imitate MVC.

| Area | Target |
|---|---|
| Tree utilities | One reusable traversal/indexing API for node lookup, children, ancestors, descendants, copying, deletion and validation |
| Lifecycle | Shared deterministic publish, draft, close and schedule rules, parameterized by node capability |
| Availability | One domain policy for effective publication, reading, commenting and submitting; use it for projections and open-assignment counts |
| Tree UI | Common row, rename, edit, dates and actions; branch/leaf capabilities supply only genuinely different controls |
| Instructional UI | Keep lesson and assignment content shared; integrate existing production media, library and rich-text components through appropriate adapters |
| Assessment | Connect actual video-quiz and submission execution to validated definitions, without leaking answer keys or weakening version protection |
| Classes UI | Eventually share the same presentation with the original Classes route, using separate persistence adapters during transition |

Logical target modules may be organized into domain, views, controllers, services and persistence. Exact directories should follow actual responsibilities and existing repository conventions. Do not introduce class wrappers merely to achieve a diagram or create an additional architecture layer with no useful behavior.

## 8. Self-explanatory code and maintenance

Use descriptive domain names such as `publishNode`, `getEffectiveAvailability` or `createAssignmentReplacement` when adding or extracting corresponding functions. These are examples of naming, not claims that the functions currently exist. Keep each module's responsibility narrow and dependencies explicit. Write comments explaining why a non-obvious decision exists, especially offline conflict handling, data integrity and security boundaries.

The repository should be understandable from code, module names and tests without needing a separate detailed technical narrative for every feature. Keep this document as a concise architectural map, updating it when entity relationships or boundaries change. Do not duplicate the business-rules file or let diagrams override tests and actual contracts.

### Verification and current limits

- [PR #251](https://github.com/swanjohn99/aslVideoEval/pull/251) and [PR #252](https://github.com/swanjohn99/aslVideoEval/pull/252) are merged; their overlapping schedule/editor changes were reconciled.
- Regression tests: [classes-ui.test.js](../tests/classes-data/integration/classes-ui.test.js) and [instructional-content.test.js](../tests/classes-data/integration/instructional-content.test.js). The staging workflow includes both suites; execution and deployment had not been verified at this baseline.
- New assessment definitions are validated in both browser and server model code. Legacy definitions and their hashes are preserved; legacy assessment migration is not wired. Structured descriptions are edited in the common preview editor; unsupported legacy formats are retained.
- The preview remains isolated and synthetic. R2 upload/playback, full legacy editor/library integration, live student quiz execution and production migration are not completed by these PRs. No production database schema migration was introduced for the new assessment object.

## HTML-first node editor and configuration sections

The common class/unit/lesson/assignment edit dialog, class settings, roster member rows and assessment editor clone native HTML templates. The assessment template is shared with the Library and Studio. Existing section composition, create/rename behavior, validation, assignment replacement warning, roster removal confirmation and save ownership stay in the JavaScript controllers. Unused controls are removed from each clone so they cannot affect validation or receive focus. Each editor instance owns its form controls; radio group names remain unique. Schedule markup is intentionally migrated separately. No business-rule or storage changes.

## HTML-first scheduling controls

Classes clones native templates for the schedule section, assignment start clock, deadline summary, shared duration slider and calendar. Date inputs remain the same controller-owned fields. Calendar navigation, weekdays and close control are persistent during month changes; only generated day cells, boundary explanations, duration ticks and values change. The older standalone schedule editor shares the slider template; the separate legacy week-creation helper is unchanged. Existing UTC/timezone calculations, explicit/inherited dates, constraints, manual cutoffs, grace period and patch logic remain authoritative. No additional fetches or persistence changes.

## HTML-first Classes hierarchy (PR 6)

Teacher and student Classes clone a shared hierarchy partial for class/unit containers, expanded panels, branch and content rows, name controls, lifecycle and menu shells, cells, status badges and SVG icons. Existing rendering adapters still own record values, search matching, expansion, permissions, save warnings, commands and callbacks. Student outline retains its read-only presentation and Studio/export actions; the teacher decorator continues to move the original live controls into the final outline columns without duplicating handlers. No persistence or API changes. Row reconstruction is intentionally unchanged until PR 8.

## HTML-first Class organizer (PR 7)

The existing Classes search field is already static. Status/favorite filters, year navigation, date-range form, active-range clear control, tag filter headings/containers, favorite and association controls, and the shared sort header now clone native templates from `classes-organizer.html`. The organizer still binds account-specific selection, dynamic year/tag values, disabled states and focus restoration. Year navigation scrolls without changing filters; custom date ranges validate before applying. The existing serialized preference saves, retry behavior, teacher/student status rules and sort semantics are unchanged. No new requests or storage changes; incremental DOM reconciliation remains PR 8.


## Incremental Classes rendering (PR 8)

The teacher and student views now reuse mounted top-level class cards if their complete render inputs are equal. The comparison covers the course and its descendants, search match IDs and effective expansion, sort state, account/view, organizer tag/favorite state, edit permissions, connectivity, local save/conflict state and assignment activity. The student view also compares time-dependent item status labels at the same timestamp used for rendering. Exact JSON comparisons are intentionally conservative (not a hash or a revision-only check): changed or unserializable inputs rebuild the affected class with fresh callbacks. Removed or filtered-out cards are discarded, not retained in an off-screen cache. The sorted header and empty state are reconciled with the cards, and unchanged organizer toolbars skip reconstruction when their rendered values are identical. Existing active element and expander focus are preserved where possible; scroll is left to the browser's normal anchoring, with no forced scroll-to-top.

This first incremental rendering pass deliberately does not morph individual descendants inside a changed class: handlers capture parent context and schedule/permission dependencies, so rebuilding that class is safer. Data fetching, IndexedDB, D1, offline startup, workspace save, access control, and lifecycle contracts are unchanged. Exact comparisons have a CPU/memory cost proportional to the projected class data; no browser performance benchmark has been established. Future finer-grained rendering requires evidence that this boundary is insufficient.
