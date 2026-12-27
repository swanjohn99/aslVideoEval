# Prototype batch rehearsal (#645)

Run `node --test tests/ci-batch.test.js` with Node 22 and Git. The owner approved the scenarios in the #640 conversation on December 27, 2026. Mandatory fixtures select the new file via test:quality. The pilot accepts only a test publisher and sibling local origin under a temporary ci-batch directory. It never requests an application deployment. Remove the experimental module and test to retire the rehearsal.

## Workflow

- Enqueue a ticket ID, exact base revision and any dependencies already in the queue. The local queue records the resolved head and cycle. A separate Git ref pins each ticket even when its original branch advances. Inspect stale branches and preserve both versions for manual reconciliation.
- Inspect inventory before choosing a subset. Publishing takes an explicit list of at most five tickets and requires all outstanding predecessors. Each step takes the same local lock as the single-ticket publisher. Ready tickets run in numeric order. The pilot rejects startup drift and requires main to be integrated before batching.
- A detached worktree tries the combined merge. The synthetic check rejects two individually compatible files together. The queue records diagnostics and retains both entries. Review the failed combination and authorize a smaller list explicitly. Conflicted trial worktrees are kept for review and block further publication until resolved.
- The publisher fast-forwards to the checked candidate, repeats preflight, checks tips and ticket heads and pushes normally once. No hooks are bypassed. After interruption inspect inventory and the pending record. Once the publisher is known to be idle, recover any abandoned lock per the worktree guide and call recover. A matching remote candidate completes bookkeeping without another push. Divergence requires review.
- Freeze pins both tips. Finish the current queue before freezing. New work retains its own refs and next-cycle number. Review local refs, remote refs and dirty worktrees before any owner operation. The pilot does not refresh or reset branches. Resume only following an independently authorized refresh at the approved main revision. Both pinned tips must be ancestors. Squash ports require manual proof and stay blocked. Five preserved commits must reappear exactly once after publication.

## Activation still requires review

The temporary repositories supply synthetic startup and preflight scripts. The tests exercise Git and the publication protocol without calling GitHub, simulating an owner identity or issuing acceptance tags. Real adoption still needs registration checks against #624, the reviewed browser-free trial command rather than detached full preflight, live freeze and PR guards, owner authorization and a review of outstanding refs across machines. Keep the existing single-ticket workflow for application work.
