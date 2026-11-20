# Universal video lifecycle events (D1)

The four names below are **accepted logical transitions**, not independent
media statuses, browser-local events, or events emitted by R2 itself:

| Event | Authoritative D1 boundary |
| --- | --- |
| `UPLOAD_STARTED` | First accepted submission intent enters `pending_media` |
| `UPLOAD_COMPLETED` | Worker verified the R2 upload, committed the workflow, and made that intent `ready` with the new asset |
| `REPLACEMENT_STARTED` | Accepted replacement supersedes the former intent/asset and enters `pending_media` |
| `REPLACEMENT_COMPLETED` | Worker committed the replacement asset and made the intent `ready` |

The student Upload file-selection confirmation and recorder Save begin the
client workflow. Browser media is first persisted locally; offline/network
delays can postpone D1 acknowledgement. **The log records D1 acceptance,
not the moment of a local UI click.**

## Shared infrastructure

- `cloudflare/media-lifecycle-events.js` exports the four event constants,
  `mediaStartedStatement`, and `mediaCompletedStatement`.
- `media_lifecycle_events` in D1 is an idempotent, append-only event journal;
  one start and one completion are permitted per immutable workflow/generation.
- `destination_key` and `workflow_id` are independent of UI roles.
- R2 file bytes are never hashed or accessed to create these events.
- Events are **not the source of truth** for current playback, review lock,
  or readiness; use the existing D1 destination/intent records.
- The separate irreversible `media_replacement_locks` table enforces
  `REPLACEMENT_NOT_ALLOWED`.

## Adding another video interface

1. Choose a stable `destination_key` for that logical video, backed by an
   existing media workflow and its generation fence.
2. In the same `env.DB.batch` as the destination's successful pending-state
   mutation, append `mediaStartedStatement(env,{eventType,workflowId,
   acceptedSql,acceptedArgs,...})`. `acceptedSql` must prove the mutation
   actually won; never emit on an attempted, canceled, or rejected operation.
3. In the same D1 batch as the successful R2-verified destination commit,
   append `mediaCompletedStatement(env,{workflowId,readySql,readyArgs,...})`.
   The helper reads the original start event to select the correct completion
   type. `readySql` must prove the authoritative destination points to the
   committed workflow/asset.
4. Keep workflow acceptance conditional on applicable persistent locks. An
   already accepted operation can finish if a lock is set later.
5. Update that interface's buttons and explicit selection/Play D1 freshness
   checks separately. The shared event writer does not prescribe UI labels.

**Safety:** The SQL guards are trusted server-authored expressions, not values
taken from an HTTP request. Bind all caller-provided identifiers as parameters.

## Current wiring

Only ordinary student assignment upload/record and replacement are connected:

- `cloudflare/student-submissions.js`:
  `finalizeStudentSubmission` / `replaceRegularStudentSubmission`
  log the accepted start event in the same D1 batch as the pending intent.
- `attachmentStatements` logs the corresponding completion only when the
  current intent becomes ready. This runs both after the upload completion and
  when the verified upload was already complete before final Submit.
- `reserveStudentDraftWorkflow` establishes the teacher instructional-video
  lock at the **earlier accepted upload reservation**, before R2 readiness.
  The lock is conservative and does not wait for the event journal's final
  submission-intent acknowledgement.
- Other video resources can use the same helpers later; no implicit event
  logging was added for Library, feedback clips, unit discussion or teacher
  instructional-video uploads.

For the current destination, inspect recent events with:

```sql
SELECT event_type, workflow_id, generation, asset_id,
       superseded_asset_id, occurred_at
FROM media_lifecycle_events
WHERE destination_key = ?
ORDER BY id;
```
