# HTML, CSS and accessibility quality

Issue #407 starts at `5d33fd9`. The owner supplies pinned html-validate
11.29.0, Stylelint 18.2.0 and @axe-core/playwright 4.14.1.

Run `node scripts/quality/html.mjs [base]` and
`node scripts/quality/css.mjs [base]` (default HEAD). They scan all tracked
and untracked web HTML/CSS, excluding vendor, dist, build and minified files.
The same candidate configuration and toolchain scan base and current source;
no stored finding baseline is regenerated. Pure detected Git renames retain
legacy identities. Each finding matches rule, message and trimmed source line,
with multiplicity; an unrelated removal cannot offset a different defect.
Moving a line preserves its identity; changing the offending line requires
compliance. Identical repeated offending lines are matched as a multiset, not
as semantic DOM identities. Git rename detection must recognize the rename;
otherwise the new path must pass. Scanner exceptions and empty scope fail.

The initial full scan covers 24 HTML files with 31 existing findings and
22 CSS files with zero findings. HTML rules cover closing order, duplicate IDs,
quoted attributes, permitted element content and input labels. CSS covers
empty blocks, invalid hex colors, duplicate properties, unknown properties and
unknown pseudo classes. These deliberately narrow rules avoid formatting churn.
Embedded CSS and styles constructed in JavaScript are unchecked; recorder and
extension markup are outside this first scope.

Run `node --test tests/quality-html.test.js` for real positive/negative scanners,
individual ratchets and disposable Git rename, reintroduction and scanner-error
cases. Run `node --test tests/quality-accessibility.test.js` separately after
installing Chromium. It reuses isolated synthetic classroom accounts and the
local Worker, with actual teacher and student Classes screens. Button and link
accessible names are blocking with zero allowed findings in this scope.
Full-screen axe results are reported as advisory, including rule IDs and
selectors, rather than being silently accepted into a baseline. Promote more
rules after reviewing and fixing their actual legacy findings. Other pages,
dialog states and keyboard journeys remain unchecked. The suite injects an
unlabeled control, verifies detection, removes it and verifies resolution; a
clean standalone fixture also must pass all axe rules. No browser dependencies
are invoked by HTML/CSS commands. No application markup or behavior is changed.

Local evidence: `npm ci` passed; `npm run acceptance` passed all 120 tests
and quality; the seven markup scanner/ratchet tests passed. Chromium download
was blocked by the environment's CDN policy. Local browser verification uses
the installed Debian Chromium 156.0.8078.79 through a disposable Playwright
browser-path symlink; CI should install its matching pinned Playwright browser.
Teacher full-scan advisory findings include `color-contrast` on `.empty-card`
and `label-content-name-mismatch` on the brand and account menu summary.
