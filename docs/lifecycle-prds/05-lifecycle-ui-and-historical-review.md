# PRD 5: Teacher/student controls and historical review UI

## Superseding migration decision

The user explicitly authorizes wiping existing project D1 data for this lifecycle rebuild. Prefer a clean D1 reset/reinitialization if it simplifies implementation. Preserving or backfilling old accounts, classes, submissions, feedback, labels, cutoffs, and history is not a release requirement. Existing migration/backfill code may remain, but do not add compatibility or reconstruction work solely to save disposable pre-reset data.

This authorization applies to the project D1 data reset, not unrelated databases, Git history, R2 bucket deletion, or browser-local files. Verify the configured target before executing a reset. This PRD update does not execute a reset. Once the new system accepts work, all runtime submission, closure, authorization, and retention guarantees still apply. Capability activation remains gated until implementation is ready.


Status: Planned.
Dependencies: [PRD 2](02-shared-lifecycle-backend.md), [PRD 3](03-ordinary-submission-and-drafts.md), [PRD 4](04-closure-quiz-review-and-evaluation.md).
Suggested branch: `codex/lifecycle-student-teacher-ui`.

## Objective

Make server lifecycle rules usable in Classes and Studio. Distinguish private drafts, locally pending commands, D1 acknowledgements, and media readiness. Expose authorized historical learning material with accurate expiry information.

## Teacher controls

- Present Publish, Change to draft, Schedule, Set to read-only, and Delete consistently for all four entity types.
- Publish All is recursive Publish with a descendant summary; preserve future schedules.
- Keep Schedule distinct from Publish. Show ordinary start/end and assignment due/grace/stored cutoff, including Infinity.
- Show manual early cutoff alongside unchanged academic due/grace metadata. Never recalculate cutoff during rendering.
- Preview parent-start effects and protected closures. Identify conflicting descendants on rejection and retain all edits.
- Preserve existing dirty forms, inline edits, recording, and feedback navigation protections. Stale revisions do not clear drafts.
- Soft-warn before evaluating a student while finite own cutoff remains open. Do not close everyone or delay evaluation.
- Use versioned replacements after participation; do not unlock authored content in place.

## Ordinary student flow

One Submit assignment action sends every required response. After acknowledgement, expose Resubmit only while server-authorized. Text autosave, file selection, and recorder Save remain drafts.

Provide accessible, distinct states:

1. Draft / changes not submitted.
2. Submission pending on this device, with no D1 acknowledgement.
3. Submitted - video synchronizing.
4. Submitted.
5. Locked/read-only with evaluation, closure, replacement, or publication reason.

Show accepted work separately from newer private edits. Accepted A stays visible while B is a draft. Retry preserves the original immutable command; Download preserves recovery. Text-only work must not require video UI or dummy media.

## Historical review

Offer ordinary original-material playback and assessment review within the assignment. Historical mode must not mount active quiz checkpoints, timers, retakes, or replacement upload controls.

Show original teacher video/text, own accepted responses, and published feedback. Quiz review additionally shows submitted answers and authorized corrections from the student-scoped endpoint. Distinguish ungraded subjective responses from wrong answers; timestamp links seek normally.

Non-submitters receive published post-closure original material without corrections. Prior submitters retain historical mode during an extension. Draft/deleted ancestors still deny online access through saved navigation.

## Media availability

Expose authorized server availability, expiry, exemption category, and local cache availability. Keep current configurable 60/90/180/365/730-day choices and instructional/library exemptions. Lifetime begins at media update, not playback, download, or feedback-text edit.

Distinguish available from server; available only on this device; and unavailable. Text/timestamps may survive byte expiry. Explain that another device cannot use this device's cache; promise no perpetual playback.

Preserve authorization for cache playback and bounded existing offline grants. Drafting/deletion stops new online access/grants but cannot remotely erase downloaded bytes.

## Integration

Consume shared server permissions and activation capabilities, not UI-only checks. Refresh on selection, Play, foreground/reconnect, mutations, and known date transitions rather than continuous polling. Scope drafts/pending snapshots by account, concrete assignment, and content revision.

Wire Classes and Studio together, preserve account/tab coordination and browser-folder behavior, and hide unfinished controls while inactive.

## Manual acceptance

- Complete text-only, video-only, and combined work in Classes/Studio.
- Save without Submit, reload, and compare teacher/student views.
- Submit with slow upload, close/reload browser, and recover accepted media.
- Edit after Submit: teacher sees old snapshot until explicit Resubmit.
- Reject schedule/closure conflict and confirm unsaved work remains.
- Compare closed/reopened quiz modes for submitters and non-submitters.
- Check expired uncached media versus authorized cache-only playback across devices.
- Check keyboard/screen-reader status, narrow layouts, dirty navigation, and browser-folder behavior.

## Completion and handoff

Every server state has accurate UI representation; local-only work is never called submitted. User performs manual testing; do not add/run automated suites. Review source and appropriate syntax/build checks, follow AGENTS.md for eligible commits/push, and hand off actual checks, remaining limitations, activation state, and next PR. Do not activate before PR 7.
