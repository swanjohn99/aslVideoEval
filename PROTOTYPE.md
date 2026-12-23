# Permanent prototype workspace

See [docs/prototype-workflow.md](docs/prototype-workflow.md) for the full `prototype` branch workflow, preflight, and cycle rules.

Infrastructure: [#521](https://github.com/swanjohn99/aslVideoEval/issues/521)
and [#522](https://github.com/swanjohn99/aslVideoEval/issues/522).

Keep this single handover current on prototype; update only changed fields, using short notes and links instead of Git history or logs. The owner cycle workflow records the initial main SHA in its summary and immutable `prototype-base/<main-SHA>` tag. Copy that exact SHA here before exploratory changes.

- Issue / current objective: #470 — share regular Studio UI across embedded teacher workspaces and prevent editing in read-only tabs. #548 — usable feedback during asynchronous work. #549 — recorder lifetime and durable media operations before navigation. #550 — consistent dismissal and save safeguards. #497/#499/#501 — independent Library copies from Classes and Studio.
- Initial main SHA: a73a3344d60da6cffffa14a1cccbe31534c3ce5b
- Last synced main SHA: b0209160fc618a2d6026ffb26337eac583f56462
- Entry points: web/studio-authoring.js, web/studio-authoring-shell.js, web/unit-discussion.js, web/teacher-studio-evaluation.js, web/templates/studio-*.html; web/classes-data/library-{catalog,workspace}.js, web/background-activity-ui.js, web/class-library-ui.js.
- Existing implementation / reuse: Evaluation, Edit and Read-only mount the same discussion controller, instructions, composer, timeline and teacher feedback panel. Embedded workspaces use parent saves and omit student threads and breadcrumbs. Feedback Close stages changes in the existing draft map while in-flight results stay tied to their original video and entry. #549 reuses the media store's atomic acceptance journal and pins for feedback attachments, embedded video comments and replacements, including the original source and revision snapshot. Reopening the original editable item resumes pending operations. Remote conflicts retain local work and require explicit review before applying to current instructions.
- Temporary `PROTOTYPE(#issue):` shortcuts: #497 additive copy uses the existing workspace storage lock and durable outbox; no new persistence schema.
- Remaining work / blockers: #547 View in Studio stays enabled in saved-only rows. Edit and View share Back below the prototype banner. Read-only Classes, Libraries and Studio use amber headers and a lock label. #549 native Chromium checks cover preview, retake, local save failure/retry, Escape, denied camera access, offline Back, reload recovery, exact original replacement and feedback draft recovery. #550 checks cover delayed Library refresh dismissal, node/settings save failure and discard safeguards, and quiz field locking. Settings, node editors, access mutations, tags, quiz saves and rename retain dismissal guards until the outstanding write settles, with visible status and failure recovery. Server publication still needs connectivity. Embedded instruction and feedback operations resume when the original editable target reopens. Full authenticated workspace verification remains required before production port. #497/#499/#501: saved-only readers await acknowledgement; editors display pending copies; Activity Center resumes insert-only outboxes on startup/reconnect. Existing tests untouched; main port needs the approved native-browser/integration evidence and busy-Library original-test decision. Studio requires finishing the active instruction form before copying; no implicit parent Save.
- Accepted prototype SHA: Not frozen.

Existing rollout, release verification and storage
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
