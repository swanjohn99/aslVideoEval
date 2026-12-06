# Manual staging Classes2 stress test

Run in PowerShell from the repository root:

```powershell
npm run test:classes2:staging
```

The runner launches headless Chrome through Playwright. It uses only the rendered
`/classes2` page: all class creation, edits, publication, deletion, and checks
are browser interactions. It does not use the Cloudflare connector, Wrangler,
or direct database or HTTP setup calls. It does not take screenshots.

**This destroys all existing classes in the public synthetic staging Classes2
workspace.** It checks that every existing class has an enabled **Delete class**
control before deleting anything, deletes them through the UI, and requires an
empty workspace before creating test data. If inactive deletion is still
disabled, it fails without deleting classes and reports their titles. Do not
point this test at production or a workspace with real class data.

The current scenario uses December 2026 dates and creates six classes in each
group: draft, current published, Spring 2027 published, Spring 2026 inactive,
and Spring 2025 inactive. It verifies 30 classes after reload and 12 in the
Inactive view, then prints browser-observed API request counts. Cloudflare D1
row reads and writes are outside this browser-only test.
