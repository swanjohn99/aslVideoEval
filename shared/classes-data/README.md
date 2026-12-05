# Classes Data protocol 1 — implementation handoff

Specification: [00-contracts.md](https://github.com/swanjohn99/aslVideoEval/blob/optimize-idempotent-media-writes/docs/classes-data-prds/00-contracts.md).

These modules are deliberately not imported by existing production or staging routes.

## Public entry points

- `contracts.js`: protocol constants, canonical JSON, digest and request identity, descriptor/command/receipt/error validators, PORTS, PORT_VALIDATORS and checkedProvider.
- `codec.js`: encodeDocument(rawSource, options), decodeDocument(descriptor, readChunk, limits), decodeUtf8, verifyChunk, splitDescriptor, joinDescriptor, pageReferences. An encoder returns a complete descriptor and a replayable async stream of {descriptor, gzip}. Inject an external spool for production-size documents; the default spool is for small fixtures. A decoder is not fully verified until the consumer exhausts it.
- `model.js`: validateClass(records, context) returns an async stream of normalized preorder records {kind, parent_id, value}; classRecords converts a tree to records. validateWorkspace and materializeClass are convenience functions for small fixtures, not streaming parsers for huge classes. definitionRevision hashes the instructional fields, not the title, lifecycle, display version or roster.
- `tests/helpers/classes-data-contracts.js`: serializable example factory and injected memory providers. These are not production providers; staging and candidate generation use logical fixture trees. PRs 2 and 3 must agree on the bounded immutable generation-record stream and amend the shared candidate envelope before wiring that provider. The double does not establish SQL atomicity, complete protected-deletion policy, specialized assignment behavior, durable browser persistence or a complete public rich-text policy.

## Protocol decisions

- Time values are UTC epoch milliseconds; class timezone is IANA and deadline_time is HH:MM. IDs are stable UUIDs or length-prefixed fixture identifiers. Publication states are draft and published.
- Descriptor root starts a single linked page chain; each page has at most 256 ordered chunk references. Continuation hashes bind canonical logical page content including generation and document hash, excluding gzip byte lengths. Teacher chunk IDs are teacher_id + ':' + raw SHA-256. Page IDs are content-derived. Page lookup and descriptor lookup are explicit storage ports.
- New supported assignment metadata belongs in the opaque assignment_metadata object, with commonly existing assignment fields allowed directly. Teacher records and public student records are different contracts. Never pass a teacher record directly to a student.
- Contract errors are typed, with HTTP status in ERROR_STATUS. Trusted actor objects originate in authentication, not command bodies.
- Candidate fences are the head revision, activity epoch, policy epoch, clock revision and optional exclusive validity interval. A committed receipt never substitutes for a fresh head read.

## Verification

Run in Node 22+ from repository root:

```sh
node --test tests/classes-data/contracts/*.test.js
```

The provider suite exports runProviderContractSuite(name, makeHarness) for independently seeded storage/view implementations. Existing package scripts and workflows are intentionally untouched (PR 7 owns those files).

Connector-only verification: fetched modules compiled after ESM declarations were removed for V8 syntax checks; incremental SHA-256 matched the empty, abc and million-a known-answer vectors; basic canonicalization and fixture identity checks passed. Full Node suite was not executable in this environment: the local Node runtime has no GitHub network access, and the connector isolate has no native compression streams or WebCrypto. Run the full suite before merging or using this commit as the base of parallel work.
