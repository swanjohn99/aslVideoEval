# Permanent prototype workspace

See [docs/prototype-workflow.md](docs/prototype-workflow.md) for the full `prototype` branch workflow, preflight, and cycle rules.

Infrastructure: [#521](https://github.com/swanjohn99/aslVideoEval/issues/521)
and [#522](https://github.com/swanjohn99/aslVideoEval/issues/522).

Keep this single handover current on prototype; update only changed fields, using short notes and links instead of Git history or logs. The owner cycle workflow records the initial main SHA in its summary and immutable `prototype-base/<main-SHA>` tag. Copy that exact SHA here before exploratory changes.

- Issue / current objective: Pending worktree batch ported onto refreshed prototype (`#368` discard cancelled attachment staging; `#547` saved attachment restoration, linked class viewing, Back scroll position, and regression proofs; `#628` embedded Studio Back navigation on stale history entries; `#629` Teacher feedback Save to Library no-op and stale dialog state; `#630` Studio navigation/dialog/button lifecycle E2E tests; `#631` assignment lifecycle and access E2E suite; `#632` Library lifecycle and transfer/offline E2E suites; `#633` visual layout regression, overlay hit-testing, checkpoint capture, and usability walkthrough; `#634` immediate Activity row dismissal and storage error surfacing; `#635` quiz authoring redesign with shared Studio feedback panel and Quiz mode toggle).
- Initial main SHA: `452fb8abe32993f830609b283abf580b556223da`
- Last synced main SHA: `452fb8abe32993f830609b283abf580b556223da`
- Entry points: See [CODEMAP.md](CODEMAP.md); cycle-specific files include `web/attachment-upload-adapter.js`, `web/browser-media-store.js`, `web/background-activity-ui.js`, `web/app.js`, `web/teaching-library.js`, `web/studio-authoring.js`, `web/studio-authoring-shell.js`, `web/studio-authoring-quiz.js`, `web/studio-question-controls.js`, `web/studio-workspace-responses.js`, `web/teacher-studio-evaluation.js`, `web/unit-discussion.js`, `web/classes-data/preview.js`, `web/classes-data/classes-authoring-source.js`, `web/cloudflare-storage.js`, `web/classes.html`, `web/library.html`, `web/templates/authoring-assessment.html`.
- Existing implementation / reuse: Reused existing `bindAddToLibraryButton` (from `main`), `mountAuthoringQuiz` / shared Studio feedback panel, `browser-media-store` staging lifecycle, and existing E2E harnesses with zero existing-test edits.
- Temporary `PROTOTYPE(#issue):` shortcuts: None.
- Remaining work / blockers: Verify `npm run preflight`, push `prototype`, check `Deploy isolated prototype`, then run `Prototype Quality Audit` before VPI integration to `main`.
- Accepted prototype SHA: Not frozen.

No exploration has started. Existing rollout, release verification and storage
are reused. No application data reset is authorized by ordinary deployment or
cycle refresh. See [deployment and recovery](docs/prototype-deployment.md).

For refresh, enter the exact accepted prototype SHA in `expected_sha` and the
merged integration PR head in `integrated_sha`. Confirm all work is resolved.
The owner workflow checks ancestry, PR acceptance and open PRs in both
directions, freezes an untagged matching head, verifies an archive and then
updates prototype. A previously reviewed `docs/prototype-integration.json`
on main remains usable with a frozen head and blank `integrated_sha`.
Never open a direct prototype-to-main PR.

### Catch up before starting work

In Actions → Owner prototype cycle → Run workflow, select `main`, choose
`sync` and leave the SHA field blank. This advances an unfrozen prototype
that has no commits outside main and no open pull requests to or from it.
An already current branch can request deployment again. Verify the separate
Deploy isolated prototype run before using the site.

If prototype has unique commits, review and preserve them. For accepted
work, follow the freeze, integration and refresh process above. A missing
record never causes refresh to switch to sync automatically.

### Session startup

On a PC or VM, run `npm run prototype:start` before editing in every session on
the exact local `prototype` branch. Configure that command as the session
startup step in managed prototype workspaces. For the first rollout, use
Owner prototype cycle → sync if the command is missing on an untouched branch.
Use Node 22 and Git 2.38+ with complete history. No npm install is needed.
For private GitHub access, expose a read-only pull request token through
`GH_TOKEN` or `GITHUB_TOKEN`. Git uses its usual credentials.

Start clean. Startup checks freeze tags and open PRs, fetches both tips,
incorporates remote prototype first, then main, and verifies both again.
Fast-forwards and clean merges stay local until publication. On conflicts,
preserve all work, resolve manually and rerun startup. A successful earlier
merge can remain local. Never reset, force push or use the session command
to replace the owner's freeze, integration or refresh steps.

Commit your changes, run `npm run preflight`, then `git push origin prototype`.
If either remote tip changes, rerun startup and preflight. Start again after
each push before further work. The session and successful candidate are
recorded under Git's private directory. The installed pre-push hook acts only
on updates targeting prototype. It rejects an unchecked HEAD, changed tips,
open PRs and frozen work. Existing hooks are preserved. If a hook manager is
in use, integrate the complete shell block from the `hook` constant in
`scripts/prototype-session.mjs` with an independent copy of the pre-push
input before retrying. To uninstall a standalone guard, remove only its own
unchanged pre-push file. These local safeguards cannot intercept direct
filesystem edits, bypassed hooks or remote writes outside this checkout.

For connector-only sessions, read the two live branch SHAs, check the
`prototype-accepted/<prototype SHA>` tag and incoming/outgoing open PRs, and
compare main as base with prototype as head. Require zero commits behind
before editing. If behind, use the owner sync above for untouched work or
the local startup path for divergence. Stop if any check is unavailable or
the branch is frozen. Repeat the checks before publication. If either SHA
changed, resynchronize and rebuild against the new tip. Use an expected-head
non-force update and the hosted validation trailer. Verify the hosted job
for that exact SHA separately from deployment.
