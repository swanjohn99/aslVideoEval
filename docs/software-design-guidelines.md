# Software design guidelines

These guidelines define the default architecture for new features, schemas,
APIs, and storage mechanisms. Business rules remain authoritative for product
behavior. Justify deviations with a concrete requirement or measured limitation.
These defaults do not by themselves require rewriting existing storage.

## 1. Browser-first processing

Perform searching, filtering, sorting, grouping, and data manipulation in the
browser wherever practical. Introduce server-side processing when required by
correctness, access rules, or a concrete performance or scale requirement.

The server remains authoritative for authorization, publication visibility,
submission eligibility, and protection of accepted student work. Never send
private content to an unauthorized browser and rely on browser filtering to
hide it. Browser validation does not replace authoritative server checks.

## 2. JSON-first persistence

Prefer a single JSON document over normalized child rows when the collection:

- Belongs to one user or logical entity.
- Shares an authorization boundary and is normally loaded and saved as a unit.
- Is searched and manipulated in the browser.
- Does not require independent server-side querying of its individual records.

Choose document boundaries by how data is authorized, loaded, and saved, not
ownership alone. Class structure uses one JSON document per class, matching
per-class saves and conflict detection. Keep independently controlled student
work and access records separate from the editable class definition.

## 3. D1 as persistence and synchronization

Minimize D1 operations by design rather than optimizing unnecessary database
operations afterward. Reuse cached data and check lightweight revision metadata
before downloading unchanged documents where practical.

Use IndexedDB for local drafts and cached application data; browser code
performs local processing. Use D1 for durable server state and synchronization
metadata, with authorization and authoritative validation enforced by server
code. Store media bytes in R2.

Document saves must be atomic and detect conflicting changes without silently
overwriting newer work. Preserve local drafts when saving fails or conflicts
occur. Follow the existing business rules for retries and manual recovery;
these guarantees do not require speculative history or recovery systems.

## 4. Relational storage requires justification

Individual database rows are appropriate when the server must independently
query, authorize, update, or enforce constraints on individual records, or when
document size and concurrent editing justify them. Record the concrete reason
in the relevant design document or change description.

| Data | Preferred storage |
| --- | --- |
| Student personal tags | JSON per student |
| Teacher personal preferences | JSON per teacher |
| Class structure | JSON document per class |
| UI preferences | JSON per user |
| Enrollment and access control | Relational records |
| Account, identity, and session records | Relational records |
| Independent student submissions | Relational records |
| Videos and attachments | File bytes in R2; ownership and access metadata in appropriate server storage |

These are defaults, not a requirement to create a separate table or document
for every entry. Reuse an existing document when its authorization and save
boundaries fit. File references alone never grant access.

## 5. Keep storage simple

Use plain JSON by default. Introduce compression, chunking, additional indexes,
or tables only when a concrete requirement or measured limitation justifies
them. Reuse existing data and mechanisms before introducing new abstractions.
Simplicity must preserve authorization, atomic writes, conflict detection, and
protection against data loss.


## 6. Clean-slate media deduplication rollout

For the explicitly approved [content-addressed media rollout](../R2.md#clean-slate-deployment-and-single-runtime-contract), use one current upload protocol, one fingerprint algorithm and one storage model. Do not add protocol-version branches, nullable completed-media compatibility pointers, legacy raw-key fallbacks, dual writes, compatibility views, or old-data backfills. Use the clean D1 schema and clean browser storage rather than migrating legacy records. Coordinate cutover across server, schema, client and environment-specific R2 bindings, with stale-client rejection. Do not interpret this project-specific exception as permission to discard data on ordinary releases.

Reuse the existing verified-part logic and consolidate shared physical-object resolution, logical serving and temporary cleanup into common services. Keep logical authorization and HTTP headers separate from physical bytes. Atomic D1 transitions, R2/D1 interruption recovery, idempotency, and post-cutover offline protection remain mandatory. Disable legacy physical deletion before enabling canonical deduplication; defer canonical GC to its dedicated implementation phase.

For [canonical media retirement](../cloudflare/media-deletion-service.js), available completed media must keep a verified physical pointer. A logical record may clear that pointer only through guarded terminal retirement after its retained usages and protected work are gone, preserving its ID and historical metadata. This narrow terminal state is permitted by design; nullable active-media compatibility pointers and raw-key fallback remain prohibited. Use the existing reference registry and upload reservations for indexed expiration and shared lifecycle guarantees across videos and attachments.

## HTML-first UI architecture

- Prefer static HTML for predictable panels, controls, loading and empty states.
  Use native `template` elements for repeated components; bind user data safely.
- Use CSS for layout, responsive behavior and visual states. The initial HTML
  must match the current application's layout, not expose obsolete controls.
- Mount persistent components once where practical. Prefer delegated handlers
  and update only changed DOM elements; preserve focus, scroll and active media.
- Assemble modular HTML fragments at build time rather than fetching at runtime.
  Do not introduce a rendering framework without a concrete need.
- Keep browser-first processing, offline behavior and server-side authorization.
  Do not reuse live controllers across contexts until asynchronous ownership
  and pending work are safely scoped.

### Shared HTML partials for Classes and Libraries

Use `web/templates/*.html` as the authoritative markup for shared static components. Native `<template>` elements hold repeated or conditional structures. Pages contain generated snapshots between `<!-- html-partial: name.html -->` and `<!-- /html-partial -->` so the standalone Studio, local development and raw static browser fixtures still work. Edit the partial, run `npm run html:sync`, and commit the generated page updates; `npm run html:check` and Classes integration tests reject stale snapshots. The Cloudflare build assembles the deployable pages before release hashing and offline asset generation. No browser fetches, runtime templating engine, extra API calls or DB operations are introduced. Partials are source-only and must not be fetched by application code. Use scoped data hooks for repeated instances, avoid duplicate live IDs, and bind state and permissions in the existing controllers.

The duplication checker and advisory report scan maintained HTML, not repeated build output. They reuse the assembler's registered page list and validate every snapshot against its authoritative template before masking only the verified generated block in a temporary scan tree. Never manually edit generated blocks or use markers to hide duplicated source; all authored templates and surrounding HTML remain subject to the ordinary jscpd thresholds. Register new pages in the assembler, keep snapshots synchronized, and retain full-page HTML validation. See [HTML partial-aware duplication](quality-duplication.md#html-partial-aware-duplication).

Sequence: infrastructure; shared teaching library shell; common node editor and settings; schedule components; Unit Library and popovers; teacher/student hierarchy; organizer; incremental DOM updates. Keep each PR behavioral-equivalent; do not mix incremental rendering or business-rule changes into markup extraction.

## Instructional workspace ownership

For the confirmed [five-workspace policy](business-rules.md#teacher-saves), reuse the existing account-scoped Web Locks and local storage. Separate saved-only browsing from ownership-gated mutation, synchronization and pending-save recovery. Read-only controls and the operation boundary must agree; browser ownership is coordination, not a substitute for server authorization or cross-device revision checks. Avoid new storage or API mechanisms where existing accepted snapshots suffice. See [Library alignment](shared-library-interface.md#single-editor-workspace-alignment) for the implementation status.

## Pull request quality checks

GitHub Actions is the authoritative PR validation environment. Local execution is optional. For local debugging, run `npm ci`, then `npm run quality -- <actual-base-sha>` and `node --test tests/quality.test.js`. For a branch targeting main, the PowerShell base expression is `(git merge-base HEAD origin/main)`.

The **Lint and architecture** job compares the PR merge result with its
base commit. JavaScript and TypeScript findings are matched by file, rule,
message and trimmed source line. Moved lines retain their existing findings.
Edited lines and renamed files must meet the current rules. Inline ESLint
overrides are disabled. Generated dist, vendor and minified files are excluded.

Keep shared logic independent of runtime implementations. Pass I/O operations
into domain functions and Classes views from the caller. For example, pass
a load function instead of opening IndexedDB in a view. Only Classes code
may import its private views. The controls module is public. Reviewers should
also check indirect dependencies and service ownership, which static rules
cannot fully determine.

Dependency-cruiser scans web, cloudflare and shared for cycles, forbidden imports and transitive access to the documented infrastructure entry points. Worker-to-browser exceptions remain zero. Duplication and dead-code checks compare individual findings using the same installed toolchain on both revisions. The manual HTML quality report remains an on-demand audit, separate from PR scanners. See [static analysis scope and commands](static-analysis-plan.md) for the exact blocking and advisory rules.

The [static analysis plan](static-analysis-plan.md#ci-and-protection) lists recommended check names and the verified limits of branch-protection access. Configuring a workflow does not make its checks required. The owner must approve protection changes separately. Quality checks run independently from deployment.

## Browserless acceptance

Optionally run `npm run acceptance` for local changes or
`npm run acceptance -- (git merge-base HEAD origin/main)` for a branch in
PowerShell. PR CI runs the same baseline independently and passes the base SHA to each focused quality check once. Use `npm run test:baseline` to run just the Node tests.

The baseline exercises student access and response saves, Library offline
retries and conflicts, staging resource isolation, and architecture rules.
Deployment policy tests parse the two deployment workflows, check common
test commands and root npm scripts, and require rollout preparation,
remote migrations and verification before changing availability. Staging
defaults to preview with reset disabled. These checks cannot validate the
live environment or arbitrary scripts invoked by a workflow.

Keep judgment calls such as whether an abstraction is justified or a
behavior change was approved in review. For a new enforceable rule, add a
test that fails on a concrete violation and include it in the baseline.
