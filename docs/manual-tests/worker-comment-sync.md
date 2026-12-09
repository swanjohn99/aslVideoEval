# Teacher Studio worker comment synchronization

- Throttle upload bandwidth; record a video comment and press Save. Once IndexedDB accepts it, the modal and composer close. Play its pending local tile, navigate to a different assignment, and add another video before the first finishes.
- Record a reply to a student, switch assignments, and confirm the reply appears only under the original student and original timestamp.
- Disconnect after local acceptance; reload, reconnect, and verify both video and comment are recovered. Repeat after R2 commit but before comment metadata acknowledgement; no duplicate comment or upload.
- Try two tabs on the same account. Existing upload lease and comment Web Lock should prevent duplicate processing.
- Verify study comments append without replacing existing comments; simulate a concurrent class revision conflict and inspect the retry tile.
- Verify legacy student and Library authoring still work, as these retain their existing publication UI; this PR moves their media byte transfer to the shared worker when available.
- Verify no generic workspace refresh is triggered by a worker-owned comment upload. Only the active relevant thread refreshes after its metadata commit.
- Test account switch and page closure. Pending work remains in IndexedDB; a Dedicated Worker cannot continue after its owning document closes.
