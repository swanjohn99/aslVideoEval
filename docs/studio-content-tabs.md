# Studio Lessons and Assignments tabs — local verification

Cloudflare teaching and participating Studio use two content tabs. Class and unit remain selected across tab changes. Final breadcrumb options are type-specific; hidden breadcrumb preferences remain display preferences. The sidebar retains its existing workspace-wide scope. Teacher assignments count distinct represented assignments, not submissions; ordinary empty assignments remain reachable through breadcrumbs. Browser-folder edition retains its Videos list.

Tab memory is visit-local, keyed by account/view/unit; the URL retains the selected item or empty typed context. Changing the tab is navigation and uses the existing local feedback completion, implicit Cloud Save and review freshness checks. It never publishes. The existing media cache, grants, lesson discussions and timed recorder services remain in place.

## Run on a local computer

- `node --test tests/studio-navigation.test.js`
- `node --check web/app.js`
- Run `node --test tests/studio-tabs-browser.test.js` for isolated teacher and student sessions. The fixture creates and publishes a lesson and assignment and enrolls a synthetic student. See [browser setup and visible mode](testing-strategy.md#headless-and-visible-browser-tests).

## Additional manual acceptance (not covered by the smoke suite)

- Lessons-only, assignments-only, empty units and inaccessible/deleted destination; verify typed empty stage and unchanged class/unit.
- Teacher assignment with several students: return to the same selected student. Include an ordinary empty assignment, quiz summary, timed evaluation, archived review and published review.
- Create text/video feedback, switch tabs, induce local completion failure and confirm editor/selection survive; defer Cloud Save and confirm durable local state. Click rapidly during departure, then trigger a workspace refresh.
- Scroll both long lists independently, collapse/reopen the sidebar, verify explicit selection reveals only the corresponding card.
- Verify offline cached grant playback and unavailable media; verify reconnect retains tab. Verify video comment drafts and upload picker identity.
- Validate narrow layout, fullscreen, controller shortcuts, screen-reader announcements and browser-folder edition.
