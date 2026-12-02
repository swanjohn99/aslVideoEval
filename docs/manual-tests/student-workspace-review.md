# Student workspace review — PR 198

Reviewed on December 2, 2026, against main `99d74d1` and original PR head
`6503441`. No remote migrations, staging deployment, resource reset, or production
activation were performed during this review.

## Corrections

- Give student row overrides sufficient specificity against the shared Classes
  grid rules. Keep workspace checkboxes from shrinking to zero width. The same
  student row renderer remains shared by the Classes page and Studio dialog.
- Apply successful preference changes to Studio before reloading the browser.
  A failed follow-up refresh must not suppress removal navigation or Undo.
- Return a retryable 503 during lifecycle maintenance rather than reporting a
  preference conflict and discarding the client's stable retry command.
- Update the existing breadcrumb fixture for the new display helpers, preserving
  its coverage of empty units, refresh, hidden units and archived direct context.

## Passed validation

- `npm run test:student-workspace`: 29 tests passed, zero failures/skips. Includes
  a real Miniflare D1 fixture with the complete shared schema and coordinated
  local preview activation, plus a self-contained headless Chromium UI test.
- D1 checks: revision fencing, exact replay, outsider rejection, favorite and
  inclusion independence, active-class removal rejection, maintenance rollback,
  dashboard open-assignment projection after class expiry, canonical assignment
  retention, and mixed-content navigation projection.
- Browser checks: inactive-only results, no teacher actions, tag search,
  favorites filtering, add/remove, assignment/lesson ordering, successful
  mutation followed by failed refresh, 375px dialog overflow, and focus return.
  The narrow screenshot was visually inspected.
- Removal guard checks: save precedes mutation/navigation; a failed save or busy
  activity leaves membership unchanged.
- JavaScript syntax checks for changed runtime entrypoints; asset/manifest build
  with `node scripts/build-cloudflare.mjs`; esbuild bundles for the personal
  Worker, Studio and Classes; `git diff --check`.

## Existing suite limitations

The broader core, lifecycle and shared-content suites are not green on the
existing main branch. The review reproduced the legacy teacher-delete source
assertion, migration fixture failures involving omitted `effective_assignments`,
and the shared-content API fixture's inactive-rollout failure in an untouched
archive of main `99d74d1`. These older fixtures predate the coordinated rollout
and shared-content contracts. They were not weakened or skipped to obtain the
focused result above. Their repair remains separate work.

The original PR advertised no executed repository verification; that limitation
is replaced by the results here. Authenticated staging acceptance across two
physical devices and full student recorder/media workflows remain untested by
this review. Cross-device preferences use the existing server refresh flow.
