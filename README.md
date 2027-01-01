# Still — ASL review studio

Still (deployed as VisiblyEd ClipResponse) is a browser-based workspace for reviewing student language videos, recording reusable feedback, and publishing evaluated videos.

## Applications

The repository now contains two supported editions:

- **Cloudflare application:** the production multi-user application. D1 stores accounts, classes, assignments, and review metadata. The private `clipresponse-videos` R2 bucket stores videos.
- **Browser-folder studio:** a static edition that reads and writes teacher-selected folders through the browser File System Access API. Reviews and recordings stay on the teacher's computer.

The former local Python server application, launchers, and Python-specific deployment have been removed.

## Cloudflare development

Requirements:

- Node.js 22 or newer
- npm
- A current Chrome or Edge installation for browser tests

Install dependencies:

```sh
npm ci
```

Useful commands:

```sh
npm run test:core
npm run test:cloudflare
npm run test:personal
npm run build:cloudflare
```

See [cloudflare/README.md](cloudflare/README.md) for local Worker setup, D1 migrations, authentication, and deployment. See [R2.md](R2.md) for private video storage and retention behavior.

The GitHub Actions workflow tests and deploys the Cloudflare application after pushes to `main`.

### Local full-stack testing (no deploy, OAuth bypassed)

Run the full Cloudflare Worker + persistent local D1/R2 + live `web/` and `shared/` files locally on any branch:

```sh
npm run dev
```

Open `http://localhost:8787` — it automatically signs in as `teacher@local.test` (bypassing OAuth while keeping real D1 sessions and settings). Useful flags and routes:

- `npm run dev -- --fresh` — wipe `.local-dev/` and re-run all migrations cleanly (recommended when switching branches with schema changes)
- `npm run dev -- --as student` — auto-sign in as `student@local.test` (`new` tests `/welcome` onboarding; any custom slug like `student2` creates `student2@local.test`)
- `npm run dev -- --tz America/New_York` (optional `--deadline 17:00`) — set default timezone/deadline for newly seeded accounts
- `npm run dev -- --no-auto-login` — keep `GET /` on the signed-out landing page
- `/__dev/login?as=student` (or `teacher`, `new`, custom slug; optional `&view=teaching|participating&tz=...&deadline=...&next=...`) — switch accounts or test settings directly, or use the quick-login panel on `/login`

### Local demo classroom (#699)

After `npm ci`, run one command and follow the printed **Studio** link. No hosted credentials or classroom export are needed.

```sh
npm run dev -- --demo                 # Teacher Studio
npm run dev -- --demo --as student    # Student Studio
npm run dev -- --demo --port 8790     # Another worktree
```

Switch on the running server with the printed Teacher and Student links, or visit
`/__dev/login?as=teacher2` or `/__dev/login?as=student2` through `student32`.
Use separate browser profiles for simultaneous sessions. Cookies are shared across ports on the same host.

In **ASL 101 • Morning → Movement**, open **Describe the movement** and play the
five-second prompt video. If the text opens first, select **Motion study**. This assignment has 32 participants
and partially completed reviews. **Mirror the pattern** has pending reviews and
**Explain your choices** is fully reviewed. Compare **Watch closely** (public discussion)
with **Compare perspectives** (private threads). The second teacher owns the storytelling class.

The first run seeds local D1 and R2 in this worktree’s ignored `.local-demo/` and sets dates
relative to that day. Restarts preserve edits. To discard demo edits and refresh the dates,
stop the server and run `npm run dev -- --demo --fresh`. This leaves ordinary `.local-dev/`
alone. Demo mode rejects `--state-dir`. For a clean screenshot after a reset, use a fresh
browser profile so previously cached Studio data cannot interfere.

On a cloud VM, run the browser inside the VM or use private SSH forwarding, for example
`ssh -N -L 127.0.0.1:8787:127.0.0.1:8787 user@vm`, then open the printed link locally.
Keep the server on loopback. Never publish or publicly forward the login bypass.

### Manual visible-browser testing

Install Chromium once after `npm ci`:

```sh
npx playwright install chromium
```

(On Linux, use `npx playwright install --with-deps chromium` and run from a graphical session.)

`npm run test:browser` and its `--head` (or `--headed`), `--verbose`, `--slow-mo`, and `--debug` flags are manual developer conveniences, completely independent of headless CI and the `PR acceptance` gate. The same commands work on Windows PowerShell, macOS (zsh/bash), and Linux:

```sh
npm run test:browser -- --list
npm run test:browser -- --suite=library-teaching --verbose
npm run test:browser -- --suite=library-teaching --head --verbose
npm run test:browser -- --suite=classroom --headed --slow-mo=500
npm run test:browser -- --target=local --debug
npm run test:browser -- --target=staging --headed
npm run test:browser -- --target=prototype --headed
```

- `--slow-mo=500` (or `--slow-mo 500`) slows actions in milliseconds; `--debug` opens Playwright Inspector (implies visible browser).
- `--target=staging` runs only non-destructive role checks using `STAGING_TEST_AUTH_SECRET` (or macOS Keychain). List available suites with `--target=staging --list`.
- `--target=prototype` runs only non-destructive role checks using `PROTOTYPE_LOGINS_FILE` (pointing to a fresh downloaded `prototype-logins.html` artifact) or `PROTOTYPE_TEACHER_LOGIN_URL` + `PROTOTYPE_STUDENT_LOGIN_URL`. List available suites with `--target=prototype --list`.
- Return to headless default by omitting `--headed`/`--debug` (and clearing `HEADED`, `BROWSER_SLOW_MO`, or `PWDEBUG` if you exported them).

See [docs/testing-strategy.md](docs/testing-strategy.md#headless-and-visible-browser-tests) for the full suite table and timeout notes, and [docs/local-staging-browser-tests.md](docs/local-staging-browser-tests.md) for staging and prototype credential setup.

## Browser-folder studio

The static studio uses the checked-in `web/runtime-config.js`, which selects browser-folder storage. Serve the `web/` directory from HTTPS or localhost, then open it in current Chrome or Edge. Choose a video folder and, optionally, a reusable library folder.

The browser-folder edition stores:

- `data/still-reviews.json` beside the selected videos
- reusable response metadata in the selected library folder
- reusable response media under that library's `media/` folder
- evaluated videos in an `evaluated/` folder beside the source videos

Folder handles are remembered by the browser, but permission may need to be granted again after a restart. Details and the required manual checks before production promotion are in [HOSTED.md](HOSTED.md#manual-production-release-check).

## Review workflow

1. Open a class and assignment in the Cloudflare application, or choose a folder in the browser-folder studio.
2. Select a student video and add timestamped written or recorded feedback.
3. Save reusable explanations to the response library when they will help again.
4. In Cloudflare teaching mode, use Save / Undo to turn the instant student preview on or off. This preserves the original upload and does not render a video.
5. Publish a complete Cloudflare review to render and replace the assignment video. Browser-folder mode retains its local preview and export workflow.

Cloudflare publication and browser-folder exports render in the browser with the bundled Mediabunny/WebCodecs pipeline. Current Chrome or Edge is recommended. Rendering consumes local memory, and closing or reloading the page cancels an unfinished render.

## Repository layout

- `extension/` — Chrome extension for local Slide Recorder window arrangement and shortcuts (load unpacked in Chrome)
- `slide-recorder/` — local-only slide/camera recording web app served at `/slide-recorder/`; MP4 files download to the computer (no R2 upload)
- `cloudflare/` — Worker API, authentication, D1, and R2 integration
- `docs/` — product and technical documentation, including the [application business rules](docs/business-rules.md) and [software design guidelines](docs/software-design-guidelines.md)
- [Classes per-class storage](docs/classes-per-class-storage.md) and [local-first startup](docs/classes-local-first-startup.md) — browser-first per-class persistence and offline shell
- [Studio live synchronization](docs/studio-live-sync.md) — focused-tab adaptive Studio polling (`ETag`/`304`), zero-BLOB authorization cache, and non-destructive in-place UI updates
- `web/` — shared browser UI and storage adapters
- `migrations/` and `migrations-personal/` — D1 migrations
- `scripts/` — Node-based build, deployment, and browser-test helpers
- `tests/` — Node and browser tests
