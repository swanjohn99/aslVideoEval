# PR 2 Isolated storage and atomic generation publication

## Outcome and ownership

Implement the storage port under cloudflare/classes-data/storage/, migrations-classes-data/ and tests/classes-data/storage/. Depend on PR 1. Own every new migration. Use CLASSES_DATA_DB exclusively for experiment state, with no env.DB fallback. Authentication is scoped by the isolated deployment's synthetic accounts.

## Tables and constraints

All owned keys include teacher_id. Require non-null IDs, positive entity versions, nonnegative counters, explicit foreign keys and prepared bindings. The PR includes its final schema diagram.

| Table | Keys and required data |
|---|---|
| teacher_heads | teacher_id PK, revision, generation_id, manifest_root_id, archive_catalog_revision, activity_epoch, policy_epoch |
| documents | teacher/doc PK, kind, raw hash/length, chunk manifest root |
| chunks | teacher/chunk PK, gzip BLOB, raw/gzip lengths, raw hash |
| document_chunks | teacher/doc/ordinal PK, chunk reference |
| save_staging | teacher/save PK, bound request hash, state, creation/expiry |
| staging_chunks | teacher/save/chunk PK |
| class_index | teacher/class PK, stable identity, activity_epoch, policy_revision |
| generation_classes | teacher/generation/class PK, class_generation_id, indexed for generation/class lookup |
| class_states | teacher/class_generation PK, class_id, class_revision, dates, publication, archive partition |
| version_states | teacher/class_generation/assignment/version PK, definition_revision, state, effective window |
| memberships | teacher/class/student PK, active, revision |
| assignment_versions | teacher/assignment/version/definition_revision PK, class_id, group_id, definition document; active state/window selected by immutable class generation |
| version_rosters | teacher/class_generation/assignment/version/student PK, eligible, policy_revision |
| activity | teacher/event PK, student, class, assignment/version/definition_revision, kind, accepted_at |
| personal_history | teacher/student/artifact PK, assignment/version, accepted event reference, own submission or synthetic returned-feedback document |
| student_preferences | student/scope PK, revision, private labels/favorites/workspace selection |
| projection_states | teacher/class_generation PK, class_revision, view_revision, document_id |
| generation_candidates | teacher/candidate PK, save_id, manifest root/hash, expected counters, record counts, staging/sealed/committed state |
| save_receipts | teacher/save PK, request hash, revision, generation, result, accepted_at |
| transition_guards | token PK, valid CHECK(valid=1) |
| experiment_state | singleton, lifecycle_mode, writes_available, clock_mode, fixture_time, clock_revision |

Tie activity to its assignment version AND class with a composite foreign key. An accepted event validates active membership and current roster in its transaction. Activity inserts/changes/removals bump their class epoch atomically. Membership, roster and window changes bump the relevant policy revision. Clients never write counters directly. Accepted definition mutation fails. Index teacher/archive, student membership, affected assignment activity, receipt and manifest lookups. Relational rows support transactions; they are not an independently editable second class tree.

## Staging and publication

Chunk uploads stream-validate gzip, lengths and actual raw hashes. Identical raw-content retries succeed even when compressed bytes differ. Same ID/different raw content fails. Staging cannot change a head, view, eligibility or saved revision. Bind a save ID to one request hash before finalization. Unreferenced planned documents may be prepared ahead of commit.

One final D1 batch inserts a constraint guard, advances the teacher head to a sealed candidate generation, records candidate commitment, writes the receipt and deletes the guard. The pointer change activates all staged derived views, indexes, version states and rosters together. Any failed statement rolls back all publication. A zero-row UPDATE is not a rollback condition. Guard failure must violate CHECK. Avoid INSERT OR IGNORE hiding failed assertions.

Stage large derived index, version-state and roster sets under immutable class-generation keys before this batch. The teacher generation manifest references their exact class generations. Readers and activity validation resolve only the generation selected by the committed head. Staged versions can have foreign keys but cannot accept events before activation. Reuse unchanged class generations. The final batch publishes the root pointer, receipt and necessary bounded metadata; it does not rewrite one row per roster member or item. The teacher-wide epoch/policy guard bounds the final assertion even when many classes change. Test a logical save whose staged write set exceeds a normal single-batch budget and confirm that only its complete generation becomes visible.

Use indexed joins from teacher_heads through generation_classes to class_states, version_states, version_rosters and projection_states in the same read/acceptance statement or batch. Never find active eligibility by parsing the compressed root or selecting the latest staged row. generation_classes is itself staged in batches before publication. Reusing a class generation preserves its old immutable rows while the generation map selects it explicitly.

Only trusted server planning can seal a candidate after checking its complete generation map, descriptors, hashes, counts and policy snapshot. The final guard verifies that sealed candidate belongs to this teacher/save/request and that current head/counters/time still match. Sealed candidates reject further row changes. Cleanup and commit compete through candidate state CAS so referenced records cannot disappear during finalization.

Staging a roster or window row does not change active policy counters. Final activation increments teacher policy_epoch once if it changes active membership-derived eligibility, rosters or windows. Direct membership changes increment it in their own acceptance transaction. Student acceptance increments teacher activity_epoch together with the class epoch. These counters serialize active changes without publishing staged policy early.

Fence the planning teacher revision, affected class activity/policy revisions, relevant membership/roster changes, and test clock revision. Capture these fences BEFORE querying activity on the primary with ordered consistent reads, or use one transactional read batch. Reading activity first and a newer epoch afterward is unsafe.

Recheck time-dependent editability at transaction time. SQL derives effective real time and rejects a plan whose interval ended during compression. Store accepted_at consistently on the receipt. A fixture clock mutation bumps clock_revision. PR 3 can replan an activity/time conflict; teacher revision changes surface as user conflicts.

Sample trusted action_time from D1 before encoding planned publish/close timestamps. Use this same action_time in all document fields and generation-scoped window records. The final transaction derives accepted_at and verifies the action is still permitted at that time and that the clock revision is unchanged. Replan if a boundary was crossed. action_time records the server's planned action instant; accepted_at records acceptance. Neither comes from the browser clock. This avoids rewriting hashed documents with a different timestamp after finalization.

Reduce affected time checks to a compact valid_from/valid_until envelope on the sealed candidate, in addition to the fixture-clock revision. Large reconciliation results are staged paged documents referenced by the bounded receipt. Final publication size stays independent of the number of items changed. storage.acceptActivity and changeMembership own the authoritative transactional SQL and counter updates; PR 3 owns their command orchestration and pure policy planning.

## Splits, memory and retention

Use the PR 1 split documents for whole workspaces, catalogs, archives and individual large classes. Readers pin one immutable generation, so a head change during download cannot mix generations. Decode raw chunk bytes before parsing; transport chunk boundaries are independent from semantic records. PR 3's streaming semantic validator/planner handles classes larger than an in-memory parse budget. Avoid constructing a teacher's entire archive in Worker memory.

Use at most 1,000,000 raw bytes per chunk and reject compressed chunks at 1,800,000 bytes. Bounded inflation verifies advertised lengths. Bind BLOB bytes directly. Keep each statement within platform SQL/parameter limits and budget the final batch size before starting it.

Retain committed receipts and all referenced generations for the full experiment. No committed-generation GC or history UI is needed yet. A cleanup job may remove abandoned staging after 24 hours only when it proves no live head, receipt or finalization references it. Serialize cleanup with finalization so a save cannot publish deleted chunks.

Concurrent finalizations of the same save can both miss the initial receipt read. The unique receipt key and guarded publication choose one winner. The loser reloads that receipt and returns it for the same hash. A rejected batch never leaves a successful receipt. Do not erase or rewrite historical activity to match a newer roster.

## Completion evidence

Test multichunk class/archive round trips, generation-pinned reads, raw/gzip bounds, wrong-class activity, epoch/policy mutations, guarded rollback at each statement, receipt replay after a newer head, and cleanup racing finalization. Use SQLite for structure and Miniflare D1 for provider behavior. Report remote D1 observations separately. Validate storage and migration ports against PR 1 without editing peer modules.
