# Offline and concurrency regression evidence (O, issue #416)

These tests execute the production class controller, class store, codecs and student response store. They add the following gaps beyond the existing `tests/sync-resilience.test.js` (quiz retries in memory) and `tests/class-save-failures.test.js` (memory-backed transaction fault injection).

| Case | Observable assertions | Boundary |
| --- | --- | --- |
| Two same-namespace controllers | One frozen transfer; waiting caller becomes clean; accepted revision and complete saved/working data match | Controlled transport and shared memory storage; real controller lock |
| Conflicting sessions | First document remains accepted; second draft, tags and frozen bytes survive reopen; known conflict never auto-retries | Two independent local stores, revision-checked controlled transport |
| Edit during asynchronous preparation | Stale freeze rejects `LOCAL_CHANGED` before network; newer draft survives reopen and its actual compressed bytes are sent on retry | Deferred codec boundary and production serial guard |
| Native transaction abort | An exception inside the actual IndexedDB update transaction rejects; no transfer; reload restores the exact original draft with no partial outbox | Chromium IndexedDB, production adapter; no memory replacement |
| Accepted response lost | Reload retains frozen save ID and compressed bytes; retry is identical; controlled remote accepts that ID once; final saved revision is 2 | Chromium IndexedDB plus controlled idempotent transport |
| Account changes during pending receipt | B cannot hydrate A; closed A owner cannot overwrite B; A retains its pending request and can retry; B's unsent draft survives its own reopen | Same browser context, separate real account-scoped databases, explicit production owner disposal |
| Out-of-order quiz receipts | Older receipt cannot replace revision 2, discard answers or revive pending work after reload | Chromium IndexedDB with controlled receipt ordering |

No test sleeps or retries assertions. Deferred promises control exact race order; each browser test uses a fresh browser context and a local static module server. There are no live accounts, external services, staging writes, server deployments, fixed calendar dates or synthetic source-text assertions. Browser fixtures are under `browser/` so the normal `tests/functional-sync/*.test.js` browserless glob has no browser dependency.

Commands:

```powershell
node --test tests/functional-sync/concurrency.test.js
npx playwright install chromium
node --test tests/functional-sync/browser/indexed-recovery.test.js
node --test tests/sync-resilience.test.js tests/class-save-failures.test.js
npm run acceptance -- 83f461c40a274fa8c60091bada3d035b0f682008
npm run test:quality
```

Proposed integration: run the browserless file in the unconditional functional-policy job and the separate browser file in an isolated PR/merge-group Chromium job. Deployment remains independent. The integrator owns root package/workflow wiring.

## Effectiveness and limits

The browserless suite passed 3/3, zero skips (509 ms initially on Node 24). Two disposable actual-source mutations were assertion-killed: removing the serial guard caused the stale preparation test to fail with a missing expected rejection; removing per-class controller serialization caused the waiting caller to return pending instead of clean. Both exited 1. The original source checkout remained unchanged. These are targeted adverse experiments, not a broad mutation score.

Controlled transport receipts exercise client state decisions; they do not certify the real server's idempotency, authorization or transaction implementation. N owns that server-side evidence. The account test uses explicit store/controller disposal and account IDs, not a complete sign-out/OAuth UI journey. Native IndexedDB evidence does not prove OPFS media durability, disk-quota recovery or browser process/power-loss resilience. A reload is a real new JavaScript owner over persisted browser storage, not a power-failure test. Full account Activity UI, offline signed media grants and cross-device authentication remain separate gaps. No physical devices are required.
