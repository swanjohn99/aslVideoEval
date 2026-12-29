# Deployment documentation boundary (#669)

The prototype deployment verifier runs the policy captured from reviewed main before the workflow installs dependencies or runs the candidate build. Its deployment path rules are separate from the PR validation classifier.

The root documentation allowlist contains exactly `PROTOTYPE.md`, `CODEMAP.md`, `README.md`, `HOSTED.md` and `R2.md`. Inspection found no build or deployment step consuming their contents as executable or trusted inputs. Messages in the prototype tooling refer to `PROTOTYPE.md` as guidance. The PR planner refers to the README path for its own classification. Both remain separate from deployment trust. Agent instruction files, hidden paths, protected lifecycle modules, package and configuration files, scripts and unclassified paths still require review.

Each changed file is evaluated independently. The raw Git diff represents a rename as a deletion plus an addition. Documentation must have mode `100644` in each revision where it exists. An absent source or destination is allowed for an ordinary add or delete. Executable or special modes cannot use the documentation allowance. The candidate tree still rejects symlinks and submodules anywhere. A rejected file is named with its reason. The exact SHA, clean checkout, current prototype and environment checks remain in place.

## Evidence

The owner approved the narrow list and scenario matrix in the December 29, 2026 #669 implementation conversation. The new disposable Git suite covers ordinary and mixed documentation changes, protected paths and cross-boundary renames, executable modes, symlinks and submodules, malformed and stale SHAs, and dirty checkouts. Existing regression tests are unchanged. The mandatory fixtures job selects it through the existing `tests/ci-*.test.js` glob.

Run the local checks with Node 22 and locked dependencies.

```text
node --test tests/ci-deployment-docs.test.js tests/deployment-controls.test.js tests/deployment-policy-help-articles.test.js tests/deployment-isolation.test.js
npm run ci:check
```

A local detached checkout reproduced the recorded incident. The original verifier exited 1 for `CODEMAP.md`. The proposed verifier exited 0 for the same baseline `6a5798d43bf55338840d138d13719435fd500a20` and candidate `032b4d4d90f6c23bf38281ccf3a460c0cd2f5ef7`. No additional path remained blocked. Only the local `verify` entry point ran.

After review, integrate the ticket on `ci-prototype` with the normal publisher. Promote to main through the reviewed CI integration process and full acceptance. A subsequent owner-approved prototype deployment should use a fresh dispatch with current endpoint revisions. Re-running the incident job can reuse its old reviewed baseline. A local policy pass does not establish that the deployment build or rollout passed.
