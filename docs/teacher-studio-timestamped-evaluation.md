# Teacher Studio — Timestamped Evaluation

This is the authoritative feature specification for Teacher Studio's Add feedback workflow on an individual video comment. The November 22, 2026 production implementation ([source revision](https://github.com/swanjohn99/aslVideoEval/tree/bebf37bfe90d64fcfea40d4093d520a4073b667a)) is the visual and interaction reference, not the persistence or permission model. [Business rules](business-rules.md#instructional-content-and-assessment) and [comment blob architecture](student-response-and-lesson-comment-blobs.md) govern authorization, locking, and storage.

## Scope and terminology

- **Teacher timed evaluation:** timestamped text, private instructor note, and/or an attached signed video on a specific video instance. This is independent of ordinary timestamped comments and replies, and must not appear as an ordinary comment/reply in the discussion list.
- The same evaluation editor can author timed instructions on an eligible teacher-owned instructional video (label the action Add timed instruction where appropriate). Respect the existing instruction edit permissions and assignment definition lock. Quiz authoring is a separate feature, and lessons cannot have quizzes.
- Keep student-authored timestamped comments, their UI, and the Student Studio workflow unchanged in this restoration. This specification does not authorize replacing their dot markers or their existing playback controls.
- The teacher's deliberate Review done action is independent of timed evaluation editing, publication, and submission locks.

## Teacher UI — production reference and target

The following is the intended teacher evaluation UI, including visual parity work not yet completed in the current Studio. Do not mark it implemented solely because the older HTML or CSS is present in the repository.

### Main video and feedback timeline

- In evaluation mode, show current time and duration above the full-width seeker, with 0.01-second seek precision. Immediately below the seeker, display the teacher feedback timestamps as compact, clickable rectangular buttons in chronological order; allow wrapping on narrow widths. The playback controls follow this row.
- Label each button with the original video's MM:SS timestamp (or start–end if the existing entry spans a range). Do not render evaluation timestamps as dots, diamonds, or proportionally positioned markers. A dense set of feedback timestamps must remain readable and selectable.
- The selected evaluation button has a warm/amber border and text (`aria-pressed`). A timestamp at which playback has automatically paused has a distinct solid warm/amber highlight (`aria-current`); clear this playback highlight on resume or seek away. Selection and playback pause are separate states.
- Show saved draft/published entries and nonempty local edits in the timeline without duplicating them. Indicate draft/unsaved status without replacing the timestamp label. A blank new entry must not create a persistent timestamp button.
- Clicking a timestamp seeks to the corresponding video time, pauses playback, and opens the appropriate evaluation. Switching timestamps preserves unfinished feedback locally rather than asking to discard it.
- Keep ordinary student/comment markers separate, using their existing rendering and interactions. If a teacher video view contains both kinds, use distinct rows so evaluation buttons cannot be confused with ordinary comments.
- Restore the production transport appearance for the evaluation mode: backward, play/pause, forward, speed, full screen and **Add feedback** with visible shortcut **M**. Preserve current supported video download and other Studio controls. Use the existing shortcut preferences/defaults where applicable (M add feedback, R record, F library, P/N previous/next); shortcuts do not fire while typing or in a modal.

### Evaluation side panel

- Use the existing resizable Studio side column, honoring its left/right placement, width and stacked mobile layout. Show a dedicated evaluation surface while reviewing; closing it restores the discussion, without changing the video selection. Do not add a second splitter or discard the current layout preferences.
- Match the original production editor layout: close control, Feedback at (editable seconds, two decimals, within video duration), Upload / Record / Add from Library, attached clip preview and title, Remove clip, Text feedback, collapsible Private instructor note, and the bottom action row (Done, Save to Library when a clip exists, Remove Feedback, and the current per-entry Publish action).
- Do not repeat the timeline buttons or Add feedback button inside the side panel. The main video transport is their single home.
- Keep the written note visible in the side panel. If an older entry contains a separate clip subtitle, display it when present and distinct from the note. Do not introduce an on-video subtitle overlay as part of this restoration.
- Removing the clip keeps the written feedback and does not delete a Library asset. Remove Feedback removes the entry itself with confirmation. Use the current semantic theme tokens and accessible focus/active states rather than hardcoding the old dark palette.

## Editing and playback

- Only an explicit Add feedback action creates a local draft and pauses at the current playhead. Ordinary Play/Pause does not create feedback or lock submissions. Focus the text field after creating a draft. Keep its timestamp anchored unless the teacher edits the timestamp explicitly.
- Done saves a nonempty new/changed entry using the current draft/published state, closes the editor, and resumes the main video after success. A new blank Done simply closes and resumes; it makes no evaluation save, creates no timestamp, and triggers no submission lock. Failed saves retain the current work; do not resume as though the save succeeded.
- Switching between timestamps in the same video retains unsaved edits locally until explicitly saved. The current implementation uses in-memory staging, not the retired IndexedDB review lifecycle. Protect pending edits before leaving the video or Studio; do not claim that unsaved evaluation edits survive a reload.
- During playback in teacher review, pause at each crossed published feedback timestamp. A text-only evaluation stays paused until the viewer resumes; an attached clip plays in the evaluation panel and resumes the original video only on natural completion. The two players must not run simultaneously. Manual pause, seek away, video change or panel closure cancels automatic continuation. Seeking backward re-arms crossed timestamps.
- Preserve the current per-entry Draft/Publish model. Published teacher entries can still be edited when the current permissions allow; the old whole-review Publish/read-only model is not reinstated. Private notes never appear in student-facing data.

## Data and synchronization

- Keep the existing original `makeFeedback()` shape: `id`, `start`, `end`, text and private notes, `clips[]`, and current entry status. Keep the video instance ID as the target; reusing an asset must not share its evaluation across unrelated video comments.
- For a student video, write teacher-owned evaluation entries through the existing revision-checked `/evaluations` route, keyed by `target_comment_id` in the teacher-owned document. Do not write to the student's comment document or ordinary reply array. For eligible teacher-owned videos, keep the existing `feedback[]` on the corresponding teacher comment, including instructional content saved with a class or Library item.
- First successful nonempty teacher evaluation save on a student assignment commits the existing assignment/student submission lock atomically, including a saved draft. Opening, selecting, typing, recording an unattached draft, or a blank Done must not trigger the lock. Lessons retain their existing time-based participation rules; do not add a teacher-evaluation submission lock to lessons.
- Student projection excludes unpublished feedback and private instructor notes; only authorized recipients may access published clip references. Use existing media authorization, cache and R2 storage. Publication is metadata-only; do not render/upload a replacement MP4 or alter the original source video. Download/export is a separate feature (see [feedback download exports](feedback-download-export.md)).
- No new database columns, API routes, storage model, or changes to student timed-comment data are required for the UI restoration.

## Implementation and acceptance

Production code reference: [renderSections and selection state](https://github.com/swanjohn99/aslVideoEval/blob/bebf37bfe90d64fcfea40d4093d520a4073b667a/web/app.js#L1403-L1425), [editor markup](https://github.com/swanjohn99/aslVideoEval/blob/bebf37bfe90d64fcfea40d4093d520a4073b667a/web/index.html#L54-L80), and [original styling](https://github.com/swanjohn99/aslVideoEval/blob/bebf37bfe90d64fcfea40d4093d520a4073b667a/web/style.css).

Current integration: `web/teacher-studio-evaluation.js`, `web/unit-discussion.js`, `web/feedback-handoff.js`, `web/index.html` and existing Studio CSS/layout modules. Reuse the original timeline button rendering pattern and existing `.timeline-markers` CSS, scoped to evaluation mode.

PR #337 restored editor and playback behavior on the newer JSON model but did not restore timeline UI parity. The UI differences in this document are requirements for the next implementation, not a claim that they are already deployed.

Manual acceptance checks on a teacher video with several feedback timestamps:

1. Compare the actual rendered Studio with the production reference: timestamps immediately below the seeker, labeled buttons rather than dots, chronological order, no duplicate side-panel list, correct editor controls and readable wrap/resize.
2. Select a timestamp and then play across another published timestamp: verify distinct selected and playback-paused highlights, text-only pause, clip handoff and natural resume; seek backward and verify re-arming.
3. Add feedback at an exact time; check focus, timestamp bounds, record/upload/library, clip removal preserving text, blank Done without save or lock, nonempty Done save/resume, and failed save retaining work.
4. Navigate between timestamps with unfinished edits; verify no unexpected publication or lock, and no lost changes on timestamp switches. Check explicit Publish, private note visibility, and assignment locking against current business rules.
5. Check both lesson and assignment permissions and locked teacher instructions. Verify ordinary teacher/student comments remain separate; confirm Student Studio dot markers and its existing comment behavior remain unchanged.
6. Check keyboard shortcuts, both panel positions, resizing, and narrow screens. Run focused timeline/editor and feedback handoff tests plus existing comment/locking tests. A source-only assertion is not a substitute for visually checking the rendered timeline.
