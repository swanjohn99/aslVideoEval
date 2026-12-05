# PR 6 Reproducible fixtures and measurements

## Outcome and ownership

Own scripts/classes-data/ and tests/classes-data/fixtures/. Depend on PR 1 and public ports only. PR 7 composes test app/routes and central commands. Commit deterministic generation recipes and small examples, keeping large SQLite/GZIP outputs and measurement logs outside Git.

The supplied ZIP SHA-256 is 94dfa7cc5d9e66723274e829a29413eb8ec160d76ccc3bdc3f1a5f523e7b8450. Ordinary generation reproduced 50 teachers, 3,000 students, 3,150 classes, 252,000 items and a 147,017,728-byte SQLite database. That validates the seed generator, not the application. Record the corrected generator version and fixture clock in each result.

## Repair supplied fixture assumptions

- Generate IANA class-local dates through existing calendar rules. The starter appends 05:00Z year-round.
- Include independent assignment windows that remain open or start after class end, grace/extension cases and manual closures. The starter caps all assignments at class end.
- Seed accepted events strictly before the exclusive cutoff. The reproduced starter has all 45,000 events at a cutoff, including 42,503 submitted/evaluated records.
- First-participation races start with no accepted activity. The original named race assignment already had seven records.
- Published future bodies are readable while participation stays closed. Replace the starter's no-future-units expectation. Test draft ancestors separately.
- Bind every activity kind to the correct authoritative class, version, student, membership, roster and clock. Import against the new composite constraints.
- Include real rich-text nesting and synthetic private attachment references. Opaque quiz/timed fields exercise round trip only, not specialized semantics.

## Size cases and loader

Provide deterministic normal/repetitive and high-entropy content, a single class spanning chunks, a growing archive, an oversized catalog and a UTF-8 text value crossing chunk boundaries. Include corrupt/truncated gzip, wrong hash, duplicate IDs and depth overflow. Large logical documents split and remain valid. Oversized individual transport chunks fail until split.

The starter stress manifest names valid/invalid compressed sizes without the actual files or a recipe. Supply both. Its hex exporter fails once one BLOB produces a 100,000-byte statement, below 50 KB of binary payload. Use binary prepared inserts or the authenticated staging API for representative loads.

A restartable loader records seed/version, table counts, chunk hashes and completion state. Retry interrupted loads idempotently. Verify explicit synthetic target identity, prepared parameter limits, checksums, foreign keys and row caps. Use URI-safe file paths. No real accounts, remote legacy D1 seed or actual video files.

## Comparable measurements

Use equal logical trees, published output, accounts, action sequences and clocks in separate baseline/experiment databases. A legacy path that hides future content changes the visible output; align the fixture or disclose the difference. Do not call a different UI workload an architecture speedup.

Measure cold/warm open, cached expand/search/filter/reorder, refresh, one/ten/fifty edits saved, archive search/open and split data. Add bounded cohorts of one/ten/fifty/one hundred clients, two stale teacher drafts and student activity on one affected class. Record only profiles actually run.

Collect D1 queries, read/write rows including indexes/triggers, request/response bytes, CPU where available, wall time, browser latency, errors/retries and storage footprint. Compression CPU requires platform telemetry because Worker clocks do not advance during uninterrupted execution. Coarse class epochs may retry for unrelated activity in that class; report it.

Separate seed costs, cold/warm caches and automatic freshness traffic. Run 30 steady-state repetitions where practical and report sample count, median/p95 and raw local artifacts. Start with small local loads, then bounded isolated staging. Stop on elevated errors or limits and report the failing profile.

## Completion and acceptance

Require regenerated integrity/hash manifests, restartable smoke imports, split round trips, valid synthetic eligibility and reproducible measurement commands. The owner evaluates the existing interface backed by the new provider and inspects database behavior. No fixed speed or savings target decides acceptance. Remote D1 and owner acceptance remain separate evidence from local SQLite passes.
