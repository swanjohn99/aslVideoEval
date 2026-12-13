# Teacher Studio — Timestamped Evaluation

This is the authoritative feature specification for teacher-authored timestamped evaluation on an individual video comment, including authoring in Teacher Studio and read-only viewing in Student Studio. The November 22, 2026 production implementation ([source revision](https://github.com/swanjohn99/aslVideoEval/tree/bebf37bfe90d64fcfea40d4093d520a4073b667a)) is the visual and interaction reference, not the persistence or permission model. [Business rules](business-rules.md#instructional-content-and-assessment) and [comment blob architecture](student-response-and-lesson-comment-blobs.md) govern authorization, locking, and storage.

## Scope and terminology

- **Teacher timed evaluation:** timestamped text, private instructor note, and/or an attached signed video on a specific video instance. This is independent of ordinary timestamped comments and replies, and must not appear as an ordinary comment/reply in the discussion list.
- The same evaluation editor can author timed instructions on an eligible teacher-owned instructional video (label the action Add timed instruction where appropriate). Respect the existing instruction edit permissions and assignment definition lock. Quiz authoring is a separate feature, and lessons cannot have quizzes.
- Ordinary timestamped comments (including student-authored annotations) remain separate, with their existing dot markers and comment workflow in both views. The distinction is based on content type, not the viewer's role. Teacher-authored evaluation and timed instructions use the shared evaluation UI in both Studio views.
- The teacher's deliberate Review done action is independent of timed evaluation editing, publication, and submission locks.

## Shared evaluation UI — production reference and target

Both Studio views use the same evaluation component, markup, styles, timeline rendering, selection state and playback handoff. The component has an explicit read-only mode (`readOnly` or an equivalent capability parameter): students always use read-only mode, and teachers use editable mode only when authorized to modify the selected video. A teacher whose instructional content is locked also uses read-only mode. Do not maintain a separate Student Studio feedback viewer or copy the editor into a second implementation. Prefer extending the existing evaluation module and reuse its read-only presentation in the shared discussion path. The ordinary comment composer and navigation may remain role-specific.

The following is the intended shared evaluation UI. The shared implementation extends the teacher timeline to student read-only viewing; authenticated browser parity verification remains required.

### Main video and feedback timeline

- In evaluation mode, show current time and duration above the full-width seeker, with 0.01-second seek precision. Immediately below the seeker, display the teacher feedback timestamps as compact, clickable rectangular buttons in chronological order; allow wrapping on narrow widths. The playback controls follow this row.
- Label each button with the original video's MM:SS timestamp (or start–end if the existing entry spans a range). Do not render evaluation timestamps as dots, diamonds, or proportionally positioned markers. A dense set of feedback timestamps must remain readable and selectable.
- The selected evaluation button has a warm/amber border and text (`aria-pressed`). A timestamp at which playback has automatically paused has a distinct solid warm/amber highlight (`aria-current`); clear this playback highlight on resume or seek away. Selection and playback pause are separate states.
- In editable mode, show saved draft/published entries and nonempty local edits without duplication. Indicate draft/unsaved status without replacing the timestamp label. A blank new entry must not create a persistent timestamp button. In Student Studio show only authorized published entries, never teacher drafts or pending local edits.
- Clicking a timestamp seeks to the corresponding video time, pauses playback, and opens the appropriate evaluation. Switching timestamps preserves unfinished feedback locally rather than asking to discard it.
- Keep ordinary student/comment markers separate, using their existing rendering and interactions. If a video view contains both kinds, use distinct rows so evaluation buttons cannot be confused with ordinary comments.
- Restore the production transport appearance for the evaluation mode: backward, play/pause, forward, speed, full screen and, in editable mode only, **Add feedback** with visible shortcut **M**. Preserve current supported video download and other Studio controls. Use the existing shortcut preferences/defaults where applicable (M add feedback, R record, F library, P/N previous/next); shortcuts do not fire while typing or in a modal. Read-only mode retains playback and timestamp-navigation shortcuts, not authoring shortcuts.

### Evaluation side panel

- Use the existing resizable Studio side column, honoring its left/right placement, width and stacked mobile layout. Show a dedicated evaluation surface while reviewing; closing it restores the discussion, without changing the video selection. Do not add a second splitter or discard the current layout preferences.
- Use a visible **× Close** button in the shared panel in both roles, with a minimum 48 CSS pixel height and width, readable label, prominent close symbol, normal theme contrast and visible keyboard focus. Retain the existing close behavior and reuse the same markup/styles for the legacy published-review panel.
- Match the original production editor layout: close control, Feedback at (editable seconds, two decimals, within video duration), Upload / Record / Add from Library, attached clip preview and title, Remove clip, Text feedback, collapsible Private instructor note, and the bottom action row (Done, Save to Library when a clip exists, Remove Feedback, and the current per-entry Publish action).
- In read-only mode use the same side panel, including the close control, noneditable timestamp, clip preview/title and visible written feedback. Hide the authoring actions (Add feedback/Add timed instruction, Upload, Record, Add from Library, Remove clip, Done, Save to Library, Publish, Remove Feedback) rather than merely disabling them. Do not render the private instructor note for students. Read-only mode must not register or invoke mutation actions or create drafts; opening, selecting, playing, and closing feedback never save or lock anything. The student must not lose existing ordinary comment or response actions merely because the evaluation is read-only.
- Add from Library and Save to Library open the shared Teacher Response Library modal. Opening, selecting an entry, or cancelling must return to the original Studio context (including its class, unit, lesson/assignment URL and current feedback draft). Use the browser History API (`window.history`) for route changes; keep the local undo history separate.
- Do not repeat the timeline buttons or Add feedback button inside the side panel. The main video transport is their single home.
- Keep the written note visible in the side panel. If an older entry contains a separate clip subtitle, display it when present and distinct from the note. Do not introduce an on-video subtitle overlay as part of this restoration.
- Removing the clip keeps the written feedback and does not delete a Library asset. Remove Feedback removes the entry itself with confirmation. Use the current semantic theme tokens and accessible focus/active states rather than hardcoding the old dark palette.

## Editing and playback

Editing and persistence actions below apply only to authorized editable mode. Playback behavior and selection/navigation are shared by both modes.

- Only an explicit Add feedback action creates a local draft and pauses at the current playhead. Ordinary Play/Pause does not create feedback or lock submissions. Focus the text field after creating a draft. Keep its timestamp anchored unless the teacher edits the timestamp explicitly.
- Done saves a nonempty new/changed entry using the current draft/published state, closes the editor, and resumes the main video after success. A new blank Done simply closes and resumes; it makes no evaluation save, creates no timestamp, and triggers no submission lock. Failed saves retain the current work; do not resume as though the save succeeded.
- Switching between timestamps in the same video retains unsaved edits locally until explicitly saved. The current implementation uses in-memory staging, not the retired IndexedDB review lifecycle. Protect pending edits before leaving the video or Studio; do not claim that unsaved evaluation edits survive a reload.
- During playback in both teacher and student review, pause at each crossed published feedback timestamp. A text-only evaluation stays paused until the viewer resumes; an attached clip plays in the evaluation panel and resumes the original video only on natural completion. The two players must not run simultaneously. Manual pause, seek away, video change or panel closure cancels automatic continuation. Seeking backward re-arms crossed timestamps.
- Preserve the current per-entry Draft/Publish model. Published teacher entries can still be edited when the current permissions allow; the old whole-review Publish/read-only model is not reinstated. Private notes never appear in student-facing data.

## Data and synchronization

- Keep the existing original `makeFeedback()` shape: `id`, `start`, `end`, text and private notes, `clips[]`, and current entry status. Keep the video instance ID as the target; reusing an asset must not share its evaluation across unrelated video comments.
- For a student video, write teacher-owned evaluation entries through the existing revision-checked `/evaluations` route, keyed by `target_comment_id` in the teacher-owned document. Do not write to the student's comment document or ordinary reply array. For eligible teacher-owned videos, keep the existing `feedback[]` on the corresponding teacher comment, including instructional content saved with a class or Library item.
- First successful nonempty teacher evaluation save on a student assignment commits the existing assignment/student submission lock atomically, including a saved draft. Opening, selecting, typing, recording an unattached draft, or a blank Done must not trigger the lock. Lessons retain their existing time-based participation rules; do not add a teacher-evaluation submission lock to lessons.
- Student projection excludes unpublished feedback and private instructor notes; only authorized recipients may access published clip references. Use existing media authorization, cache and R2 storage. Publication is metadata-only; do not render/upload a replacement MP4 or alter the original source video. Download/export is a separate feature (see [feedback download exports](feedback-download-export.md)).
- No new database columns, API routes, storage model, or changes to student timed-comment data are required for shared read-only evaluation. Read-only presentation is not an authorization boundary; retain server-side projection, asset authorization and all existing write checks.

## Implementation and acceptance

Production code reference: [renderSections and selection state](https://github.com/swanjohn99/aslVideoEval/blob/bebf37bfe90d64fcfea40d4093d520a4073b667a/web/app.js#L1403-L1425), [editor markup](https://github.com/swanjohn99/aslVideoEval/blob/bebf37bfe90d64fcfea40d4093d520a4073b667a/web/index.html#L54-L80), and [original styling](https://github.com/swanjohn99/aslVideoEval/blob/bebf37bfe90d64fcfea40d4093d520a4073b667a/web/style.css).

Current integration: `web/teacher-studio-evaluation.js`, `web/unit-discussion.js`, `web/feedback-handoff.js`, `web/index.html` and existing Studio CSS/layout modules. Reuse the original timeline button rendering pattern and existing `.timeline-markers` CSS, scoped to evaluation mode.

PR #337 restored editor and playback behavior on the newer JSON model; PR #341 restored the teacher timeline and panel UI. The shared Studio integration removes the role-based split for evaluation rendering and playback: published student-visible feedback uses the same component in read-only mode, rather than the ordinary diamond-marker/reply-overlay path. Ordinary comment markers remain unchanged. Authenticated browser parity verification remains pending.

Manual acceptance checks on the same video with several published feedback timestamps in Teacher Studio and Student Studio:

1. Compare the actual rendered Studio with the production reference: timestamps immediately below the seeker, labeled buttons rather than dots, chronological order, no duplicate side-panel list, correct editor controls and readable wrap/resize.
2. Select a timestamp and then play across another published timestamp: verify distinct selected and playback-paused highlights, text-only pause, clip handoff and natural resume; seek backward and verify re-arming.
3. Add feedback at an exact time; check focus, timestamp bounds, record/upload/library, clip removal preserving text, blank Done without save or lock, nonempty Done save/resume, and failed save retaining work.
4. Navigate between timestamps with unfinished edits; verify no unexpected publication or lock, and no lost changes on timestamp switches. Check explicit Publish, private note visibility, and assignment locking against current business rules.
5. Check both lesson and assignment permissions and locked teacher instructions. Verify ordinary timestamped comments remain dots in both views and retain their existing behavior. Compare the same published teacher evaluation in both roles: identical timestamp buttons, seeker layout, selection and automatic playback behavior, and feedback panel. Student view shows no draft entries, private notes or authoring controls. Confirm keyboard shortcuts and direct component interactions cannot mutate feedback or trigger saves/locks in read-only mode.
6. Check keyboard shortcuts, both panel positions, resizing, and narrow screens. Run focused timeline/editor and feedback handoff tests plus existing comment/locking tests. A source-only assertion is not a substitute for visually checking the rendered timeline.
