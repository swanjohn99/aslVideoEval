# Student views and archive catalogs — PR 5 handoff

Implements the isolated view workstream in PRD 04. No routes, migrations, teacher head writes, R2, or existing UI changes. Based on merged protocol v1 commit `857e9371febe6f9d7ef0040ad4b29884516dd036`.

## Exports

- `buildClassView(records, policy)` async preorder records, strict recursive public allowlist; `publicViewBytes` streams a canonical JSON array. Publisher supplies a trusted class-scoped asset registry: asset ID → {public: true, public_id, state}. Never resolve raw URLs or unapproved IDs. Private-only class revisions/rosters/tags do not alter shared bytes. Dates affect participation only.
- `createViews({storage, readStudentSnapshot})` implements four v1 view ports and authorized class descriptor/page/byte reads, conditional responses and archive page reads. Descriptor and page results are validated against the strict v1 DTOs before delivery. Each class read is reauthorized against the selected committed view; a stale document does not become authorized simply because membership continues. Storage must reauthorize each actual compressed chunk delivery in the same primary-consistent read. History delegates to student-scoped storage, not the teacher tree.
- `buildCatalogRecords`, `catalogPages`, `searchCatalog` produce bounded flat title pages and a shared predicate for owner/authorized student rows. Use the existing class-row renderer keyed by class ID. Stage pages and publish with the guarded save/archive transition. Student preferences are a separate private overlay.

## Integration prerequisites / contract gaps

Merged v1 defines per-class/history authorization and catalog page ports, but no indexed student-wide snapshot port, no compressed single-chunk read port, and no participation boundaries/feedback metadata fields in the strict manifest/overlay DTO. Inject `readStudentSnapshot(actor)` from the storage/integration provider: return {manifest, overlay, boundaries?, preferences?} from a single primary-consistent indexed read. Never scan teacher workspace JSON, and ensure the access revision covers membership AND publication across all authorized teachers (even if content revision does not change). The service rejects mismatched revisions and other students' events. Optional boundaries/preferences are exposed via readStudentContext pending a shared contract amendment. This adapter is not implemented against D1 in this PR. Student archive authorization, personal-history document entitlement (including older definitions for currently enrolled readers), returned-feedback seeding and generation-guarded publication require storage/fixture/save providers. No read path writes a teacher head.

The existing contract double has a simplified projection and teacher-only archive read; independent tests exercise the real pure projection and services against that double plus deterministic race barriers. The test double is not evidence of SQL consistency, exact compressed HTTP bytes, remote D1 performance, or full archive concurrency. PR 7 must wire the real storage snapshot and compressed chunk authorization, preserve the existing UI, and run cross-provider tests for hide/revoke and archive/save races. No production deployment.

## Completion evidence

Validated on Node 22+ with `node --test tests/classes-data/contracts/*.test.js tests/classes-data/views/*.test.js`: **38 passed, 0 failed**. `git diff --check` passed.

Coverage includes future/ended published content, all three synthetic asset states, private-field exclusion, exact shared bytes across students, private organizer search, malformed descriptor/page provider output, revision/overlay isolation, and pinned catalog continuations. Deterministic tests reject descriptor/page/stream delivery after revocation or descendant hiding and verify stream cleanup. Own-submission and returned-feedback delegation is tested with an injected student-scoped history provider, including identity/version checks after membership removal; this is not a claim that the storage double seeds feedback or authorizes older instructional bodies.

Production snapshot indexing, compressed HTTP chunk delivery, older instructional-definition entitlements, student archive authorization, and atomic archive/save publication remain cross-provider integration work for PR 7.
