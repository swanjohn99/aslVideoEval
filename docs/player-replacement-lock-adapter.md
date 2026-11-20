# Universal D1 player Record/Upload lock adapter

All video players using `web/uploader-player-actions.js` share the same
optional lock lookup. **It is a UI adapter, not a substitute for backend
authorization or a media workflow.**

## Configure once

```js
import {
  createUploaderPlayerActions,updateUploaderPlayerActions,
  checkPlayerReplacementLock
} from './uploader-player-actions.js';

const toolbar=createUploaderPlayerActions({
  checkReplacementLock: destination => checkPlayerReplacementLock(
    path => storage.request(path,{method:'GET'}),destination),
  isOffline: () => studioConnectivity.isOffline(),
});
```

On every video selection (including selection of a new video in the same
player), provide the **current logical destination** and existing permissions:

```js
updateUploaderPlayerActions(toolbar,{
  isUploader: currentUserOwnsVideo,
  closed: interfacePreviouslyClosed,
  hasVideo: !!currentVideo,
  destination: {kind:'assignment',resourceId:assignmentId}
});
```

When an interface does not have a destination yet, pass `destination:null`.
It behaves exactly as before; no extra D1 calls, no accidental sharing of a
lock from another player.

## What happens

- The shared adapter reads the authenticated D1 lock on selection, once per
  destination. It does not poll or access video bytes/R2.
- If D1 reports `replacement_not_allowed:true`, Record/Upload disappear,
  the closed label is displayed, and Download stays available.
- The existing `closed` state remains authoritative for restrictions unrelated
  to this new lock. The adapter never grants a permission.
- Record/Upload clicks trigger another D1 read. The click is **not delayed**
  for the HTTP response, because browsers require the original user gesture to
  open a file picker or request the camera. The Worker still applies the
  authoritative D1 lock when Save/OK creates the new workflow.
- A stale response for another selected destination cannot modify the new
  player's controls. A confirmed lock cannot turn off for the same destination.
- Offline/unavailable D1 leaves existing UI and local queue behavior intact.
  Server-side lock guards must still reject uploads which became disallowed.
- A generic default closed tooltip is provided; an interface may supply
  `closedTooltip` to override it without changing the lock logic.

## Existing destination authorization

`GET /api/media/replacement-lock?kind=...&resource_id=...` supports:

| Kind | Identity | Authorized read |
| --- | --- | --- |
| `submission` | Assignment ID (owner derived from session) | Enrolled student |
| `assignment` | Assignment ID | Class teacher |
| `inbox` | Teacher inbox review ID | Owning teacher |
| `library` | Stable Library entry ID | Owner of the Library workspace |
| `unit_video` | Posted unit video ID | Unit's teacher |
| `asset` | Immutable asset ID | Asset's uploader |

The `asset` namespace is useful for existing one-off video previews but
should **not** be used as a logical replacement destination for future media
that may change assets; use a stable resource ID instead (e.g. `library`).

## Adding a new interface

Reuse this adapter and specify its stable resource identity. If the kind is
new, extend the authenticated server lookup with an ownership/access check
**before** querying the lock. To enforce the lock against direct API calls,
add the same atomic `REPLACEMENT_NOT_ALLOWED` guard to the destination's
workflow acceptance and attachment mutations. The shared toolbar cannot
provide backend enforcement by itself.
