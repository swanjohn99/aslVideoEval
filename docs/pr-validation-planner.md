# PR validation planner for #639

This first change reports what a future router would require. All current acceptance jobs and receipt rules remain in effect. The report cannot authorize a skip or issue a receipt.

## Proposed automated test matrix

The owner approved this matrix in the #650 implementation conversation on December 27, 2026. The current preflight plan lists jobs and the receipt verifier checks evidence. Neither establishes the content obligations below. Use a new Node test file in the mandatory test:quality suite. Use literal expected sets independent of the implementation.

| Scenario | Expected report | Risk and test layer |
| --- | --- | --- |
| README.md, top-level help article, application code | Docs, Help, full respectively | Unit tests catch overly broad exemptions |
| Docs + Help, code + docs, code + Help, all three | Docs + Help, full + docs, full + Help, full + docs + Help | Unit tests catch lost obligations |
| Standalone web/help-content.json | Full and Help freshness | Unit test catches unchecked generated output |
| Bundle and article together | Retain full and Help pending a decision on generated output | Prevent an unverified exemption |
| Protected guides, policy, tests, workflows, CSS, hidden or unknown paths | Full | Unit tests catch unsafe extension rules |
| Code then docs, docs then code, deletion, move in either direction | Consider the whole change including removed paths | Isolated Git histories catch last-commit and rename errors |
| Symlink, executable bit change, type change, unusual path bytes | Full for unsafe entries and preserve independent obligations | Git integration tests catch parsing and mode errors |
| Candidate edits planner, missing base policy, unresolved revision or incomplete comparison | Base policy alone governs. Report unavailable on trust failure and retain existing acceptance | Integration tests guard against self-exemption and missing evidence |
| Permutations, repeated entries and supersets | Same normalized plan for the same entries. No added entry removes a check | Property tests catch order dependence |
| Local and hosted invocation with the same base and head | Identical machine-readable checks, paths and reasons and a concise summary | Shared entry point and Git integration tests catch drift |

Start with README.md as the only ordinary prose exemption. Read policy from the target commit and compare the unique merge base with the committed head. Use raw NUL-delimited Git records without rename detection so moves contribute both paths. Keep quick, VPI, prototype and deployment flows unchanged.

## Deferred decisions and evidence

A standalone bundle requires full validation under #639. Adding an article cannot remove that obligation under strict path monotonicity. Before enabling shortcuts, decide whether verified deterministic regeneration can discharge a separate conditional obligation. Never assume a bundle matches based on its name.

Record the failing assertion on the unchanged tooling and the identical passing test after implementation. Verify hosted selection and record results in the functional coverage matrix. This change has no user interface, student data, browser behavior or manual judgment scenarios. Freshness execution, link checks, original replay and enforcement belong to the later PRs.
