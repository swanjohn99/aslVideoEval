# Prototype deployment and cycle management (#522)

Owner agreement: December 19, 2026, implementation conversation: “aprrove”
approved the five scenarios in issue #522 and dedicated prototype provisioning.
The owner separately approved editing `tests/deployment-policy.test.js` to
cover three environments and allow only deployment build dependencies.

## Agreed acceptance matrix

| Journey / risk | Expected outcome | Layer and mandatory selection |
| --- | --- | --- |
| Direct/nested test command, hook, action, transitive dependency or policy edit | Reject changed executable inputs before dependency install or execution | Disposable Git repositories and workflow fixtures, Static analysis fixtures |
| Wrong account, Worker, origin, DB UUID/name, bucket, binding or credential environment | Read-only verification fails before mutation | Mock Cloudflare API fixtures, Static analysis fixtures |
| Overlap, stale candidate, migration or release failure | Serialize; recheck candidate before mutations; retain maintenance on failure | Workflow and rollout fixtures, existing lifecycle integration suites |
| Freeze, archive failure, concurrent update, pending integration, refresh | Preserve old head; verified unique archive; atomic expected-head update; deploy captured main | Disposable Git/controlled API fixtures, Static analysis fixtures |
| Prototype banner, exact commit/time, sign-in, disposable save/reload | Clearly identified isolated site with normal authentication and persistence | Native Chromium banner check in PR acceptance; owner-authorized live verification outside deployment |

No test-login bypass. Automated tests use synthetic identities and isolated
storage. Live Google authentication and provisioning evidence are separate
from passing code checks. Schema rollback and restore are deliberately manual:
never reset populated D1/R2 automatically to make a refresh deployable.

## Resources and provisioning evidence

Cloudflare connector, December 19, 2026, authenticated account
`4aa8f0c855aa339832e00e74ca576b8d` (Michelle.boruah@gmail.com's Account).
Verified no prototype Worker/database/bucket existed before provisioning.
Created D1 `clipresponse-prototype`, UUID
`6f0e3d57-b896-4bdd-9998-83cfea79f0a6`, and R2
`clipresponse-videos-prototype`, both ENAM. No existing resources/data changed.
Provisioned Worker with the dedicated DB/VIDEOS/APP_ORIGIN bindings and a
503 setup-pending response. Verified R2.dev disabled, no custom domains, no
completed-object deletion and seven-day incomplete multipart abort. Cloudflare
created the default abort rule with an omitted prefix; explicitly normalized
that rule to the whole-bucket empty prefix and verified it. No objects deleted.
Created the `prototype` GitHub environment restricted exclusively to branch
`main`, and populated its six nonsecret resource identity variables.
Verified the account's Workers subdomain is `michelle-boruah`, enabled only
this Worker's stable workers.dev endpoint, and disabled version preview URLs.

Only site: https://clipresponse-prototype.michelle-boruah.workers.dev.
Google callback:
`https://clipresponse-prototype.michelle-boruah.workers.dev/api/auth/google/callback`.
Use a dedicated Google OAuth web client and synthetic teacher/student Google
test accounts added to that client's consent configuration. No staging or
production OAuth credentials, media, signing keys or account data may be reused.

## Trusted deployment boundary

The prototype push workflow only emits a deployment request. A default-main
`workflow_run` workflow captures both main's tooling SHA and the prototype
source SHA; it does not depend on preflight outcomes. Manual retry runs on
main and always resolves prototype; there is no feature branch input.

Before installing anything, main's policy compares executable inputs,
including workflows, scripts, configuration, both manifests/lockfiles and
build-time application imports. Unknown control changes fail closed. All
dependency installs disable lifecycle scripts. Builds and Worker bundling
run on a credential-free runner. Privileged jobs download the same run's
artifact and use reviewed deployment tooling with `--no-bundle`.

Each environment must restrict deployments exclusively to branch `main`.
Use environment-scoped credentials only, remove repository/organization-level
deployment credentials accessible to experimental workflows, and restrict
administration of those environments and main's reviewed workflows. A GitHub
workflow cannot protect secrets from a repository administrator who changes
the environment policy. The code checks this policy and fails if unconfigured;
the independent GitHub environment restriction is the credential boundary.
Protected-code audit remains advisory; main requires `PR acceptance` (verified
through branch protection on December 19, 2026). Enforcement changes in this
PR require owner review. No lint, preflight, tests or browser installation run
inside deployment workflows.

Inspection found repository-level secrets `CLOUDFLARE_R2_STORAGE_TOKEN` and
`PAGES_DEPLOY_TOKEN`. Their values are not readable through GitHub's API and
were not accessed, moved or deleted. The owner must relocate/revoke any such
credentials available to prototype-authored workflows before claiming full
credential isolation. Staging and production already have environment-scoped
Cloudflare/OAuth secrets, but still need main-only environment policies.

## Owner setup and live acceptance

After reviewing and merging this infrastructure PR, configure a `prototype`
GitHub environment with main-only deployment branch policy. Set variables
`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_WORKER_NAME`,
`CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_D1_DATABASE_NAME`,
`CLOUDFLARE_R2_BUCKET_NAME`, `CLIPRESPONSE_APP_ORIGIN`, and `GOOGLE_CLIENT_ID`
to the dedicated identities above. Set environment secrets
`CLOUDFLARE_API_TOKEN` (dedicated least-privilege Workers/D1/R2 token) and
`GOOGLE_CLIENT_SECRET`. Do not put secret values in documentation or chat.
Apply main-only environment policies and scoped credentials to staging and
production too; there are no repository-secret fallbacks in the new workflows.

Initialize `prototype` only after #521 and #522 are merged. The owner-triggered
cycle operation captures latest main, preserves existing prototype work, and
verifies the integrated commit and freezes the exact accepted SHA during
owner-confirmed refresh if needed. See [refresh inputs](../PROTOTYPE.md).
Do not archive/reset a moving branch. Refresh uses GitHub's atomic
`updateRefs` mutation with `beforeOid` guards for prototype and both tags.
Protected main is checked immediately before and after the mutation and
only the explicitly owner-triggered refresh permits the archived prototype
ref's non-fast-forward update. Normal development never force-pushes. See
[GitHub's transaction contract](https://docs.github.com/en/graphql/reference/git#updaterefs).
An archive tag is durable recovery; if
redeployment fails, leave maintenance in place and fix forward or deploy a
compatible archived release explicitly. Code rollback never reverses schema
migrations or restores data. A separate authorized migration/reset is required
when the archived code cannot read the retained schema.

## Live verification evidence (December 20, 2026)

Prototype initialization, deployment, and sign-in are verified live (link-only
sign-in mode replaced the prototype Google OAuth requirement via PR #531 and
PR #533; see [prototype-login-artifact.md](prototype-login-artifact.md)):

- **Initialized `prototype` branch & base tag:** `a73a3344d60da6cffffa14a1cccbe31534c3ce5b`
  (`refs/tags/prototype-base/a73a3344d60da6cffffa14a1cccbe31534c3ce5b`),
  via [Owner prototype cycle run 50662527443](https://github.com/swanjohn99/aslVideoEval/actions/runs/50662527443).
- **Live deployment:** [Deploy isolated prototype run 50662557509](https://github.com/swanjohn99/aslVideoEval/actions/runs/50662557509)
  (succeeded, source SHA `a73a3344d60da6cffffa14a1cccbe31534c3ce5b`).
- **Verified live release & auth status:** `https://clipresponse-prototype.michelle-boruah.workers.dev/api/auth/status`
  returned `HTTP 200` with `X-ClipResponse-Release: 606b3d5daf145d39a03b673ee02ec47fb8484fb6ccdbdd8a56f2a5849b9c22a1`
  and `{"user":null,"google_configured":false,"microsoft_configured":false,"prototype_login_links_configured":true}`.
- **Sign-in links & owner live sign-in:** Generated via
  [Generate prototype sign-in links run 50663704181](https://github.com/swanjohn99/aslVideoEval/actions/runs/50663704181);
  owner confirmed live sign-in to `https://clipresponse-prototype.michelle-boruah.workers.dev`
  on December 20, 2026.
- **Completed tickets:** #521 (PR #524), #522 (PR #526, #530, #531, #533),
  #523 (PR #525), and #527 (PR #529) — all closed.

Validation: deployment-isolation assertions fail against unchanged main and
pass with the implementation; focused policy/API/real-Git fixtures and native
Chromium banner checks pass. Locked setup, credential-free build/Worker dry-run,
quick preflight, inventory and actionlint passed locally. Full local preflight
was attempted on committed `d6a86467`; baseline and functional policies passed,
but unchanged LF-only playback marker assertions and browser classification
hashes fail in the Windows CRLF checkout. The run was stopped after recording
these failures, before final race fixes; no existing tests or browser hashes
were edited. CI Node 22/Linux validated the merged PR heads and actual bases.
