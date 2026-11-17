# Manual checklist — Uploaded video source and optional continuity analysis

This feature is best-effort, nonblocking, and runs only in the student's browser. It does not establish proof of continuous recording. No automated continuous-recording tests are included in CI.

## Preparation
- [ ] Apply `migrations-personal/0026_submission_continuity.sql` in staging D1 before deploying the Worker.
- [ ] In Classes, enable **Continuous recording only** on one regular assignment; leave another regular assignment unchecked.
- [ ] Have student and teacher accounts with access to both assignments.

## Student uploads
- [ ] Upload an ordinary video to the enabled regular assignment and verify submission completes without waiting for analysis.
- [ ] In the teacher's Studio sidebar confirm the submission shows **Uploaded video**.
- [ ] In D1 verify `submissions.recording_source = 'uploaded'`.
- [ ] After the browser's idle period, refresh the teacher page and verify D1 `continuity_analysis_status` becomes one of `skipped`, `no_obvious_anomaly`, or `possible_discontinuity`.
- [ ] If the result is `possible_discontinuity`, the teacher sees **Possible discontinuity — verify manually**.
- [ ] If the result is `skipped`, the teacher sees **Continuity analysis skipped**; upload remains successful.
- [ ] Repeat with a large video or low-performance device; analysis should be skipped without slowing or blocking the upload.
- [ ] Replace the uploaded video; confirm the D1 source/status track the *replacement* and stale asynchronous results cannot update it.

## Direct recording and timed assignments
- [ ] Use Record and Re-Record on the same regular assignment. Confirm **Uploaded video** is *not* shown.
- [ ] Verify D1 `recording_source = 'recorded'`, with no optional uploaded-file analysis.
- [ ] Upload a file to an ordinary assignment with continuous recording OFF; label it **Uploaded video**, but do not perform optional analysis.
- [ ] Complete a timed evaluation; ensure its flow is unchanged and the optional analysis is not invoked.
- [ ] Verify quizzes remain unaffected.

## Resilience and privacy
- [ ] Close the upload tab before idle analysis runs; submission should remain stored and the analysis can remain `not_checked`.
- [ ] Simulate an analysis/decoding failure; confirm no upload failure and a `skipped` result when possible.
- [ ] Check the analysis sends no video frames to any service; only the status and optional suspect timestamps reach D1.
- [ ] Verify browser console and Worker logs show no unhandled errors.
