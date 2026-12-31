# Focused Studio side panel redesign

Base: `prototype` at `60a6289d245a07ad562bab871ff22a5b2229e6dc`. Target: `feat/studio-focused-workspace`.

## Confirmed design direction

The owner approved the visual mockup in chat and requested a branch from prototype. This plan records the implementation and proposed verification; agreement to the verification scenarios was **approved in chat on 2026-12-31** under the feature-branch testing strategy.

- Browse mode: Lessons / Assignments tabs and a compact list of every item already visible to the current role. Remove the separate class/unit/count heading; each item shows class / unit, title, date/status where applicable. Allow wrapping and variable height; no clipped class, unit or item titles.
- Focus mode: opening one item hides the other tiles and retains both All lessons and All assignments tabs above the selected item's full hierarchy, title and existing date/status information. Use the existing shared viewer and discussion. Keep the divider and position/refresh controls accessible and preserve the browse list's tab and scroll position on return.
- Distinguish collapsible Teacher instructions from student discussion/submission groups, using flatter rows, quiet separators, readable text, compact existing video thumbnails, and less visual weight. Keep all authorized actions discoverable, including reply, edit/delete where permitted, recording, quizzes and evaluation. Do not introduce a generic response composer that bypasses the existing submission policy.
- Use the shared Teacher Evaluation / Student Participation Studio. Maintain private assignment and private lesson boundaries: teachers can see authorized student groups, students see only their own private work; public lesson participation keeps its existing visibility. Keep the existing busy/draft navigation guards, synchronization, scheduling and media ownership. No server, schema, data migration or permission changes.
- Follow the UI design guide (readable controls and visible labels, generous targets, semantic palette, keyboard focus). Keep separate embedded authoring/viewer and retained/archived routes intact.

## Implementation sequence

1. Trace `web/app.js`, the existing Studio navigation and sidebar renderer, `web/index.html`, `web/unit-discussion.js`, `web/unit-lesson-view.css` and teacher navigation CSS. Reuse existing expansion/selection, projection, policy, draft and media controls.
2. Adjust browse tiles and focus navigation state/header, keep stable selectors, and restore list scroll/focus when returning. Do not change underlying item selection or authorized data projection.
3. Simplify instruction and student rows while retaining actions, grouping, review states, rich previews, selected state, and video playback. Preserve responsive stacked layout and divider preferences.
4. Update confirmed UI behavior in `docs/business-rules.md` and affected Help articles/build output. Review the full diff, run focused and required acceptance checks, then commit/push the feature branch. Never edit existing tests or fixtures without explicit separate owner permission.

## Agreed verification matrix (owner approved in chat)

| Journey / expected result | Risk / rule | Evidence and planned checks |
| --- | --- | --- |
| Browse both tabs; all and only authorized items visible, including empty/future/ended published content; class/unit/title wrap without redundant heading | Visibility and eligibility, long names | Automated browser: existing Studio sidebar/navigation, publication and availability coverage plus new focused scenario if needed; manual narrow/wide panel visual check |
| Open item; other tiles are absent and both tabs remain accessible, correct item and viewer selected, instructions and student groups present; The active tab restores tab, scroll, focus without disturbing current player | Navigation, context, accessibility | Automated browser scenario for both roles, assignment and lesson; existing Studio navigation/layout and playback tests; manual split-panel and keyboard check |
| Collapse instructions and navigate permitted text/video/replies; teacher sees distinct students and correct grouped entries, student sees only authorized work | Private response boundaries, rich preview, correct action targeting | Existing comment/controller, student-thread, lesson filter and assignment access checks; focused browser exercise; manual scan/review of compact rows |
| Try the active tab or another item with unsaved/recording/in-flight work; existing guards preserve data; refresh and reconnect do not cross item boundaries or reset valid selection | Draft persistence, cancellation, offline recovery, media and sync | Existing Studio draft, comment sync, in-place refresh, recorder navigation and pending media tests; focused browser navigation scenario |
| Existing teacher evaluation and student participation (including untimed responses, quiz controls, scheduled/locked states) continue to work | Regression of permissions, schedule, submission/quiz/evaluation | Existing assignment lifecycle, quiz and teacher/student browser coverage; no new API or storage behavior |
| Resize, move panel, narrow viewport; no overlapping or clipped titles, readable labels, visible focus and controls | Layout, low vision, keyboard use | Automated browser geometry/state checks where reliable; manual visual check at narrow and wide panel widths and mobile stack |

Mandatory PR selection: use existing applicable test suites; any new automated tests must use the existing discoverable acceptance paths and RED/GREEN conventions, with Wiki and functional coverage matrix updated. Manual visual checks use isolated synthetic data and do not substitute for automated permission/persistence assertions. No production data or deployment, no existing-test modifications, no change to embedded authoring policy, and no new backend behavior.

Initial validation: initial implementation reuses existing shared selection/expansion and return handlers, adds full item breadcrumb and labeled return, hides browse tabs in focus mode, and flattens the side discussion presentation. `node --check web/app.js` passed; the unmodified `studio-navigation.test.js` and `studio-layout.test.js` passed all 7 tests on extracted branch files. Full checkout was blocked by the environment's TLS certificate chain. Native browser verification, permission and draft regression scenarios, full preflight, and hosted acceptance remain outstanding. No existing tests were changed. Do not merge into prototype.

## Follow-up to #694

The owner approved the cleaned-up JPG and requested that the existing tabs become All lessons and All assignments. The selected tab now returns to the list, replacing the separate Back action. The toolbar includes Refresh and one panel-position control. The instructions start open above the discussion. The submission count reflects visible submission entries. Initials use already-visible author names. Edit and Delete use a native popover when supported. Existing authorization and submission handlers remain in place.
