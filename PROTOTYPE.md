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
The accepted SHA must have been frozen by the owner workflow; the integrated
revision must be on main with passing PR acceptance. Selected production
changes are ported through a main-based development PR, never prototype-to-main.

### Catch up before starting work

In Actions → Owner prototype cycle → Run workflow, select `main`, choose
`sync` and leave the SHA field blank. This advances an unfrozen prototype
that has no commits outside main and no open pull requests to or from it.
An already current branch can request deployment again. Verify the separate
Deploy isolated prototype run before using the site.

If prototype has unique commits, review and preserve them. For accepted
work, follow the freeze, integration and refresh process above. A missing
record never causes refresh to switch to sync automatically.
