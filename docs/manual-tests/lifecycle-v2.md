# Staging lifecycle v2 acceptance

For content lifecycle version 1, use the superseding
[PRD 7 rollout runbook](../lifecycle-rollout.md) and
[owner acceptance record](../lifecycle-prds/07-acceptance.json). Both deployment
policies differ: staging defaults to verified preview, while production defaults
to maintenance. Legacy staging activation/backfill has been retired. The following is historical media-v2 acceptance context, not the
content activation procedure. No automated suites should be run for PRD 7.

Use https://clipresponse-staging.michelle-boruah.workers.dev with separate teacher
and student browser profiles. The single-tab rule is per account and profile.
Production and the browser-folder edition retain their existing protocol.

The staging deployment builds the complete client, verifies resource identities,
schema and deployed assets, then applies the explicitly selected policy.
Preview is the default for staging testing. Check the deployment result and verify writes are enabled before testing.
Reload open staging tabs after deployment. The server capability response is
the authority; browser storage flags cannot activate the protocol.

1. Teacher: create a class, invite the student's email, and add an ordinary
   assignment. Verify class setup, prompt uploads and quizzes still work.
2. Student: record or upload a take. It appears as **Draft**, with **Play saved
   take** and **Submit final video**. Play it, reload, and play it again. The
   teacher must see no submission before final Submit.
3. Disconnect the network and press **Submit final video**. Expect **Submit
   queued on this device**, not Submitted. Reconnect: the same selected take
   is submitted automatically. While bytes are pending the teacher sees
   **Submitted · video synchronizing**, with no playable source.
4. After synchronization, verify playback on both accounts. Try replacing or
   re-recording after final Submit: it must be disabled. Repeat a reload during
   upload and verify it resumes without creating a duplicate submission.
5. Teacher: enter timestamped feedback and reload before Done. The draft must
   remain on this device, without appearing on the student account. Press
   **Done**, or Play/Seek while the editor is open, and verify it persists.
   An offline/failed Done must leave the editor open and prevent that action.
6. Record a feedback clip, press Done while it uploads, then Publish. Expect a
   queued publication. Close the teacher tab and reopen it to resume any media
   that had not finished uploading. Publication completes on the server without
   pressing Publish again. Verify the student can play the clip, without seeing
   private notes. Repeat with **Cancel publication** before media completes.
7. Create a timed assignment with two attempts. Complete the first take and
   play it; it remains a private draft. Start a retake, verify a fresh timer and
   the shared teacher/camera interface. Completing the final allowed take
   auto-submits it. Explicit earlier Submit forfeits unused attempts. Teacher
   reset must invalidate old takes and allow a fresh attempt.
8. Open another staging app tab under the same account/profile: expect the
   blocked-tab notice. Close the owner and use Retry. Sign out and switch
   accounts; neither drafts nor video URLs may cross account boundaries.

Run `node scripts/lifecycle-staging.mjs status` with the existing deployment
credentials and prepared schema-scoped config to inspect staging. `maintenance`
disables new writes; use the runbook's preview/resume commands for recovery.
Mutations verify the staging identities. The existing D1
schema forbids downgrading protocol 2 to 1; deploy a compatible fix in maintenance
if necessary. Do not reset the database or delete retained browser recordings.

The historical `test:lifecycle:integration` suite remains available but is not
run under the PRD 7 instruction. Manual checks above are not marked passed until
observed by the owner.
