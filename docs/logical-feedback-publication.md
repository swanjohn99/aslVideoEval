# Logical feedback publication in the Cloudflare studio

**Save** still enables the teacher's final review preview and locks student replacement.
**Publish** now commits that review as read-only metadata in Cloudflare D1.
It does not render or upload a combined MP4, replace the student's source asset,
or delete the original recording.

The published review retains ordered timestamps, notes, selected feedback video
asset IDs, overlay placement, and a snapshot of descriptions for selected library
clips. The browser uses the existing teacher preview timeline to play the same
sequence for the teacher and the student, with correction videos remaining separate
local browser media sources. Published reviews cannot be edited; publishing and
feedback controls disappear. Previously published rendered MP4s still work.

The student receives only the specific clips referenced in their own **published**
review, not the teacher's library catalog. The existing authenticated
`/media/:assetId` endpoint validates each request against that student's
published review before retrieving a clip from private R2; no extra access-control
service or public bucket is needed.

Tests cover metadata-only publication, source asset retention, selected-clip-only
media access, no private notes or library disclosure, and teacher/student UI.
