# Manual test checklist — Continuous recording only

Run against the **staging** environment after the D1 migration is applied. This checklist is not invoked by CI.

## Teacher assignment editor
- [ ] Create a **regular** assignment. Confirm **Continuous recording only** checkbox is visible and unchecked by default.
- [ ] Check the box and save. Reopen Edit; confirm it remains checked after refresh.
- [ ] Uncheck and save. Reopen Edit; confirm it remains unchecked.
- [ ] Enable **Turn into a Timed Assignment**; confirm the checkbox is hidden and that a timed assignment remains unaffected.
- [ ] Create or edit a **quiz**; confirm the checkbox is not applicable to the quiz.
- [ ] Check an existing regular assignment without submissions to confirm backward-compatible default behavior.

## Student first recording
- [ ] Open a regular assignment whose teacher enabled **Continuous recording only**.
- [ ] Select **Record video**. Confirm the recorder shows **Pause disabled** rather than **Pause**.
- [ ] Confirm the pause control cannot be clicked or activated by keyboard.
- [ ] Start, stop, preview, and submit the recording; confirm upload succeeds and the video plays.
- [ ] Open another regular assignment without the checkbox; confirm normal **Pause / Resume** functionality still works.

## Student Re-Record
- [ ] For an eligible submission, select **Re-Record**. Confirm **Pause disabled** appears and cannot be activated.
- [ ] Stop and submit the new recording; confirm it replaces the submission and can be played.
- [ ] Verify re-record restrictions still apply once teacher review has begun, independently of this checkbox.

## Other submission paths
- [ ] Confirm ordinary video uploads and **Replace** file uploads still work. Uploaded videos are *not* guaranteed to be unedited or continuous.
- [ ] Confirm timed evaluations and quiz interactions have unchanged behavior.
- [ ] Confirm a camera disconnect / recording error does not incorrectly count as an intentional pause.
- [ ] Confirm the teacher assignment editor's own video-recording control is unaffected.

## Deployment / database
- [ ] Verify migration `migrations-personal/0025_continuous_recording.sql` applied to the intended staging D1 database.
- [ ] Check persistence after closing and reopening the browser.
- [ ] Verify no new errors in the browser console or Cloudflare Worker logs during save and recording.

**Outcome:** Record pass/fail and device/browser for each item, plus screenshots or console errors for failures. Manual testing does not block deployment automatically.
