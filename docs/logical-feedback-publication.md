# Logical feedback publication in the Cloudflare studio

**Save** is a one-way D1 transition: `in_progress_locked=1` disables student
replacement/re-recording for that submission. It does **not** change playback,
toggle Student Preview, or add feedback. Save remains usable before any feedback
has been entered; once locked it displays **Saved** and is disabled.

In teacher Studio, the feedback panel remains open. Pausing the student video
using the Play/Pause control creates a **local-only** feedback draft at that
moment. The teacher can enter a note, attach a signed clip, or adjust the
range; **Done** commits a nonempty response and resumes the student video.
A blank Done discards the draft without creating a D1 feedback row or timestamp
marker. While an unfinished point draft is open, mouse or keyboard seeking
moves its start/end timestamp to the current playhead immediately. Manually
edited ranges and already-saved timestamp blocks remain fixed. Existing
sections remain selectable and editable until Publish.

**Publish** requires a locked student recording plus complete visible feedback.
Teacher-owned inbox items, which are not replaceable student submissions, do
not need a student lock. Publication persists a finalized playback sequence in
D1 and makes it read-only. No combined MP4 is rendered or uploaded, and neither
the student's original recording nor selected teacher clips are deleted.

The teacher and student see the same post-publication logical playback,
including timestamp blocks under the seek bar and a persistent feedback panel.
On-video subtitle overlays are disabled in Cloudflare Studio, but written notes
remain readable in the side panel. Playing the student video stops at every
feedback timestamp, including text-only feedback. A text-only note stays paused
until the viewer presses Play; a timestamp with a signed clip automatically plays
that clip in the feedback panel and resumes the student video when the clip ends.
Manually pausing the clip does not auto-resume. Seeking or switching submissions
cancels the handoff. The two media players never run simultaneously. A finalized
teacher review retains its read-only feedback panel but hides Publish, Done, and
feedback editing controls. Students never see private instructor notes.

The student receives only the specific feedback clips referenced by their own
**published** review, not the teacher library catalog. The existing authenticated
`/media/:assetId` Worker endpoint validates those selections before reading
private R2 objects. Previously published rendered MP4s remain compatible.

Coverage: backend publication guard and student replace checks, empty/filled
Done browser interactions, permanent teacher feedback panel, and published
timestamp markers in both teaching and participating views.
