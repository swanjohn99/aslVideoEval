# Feedback download exports

The Cloudflare studio keeps **Publish** as a D1 metadata-only transition. Student and
teacher playback continues using the original student video and logical feedback
timestamps. No rendered video is uploaded or replaces a file in R2.

## Download behavior

The submission card's **Download** action renders a new MP4 in the browser when:
- a teacher selects a submission with completed feedback, even before publication; or
- a student selects a *published* submission with completed feedback.

Otherwise Download saves the original video, unchanged. Student uploads and private
instructor notes are not replaced or included in the rendered MP4.

The export planner walks the original video **from beginning to end exactly once**.
At every feedback start timestamp, it pauses the original frame, inserts the attached
teacher video side by side (if present), and displays the feedback subtitle. For
written-only feedback it holds the original frame under the subtitle. Every
insert lasts at least two seconds so even short captions remain readable; a longer
clip plays in full. An untimed final correction, if present, follows the original.

For example, a 60-second original with a three-second response at 8s and a two-second
written response at 30s produces a 65-second file. The second inserted response
starts at **33s of the downloaded file**, not 30s.

The exported MP4 contains a persistent top-left **Feedback at** index, whose
timestamps refer to the new export clock. Long reviews show a moving window of
the index to keep the video visible. These timecodes let a viewer seek directly to
feedback in a normal video player. The index is outlined text burned directly over
existing video pixels, like a subtitle, with no opaque panel or reserved space.
The output frame keeps the student video's aspect ratio; side-by-side feedback clips
are fitted within it without stretching, and source-only segments remain full size.
The timestamps are **not clickable chapter links** or native MP4 chapter metadata.

The renderer currently outputs an H.264 video track without audio, as it did
before this change. Exporting a long source requires local browser memory and
WebCodecs-compatible Chrome/Edge. Users can cancel the render; neither the
source in R2 nor review metadata is modified by download or cancellation.

## Verification

- `npm run test:core` tests that every original frame remains and checks inserted
  durations, ordering, output-clock timestamps, subtitles, captions and static
  no-upload wiring.
- `node --check web/app.js` and `node --check web/video-render-worker.js`
  check module syntax.
- In a secure Chrome/Edge browser, create feedback at two different timestamps,
  publish, and download from both roles. Check that original footage survives,
  the response inserts exactly at each feedback event, the burned-in index uses
  expanded output timestamps, and the original R2 object is unmodified.
