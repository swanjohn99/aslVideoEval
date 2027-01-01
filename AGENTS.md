# Project instructions

These instructions apply only to this repository and its subdirectories.

## Start here — branch and task routing

Confirm the actual branch/ref and its tip first, then read only the guides that apply:

| Branch / task | Read before starting |
| --- | --- |
| Exact `prototype` branch only | [docs/prototype-workflow.md](docs/prototype-workflow.md), [PROTOTYPE.md](PROTOTYPE.md), and [CODEMAP.md](CODEMAP.md). Skip `docs/main-workflow.md` and production testing docs unless the owner explicitly asks for extra tests or a production port. PC/VM runs local `npm run preflight`; runtime-less connector sessions opt in to hosted validation with an exact `Prototype-Validation: hosted` trailer on the tip commit (`skipped`/absent is not validated). |
| Any other branch (`main`, feature branch, PR, merge group, detached HEAD, or unknown) | [docs/main-workflow.md](docs/main-workflow.md). |
| Feature planning, behavioral/business-rule changes, or test work (non-`prototype`, or explicitly requested on `prototype`) | Also read the active rules at the top of [docs/testing-strategy.md](docs/testing-strategy.md). Branch restrictions and owner approval rules still apply. |
| API, schema, storage, or new feature design | [docs/software-design-guidelines.md](docs/software-design-guidelines.md) (plus [docs/classes-per-class-storage.md](docs/classes-per-class-storage.md) and [docs/classes-local-first-startup.md](docs/classes-local-first-startup.md) for Classes storage/startup). |
| Product behavior or UI changes | [docs/business-rules.md](docs/business-rules.md) and/or [docs/ui-design-guide.md](docs/ui-design-guide.md). |

For populated local Studio after `npm ci`, use `npm run dev -- --demo` (add `--as student` for the enrolled view). Keep the login bypass on loopback. See [demo classroom](README.md#local-demo-classroom-699) for switching accounts, VM access and reset.

## Critical safeguards (all branches)

- **Explicit owner permission before any existing-test edit:** Stop before editing, adding cases to, deleting, renaming, moving, reformatting, or otherwise changing any existing test, fixture, mock, helper, snapshot, or expected result. Explain the affected files, proposed changes, why they are necessary, and assertion impact, and wait for scope-specific approval. Applies even if all tests fail and overrides general commit/push authorization. Preserve unapproved existing-test edits without staging, committing, pushing, or reverting them.
- **Protect data, access control, and student work:** Preserve server-enforced authorization, atomic saves, conflict detection, and accepted student work. Never run destructive deployments, data resets, or replacement of populated resources without explicit task-specific authorization.
- **Git and check integrity:** Never force-push, rewrite history, push a detached HEAD, change remotes or global Git config, or bypass hooks or failing checks.

## AI agent attribution on GitHub (all branches)

Begin every new AI-authored GitHub issue description, PR description, issue comment, PR conversation comment, inline code-review comment/reply, and review submission (where a text body is supported) with a standalone Markdown attribution line, followed by a blank line and the message body:

```markdown
**Agent: <Provider> | <Cloud/Local/Unknown> [| <local hostname>] [| <agent application>]**
```

Examples:
- `**Agent: ChatGPT | Cloud**`
- `**Agent: Google | Cloud | Antigravity**`
- `**Agent: OpenAI | Local | Windows-PC | Codex**`
- `**Agent: Anthropic | Local | Mac-M4 | Claude Code**`
- `**Agent: OpenAI | Local | Unknown | Codex**`
- `**Agent: Unknown | Unknown**`

Rules:
- **Provider** (mandatory): high-level provider identity (e.g. `ChatGPT`/`OpenAI`, `Google`, `Anthropic`); no model versions required.
- **Environment** (mandatory): `Cloud` (hosted service/remote VM), `Local` (user's own machine), or `Unknown`—classify where the agent actually executes, not LLM inference or GitHub.
- **Local hostname**: required for `Local` using the short machine name from `hostname` (no domain suffix, IP, username, or paths), or `Unknown` if unavailable. Omit ephemeral cloud hostnames.
- **Agent application** (optional): e.g. `Codex`, `Antigravity`, `Claude Code`, `Cursor`; never substitute application for provider.
- **Fallbacks & hygiene**: never guess missing fields—use `Unknown`. Each posting agent identifies itself; preserve original attribution when editing an existing comment, and post a separate comment for substantive work by another agent. Do not expose credentials, environment dumps, IP addresses, or unnecessary paths. Human comments and non-AI CI/bot messages are exempt; no retroactive edits required.

Usage:
- **Local / Cloud with shell (`gh`):** `node scripts/agent-comment.mjs --provider <Provider> --env <Cloud|Local|Unknown> [--app <App>] [--issue <n> | --pr <n>] [--body <text> | --body-file <path|->]`. Local hostname is auto-detected (or `Unknown` if unavailable); omit `--issue`/`--pr` (or pass `--format-only`) to emit formatted Markdown for PR descriptions, reviews, or other APIs.
- **Connector-only (no shell/helper):** manually prepend the identical `**Agent: ...**` line and a blank line before posting via the GitHub connector/API.

## Stable UI controls

- Preserve DOM structure, IDs, functional classes, data attributes and event bindings during cosmetic edits wherever practical. Explain necessary structural changes in the PR. Apply the same convention to templates and dynamically rendered controls.
- Wire controls through stable IDs or functional `data-*` attributes. For functional actions, reuse those hooks or add a language-independent `data-testid` with Playwright `getByTestId()` when needed. Scope repeated controls to the intended entity. Keep test IDs out of business logic.
- Choose the locator in the RED test and verify the intended outcome in GREEN. Avoid label, glyph, styling and position dependencies. Keep explicit copy and accessibility checks. See [selector guidance](docs/testing-strategy.md#stable-ui-selectors).

## Shared engineering principles

- **Simplest sufficient solution:** Satisfy confirmed requirements simply first; add complexity only for a concrete need, observed failure, or measured limit. Reuse existing code and data; avoid speculative abstractions, extra tables, version history, hashes, recovery systems, or compatibility layers. Explain any material tradeoff before adding extra guarantees beyond agreed scope.
- **Removed UI and dead code:** When removing a UI feature, remove its obsolete markup, CSS, listeners, state, functions, imports, and exclusively dependent code instead of permanently hiding or commenting it out. Preserve shared code, accessibility, and legitimate conditional visibility.
- **Business rules:** When a confirmed decision settles or changes an app-wide user-visible behavior, permission, or policy rule, update [docs/business-rules.md](docs/business-rules.md) in the same task. Keep open proposals and technical choices in design/plan docs.
- **End-user help articles:** When changing user-facing behavior, check affected articles in `help-articles/*.md`, update them when necessary, and run `npm run help:build`. See [docs/help-center-maintenance.md](docs/help-center-maintenance.md).
- **Standing commit/push hygiene:** Sync before editing; review the full diff; commit requested changes with a meaningful subject and detailed body (including earlier uncommitted project changes, while excluding secrets, ignored files, and unapproved existing-test edits); push to the branch upstream and report the change, validation, commit hash, and push outcome. Follow the active branch workflow doc for branch-specific sync and validation.
