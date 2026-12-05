# PR 2 — isolated Classes Data storage

Source: [01-storage.md](https://github.com/swanjohn99/aslVideoEval/blob/optimize-idempotent-media-writes/docs/classes-data-prds/01-storage.md). Contract dependency: main commit `857e9371febe6f9d7ef0040ad4b29884516dd036`.

## Wiring

Instantiate `createClassesDataStorage(env)` from `index.js`. Only `env.CLASSES_DATA_DB` is accepted; no production DB fallback. Apply `migrations-classes-data/0001_isolated_storage.sql` **only** to the isolated experiment database. This PR does not change any deployed routes, application bindings, business rules, existing database migrations or package/workflow scripts.

All actor arguments must originate from isolated server authentication. A fixture admin must carry an authenticated `teacher_id` scope. The factory deliberately does not authenticate HTTP requests (PR 3/4/7 integration).

## Schema diagram

```mermaid
erDiagram
  TEACHER_HEADS ||--|| GENERATION_CANDIDATES : selects
  SAVE_STAGING ||--o{ GENERATION_CANDIDATES : binds
  SAVE_STAGING ||--o{ STAGING_CHUNKS : owns
  CHUNKS ||--o{ STAGING_CHUNKS : references
  GENERATION_CANDIDATES ||--o{ DOCUMENTS : prepares
  DOCUMENTS ||--o{ DOCUMENT_CHUNKS : contains
  CHUNKS ||--o{ DOCUMENT_CHUNKS : deduplicates
  DOCUMENTS ||--o{ DESCRIPTOR_PAGES : describes
  GENERATION_CANDIDATES ||--o{ DESCRIPTOR_PAGES : pins
  GENERATION_CANDIDATES ||--o{ GENERATION_CLASSES : maps
  GENERATION_CANDIDATES ||--o{ ARCHIVE_RECORDS : catalogs
  CLASS_INDEX ||--o{ CLASS_STATES : versions
  CLASS_STATES ||--o{ GENERATION_CLASSES : reused
  CLASS_STATES ||--o{ VERSION_STATES : selects
  CLASS_STATES ||--o| PROJECTION_STATES : publishes
  DOCUMENTS ||--o{ CLASS_STATES : body
  DOCUMENTS ||--o{ PROJECTION_STATES : public_view
  CLASS_INDEX ||--o{ MEMBERSHIPS : enrolls
  CLASS_INDEX ||--o{ ASSIGNMENT_VERSIONS : owns
  DOCUMENTS ||--o{ ASSIGNMENT_VERSIONS : definition
  ASSIGNMENT_VERSIONS ||--o{ VERSION_STATES : selects
  VERSION_STATES ||--o{ VERSION_ROSTERS : eligibility
  ASSIGNMENT_VERSIONS ||--o{ ACTIVITY : exact_class_and_definition
  ACTIVITY ||--o{ PERSONAL_HISTORY : accepted_event
  DOCUMENTS ||--o{ PERSONAL_HISTORY : optional_artifact
  SAVE_STAGING ||--o| SAVE_RECEIPTS : replay
  GENERATION_CANDIDATES ||--o{ SAVE_RECEIPTS : pins
```

Additional independent tables: private student preferences, membership operation receipts, singleton experiment clock/state, and ephemeral CHECK-constrained transition guards. All teacher-owned composite foreign keys carry teacher_id.

## Protocol and transaction boundaries

- Stream the one-shot candidate class envelope into canonical class JSON documents; independently gzip up to 1,000,000 raw bytes and persist the chunks immediately. Raw SHA-256 defines identity; server-stored gzip length is returned on retry. Separate linked descriptor and semantic pages are limited to 256 references.
- Candidate preparation validates class IDs, exact definition identity, publication ancestry, and staged document hashes. The trusted server can obtain its generated root/count using `readCandidate`; `stageReconciliations` prepares paged reconciliation records before sealing. Only sealed candidates can publish.
- A bounded D1 batch uses a CHECK guard to fence revision, teacher activity/policy epochs, fixture clock revision, effective time envelope, request identity and candidate state. It switches the head, commits the candidate, records the bounded receipt and removes the guard. No roster or class tree is rewritten at publication. An unchanged class generation can be reused. Class policy revisions combine an immutable generation component with a direct membership mutation counter.
- Activity acceptance joins the committed generation, exact class/assignment/definition, membership, roster, publication and time in SQL. The event and both epoch increments are atomic. Membership mutations and preference CAS are likewise transactional. The activity and membership APIs support replay.
- Student chunk reads reauthorize against the currently selected projection or the student's own history, not against mere possession of a document ID. Owner comparisons retain pinned immutable generations.
- Cleanup is intentionally conservative: expired saves/candidates are marked abandoned via state CAS, without physically deleting chunks or historical records. Committed data is retained for the experiment.

## Verification

```sh
npm ci
node --test tests/classes-data/storage/storage.test.js
```

The suite includes a SQLite structural adapter, Miniflare D1 provider, reused PR 1 provider contract suite, multichunk class/archive round trips, a >50-row roster save, guarded fault injection at each publication statement, replay, membership/clock/activity fences, and cleanup racing commit. No remote D1 test or deployment was performed. Local execution was unavailable in the connector-only implementation session; test results must be established before merge.

## Integration boundaries and follow-ups

- PR 3 supplies pure reconciliation/planning and the authoritative action time from its planning clock. The current candidate action_time is sampled from D1 at staging; the merged PR 1 candidate DTO does not carry the earlier action time. Pinning that exact earlier timestamp across planned document fields and SQL requires a coordinated contract/planner handoff.
- The baseline public projection is conservative and excludes opaque quiz/teacher metadata and assets. PR 4 owns complete public projection and multi-teacher student manifest/overlay orchestration. Archive title records are persisted separately; nested catalog presentation details and full overlay enrichment are downstream work.
- The storage suite's view adapter exercises the shared contract against the real storage ports, not a complete PR 4 implementation. Synthetic submitted activity produces an own-history marker; document-bearing returned feedback remains downstream.
- Physical cleanup is deliberately disabled; expired candidate rows and staged documents remain until a safe reference-aware GC is implemented.
- Large-document chunk payloads are streamed; descriptor metadata, per-record canonicalization, and planning activity DTOs are still materialized according to PR 1's interfaces. Provider CPU/subrequest budgets for very large workspaces require load testing in the isolated deployment.
