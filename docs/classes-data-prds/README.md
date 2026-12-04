# Classes data rebuild technical PRDs

Status is ready for implementation review. These documents define the work to build and evaluate the new data provider.

Read the [application business rules](../business-rules.md) first. Preserve the existing Classes UI, rows, search, dialogs, navigation and normal save actions. Validate database behavior with basic assignments and synthetic activity. The owner will judge results through hands-on use before setting performance targets. Quiz, timed-assignment, recording, grading, real email and production integration follow database acceptance.

## PR sequence and ownership

| PR | Contract or workstream | Exclusive files | Dependency |
|---|---|---|---|
| 1 | [00 Shared contracts](00-contracts.md) | shared/classes-data/, tests/classes-data/contracts/, tests/helpers/classes-data-contracts.js | None |
| 2 | [01 Storage](01-storage.md) | migrations-classes-data/, cloudflare/classes-data/storage/, tests/classes-data/storage/ | PR 1 |
| 3 | [02 Teacher saves](02-teacher-save.md) | cloudflare/classes-data/save/, tests/classes-data/save/ | PR 1 |
| 4 | [03 Browser state](03-browser-state.md) | web/classes-data/, tests/classes-data/browser/ | PR 1 |
| 5 | [04 Student views](04-student-views.md) | cloudflare/classes-data/views/, tests/classes-data/views/ | PR 1 |
| 6 | [05 Fixtures and measurements](05-fixtures.md) | scripts/classes-data/, tests/classes-data/fixtures/ | PR 1 |
| 7 | [06 Integration](06-integration.md) and [07 Evaluation](07-evaluation.md) | existing app/bootstrap/build/package/workflow files, cloudflare/classes-data/routes.js, tests/classes-data/integration/ | PRs 2–6 |

PRs 2–6 can be implemented concurrently once PR 1 merges. Branch each from the same merged contract commit. Use the public ports and doubles in PR 1 while other providers are unfinished. Factories receive providers as arguments and never import a peer's private implementation. Each workstream can merge with its own tests passing, without temporarily wiring incomplete features into the app.

PR 2 alone owns migrations. PR 7 alone edits shared Worker routing, existing UI wiring, build configuration, package scripts and the root lockfile. Workstreams keep their test fixtures and helpers under their own paths. No broad formatting or package regeneration in parallel PRs. Merge PRs 2–6 in any order after their independent checks pass, then compose them in PR 7.

## Contract amendments and handoff

An interface change lands as a small contract amendment first. Name affected producers/consumers, update the examples and doubles together, then rebase those branches. Increment protocol_version for incompatible wire changes. A schema amendment belongs to PR 2 even if another author identifies it.

Every implementation PR lists its file ownership, merged contract commit, exported ports, checks with results, limitations and integration steps. Before merge, update against the current integration branch and run both contract and workstream tests. New tests run directly through node --test until PR 7 adds the central package entry.

Concurrency correctness remains required. Teacher conflicts need version detection, a preserved draft, read-only comparison and manual recovery. Student-work protection and access checks remain server responsibilities.

## Scope and deployment boundary

Use the current /classes route and existing layout on an isolated staging hostname, selected through an experimental data adapter. Use a separate CLASSES_DATA_DB and synthetic accounts. Production and ordinary deployment paths retain their current providers. Missing experiment configuration fails closed.

Existing explicit Save actions flush a frozen logical workspace. Ordinary browsing and editing between saves remain local. Chunk staging is part of that save action. The earlier additional /classes2 page, global Save Workspace toolbar, diagnostic panel, demo selector and redesigned search are superseded by UI preservation. The approved exceptional conflict comparison uses the existing layout in read-only mode and current dialog patterns.

The initial model represents plain assignments plus synthetic started/submitted events. Keep other assignment-type metadata opaque and defer their specialized behavior. Existing unrelated Studio, Library and media workflows stay on their current provider. No production cutover is part of this experiment.

## Prior material

This set replaces the root PRD and old lifecycle PRD Markdown files. Preserve operational runbooks and their referenced acceptance JSON. Old instructions are available in Git history. The supplied starter ZIP is fixture input, with corrections specified in PR 6. Its old timestamp-based visibility, special orphan unit, reject-only stale-save flow, deferred splitting and fixed performance targets are superseded.

The storage design below is an implementation choice for review. Platform limits and transaction behavior were checked December 4, 2026. [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) and [D1 batch API](https://developers.cloudflare.com/d1/worker-api/d1-database/).
