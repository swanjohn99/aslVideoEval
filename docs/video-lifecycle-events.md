# ClipResponse — shared D1 video lifecycle and permanent locks

There are **five** generic events in the same `media_lifecycle_events`
journal. They are independent of specific interface labels or user roles.

| Event | When D1 records it |
| --- | --- |
| `UPLOAD_STARTED` | A new video is accepted as the pending authoritative submission |
| `UPLOAD_COMPLETED` | Worker verifies R2 media and commits the new asset as ready |
| `REPLACEMENT_STARTED` | D1 accepts a replacement, invalidates the old video and makes the new one pending |
| `REPLACEMENT_COMPLETED` | Worker verifies R2 and atomically commits the replacement asset |
| `REPLACEMENT_NOT_ALLOWED` | The first successful irreversible lock insert for a logical video destination |

**D1 remains authoritative.** The event journal is a durable append-only
history, not the source of current media readiness or permissions. The separate
`media_replacement_locks` table remains the permanent lock authority.

A student clicking file-picker OK or recorder Save initiates the client media
workflow. Video bytes persist locally first, so D1 acknowledgement can happen
later if offline. Neither a dialog opening nor local-only persistence is a
server-accepted event.

## Why the fifth event is reliable

An `AFTER INSERT` SQLite/D1 trigger on `media_replacement_locks` appends
`REPLACEMENT_NOT_ALLOWED` **in the same transaction** as the first lock
record. `INSERT OR IGNORE` of an existing permanent lock does not insert a
second event, regardless of whether a teacher, a timer, or an automation
attempted the write.

There is exactly **one lock event per destination key**. It contains:
`destination_key`, `actor_id` (nullable for automated processes),
`trigger_kind`, and `occurred_at`. A lock is not an upload workflow,
so `workflow_id` and `generation` are intentionally `NULL` on that event.
Event history cannot be updated or deleted. A lock event cannot be inserted
without a corresponding authoritative lock.

The migration `9999_zzzzzz_media_lock_lifecycle_event.sql` upgrades the
previous four-event table **without dropping recorded events**, and backfills
one event for each lock that already exists.

## The one shared backend API

Use `createVideoLifecycleService(env)` from
`cloudflare/media-lifecycle-events.js`. It exposes the same operations to
every future video interface, without exposing a privileged public HTTP
endpoint:

```js
import {createVideoLifecycleService} from './media-lifecycle-events.js';
import {replacementDestination} from './media-replacement-locks.js';

const lifecycle = createVideoLifecycleService(env);
const destinationKey = replacementDestination('library', videoId);

// A separately authorized timer/teacher/Worker can permanently lock it.
// The D1 trigger logs REPLACEMENT_NOT_ALLOWED, atomically, on first insert.
await lifecycle.lockReplacement({
  destinationKey,
  triggerKind: 'timer',
  triggeredBy: null
});

// Any interface can read the same authoritative lock:
const locked = await lifecycle.isReplacementLocked(destinationKey);
const history = await lifecycle.listEvents(destinationKey);
```

For a lock that must be conditional on another database mutation, use the
shared `lockStatement` in **the same D1 batch**:

```js
await env.DB.batch([
  acceptedOperationStatement,
  lifecycle.lockStatement({
    destinationKey,
    triggerKind: 'workflow_milestone',
    triggeredBy: actorId,
    acceptedSql: 'EXISTS(SELECT 1 FROM accepted_operations WHERE id=?)',
    acceptedArgs: [operationId]
  })
]);
```

That SQL predicate must prove the guarded operation was accepted. The
`acceptedSql`/the other predicates described below are trusted SQL authored
by the backend, **not strings supplied by clients**. Authentication and
authorization are always checked by the calling service.

The same API supplies lifecycle statement builders for uploads:

- `lifecycle.startStatement({eventType,workflowId,acceptedSql,acceptedArgs})`
  is appended to the D1 batch that accepts a new or replacement pending
  destination. Use `lifecycle.events.UPLOAD_STARTED` or
  `lifecycle.events.REPLACEMENT_STARTED`.
- `lifecycle.completeStatement({workflowId,readySql,readyArgs})` is
  appended to the R2-verified commit batch. It **derives** the corresponding
  upload/replacement completion type from the preceding start event in D1.
- `lifecycle.lockStatement(...)` or `lifecycle.lockReplacement(...)`
  sets the permanent lock. The **database trigger** creates its fifth event;
  callers must not also manually insert a lock event.
- `lifecycle.reviewLockStatement(...)` adapts the existing submission
  review-source fencing to this same locking path.

No component needs its own event tables, lock columns, or UI-dependent event
names. A new interface identifies its stable destination, enforces its
authorization and mutation fences, and reuses the statements above.

## Stable destination identity

Lock/event keys name a **logical destination**, never an R2 object, cache
Blob, transient upload, or workflow generation.

Examples:

| Interface | Destination key |
| --- | --- |
| Student assignment response | `submission:<assignment_id>:<student_id>` |
| Teacher instructional assignment video | `assignment:<assignment_id>` |
| Library clip | `library:<clip_id>` |
| Unit instructional video | `unit_video:<unit_id>` |

Use `replacementDestination(kind,id,ownerId?)` to construct canonical keys.
Locks are one-way for each key. If an operation is accepted *before* a lock is
created, it can still finish. Operations not yet accepted must honor the lock
atomically when trying to begin.

## Current wiring and deferred interfaces

The student assignment Upload/Record flow currently writes all **four**
upload/replacement events:

- `finalizeStudentSubmission` logs `UPLOAD_STARTED` for a first accepted
  pending intent.
- `replaceRegularStudentSubmission` logs `REPLACEMENT_STARTED` while
  invalidating the old submission.
- `attachmentStatements` logs `UPLOAD_COMPLETED` or
  `REPLACEMENT_COMPLETED` only when the Worker-verified asset is committed
  and the authoritative intent becomes ready.

The same infrastructure writes lock events automatically:

- The **first accepted student media reservation** locks the teacher's
  instructional assignment-video destination immediately, before R2 finishes
  and potentially before a later submission intent is acknowledged.
- The teacher's first successful review-start/Done locks that student's
  submission destination.
- Any future authorized lock setter automatically receives the fifth event.

Other video interfaces (Library, unit, feedback, etc.) are **not yet wired**
to the four upload/replacement events. They can be added using the same
service without changing its schema or lock behavior.

## Inspecting event history

```sql
SELECT id,event_type,destination_key,workflow_id,generation,
       asset_id,superseded_asset_id,actor_id,trigger_kind,occurred_at
FROM media_lifecycle_events
WHERE destination_key = ?
ORDER BY id;
```

Use explicit selection or Play to check D1 freshness, and fetch R2 bytes only
when the current asset differs from the browser cache. No continuous polling
is required.
