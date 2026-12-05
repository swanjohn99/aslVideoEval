# PR 7 preliminary integration preflight

This is a preparatory slice, not the integrated experiment or owner handoff. The integration branch at the time of authoring contains the PRDs but not the merged provider implementations. Do not deploy this slice as an experiment.

## Proposed isolated resource identity

- Worker: clipresponse-classes-data-staging
- Origin: https://clipresponse-classes-data-staging.michelle-boruah.workers.dev
- DB (synthetic authentication and legacy services): clipresponse-classes-data-staging-auth
- CLASSES_DATA_DB: clipresponse-classes-data-staging-data
- VIDEOS (isolated, no real media seeding): clipresponse-classes-data-staging-videos

These are reserved naming choices, not provisioned resources. Use the authenticated Cloudflare account to establish the actual resource IDs. The two D1 IDs must differ. Keep CLASSES_DATA_ENABLED=0 during preliminary checks. This variable name is a proposed integration convention; this PR does not add a runtime consumer. No credentials or generated deployment configuration belong in Git.

After the resources are explicitly provisioned, construct an experiment-only JSON configuration with the existing Worker/ASSETS entry, both D1 bindings and the separate VIDEOS binding. Do not copy any production or ordinary staging IDs, scheduled triggers or routes. Run:

    node --test tests/classes-data/integration/preflight.test.js
    node scripts/classes-data-integration-preflight.mjs /path/to/experiment-only.json

The second command requires CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, makes authenticated GET requests only, and checks remote database and bucket identity. It does not prove the Worker is deployed, the schema or fixtures match, or writes are enabled.

## Remaining integration gates

1. Merge and execute contracts plus storage, save, browser, student views and fixtures tests. Record merged SHAs and outcomes.
2. Implement authenticated route composition, legacy mutation guards, Classes-only adapter, comparison/offline startup, and build wiring against those actual public interfaces.
3. Run real HTTP/Miniflare integration and existing application regression/build checks. Exercise browser workflows and screenshot/keyboard comparisons.
4. Verify experiment hostname, deployed commit/version, DB IDs, migration set, protocol and fixture fingerprint before any seed. Keep the existing lifecycle rollout pipeline unchanged.
5. Smoke-test only isolated synthetic accounts. Activate preview writes only with all verification gates passed, then independently query experiment_state and record lifecycle_mode and writes_available.
6. Deliver actual observations using 07-evaluation.md; do not mark owner acceptance on behalf of the owner.

No resources have been created, no remote writes have been performed and no application route has been changed by this preflight.
