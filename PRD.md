# ASL Video Review: Manual Feedback MVP

**Document:** Product requirements document  
**Version:** 1.2 — explicit cloud teacher feedback editing<br>
**Date:** November 18, 2026<br>
**Primary user:** College-level ASL instructor  
**Primary use:** Reviewing student sentence videos and responding with signed correction videos

## 1. Product purpose

Give an ASL instructor a comfortable workspace for watching student submissions, identifying portions that need attention, and responding by demonstrating the correction in ASL. The instructor can record a new demonstration or find and reuse a previously recorded example by typing a few words.

The primary review experience is an instructor seated comfortably on a sofa, with a laptop connected to a large television through HDMI and a wireless keyboard or supported game controller within reach. Common review actions should feel like operating a simple media player. Setup and detailed organization can happen at the laptop; watching, marking, recording, and reusing corrections must remain practical from the sofa.

The instructor makes every instructional judgment, chooses every feedback section, and creates or selects every correction. The product manages playback, recording, organization, saving, and delivery preparation.

### Instructor perspective

> I want to lean back and give the student's signing my attention. I should be able to pause, replay, mark a section, and choose a correction without reaching for the laptop. When I record myself signing, I need to put the controller down and use both hands. If I have already recorded a useful explanation, I want to find it immediately. I want to take a break and return to the same place. My student should be able to see exactly which part of their submission my feedback addresses.

For sentence assignments, feedback may address meaning, grammar, facial markers, use of space, movement, or hand configuration. A demonstration may need to show a whole phrase or sentence. The product must support that context rather than require every comment to be about an isolated sign.

## 2. Goals and scope

### Goals

- Make watching, marking, recording, and attaching feedback possible in one workspace.
- Make reusable signed explanations easy to find through titles, tags, and descriptions.
- Support teacher-only review from a sofa on an HDMI-connected television, with readable controls and wireless keyboard or game-controller navigation.
- Reduce repeated reaching, precise pointer movements, and mandatory typing during review.
- Preserve unfinished work so a teacher can resume a review session later.
- Give each student clear, playable feedback tied to the relevant part of their own video.

### MVP includes

- Manual import of student videos and assignment information.
- A submission queue, video playback, section marking, and written notes.
- Webcam recording, preview, retake, and attachment of signed correction clips.
- A persistent library of instructor-created or instructor-provided reference videos.
- Keyword search and simple library filters.
- A sofa review layout, full keyboard operation, and a tested game-controller profile for the pilot setup.
- Saved review drafts and per-student feedback exports.

### Deferred

- Direct LMS integration, email delivery, and a hosted student portal.
- Multiple instructors editing the same review simultaneously.
- Shared institutional libraries and cross-account permissions.
- Gradebook integration and formal rubric scoring.
- Advanced video editing and compositing beyond simple start/end trimming of a correction clip, and annotation drawing.

## 3. Working assumptions

These are product decisions for the initial version, to confirm during the pilot:

- One instructor uses a local Windows or macOS laptop connected to a large television through HDMI. Dedicated graphics hardware is not required.
- The primary session is teacher-only. HDMI screen mirroring is the simplest initial setup; an extended-display setup must also allow the review window to be placed on the television.
- A wireless keyboard is the baseline input device. A supported game controller is an alternative for common review tasks; it does not require a mouse to operate those tasks.
- The laptop camera or an external webcam must face the sofa with enough detail and signing space for correction recordings. A laptop on a table facing the instructor is one possible arrangement. Camera placement is checked before the session rather than assumed to work from beside the television.
- Students submit mostly sentence or short passage videos through the institution's existing course system. The instructor downloads and imports them.
- The app stores managed local copies of imported videos and saved recordings. Original source files remain unchanged.
- Feedback is exported as a self-contained package per student. The instructor shares that package through the existing course channel.
- The reference library belongs to the instructor and can be reused across assignments and courses.
- Written notes supplement signed feedback. A written note can also stand alone when the instructor chooses.

## 4. End-to-end instructor workflow

1. **Create or open an assignment.** Enter a title, instructions, and the intended sentence or meaning when applicable. Multiple acceptable responses can be recorded in the assignment notes.
2. **Prepare the session at the laptop.** Import submissions, confirm student labels, connect the display and input device, and check the camera preview and recording permissions. No external account connection is required.
3. **Watch and mark.** Play the original submission, slow it down when useful, and mark a point or a start/end range. Replay the surrounding context or loop the selected range.
4. **Give feedback from the sofa.** Choose either **Record correction** or **Find saved clip**. For a new recording, start the countdown, put down the controller or keyboard, sign the correction, then stop and preview it. For reuse, browse favorites, recently used clips, or categories with the controller, or type a short search on the wireless keyboard. Add an optional written explanation and category.
5. **Check the correction.** Preview the recorded or reused clip and its connection to the student section. Accept, replace, retake, or remove it.
6. **Continue or take a break.** Move to the next section or student without losing the current review. A session can be paused and resumed without reopening files or reconstructing the last marked section. Work remains a saved draft until the instructor marks it ready.
7. **Prepare student feedback.** Preview the student's view, mark the review ready, and export that student's package. Share it through the usual course channel.

Feedback is also available for successful signing. An instructor can label a comment as **Correction**, **Practice suggestion**, **Question**, or **Strength**; feedback is not restricted to errors.

## 5. Review workspace

### Sofa review layout: primary experience

- Make the student video the dominant element; retain the whole signing frame without obscuring face or hands with controls.
- Show the student/assignment label, a readable timeline, and a short action bar. Keep detailed forms and the full submission list collapsed until requested.
- Use large text, large focus targets, generous spacing, and a clearly highlighted current selection, readable from the actual sofa distance.
- Show only the relevant keyboard or controller actions for the current view. Playback, library, recording, and recording-preview views have distinct, visible control hints.
- Open feedback actions and library browsing as simple panels with a clear route back to the same student moment.
- Allow playback speed, range looping, and previous/next section or student selection without precise pointer movement.
- Keep a calm presentation: no urgency countdown for reviewing students, no speed-based scores, and no interruption requiring a return to the laptop during an ordinary review.
- Provide **Take a break** and **Resume review** actions that preserve the session position and drafts.

### Laptop workspace: setup and detailed editing

- **Left:** Assignment submissions, student labels, and review status.
- **Center:** The student video, playback controls, timeline, and marked feedback sections.
- **Right:** Feedback for the selected section, a correction-video preview, and recording/library actions.

The teacher can collapse the submission list and feedback panel to enlarge the video. Opening the recording or library view must preserve the selected section and playback position. The instructor should not need to open separate camera, file-management, or media-player applications during a normal review.

The review layout uses the same review state for laptop and television use. Library metadata entry, bulk organization, and export preparation can be done in the laptop workspace; they are not mandatory interruptions between student reviews.

### Playback and section controls

- Play/pause, seek, previous/next frame when supported, and playback at 0.25×, 0.5×, and 1×.
- Full-screen student playback and a large-video review layout.
- Mark a point, mark range start/end, adjust range boundaries, and loop a range.
- Show the selected timestamp or range beside the feedback editor.
- Jump to an existing feedback item and replay it with surrounding context.

The interface must distinguish a true frame step from an approximate time seek when exact frame stepping is unavailable.

### Proposed keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Play/pause | Space |
| Previous/next frame or supported seek step | Left / Right arrow |
| Mark range start/end | I / O |
| Add feedback at the selected point or range | M |
| Open correction recorder | R |
| Focus reference-library search | F |
| Previous/next feedback item | P / N |
| Open review menu: student navigation, speed, loop, and session controls | V |
| Back out of the current panel | Escape |
| Undo last reversible edit | Ctrl+Z / Cmd+Z |

Single-letter playback shortcuts must not fire while the instructor is typing in a text field. Each shortcut must also have a visible clickable control. Recording begins only through an explicit recording action, not merely by opening the recorder. Sofa menus use arrow keys and Enter/Escape for selection; Tab retains conventional focus navigation throughout the interface. Users can customize shortcuts.

### Proposed controller profile

This is a proposed physical-button layout, to validate with the instructor's actual controller. Button names and glyphs must reflect the selected device profile; the interface must not assume every controller uses Xbox lettering.

| Physical control | During video playback | During menus or clip selection |
| --- | --- | --- |
| Lower face button | Play/pause | Activate the highlighted action |
| Right face button | Close the current panel | Back/cancel without discarding saved work |
| Left face button | Open feedback actions | Show available actions for the selected item |
| Upper face button | Open saved-clip library | Open library navigation where applicable |
| Left/right shoulder buttons | Mark section start/end | Previous/next page when explicitly shown |
| Left/right triggers | Seek backward/forward while held | No playback effect while a menu owns input |
| Direction pad | Left/right: fine seek; up/down: move through visible actions | Move the focus through items and actions |
| Menu button | Open student navigation, speed, loop, recording, undo, and break controls | Open the same review menu |

The recording view displays its own actions: **Record**, **Cancel countdown**, **Stop**, **Preview**, **Retake**, and **Use clip**, as applicable. A held button must never activate a second action merely because the view changes.

## 6. Functional requirements

### FR-01: Assignment and submission management

- Create assignments with a title, instructions, and optional target sentences or intended meanings.
- Import multiple student videos in one operation.
- Use filenames as initial labels, with a quick way to correct student names and associate submissions with an assignment.
- Preserve separate submissions when filenames or student labels duplicate. Never silently replace a submission.
- Show **Unreviewed**, **In progress**, **Ready**, and **Exported** states.
- Display readable media-compatibility errors for individual files while keeping other submissions usable.
- Preserve managed media and review state if the original import location changes.

### FR-02: Video review and feedback anchors

- Keep the original submission available throughout review.
- Anchor each feedback item to a point or time range in that submission.
- Allow the instructor to adjust the anchor without rerecording the correction.
- Support overlapping ranges when different feedback concerns apply to the same section.
- Order feedback chronologically in the timeline and student view.
- Retain a marked section while the instructor records, searches, previews, or edits feedback.
- Provide a full-context replay option alongside section looping.

### FR-03: Correction recording

- Provide an inline webcam preview and clear **Record**, **Stop**, **Preview**, **Retake**, **Use clip**, and **Cancel** actions.
- Show an unmistakable recording indicator and elapsed recording time.
- Provide a configurable short countdown, initially three seconds, so the instructor can put down the keyboard or controller and free both hands before signing. Allow canceling the countdown.
- Provide a large camera-framing preview before recording. The instructor confirms that face, hands, and signing space are visible from the seated position.
- Pause the student video during recording unless the instructor explicitly chooses otherwise.
- Keep sufficient preview space for the instructor to check visibility of face, hands, and signing space.
- Keep saved video orientation explicit and consistent. A mirrored camera preview must not silently produce a differently oriented saved clip.
- Make microphone capture optional and off by default for the initial version.
- Require preview and **Use clip** before a new recording becomes attached feedback.
- Canceling a recording must preserve the student section and any existing feedback.
- Retaking must not discard the previously accepted clip until its replacement is accepted.
- Allow simple manual start/end trimming in the recording preview, including removal of moments spent reaching for the controller. Keep the captured source until the edited clip is accepted.
- If camera access is unavailable or recording fails, preserve the review and allow written feedback or selection of an existing clip.

The recorder must support an explanation, a corrected sign, a phrase, a complete sentence, or a comparison demonstration. It must not impose a single-sign recording format.

### FR-04: Feedback composition

Each feedback item supports:

- A point or range in the student video.
- A feedback purpose: correction, practice suggestion, question, or strength.
- An optional instructional category, such as handshape, orientation, location, movement, facial marker, grammar, use of space, meaning, or fluency.
- An optional sign/phrase label and written note.
- One correction or reference clip.

The only required content is a written note or one accepted clip. Categories and labels must not obstruct quick feedback entry.

The instructor can replace or remove the clip, edit notes, and undo reversible changes. Removing a feedback attachment must not remove the source clip from the reference library.

### FR-05: Reference-library creation

- Save an accepted recording to the library through an explicit **Save to library** action.
- Import existing prerecorded instructional videos.
- Require a descriptive title when saving a library entry. Tags, descriptions, categories, and assignment links are optional.
- Permit metadata editing without rerecording the clip.
- Support several examples of a sign or phrase, including instructional variants, different views, and different explanation lengths.
- Make save-to-library optional for student-specific feedback. Recordings that name a student or discuss that student's work should not become reusable entries by default.
- Keep library clips independent of the lifetime of a particular assignment.
- Provide an explicit **Organize for reuse later** action that places a recording in a library inbox. Inbox items can be named and tagged at the laptop after the review session; they are excluded from normal library search until a title is supplied.

Example library entries:

| Title | Example tags | Description purpose |
| --- | --- | --- |
| Question: facial expression demonstration | question, face, facial marker | State the question type and teaching context demonstrated. |
| Palm orientation: front and side views | palm, orientation, front, side | Explain which view helps the student inspect orientation. |
| Sentence demonstration: assignment example | sentence, assignment, demonstration | Identify the sentence and the acceptable response shown. |
| Fluency practice: connecting a phrase | fluency, transition, phrase, practice | Describe the practice activity demonstrated. |

The instructor supplies the instructional content and labels; the examples above describe organization rather than prescribe how a sign must be performed.

### FR-06: Library search and reuse

- Open library search directly from the selected feedback section.
- Search titles, tags, descriptions, categories, and instructor-entered aliases.
- Ignore letter case and incidental punctuation. Query terms can match across multiple metadata fields.
- For the initial version, require all query terms to match somewhere in the entry; an empty query shows recently used clips.
- Rank exact title/phrase matches ahead of partial matches, then prioritize title and tag matches over description-only matches. Use recent use to break ties.
- Allow optional filtering by instructional category and show a short, readable result list with titles, duration, tags, and thumbnails.
- Preview a result without attaching it. Provide an explicit **Attach to this section** action.
- Keep search text and the student selection intact when returning from preview.
- Show a clear no-results state with actions to simplify the query or record a new correction.
- Offer recently used clips as a quick reuse path.
- Let the instructor mark reusable clips as favorites.
- Provide controller-accessible Favorites, Recent, and Categories views. The instructor can browse, preview, and attach a clip without text entry.
- Keep keyword search available through the wireless keyboard. Entering a query is optional for controller browsing; a controller-driven onscreen keyboard is not required for the initial release.

For example, a teacher who has tagged an explanation with **question** and **face** can find it by typing `question face`. Alias tags let the teacher use their own shorthand.

### FR-07: Safe reuse and library maintenance

- Keep each attachment tied to a specific saved clip version.
- Editing a library title or tags must not alter the teacher's student-specific note.
- Replacing library video content must create a new version; existing feedback retains its attached version.
- Allow a clip to be archived so it stops appearing in normal search while previously attached feedback remains playable.
- Show where a library clip is used before a removal that affects retained media.
- Provide **Use as starting point** or **Record a different example** without overwriting the existing reusable clip.

### FR-08: Draft saving and resuming

- Save review drafts, feedback edits, selected sections, and playback position during normal use.
- Show clear saved, saving, or save-failed states. A failed save must not be represented as successful.
- Reopening the app must restore assignments, library entries, accepted recordings, and unfinished reviews.
- Save an accepted recording as managed media before allowing its feedback item to be marked ready.
- A review can be marked ready only when its feedback content and referenced media are saved and available.
- Provide undo for common reversible edits and confirmation before permanent removal of retained media.

### FR-09: Student feedback and manual distribution

- Provide a **Preview student feedback** view before export.
- Export a separate self-contained folder or ZIP for each student. It contains a browser-viewable feedback page, that student's submission, attached correction clips, and written notes.
- The student can play the original submission, select a feedback item, replay its associated section, and watch the instructor's correction.
- Display correction clips in the instructor's chosen order, with the written note beside them.
- Include only that student's submission and approved feedback attachments. Do not include unrelated students, the full library, or internal instructor notes.
- Support independent playback of original and correction videos so the student can watch each at their own pace.
- Require no account, plugin, or network connection to view the exported package after download and extraction.
- Show export progress and a clear success/failure result. Failed exports must not change the review to **Exported**.
- Label a completed package **Exported**, not **Sent** or **Viewed**. The instructor shares it through the existing course system.
- Editing feedback after export produces a new draft and allows an updated package. Previously exported packages remain unchanged.

### FR-10: Sofa review and input-device behavior

- Keep the review interface readable from a sofa and on a laptop, with input-profile preferences retained between sessions.
- Complete playback, section marking, loop/speed changes, saved-clip browsing, correction recording, clip preview/attachment, undo, and student navigation using a keyboard or supported controller without a mouse.
- Allow a review to be marked ready from the sofa after its feedback is saved. Titles, tags, and written notes must not be mandatory when accepted signed clips provide the feedback.
- Keep controller menu focus visibly highlighted. Selecting an item must be distinct from previewing or attaching it.
- Offer an input test and remapping setup before review. List validated controller/operating-system combinations; do not promise universal device support.
- Treat ordinary presses as single actions. Held navigation can repeat at a controlled rate; recording, attachment, confirmation, and destructive actions must not repeat.
- Ignore minor resting stick movement so it does not unexpectedly seek or move menu focus.
- Suspend global playback commands when search, a menu, recording, or recording preview owns input. Show the current mode and applicable actions.
- After connecting or reconnecting a controller, require a fresh intentional press before a command takes effect. Do not replay input that was held during a view change or reconnection.
- If the controller disconnects during playback, pause and preserve the review state. If it disconnects during recording, keep the recording and expose keyboard/visible stop controls rather than silently discarding the take.
- If the review app loses foreground input focus, suspend controller commands and pause student playback. Preserve an active recording and expose its state when the instructor returns.
- Disconnecting HDMI or moving between displays must preserve the review session and allow continuation on the laptop.
- Each reversible controller action provides readable visual confirmation and an accessible undo or back path.

Controller support is a release-validation requirement, not a guarantee inferred from a device's appearance. If a browser-based implementation is chosen, browsers can expose a standard mapping or device-specific controls, and detection can depend on interaction with the visible page. Validate pairing, mappings, focus, and reconnection on the actual pilot setup. [W3C Gamepad specification](https://www.w3.org/TR/gamepad/#remapping), [MDN connection guidance](https://developer.mozilla.org/en-US/docs/Web/API/Gamepad_API/Using_the_Gamepad_API#connecting_to_a_gamepad).

## 7. Information model

| Entity | Required relationships and information |
| --- | --- |
| Assignment | Title, instructions, optional target meanings/sentences, submission list. |
| Submission | Student label, assignment, original managed video, media duration, review state, playback position. |
| Feedback item | Submission, point/range, purpose, optional category/label, written note, one clip attachment. |
| Video asset | Managed media location, duration, capture/import origin, orientation metadata, availability state. |
| Library entry | Video asset/version, title, tags, description, categories, aliases, usage references. |
| Export snapshot | Submission, included feedback and clip versions, package location, export time and outcome. |
| Review-session preferences | Sofa/laptop layout, display scaling, input profile, remapped controls, selected assignment/student/section, and playback position. |

Student-facing feedback and private instructor notes must be stored separately. A clip can be attached to several feedback items without duplicating its library metadata or changing earlier comments.

## 8. Usability, accessibility, and performance

### Interaction requirements

- From a paused moment, the teacher can mark a point with one action or a range with two boundary actions.
- From a selected section, opening the recorder or focusing library search takes one action.
- Metadata is requested when creating a reusable library entry, not before each student-specific recording.
- Recording, preview, retake, and attachment remain in the review workspace.
- Buttons, timelines, and feedback text remain readable at large-screen viewing distances; provide text/control-size settings and collapsible panels.
- Validate readability and focus navigation from the intended sofa position with the television connected through HDMI, rather than relying only on a laptop-screen check.
- Avoid hover-dependent controls and tiny pointer targets. Controller and keyboard focus must expose the same essential actions as pointer input.
- Permit a full controller review with no typing: signed clips can provide feedback, and library organization can be deferred to the inbox.
- Preserve the instructor's pace. Taking a break or replaying a difficult sentence does not trigger session timeouts or loss of work.
- Use labeled controls, visible focus states, native keyboard navigation, and status labels that do not rely on color alone.
- Student and teacher views support full-screen media playback. The student view reflows for smaller screens.
- Written notes remain available alongside videos; microphone audio is never the only feedback channel.

### Proposed performance targets

Validate these against the pilot hardware; they are requirements, not measured results:

- Search results appear within one second for a local library of 1,000 entries.
- Selecting a prepared submission starts usable playback within two seconds under ordinary local-storage conditions.
- Draft-saving activity does not interrupt playback or text entry.
- Navigating a queue of 50 submissions does not load all videos into memory.
- A teacher can find a known tagged clip within ten seconds in a representative usability task.

Media-format support must be documented and tested. The initial compatibility target includes common MP4 and MOV submissions and correction recordings captured by the app. An unsupported codec must produce a useful message and leave the original file intact.

## 9. Acceptance scenarios

| Scenario | Acceptance condition |
| --- | --- |
| Import a class | Multiple files appear as separate submissions; student labels are editable; originals remain unchanged. |
| Mark a sentence section | The instructor sets start/end boundaries, adjusts them, and loops the exact selected range. |
| Record a correction | The instructor records, stops, previews, and accepts a clip attached to the marked section. |
| Retake or cancel | Existing accepted feedback and the marked section survive canceling or abandoning a retake. |
| Reuse an explanation | A multiword metadata query finds the expected clip; preview preserves the selection; explicit attachment adds it to feedback. |
| Keep feedback personal | Saving a student-specific clip does not add it to the reusable library unless the instructor requests that action. |
| Edit an existing review | Notes and boundaries can change; removing an attachment leaves its library source available. |
| Resume tomorrow | Closing and reopening restores the assignment, clips, comments, review states, and last playback position. |
| Handle capture failure | A denied camera permission or recording failure leaves the review usable for written or prerecorded feedback. |
| Preserve prior feedback | Updating or archiving a reusable clip leaves previously attached versions playable. |
| Deliver to one student | The exported package opens without an account, plays both videos, and contains no other student's material. |
| Correct an export | Editing exported feedback creates a draft; a new export includes the updates and leaves the earlier package unchanged. |
| Review from the sofa | From the intended viewing distance, the instructor watches, marks, loops, and navigates submissions on the HDMI television without using a mouse. |
| Complete a controller review | After setup, the instructor marks a section, browses and attaches a saved clip, records and accepts a new correction, and marks the review ready using only the supported controller. |
| Free both hands to sign | The instructor starts a countdown, puts the controller down, records from the seated position, and trims reaching movements before accepting the clip. |
| Recover input/display changes | Controller disconnect, foreground focus loss, and HDMI disconnect preserve comments and position; reconnecting does not repeat an earlier command. |
| Take a comfortable break | Resume returns to the same submission, section, and playback position with saved feedback intact. |

## 10. Delivery sequence

All phases below remain within the manual product scope.

1. **Complete a review comfortably and deliver it:** Assignment/import, HDMI sofa layout, keyboard operation and the pilot controller profile, playback, point/range marking, correction recording with countdown and basic trimming, persistent drafts, student preview, and per-student export.
2. **Make repeat feedback fast:** Reference-video import, save-to-library/inbox, tags/descriptions/aliases, keyword search, controller browsing through favorites/recent/categories, explicit reuse, and stable clip versions.
3. **Refine daily teaching use:** Controller remapping and reconnection polish, input/display transitions, large-screen readability, library archiving, and comfort improvements found in the pilot.

The MVP is complete only when an instructor can review a real class, resume unfinished work, reuse saved corrections, and give every student a playable feedback package.

## 11. Pilot and success criteria

Run the pilot with an ASL instructor reviewing sentence submissions from one class. Use the intended sofa, HDMI television, camera position, wireless keyboard, and actual game controller. Include a new correction, a reused explanation, overlapping feedback sections, a canceled retake, a controller reconnection, and a review resumed on a later day. Complete both a keyboard session and a controller session.

Measure:

- Instructor time per reviewed submission, including recording and reference retrieval.
- Time to find a known reusable explanation.
- Number of application switches needed to complete and prepare a review for sharing.
- Lost-work incidents, failed media playback, and failed exports.
- Whether students can identify the section being discussed and replay the instructor's demonstration without assistance.
- How often the instructor must reach for the laptop, use a mouse, or interrupt watching to enter metadata.
- Whether the instructor can read the interface, recognize focus, and remember common controls from the sofa.
- Instructor-rated comfort, mental effort, and willingness to use this workflow for an entire class.

The key outcome is a teacher who can settle into a comfortable review session and concentrate on the student's signing while the product makes recording, finding, attaching, and delivering feedback straightforward. Speed is useful, but does not substitute for comfort or attentive teaching.

## 12. Decisions to validate during the pilot

- Whether assignments need multiple recordings or submission attempts per student in the first release.
- The instructor's preferred instructional categories, shorthand, and reusable tags.
- Whether the course system accepts the proposed package format and typical package sizes.
- Actual camera, submission codecs, storage capacity, and target student viewing devices.
- Sofa-to-screen distance, HDMI mirroring versus extended display, and camera placement for seated signing.
- The teacher's controller model, operating system, preferred mappings, and need for a wireless keyboard during search.
- Whether reference clips need optional text captions beyond the accompanying written note.

These questions refine the manual workflow; they do not prevent implementing the agreed core review experience.

## 13. Cloud Studio feedback-editor interaction

This section supersedes earlier feedback interaction descriptions for cloud teacher review. Browser-folder review, unit discussions, recording mechanics, publication, exports, and the student feedback experience retain their existing behavior.

### Product behavior

Teachers create feedback explicitly with **Add feedback** or the configured **M** shortcut. Pausing or seeking does not create feedback. Selecting a saved timestamp opens that comment for editing. Teacher playback crosses feedback timestamps without pausing or opening a comment; students retain the existing automatic feedback stops.

The teacher panel starts closed after loading or switching submissions. A restored feedback selection must not open it automatically. The panel shows a clearly labeled **Feedback at** timestamp, which remains anchored while the teacher seeks. The timestamp changes only when the teacher edits that field.

| Action | Required result |
| --- | --- |
| Add feedback / M | Pause the original video and open one draft at the current playhead. |
| Add feedback with a draft open | Focus the existing draft without changing its timestamp or creating another item. |
| Add feedback with a saved comment open | Save that comment, then open a new draft at the playhead. |
| Select a feedback timestamp | Save the current comment, seek to the selected timestamp, and open it with playback paused. |
| Play / Space | Save the current comment, close the panel, and start playback. |
| Pause | Pause playback without creating or opening feedback. |
| Seeker click or drag | Save the comment, close the panel, and seek while preserving the requested playback state. |
| Step button / arrow key | Save the comment, close the panel, and step with playback paused. |
| Done | Save the comment, close the panel, and resume playback. |
| Close / controller Back | Save the comment and close the panel, leaving playback paused. |
| Switch submission | Save the comment before switching; the destination panel starts closed. |
| Click outside the panel | Leave the panel open. |
| Teacher playback crosses a marker | Continue playback without opening the comment or starting its clip. |

An empty draft is discarded without creating a timestamp or changing the review lock. A note, private instructor note, or attached clip makes a draft nonempty. If saving fails, the panel and its content remain open, the requested navigation is canceled, and retrying must not duplicate the comment.

### Editor states

| State | Required behavior |
| --- | --- |
| Closed | Panel hidden and no active feedback selection; transport controls operate normally. |
| Draft | Panel open, original video paused, and feedback held only in memory. |
| Saved comment | Panel open on an existing item; current autosave behavior continues. |
| Read-only comment | Panel open on published or locked feedback; Done closes and resumes without writing. |
| Saving | Panel temporarily inert; transport controls can update the pending destination. |
| Save failed | Panel remains open and editable with the comment intact. |

### Technical contract

Implement the workflow in `web/app.js` using the existing `state.session.feedback_id`, `feedbackDraft`, `editCount`, `savedCount`, and `saveNow()` state. Add transient, non-persisted state for whether the teacher editor is open, its shared completion promise, and the latest pending action.

Pending actions use absolute values so their meaning cannot change during an asynchronous save:

```js
{kind: 'transport', time, playing}
{kind: 'feedback', id}
{kind: 'submission', id}
{kind: 'assignment', id}
{kind: 'unit-video', id}
{kind: 'new-feedback', time}
{kind: 'close'}
```

Extract feedback persistence from playback behavior into `completeTeacherFeedback(): Promise<boolean>`. It promotes a nonempty draft exactly once, discards an empty draft, flushes existing edits through `saveNow()`, and returns success or failure. It must not play, pause, seek, switch submissions, or hide the panel. A draft already promoted in memory after a failed request is retried through `saveNow()` without being appended again.

Route panel-closing actions through one coordinator. While completion is pending, consecutive seeker events replace the target with the latest value, repeated step requests accumulate against the pending transport target, and play/pause calculates an explicit desired playback state. All requests share the same completion promise. On success, close the panel, clear the selection, stop attached-feedback playback, and apply the latest action. On failure, clear the pending action and restore the transport display without changing playback or selection.

Capture the originating submission and asset before saving. Do not apply a stale pending action if either changed. Block background workspace replacement both before and after its fetch while the editor or a completion transition is active.

Use direct transport and selection handlers to close the teacher editor. Do not close it from generic `timeupdate` or `seeked` events because selecting a feedback marker also seeks and must leave the requested editor open.

Remove seek-following drafts and pause-created drafts. Recording or attaching a section clip requires an open editable feedback item; those actions must not create or modify hidden feedback. Keep the existing **Save** review-lock action separate from feedback completion.

No backend endpoint, schema, migration, dependency, or persisted state shape changes are required.

### Acceptance coverage

- Button and shortcut creation pause playback and create one draft at the current timestamp.
- Seeking from a nonempty draft saves it once at the original timestamp, closes the panel, and reaches the requested time.
- Seeking while editing a saved comment preserves its ID and anchor and never replaces it with a draft.
- Done discards an empty draft, but persists text, private notes, clips, and explicit timestamp edits.
- A failed or delayed save preserves content, prevents duplicate rows, and honors the latest rapid seek or accumulated step target.
- Marker and submission changes save the current comment before opening the destination.
- Teacher playback crosses text and video markers uninterrupted; student playback retains automatic feedback stops.
- Published feedback opens read-only through explicit marker selection and closes without a write.
- Recording or attaching while the editor is closed does not create or alter feedback.
- Rerendering and background refresh preserve the correct open or closed editor state.
