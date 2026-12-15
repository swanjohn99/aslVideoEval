# Staging Classes browser tests

The default **roles** option in **Test Classes on staging** signs in the
configured teacher and a separate synthetic student in isolated Chromium
contexts. It checks both Classes views, revision requests and independent
logout without creating or deleting classes. The staging Worker must include
the student session handler. With Playwright Chromium installed and
`STAGING_TEST_AUTH_SECRET` set, run
`node tests/classes-data/manual/staging-roles.mjs`.

The student uses a fixed reserved email. The endpoint accepts only teacher
and student selectors and ignores caller-supplied emails. Both sessions use
normal account authorization. Student mode does not enroll anyone.

## Destructive teacher stress test

Choose **stress** explicitly. This deletes existing classes for the test teacher.

Run via the **Test Classes on staging** GitHub Actions workflow (`.github/workflows/test-classes-staging.yml`), or locally with `STAGING_TEST_AUTH_SECRET` set:

```powershell
$env:STAGING_TEST_AUTH_SECRET = "<staging-secret>"
npm run test:classes:staging
```

The runner authenticates as the preconfigured staging test teacher via the
staging-only `POST /api/auth/test-session` endpoint, then launches headless
Chrome through Playwright. After sign-in, all class creation, edits,
publication, deletion, and checks are browser interactions on `/classes`. It
signs out at the end of the run and does not take screenshots.

**This destroys all existing classes owned by the dedicated staging test
teacher.** It checks that every existing class has an enabled **Delete class**
control before deleting anything, deletes them through the UI, and requires an
empty workspace before creating test data. If inactive deletion is still
disabled, it fails without deleting classes and reports their titles. Do not
point this test at production or a workspace with real class data.

The scenario sets dates relative to the start of each run. It creates six
classes per group across draft, current published, future published, recently
inactive and older inactive classes. Each class gets one unit with one assignment and one
lesson before its schedule and publication are set. The runner reloads and
verifies 30 classes, 30 units, 30 assignments, 30 lessons, and 12 classes in
the Inactive view, then prints browser-observed API request counts. Cloudflare
D1 row reads and writes are outside this browser-only test.
