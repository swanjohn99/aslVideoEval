# Manual staging Classes2 stress test

Run via the **Test Classes2 on staging** GitHub Actions workflow (`.github/workflows/test-classes2-staging.yml`), or locally with `STAGING_TEST_AUTH_SECRET` set:

```powershell
$env:STAGING_TEST_AUTH_SECRET = "<staging-secret>"
npm run test:classes2:staging
```

The runner authenticates as the preconfigured staging test teacher via the
staging-only `POST /api/auth/test-session` endpoint, then launches headless
Chrome through Playwright. After sign-in, all class creation, edits,
publication, deletion, and checks are browser interactions on `/classes2`. It
signs out at the end of the run and does not take screenshots.

**This destroys all existing classes owned by the dedicated staging test
teacher.** It checks that every existing class has an enabled **Delete class**
control before deleting anything, deletes them through the UI, and requires an
empty workspace before creating test data. If inactive deletion is still
disabled, it fails without deleting classes and reports their titles. Do not
point this test at production or a workspace with real class data.

The current scenario uses December 2026 dates and creates six classes in each
group: draft, current published, Spring 2027 published, Spring 2026 inactive,
and Spring 2025 inactive. Each class gets one unit with one assignment and one
lesson before its schedule and publication are set. The runner reloads and
verifies 30 classes, 30 units, 30 assignments, 30 lessons, and 12 classes in
the Inactive view, then prints browser-observed API request counts. Cloudflare
D1 row reads and writes are outside this browser-only test.
