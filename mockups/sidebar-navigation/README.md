# Still sidebar navigation mockup

A standalone navigation prototype for comparing Lessons/Assignments tabs with
stacked, independently scrolling panes. It uses the studio's dark green palette
and fictional content. Video areas are static placeholders.

Private Site: [Open the comparison mockup](https://still-sidebar-comparison.intentglobe1.chatgpt.site).

## Run locally

From the main repository:

```text
npm run build:sidebar-mockup
npm run preview:sidebar-mockup
```

Open `http://127.0.0.1:4173/`. The preview serves the contents of this directory's
ignored `dist/` output. Rebuild after editing source, then refresh the page.

## Try the comparison

- Switch between Lessons and Assignments. The final breadcrumb dropdown shows
  only that type of content in the current unit; class and unit stay unchanged.
- Each tab restores its last lesson or student submission within that unit, or
  opens the first item on the first visit. Each list keeps its scroll position.
- Select a lesson or submission to update the main area and breadcrumb together.
- Use the breadcrumb to choose a lesson or assignment in the active tab. The
  selected item opens and is revealed in its list.
- Choose Stacked panes to scroll the lists independently. Collapse either pane to
  expand the other. Breadcrumb navigation expands a collapsed destination pane.
- Each layout keeps separate scroll positions. At widths of 800px or less, both
  layouts use tabs; returning to desktop restores the requested layout.
- Try ASL 101 / Fingerspelling practice for lessons without assignments, ASL 201 /
  Independent portfolio for assignments without lessons, and ASL 201 / Upcoming
  unit for an empty unit.

The breadcrumb describes the active content type and open item, while the sidebar
browses all classes. Changing class or unit selects the first item of the active
type in that context, or displays an empty state. Empty units retain the correct
Lesson or Assignment selector, disabled with a matching empty label. Counts
represent lessons and assignments, not the number of student submission rows.
Reset demo restores the initial state.

## Validate

```text
npm run test:sidebar-mockup
```

The browser test uses the repository's Playwright installation and Chromium. To
use an installed Chrome instead, set `SIDEBAR_MOCKUP_BROWSER_CHANNEL=chrome` in
the shell before running the command. The test exercises tab-specific breadcrumb
choices, selection and scroll restoration, empty states, pane collapse, keyboard tabs, and mobile
layouts, and saves review screenshots in the ignored root `test-results/` folder.

## Sites deployment

`.openai/hosting.json` retains the private Site identity and serves `dist/`.
Run `node build.mjs` from this directory to prepare the static assets. Use the
Sites source workflow to sync a copy of this directory to its dedicated Site
source repository and package that exact pushed commit before deployment. Keep
temporary source checkouts and archives under the main repository's ignored
`.tools/` directory. Credentials stay in session memory and go to the workflow
helper through stdin only.

The production studio's source files are independent of this prototype.
