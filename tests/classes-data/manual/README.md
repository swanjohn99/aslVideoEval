# Manual staging Classes stress test

Run **Test Classes on staging** from GitHub Actions, or locally with
STAGING_TEST_AUTH_SECRET set: npm run test:classes:staging.

The runner uses the staging-only test-session endpoint and a headless Chromium
browser. Class creation, schedule editing, publication, filtering, and deletion
use the rendered Classes UI; no direct class mutation API calls are made.

**Use only the dedicated staging test teacher.** Cleanup deletes only exact
fixture names in the reserved [ClipResponse staging stress] namespace and
fails if a matching class cannot be deleted. Other classes, including legacy
Manual Classes stress fixtures, are left untouched. The 30 new fixtures remain
after the run for inspection; the next run replaces them.

Dates are generated relative to execution in America/New_York; the browser
runs in UTC. Six classes each are created in Draft, Current published, Future
published, Recent inactive, and Historical inactive groups, each with a unit,
assignment and lesson. The test uses the visible preventive calendar, checks
equal parent/child dates, blocked child and parent dates and their tooltips,
inherited schedule labels, and grace periods beyond the class end.
It exercises Publish All and verifies descendant publication state,
Draft/Published/Inactive filters, and inactive read-only/delete controls.

A fresh browser context with only the existing login cookies verifies server
persistence independently of the original IndexedDB cache. The runner signs
out at the end, reports browser errors and counts observed Classes API reads
and writes. It does not measure D1 row operations, test Student Studio, or
author media/comments.
