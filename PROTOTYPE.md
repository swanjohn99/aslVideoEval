# Permanent prototype workspace

Infrastructure: [#521](https://github.com/swanjohn99/aslVideoEval/issues/521)
and [#522](https://github.com/swanjohn99/aslVideoEval/issues/522).

Initial main SHA: pending initialization after both infrastructure PRs merge.
The owner cycle workflow records it in its summary and immutable
`prototype-base/<main-SHA>` tag. Copy that exact SHA here before exploratory
changes, and record last synced main SHA, feature issue, reused implementation,
temporary `PROTOTYPE(#issue):` shortcuts, gaps and frozen accepted SHA.

No exploration has started. Existing rollout, release verification and storage
are reused. No application data reset is authorized by ordinary deployment or
cycle refresh. See [deployment and recovery](docs/prototype-deployment.md).

Before refresh, commit an owner-reviewed `docs/prototype-integration.json` on
main with `owner`, `accepted_sha`, `integrated_sha` and `unresolved_work: []`.
The accepted SHA must have been frozen by the owner workflow; the integrated
revision must be on main with passing PR acceptance. Selected production
changes are ported through a main-based development PR, never prototype-to-main.
