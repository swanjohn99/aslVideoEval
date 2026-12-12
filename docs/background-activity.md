# Browser background activity

## Design

The Studio top bar replaces Settings with Activity; the existing account menu opens the same local video settings dialog. Activity is a non-modal anchored popup with clear text, keyboard dismissal and a mobile-width layout. The shared component observes sources, not task execution. It displays failures, warnings, active and waiting work, then collapsed recent completions. No automatic popup, playback interruption or server telemetry.

## Implementation stages

1. Studio entry point and shared source-independent UI. Observe the existing account-scoped media session snapshot and connectivity; do not duplicate its IndexedDB task queue. Expose the existing safe retry operations only for supported jobs. Persist recent activity events in account-scoped browser IndexedDB; prune resolved history after 24 hours. Activity errors must not break background work.
2. Integrate other worker producers (compression, export/import, workspace and comment synchronization) incrementally through a shared reporting interface; preserve contextual messages until parity is verified. A transient operation without a durable source must never promise restart or automatic recovery.
3. Extend the shared UI to Classes and Library once their source lifecycle is wired. No D1 tables or endpoints. Maintain one-way dependencies: sources and store -> activity model -> UI; no source imports the UI.

Test account isolation, offline status, retries, history pruning, keyboard dismissal and workspace stability. Existing server upload state and authorization remain unchanged.
