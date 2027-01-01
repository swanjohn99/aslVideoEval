# Browser background activity

## Design

The Studio top bar replaces Settings with Activity; the existing account menu opens the same local video settings dialog. Activity is a non-modal anchored popup with clear text, keyboard dismissal and a mobile-width layout. The shared component observes sources, not task execution. It displays failures, warnings, active and waiting work, then collapsed recent completions. No automatic popup, playback interruption or server telemetry. Each row displays its stored last-report date and time in the device's timezone, not the popup-open time. Instructional media completion reports use the exact placement from the acknowledged document; stale instruction and preserved-work notices can be dismissed independently of their underlying work.

## Implementation stages

1. Studio entry point and shared source-independent UI. Observe the existing account-scoped media session snapshot and connectivity; do not duplicate its IndexedDB task queue. Expose the existing safe retry operations only for supported jobs. Persist recent activity events in account-scoped browser IndexedDB; prune resolved history after 24 hours. Activity errors must not break background work.
2. Integrate other worker producers (compression, export/import, workspace and comment synchronization) incrementally through a shared reporting interface; preserve contextual messages until parity is verified. A transient operation without a durable source must never promise restart or automatic recovery.
3. Extend the shared UI to Classes and Library once their source lifecycle is wired. No D1 tables or endpoints. Maintain one-way dependencies: sources and store -> activity model -> UI; no source imports the UI.

Test account isolation, offline status, retries, history pruning, keyboard dismissal and workspace stability. Existing server upload state and authorization remain unchanged.

## Attachment producer

Image preparation and attachment synchronization report through the account-scoped reporter. Stable attachment IDs identify staged upload failures; persistent terminal state belongs to the media record and prevents background retries after reload. Preparation errors direct users to reselect a file; terminal upload errors direct users to replace the attachment with a new copy. No Retry action is offered for immutable rejected bytes. A dismissed report does not discard media. Sign-in failures pause until a new session; transient failures report warnings. No new D1 or telemetry.
