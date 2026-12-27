# Affected-suite observation (#648)

From a clean checkout run `node scripts/ci-impact.mjs origin/main`. Append `--force-full` for a control observation. The JSON includes the merge base, both revisions, the planner's paths (a rename is a deletion plus an addition), suite commands' dependency digests, gaps and direct matches. Only use direct matches to choose which tests to run **first**. The mandatory plan never changes. Stop invoking the diagnostic to roll back.

Append `--results=../run.json` to compare a full run with this prediction. Supply the exact head and base SHAs and a checks object keyed by preflight suite, each with boolean passed and durationMs. The diagnostic rejects stale revisions and reports missing results and missed failures. The report uses suite names before replay expansion. Never substitute aggregate original-test success for the individual suite results.

The planner follows literal npm chains, Node test filenames and relative JS imports including literal dynamic imports and fixture requires. The installed TypeScript scanner does not prove runtime behavior. Unknown imports, opaque commands, arbitrary runtime reads, new or removed files, styles, configuration, generated Help and other unmapped changes require full coverage. On the current repository browser wrappers and build commands are opaque. No savings are claimed. A trusted rollout would additionally need mappings for those wrappers, asset generation and runtime fixtures and a comparison against reviewed historical executions.

## Shadow lookup boundary

Use the exported shadow(report, inputs, checks, lookup) only in a protected observer. Supply immutable identities for repository, base, policy, toolchain, os, browser, runner, lockfile, environment, trust domain, context (candidate or original), and the current candidate. Compute the graph separately on each actual execution tree including any original-test overlay. The key binds the suite, ordered commands, transitive sources and these identities except candidate. Each decision names the current candidate separately.

Only a trusted provider may implement lookup(key). It must independently verify the complete successful run and key binding, freshness, issuer and deterministic suite eligibility before returning {key, result: 'success', trust, run}. Return nothing for live or nondeterministic suites. A local file, PR description or self-reported JSON is never such a provider. The observer reports matched provenance, discrepancies, hit rate and potential runner milliseconds. Actual savings remain zero. There is no provider configured, no persistent cache and no path from this report to an acceptance decision.

The owner approved these scenarios in the #640 orchestration conversation on 2026-12-27. Run `node --test tests/ci-impact.test.js` for synthetic cross-file, incomplete graph, asset, invalidation and discrepancy checks. The #642 mandatory fixtures glob selects this suite after integration.
