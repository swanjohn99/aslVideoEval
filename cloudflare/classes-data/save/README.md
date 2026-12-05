# PR 3 teacher save — draft handoff

Base: merged PR #234 (857e9371febe6f9d7ef0040ad4b29884516dd036).
Owned files: cloudflare/classes-data/save/ and tests/classes-data/save/.

Exports: createTeacherSave, planClass, readCommittedSnapshot; pure reconcileClass in planner.js.
The save factory injects storage, views, a verified staged snapshot reader and
candidate inspection. Storage is responsible for authoritative activity checks
and atomic generation publication. No route, migration, or existing UI is changed.

This is a fixture-scale first implementation, not production or full PRD completion.
Outstanding: a truly streaming record spool/manifest parser and unchanged-ref reuse;
storage contract amendments for verified staged roots, candidate metadata, view outputs,
large reconciliation staging, and retryable restaging; complete schedule/publish-all
semantics, initial membership-derived rosters, and explicit prior-submitter add-back;
archive command identity and paged manifest integration; deterministic barriers,
failure injection and real D1 concurrency evidence. The default reader caps individual
documents at 8 MB and collects class trees across the workspace; do not use on large data.
The provider projection is invoked and exhausted but not passed to storage (v1 candidate
shape has no projection field). The memory provider cannot restage a conflicting candidate
under the same save ID. The fixture staged reader in tests does not prove byte/hash checks.
No deployment, no production integration.

Test command: node --test tests/classes-data/contracts/*.test.js tests/classes-data/save/*.test.js
Tests added, execution not yet verified. Existing shared package/workflow files untouched.
