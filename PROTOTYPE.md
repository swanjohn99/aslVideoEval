# Permanent prototype workspace

Infrastructure: [#521](https://github.com/swanjohn99/aslVideoEval/issues/521)
and [#522](https://github.com/swanjohn99/aslVideoEval/issues/522).

Keep this single handover current on prototype; update only changed fields, using short notes and links instead of Git history or logs. The owner cycle workflow records the initial main SHA in its summary and immutable `prototype-base/<main-SHA>` tag. Copy that exact SHA here before exploratory changes.

- Issue / current objective: Not started.
- Initial main SHA: Pending owner cycle initialization.
- Last synced main SHA: Set at cycle start; update after sync.
- Entry points: See [CODEMAP.md](CODEMAP.md); list cycle-specific files here.
- Existing implementation / reuse: None yet.
- Temporary `PROTOTYPE(#issue):` shortcuts: None yet.
- Remaining work / blockers: Owner cycle initialization and deployment verification.
- Accepted prototype SHA: Not frozen.

No exploration has started. Existing rollout, release verification and storage
are reused. No application data reset is authorized by ordinary deployment or
cycle refresh. See [deployment and recovery](docs/prototype-deployment.md).

Before refresh, commit an owner-reviewed `docs/prototype-integration.json` on
main with `owner`, `accepted_sha`, `integrated_sha` and `unresolved_work: []`.
Run the `Owner prototype cycle` workflow on `main` using only the `operation`
input (`initialize`, `freeze`, or `refresh` — no manual SHA entry): `freeze`
captures the current remote `prototype` head SHA and reports it in the run
summary; `refresh` reads `accepted_sha` exclusively from
`docs/prototype-integration.json`, requires the matching frozen tag and passing
PR acceptance on `main`, and requests redeployment with the verified internal
SHA. Selected production changes are ported through a main-based development PR,
never prototype-to-main.
