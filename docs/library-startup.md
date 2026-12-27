# Instructional Library startup · #654

The page still verifies identity, offline account and editor ownership before mounting, and defers background Classes reconciliation (`syncLibraryClasses`) until after mounting so it does not contend with initial Library reads. The controller reads entries and pending status from one local snapshot, publishes cached rows, then starts the normal authorized refresh. Only Refresh is disabled by synchronization. Editing still uses the existing mutation queue, revision checks and ownership lock. A failed cold load offers retry and leaves the grid uninitialized. A successful empty manifest can show an empty grid.

The workspace serializes gzip validation through one worker per active workspace, released after one idle second. A private cache compares the exact compressed bytes and revision for each ID, including same-revision media edits. Callers receive detached values. The cache holds up to 512 entries or an estimated 8 MB of compressed bytes plus UTF-16 JSON. Evictions can require new decoding. Reader snapshots use only accepted bytes. Catalog version, ordered IDs and pending state allow the controller to skip unchanged organizer work. The existing keyed row renderer handles changes.

Outbox commits remain ordered before the manifest, outside initial browsing. Downloads run four at a time (configurable 1–6), at most 1.8 MB compressed each. Validation retains the existing 10 MB expansion ceiling per document. A failed fetch aborts its siblings. Closing cancels manifest and document requests. The editor rechecks the watermark, outboxes and deletion fences inside one IndexedDB transaction for entries and metadata. Readers publish only complete validated snapshots. No media fetch, schema change or extra persistent index is needed for these fixtures.

## Reproduction

Run `node tests/library-refresh.mjs` for controlled revision, validation, deletion, isolation, draft race, concurrency and count checks. Run `node tests/library-startup.mjs` separately with the project's Playwright Chromium installed. Pass a directory containing the baseline web and shared trees as its argument to measure an older implementation without enforcing the new invariants. Neither command changes the prototype gate.

Observe performance entries using a PerformanceObserver for measure events before opening the page. Names start with `library.` and include account, ownership, class-sync, lock, authorize, storage, bytes, decode, outbox, manifest, download, organizer, render, usable, rows and refresh. Sum detail on bytes for logical compressed payload volume (working and accepted bytes, excluding duplicate outbox fields). Measures are cleared after dispatch. Timings overlap. Usable marks connected controls and rows, rows marks the next animation frame. No account, title, URL or content is recorded.

## Chromium measurements

Apple M3, Chromium 156.0.8078.4 headless, baseline 1bc94808. Three fresh account namespaces per cell. Times in ms are median / slowest, not population percentiles. The harness uses the real IndexedDB store, compression worker, templates and controller, polling every 5 ms through first row layout. It starts at authorized mount and excludes login, lifecycle, ownership and unrelated Classes sync. Simulated requests take 20 ms each, slow manifests and failing pending commits take 600 ms. Offline disables transport. One manifest online, zero offline. Cold download peak went from one to four. A further explicit warm refresh made one manifest request, zero downloads and zero decodes.

Each Unit contains eight lessons with 450-character descriptions. Five units occupy 1,292 compressed bytes and 60 occupy 15,588. Other warm fixtures use 60 empty Classes (6,760 bytes), Assignments (8,012) or Lessons (7,869). The editor warm path fell from 11 full reads to three, offline from seven to one. Browser heap readings were quantized and could not establish a peak. Background notification work can overlap samples, particularly around pending commits.

| Fixture, count, access, scenario | Before rows | After rows | After sync complete | Decodes before → after | Documents |
|---|---:|---:|---:|---:|---:|
| class 60 editor warm | 1736 / 2041 | 37 / 70 | 66 / 96 | 240 → 60 | 0 |
| assignment 60 editor warm | 1967 / 2146 | 31 / 35 | 59 / 63 | 240 → 60 | 0 |
| lesson 60 editor warm | 1624 / 1689 | 29 / 30 | 57 / 58 | 240 → 60 | 0 |
| unit 5 editor warm | 158 / 211 | 16 / 17 | 39 / 40 | 20 → 5 | 0 |
| unit 5 editor offline | 130 / 131 | 12 / 16 | 12 / 16 | 20 → 5 | 0 |
| unit 5 editor cold | 260 / 263 | 74 / 78 | 74 / 78 | 20 → 5 | 5 |
| unit 5 editor slow | 758 / 760 | 17 / 18 | 620 / 624 | 20 → 5 | 0 |
| unit 5 editor pending | 782 / 792 | 19 / 24 | 649 / 652 | 21 → 5 | 0 |
| unit 5 reader warm | 172 / 195 | 18 / 28 | 40 / 49 | 25 → 5 | 0 |
| unit 5 reader offline | 125 / 125 | 18 / 18 | 18 / 18 | 20 → 5 | 0 |
| unit 5 reader cold | 257 / 296 | 79 / 80 | 79 / 80 | 20 → 5 | 5 |
| unit 5 reader slow | 784 / 785 | 18 / 24 | 628 / 629 | 25 → 5 | 0 |
| unit 60 editor warm | 1447 / 1470 | 42 / 42 | 74 / 76 | 240 → 60 | 0 |
| unit 60 editor offline | 1380 / 1427 | 42 / 42 | 42 / 42 | 240 → 60 | 0 |
| unit 60 editor cold | 2893 / 2928 | 381 / 398 | 381 / 398 | 240 → 60 | 60 |
| unit 60 editor slow | 2040 / 2045 | 44 / 45 | 657 / 658 | 240 → 60 | 0 |
| unit 60 editor pending | 2158 / 2219 | 39 / 44 | 685 / 698 | 240 → 60 | 0 |
| unit 60 reader warm | 2312 / 2395 | 36 / 39 | 60 / 75 | 300 → 60 | 0 |
| unit 60 reader offline | 1552 / 1563 | 35 / 36 | 35 / 36 | 240 → 60 | 0 |
| unit 60 reader cold | 3098 / 3149 | 392 / 397 | 392 / 397 | 240 → 60 | 60 |
| unit 60 reader slow | 2675 / 2700 | 35 / 38 | 650 / 651 | 300 → 60 | 0 |

## Interface audit

The adjacent-surface probes time actual adapter calls using stub stores and a 100 ms simulated network wait. They isolate ordering and exclude page rendering, server processing and real account data.

| Interface | Observation | Action |
|---|---|---|
| Class Library | 240 worker decodes before first rows for 60 entries | Shared controller and workspace fix |
| Unit Library | 1,447 ms warm editor median, four catalog passes | Same fix, 42 ms |
| Lesson Library | 240 decodes on warm editor startup | Same fix, 60 decodes |
| Assignment Library | 240 decodes on warm editor startup | Same fix, 60 decodes |
| Classes | Offline editor adapter hydrated twice (`load()` → `fresh()`), first publish under 1 ms with empty store. Linked reconciliation also uses the Library reader. | Shared reader improvement; skipped redundant immediate re-hydration in `load()` → `fresh()` (`reads: 2 → 1`) while preserving pre-commit and explicit refresh checks. Follow-up A below |
| Teacher Studio | Online accepted-only class sync took 100 ms median with empty projection. Metadata prefetch overlaps. | Follow-up B below |
| Student Studio | Cached projection under 1 ms on empty store. Startup already uses local hydration and defers sync for cached accounts. | Preserve separate participation access checks |
| Teacher Response Library | 101 ms median for 60 feedback items through standalone metadata adapter. No instructional blob loop. | Preserve revision-bound metadata reads for mutations. Profile list requests separately if needed |

**Follow-up A.** Measure Classes with populated records, cross-tab writes and linked classes (the immediate `load()` → `fresh()` double hydration is now resolved; evaluate bounded concurrent class downloads on cold start if needed). Keep pre-commit freshness checks.

**Follow-up B.** Profile Teacher Studio deep links against real accepted-only classes. Evaluate local-first navigation with access revocation and inactive-class tests before changing selection or playback.

The bounded cache is additional memory. Full visible trees and staged compressed changes still scale with the catalog. Profile large, less compressible accounts on Chromebook hardware before considering a persisted search index. Live account delays, background sync contention, full multi-tab editing and end-to-end media recovery remain integration checks.
