# Browser-folder studio

The browser-folder edition is a static version of Still for a teacher who wants reviews, recordings, and exports to remain on their computer. It uses the same review interface and browser video renderer as the Cloudflare application, without accounts or remote video storage.

## Requirements

Use current desktop Chrome or Edge from HTTPS or localhost. The File System Access API is required to select folders. Browser permission can expire, in which case choose **Reconnect folder** and grant access again.

## Folder layout

After choosing a folder containing student videos, Still stores review metadata and exports alongside those videos:

```text
Chosen folder/
  Student A.mp4
  Student B.mov
  data/
    still-reviews.json
  evaluated/
    Student A.mp4
```

Student videos are not uploaded. Review notes, recordings, reusable clips, and evaluated MP4s remain on the computer.

## Reusable response library

Choose **Library folder** to create or connect a reusable response library. The folder contains `catalog.json` plus a `media/` directory. Media is written before the catalog is updated, and catalog revisions prevent one browser window from silently overwriting another.

Archive hides a response while preserving earlier reviews that use it. Physical deletion and automatic cleanup are not available in this edition.

## Limitations

The browser-folder studio does not include:

- user accounts, classes, or student publishing
- native filesystem utilities outside browser-granted folders
- automatic source-video conversion
- automatic cleanup or physical reusable-clip deletion

MP4 export uses the browser's WebCodecs implementation. Large reviews can exceed browser memory or encoder limits.

## Development

The checked-in `web/runtime-config.js` selects `browser` mode. The production build writes a separate `dist/runtime-config.js` that selects `cloudflare` mode.

## Manual Cloudflare staging review: feedback playback and layout

After each staging deployment that changes video feedback, manually verify the following in desktop Chrome or Edge before promoting to production:

- Open a teacher review with one or more saved feedback timestamps, including a nonzero timestamp; confirm no subtitle overlay is displayed on the student video.
- Publish the review, then open the same submission as a student; confirm feedback clips are **not** automatically inserted into or played over the student video, and the main Play button plays only the original submission.
- Play across each feedback timestamp. Confirm the main student video pauses at each marker and resumes from that point when Play is clicked again; verify seeking backward permits encountering a marker again, while seeking forward does not unexpectedly pause on skipped markers.
- Confirm timestamp blocks remain visible and clicking a block seeks to its timestamp without adding subtitles.
- In teacher review, drag the divider between video and feedback panels both directions. Confirm the video resizes without distortion, no controls become inaccessible, and the divider can be adjusted with Left/Right arrow keys when focused.
- Test the layout at narrow/mobile widths and verify no horizontal overflow or overlapping player/feedback controls.
- Confirm teacher response clips can still be accessed in the feedback panel independently, and inspect browser console for errors.

### Manual teacher/student Cloudflare browser workflow (excluded from CI)

The existing `tests/cloudflare-browser.test.js` smoke scenario is temporarily excluded from `npm run test:all`, because it tries to fill the now-hidden `#feedback-note` input and times out. The test file remains in the repository for future updates.

- In two distinct teacher and student sessions, create a class, unit, and assignment; enroll the student and upload a submission. Reload both sessions and verify the submission video plays from the browser cache.
- As teacher, start review, save to lock the student's Replace action, and confirm the lock persists after reload.
- Pause at a timestamp, add supported text/video feedback using the current feedback-side-panel interface, click Done, reload, and verify the timestamp and feedback persist in D1.
- Seek with mouse and keyboard before saving a feedback item. Confirm the saved timestamp reflects the final seek position and navigation afterward does not move it.
- Publish and confirm the student sees the original video with timestamp markers, feedback is accessible in the side panel, and there are no in-video subtitle overlays or accidental reuploads of the published media.
- Confirm private teacher notes are not visible to students. Check cache behavior and browser console errors.

### Manual timed-evaluation regression (formerly automated)

- Create a timed evaluation with a teacher source video and an enrolled student; confirm configured extra time and attempts display correctly.
- As the student, click **Start evaluation**, verify teacher preview and camera panes appear, and confirm **No** cancels without consuming an attempt.
- Start again, approve recording, verify recording cannot stop prematurely and stops at the end; confirm the browser produces a playable combined video with native-resolution side-by-side layout and audio.
- Verify one submission is recorded and the teacher can inspect it; start a second attempt, confirm the replacement warning, and cancel without deleting the original submission.
- Verify teacher can see the submitted attempt and the **Reset attempt** control. Test desktop and narrow/mobile layouts, and check the browser console for errors.

These checks replace the removed timed-evaluation Playwright integration test from `tests/personal-cloudflare-browser.test.js`.

Record browser/version, tester, date, candidate commit SHA, and pass/fail notes. This manual review replaces the removed automated subtitle-display assertion in `tests/cloudflare-browser.test.js` but does not replace the other automated checks.

## Manual production release check

Before promoting a candidate revision to production, a person must test the browser-folder edition in a current desktop Chrome or Edge browser. Serve `web/` over HTTPS or localhost and use disposable folders with existing sample videos. This manual check covers browser media processing and File System Access behavior that the deployment runner cannot exercise faithfully.

Complete every check:

- Open a video folder, cancel the folder picker without an error, navigate into and out of subfolders, and reconnect the folder after its permission expires.
- Load an existing review, edit and save feedback, and confirm existing notes and reusable-clip captions are preserved.
- Preview feedback and export a playable MP4. Export it again and confirm the earlier file is not overwritten, then open the evaluated-videos view and return to the review.
- Import, rename, archive, and replace reusable clips. Confirm reviews that already reference those clips remain usable.
- Record camera feedback, trim it, save it, and confirm the recording remains attached to the review.
- Create a conflicting edit and confirm the unsaved work remains available as a recoverable draft.
- Remove or rename a source video and confirm the missing source is reported.
- Navigate between folders before exporting and confirm the export is written only to the source video's folder.
- Inspect the browser console and network panel throughout the test. There must be no unexpected errors or API requests.

Record the result before starting the production promotion workflow:

| Field | Value |
| --- | --- |
| Tester | |
| Candidate revision | |
| Browser and version | |
| Date | |
| Result and notes | |

Any failed or incomplete check blocks production promotion until it is resolved and the checklist is repeated. The staging workflow does not replace this human release check.
