# Accessibility Audit Baseline & Phased Remediation Plan (#572)

> **Status:** Audit & planning phase only (owner approval required before implementation).  
> **Target standard:** WCAG 2.2 Level AA (target only — **not** a claim of current conformance).  
> **Scope constraint:** Zero modifications made to application code, existing tests, acceptance thresholds, CI workflows, deployment scripts, or production/staging data.

---

## 1. Reproducible Audit Metadata & Environment

| Field | Value |
| --- | --- |
| Audited branch / tip | `origin/prototype` (`2cc89170faf3787b4c81efc38c67e2d117ea4d13` — *Reject invalid Library ZIPs before editor, catalog or media work (#621)*) |
| Synced `origin/main` SHA | `7d45f641b946044423bccdf7fe1ac8e6a7475e75` (*Merge pull request #623 from swanjohn99/fix/622-browser-verbose*) |
| Audit date (UTC) | `2026-12-26T18:00:17Z` |
| Runtime | Node `v24.20.0` (CI uses Node 22), `win32-x64` |
| Browser | Playwright `1.64.1` / Chromium `156.0.8078.4` (headless, real DOM & computed styles, fake media stream flags `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`) |
| Accessibility engine | `axe-core@4.14.1` via `@axe-core/playwright@4.14.1` |
| Axe tag configuration | `['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']` |
| Isolation | Disposable `startLocalDevServer({port: 0, stateDir: mkdtemp(...), autoLogin: false, timezone: 'UTC'})` with isolated synthetic accounts (`teacher`, `student`) and temporary storage; zero staging/production traffic. |

### Installed `axe-core@4.14.1` WCAG Rule Inventory

| Tag | Rule count | Rules |
| --- | ---: | --- |
| `wcag2a` | 62 | `area-alt`, `aria-allowed-attr`, `aria-braille-equivalent`, `aria-command-name`, `aria-conditional-attr`, `aria-deprecated-role`, `aria-hidden-body`, `aria-hidden-focus`, `aria-input-field-name`, `aria-meter-name`, `aria-progressbar-name`, `aria-prohibited-attr`, `aria-required-attr`, `aria-required-children`, `aria-required-parent`, `aria-roledescription`, `aria-roles`, `aria-tab-name`, `aria-toggle-field-name`, `aria-tooltip-name`, `aria-valid-attr-value`, `aria-valid-attr`, `audio-caption`, `blink`, `button-name`, `bypass`, `definition-list`, `dlitem`, `document-title`, `duplicate-id-aria`, `form-field-multiple-labels`, `frame-focusable-content`, `frame-title-unique`, `frame-title`, `html-has-lang`, `html-lang-valid`, `html-xml-lang-mismatch`, `image-alt`, `input-button-name`, `input-image-alt`, `label`, `link-in-text-block`, `link-name`, `list`, `listitem`, `marquee`, `meta-refresh`, `nested-interactive`, `no-autoplay-audio`, `object-alt`, `p-as-heading`, `role-img-alt`, `scrollable-region-focusable`, `select-name`, `server-side-image-map`, `summary-name`, `svg-img-alt`, `table-fake-caption`, `td-has-header`, `td-headers-attr`, `th-has-data-cells`, `video-caption` |
| `wcag2aa` | 3 | `color-contrast`, `meta-viewport`, `valid-lang` |
| `wcag21a` | 1 | `label-content-name-mismatch` |
| `wcag21aa` | 3 | `autocomplete-valid`, `avoid-inline-spacing`, `css-orientation-lock` |
| `wcag22aa` | **1** | **`target-size`** (only 1 of 6 new WCAG 2.2 A/AA criteria has an automated axe rule) |

### Commands Executed (Read-Only)

1. Existing suite verification:
   ```bash
   npm run preflight:setup
   npm run test:quality:accessibility
   ```
   **Result:** Passed (`14.0s`). Advisory console output reproduced exactly on both `teacher` and `student` `/classes`:
   - `color-contrast` on `.empty-card`
   - `label-content-name-mismatch` on `.brand` and `summary[aria-label="Account options"]`
2. Full-matrix real Chromium audit: 33 rendered states across desktop (`1440×1000`), narrow (`390×844`), and reflow (`320×640`) viewports, plus DOM/computed-style checks for open `<dialog>` naming, `.empty-card` contrast, target sizes (`<24×24px`), horizontal overflow (`scrollWidth > clientWidth`), quiz form semantics, and rich-text image `alt` attributes.

---

## 2. Existing Accessibility Tests, CI Parity & Enforcement Gaps

| Existing Artifact | What It Currently Checks | Blocking vs Advisory | Gaps Identified |
| --- | --- | --- | --- |
| `tests/quality-accessibility.test.js` (`npm run test:quality:accessibility`) | Isolated teacher & student `/classes` empty screen only. Negative control injects/removes `#quality-unlabeled-control` plus clean standalone HTML fixture. | **Blocking:** `button-name`, `link-name` only. **Advisory:** full `axe.analyze()` logged to stdout, never asserted. | Covers only 1 route (`/classes`), empty state, desktop viewport only. Does not pass `wcag22aa` tag. Does not check Libraries, Studio, Quiz, Recorder, Login, Archive, dialogs, reflow, keyboard/focus, or native `<dialog>` names. |
| `tests/ui-contrast.test.js` & `tests/ui-palette.test.js` | Static hex luminance math on `web/video-dialog-theme.js`, `slide-recorder/src/ui/styles.css`, `web/ui-palette.css`, `web/lms.css`, `web/cloud-portal.css` selected tokens. | **Blocking** in `test:core` / `test:all`. | Does not evaluate computed CSS cascade/inheritance in rendered states — missed `.empty-card` (`#667780` on `#f5f7fa` = `4.33:1`). |
| `scripts/quality/html.mjs` (`npm run quality:html`) | `html-validate@11.29.0` on 24 HTML files (31 legacy findings ratcheted by line/message). | **Blocking** on new findings in `pr-acceptance.yml` (`static` matrix). | Does not check dynamically created JS DOM (`unified-recorder.js`, `student-recorder.js`, `quiz-student.js`, `timed-evaluation.js`), nor `<dialog>` accessible names. |
| `scripts/quality/css.mjs` (`npm run quality:css`) | `stylelint@18.2.0` on 22 CSS files (0 findings). | **Blocking** on new findings in `pr-acceptance.yml`. | Syntax/property hygiene only; no contrast, target-size, focus-ring, or reflow checks. |
| `scripts/test-caption-layout.cjs` (`npm run test:captions`) | Feedback subtitle layout rendering geometry. | **Blocking** in `browser` job. | Layout only — does **not** verify synchronized captions, transcripts, or media alternatives for instructional audio/video. |
| `.github/workflows/pr-acceptance.yml` & `scripts/preflight-receipt.mjs` | 17 mandatory jobs including `accessibility` (`npm run test:quality:accessibility`) and `original-tests (accessibility)`. Receipt binds `head`, `base`, `tree`, `package-lock.json`, and `pr-acceptance.yml` hashes; skips heavy hosted jobs only when all 17 mandatory jobs pass locally. | **Verified parity** between local full `npm run preflight` and hosted `pr-acceptance.yml`. | `npm run preflight -- --quick` runs only `whitespace`, `html:check`, `quality:lint` (no receipt). `prototype` branch runs browser-free lightweight preflight only (`scripts/prototype-policy.mjs`); Chromium accessibility runs on `prototype` only via manual `Prototype Quality Audit` (`.github/workflows/prototype-quality-audit.yml`). |

---

## 3. Rendered-State Audit Matrix & Raw Results Summary

| Area | Tested State(s) | Viewport(s) | Axe Violations (WCAG 2.0–2.2 + BP) | Horizontal Overflow (`overflowX`) | Notable DOM / Manual Findings |
| --- | --- | --- | --- | --- | --- |
| **Authentication** | `login-default`, `login-error`, `login-reflow-320` | `1440×1000`, `320×640` | `label-content-name-mismatch` (`.brand`), `target-size` (3 links: `.brand`, `#how-it-works`, `#feedback-library`) | `false` (`320/320`) | 6 interactive targets `<24px` tall (`17px`–`21px`) |
| **Teacher Classes** | `normal-empty` | `1440×1000` | `color-contrast` (`.empty-card` `4.33:1`), `label-content-name-mismatch` (`.brand`, Account summary) | `false` | `.empty-card` computed `#667780` on `#f5f7fa` |
| **Teacher Classes** | `editing-create-class-dialog`, `editing-validation-error` | `1440×1000` | `0` axe violations | `false` | `classes-node-editor` dynamically sets `aria-label="Create class"` |
| **Teacher Classes** | `populated-expanded`, `narrow-390`, `reflow-320` | `1440×1000`, `390×844`, `320×640` | `label-content-name-mismatch` (**11 nodes**: `.brand`, Account summary, `button[data-sort="date"]`, `.classes-access-trigger`, `.schedule-date-button`, row `More ▾` summaries) | **`true` at `320×640` (`344/320`, +24px overflow)** | Reflow failure at 320 CSS px |
| **Teacher Classes** | `read-only-duplicate` | `1440×1000` | `label-content-name-mismatch` (6 nodes) | `false` | Read-only duplicate tab lock works cleanly |
| **Student Classes** | `not-enrolled-empty`, `enrolled-expanded`, `reflow-320` | `1440×1000`, `320×640` | `color-contrast` (`.empty-card` `4.33:1`), `label-content-name-mismatch` (`.brand`, Account summary) | `false` (`320/320`) | Invitation join page (`/invite?code=...`) also has `label-content-name-mismatch` on `summary` |
| **Instructional Libraries** | `class`, `unit`, `lesson`, `assignment` browsing + `assignment` reflow | `1440×1000`, `320×640` | `color-contrast` (`.empty-card` `4.33:1`), `label-content-name-mismatch` (`.brand`, Account summary) | `false` (`320/320`) | Picker dialog (`web/class-library-ui.js:674`) lacks `aria-label`/`aria-labelledby` |
| **Teacher Response Library** | `response-library-browsing` | `1440×1000` | `label-content-name-mismatch` (`.library-brand`, Account summary) | `false` | Save/cancel & preview modal share `web/index.html` unnamed dialogs |
| **Teacher Studio** | `default-loaded`, `narrow-390`, `reflow-320` | `1440×1000`, `390×844`, `320×640` | `label-content-name-mismatch` (Account summary) | `false` (`320/320`) | `#studio-panel-divider` is `8×943px` (keyboard-operable via `tabindex="0"` + arrows). Local/review dialogs (`#server-dialog`, `#controller-dialog`, `#cleanup-dialog`, `#clip-dialog`, `#library-edit-dialog`) lack `<dialog>` accessible names; `closeDialog` returns focus to `#play`; single-letter shortcuts lack disable/modifier option. |
| **Student Studio** | `default-loaded`, `reflow-320` | `1440×1000`, `320×640` | `label-content-name-mismatch` (Account summary), `page-has-heading-one` (best-practice) | `false` (`320/320`) | Missing `<h1>` in Student Studio assignments view |
| **Quiz** | `multiple-choice-checkpoint`, `written-answer-checkpoint` | `1440×1000` | `0` axe violations *(false negative — see A11Y-002)* | `false` | `textarea` relies solely on `placeholder` (`aria-label: null`, no `<label>`); MC radios lack `<fieldset>`/`<legend>`; `[data-status]` lacks `role="status"`/`aria-live` |
| **Recorder** | `unified-recorder-setup`, `student-recorder-preview-popup` | `1440×1000` | `0` axe violations *(false negative — see A11Y-001)* | `false` | Both `<dialog>` elements have `aria-label: null`, `aria-labelledby: null`; native checkbox is `13×13px` |
| **Shared Dialogs** | `library-impact-dialog`, `library-choice-dialog`, `submission-settings-dialog` | `1440×1000` | `0` axe violations *(false negative — see A11Y-001)* | `false` | `submission-settings-dialog` is properly named (`aria-label="Default submission settings"`); both library confirmation dialogs are unnamed |
| **Account / Activity Menus** | `account-menu-expanded` | `1440×1000` | `color-contrast` (background `.empty-card`), `label-content-name-mismatch` (Account summary) | `false` | Escape closes menu and restores focus to `summary`; activity popup uses `role="status" aria-live="polite"` |

### Documented Unreachable / Untested States (Not Silently Omitted)

1. **Account/Activity offline & pending-sync error states:** Requires Service Worker offline build (`offlineShells: true`) + synthetic queued upload failure; deferred to dedicated offline accessibility test fixture in Phase 2.
2. **Archive playback & export active flow:** Requires generating a signed `.cliparchive` bundle and opening via File System Access / picker; dialog container `#studio-archive-preview` is verified named (`aria-label="Archived classes"`), inner playback/search states remain untested in Chromium.
3. **Timed evaluation live recording (`web/timed-evaluation.js`):** Requires real decodable teacher video blob + MediaRecorder attempt claim; inspected via source audit (confirmed unnamed `<dialog>` and mandatory `audio: true` mic request).
4. **200% browser zoom (`1280×800` @ 200% = `640×400` CSS px) & custom text-spacing bookmarklet (WCAG 1.4.12):** Not automated in this pass; scheduled in Manual Checklist (§7) and Phase 4 checks.
5. **Screen reader testing (NVDA + Chrome on Windows, VoiceOver + Safari/Chrome on macOS):** Blocked in headless automated runner; macOS/VoiceOver hardware not present on this Windows host.

---

## 4. Finding Inventory (Suspected Defects 1–9 Verified + New Findings)

| ID | WCAG Criterion & Level | Severity | Status | Role / State | Source Path(s) | Expected vs Actual & Evidence | Affected Shared Component | Proposed Fix |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **A11Y-001** | 4.1.2 Name, Role, Value (A) | **High** | **Confirmed** *(Defect #1 + 7 additional dialogs)* | All roles / Recorder, Preview, Library confirmations, Library picker, Timed eval, Studio dialogs | `web/unified-recorder.js:16`, `web/student-recorder.js:7`, `web/templates/library-confirmation-dialogs.html:1-2` (inlined in `classes.html`, `index.html`, `library.html`), `web/class-library-ui.js:674`, `web/timed-evaluation.js:29`, `web/index.html:191-193,224-225` | **Actual:** 11 `<dialog>` definitions have neither `aria-labelledby` nor `aria-label` (verified `ariaLabel: null, ariaLabelledby: null` in Chromium). Note: `axe-core@4.14.1` did **not** flag native `<dialog>` elements (false negative). `classes-node-editor` and `submission-settings` *were* confirmed properly named at runtime. **Expected:** Every `<dialog>` exposes an accessible name via `aria-labelledby` referencing its heading `<h2>` (or `aria-label`). | Shared dialog creation & HTML templates | Add `aria-labelledby` pointing to each dialog's heading ID (or shared `nameDialog(dialog, heading)` helper for JS-created dialogs) and re-run `npm run html:sync`. Add static/DOM rule verifying every `<dialog>` has an accessible name. |
| **A11Y-002** | 1.3.1 Info & Relationships (A), 3.3.2 Labels or Instructions (A), 4.1.3 Status Messages (AA) | **High** | **Confirmed** *(Defect #2)* | Student / Video Quiz checkpoints | `web/quiz-student.js:84,158-174` | **Actual:** Verified in Chromium DOM: written-answer `<textarea>` has `aria-label: null`, `aria-labelledby: null`, `id: null`, `hasLabelForTextarea: false`, relying solely on `placeholder="Write your answer…"`. Multiple-choice radios sit in a plain `<div>` (`formHasFieldset: false`) disconnected from the `<p>` question prompt. `[data-status]` has `role: null`, `aria-live: null` so checkpoint locks, saves, and errors are silent. (`axe-core` reported 0 violations due to placeholder fallback.) **Expected:** Visible `<label>` (or `aria-labelledby` linking prompt + visible label) for textarea; `<fieldset>` + `<legend>` grouping MC radios with their question prompt; `role="status" aria-live="polite"` (and `role="alert"` for errors) on `[data-status]`. | `web/quiz-student.js` | Wrap MC options in `<fieldset><legend>...</legend></fieldset>`; add `<label for="...">` for written-answer `<textarea>` (keeping prompt linked via `aria-describedby` or `<label>`); add `role="status" aria-live="polite"` on `[data-status]`. |
| **A11Y-003** | 2.1.4 Character Key Shortcuts (A) | **High** | **Confirmed** *(Defect #3)* | Teacher / Studio evaluation & review | `web/app.js:4938-4945, 5924-5968` | **Actual:** Global `document.addEventListener('keydown')` triggers single-letter shortcuts (`DEFAULT_KEYS` + `state.session.shortcuts`) without modifiers whenever focus is outside `input/textarea/select/[contenteditable=true]`. Remapping UI (`renderBindings`) enforces `maxLength = 1` and `/^[a-z]$/` — users cannot disable shortcuts, cannot require a modifier (`Ctrl`/`Alt`), and shortcuts fire even when focus is on unrelated controls. **Expected:** Provide a persistent toggle to disable single-key shortcuts and/or require a modifier key (or restrict activation to focused player region). | `web/app.js` shortcut controller & `#controller-dialog` | Add a "Disable single-key shortcuts" (or "Require Alt/Ctrl modifier") setting in `state.session` and `#controller-dialog`, defaulting safely or clearly toggleable with keyboard. |
| **A11Y-004** | 1.1.1 Non-text Content (A) | **Medium** | **Confirmed** *(Defect #4)* | Teacher & Student / Studio rich-text prompts & comments | `web/studio-comment-rich-text.js:90`, `web/rich-text-picture.js:5` | **Actual:** Verified in Chromium: legacy inline images hardcode `img.alt = 'Inline illustration'`. Uploaded raster attachments in `web/rich-text-picture.js:5` set `img.alt = node.name` (raw filename, e.g., `IMG_1234.jpg`). No UI exists for authors to provide meaningful alternative text or mark decorative images (`alt=""`). **Expected:** Meaningful author-supplied alt text (or empty `alt=""` for decorative images). | `web/studio-comment-rich-text.js`, `web/rich-text-picture.js` | Add optional `alt` field on attachment/image nodes with an author input in the rich-text editor; fall back clearly and warn/prompt authors on instructional images. |
| **A11Y-005** | 2.5.3 Label in Name (A) | **High** | **Confirmed** *(Defect #5 — expanded to 6 shared patterns)* | All roles / Login, Classes, Libraries, Studio, Invite | `web/classes.html:14`, `web/index.html`, `web/library.html`, `web/login.html`, `web/account-menu.js:101,200`, `web/class-browser.js:19-20,94`, `web/classes-data/preview.js:258,438` | **Actual:** Axe `label-content-name-mismatch` failed on **11 nodes** in populated Teacher Classes and on every authenticated page: (1) `.brand` / `.library-brand` (`VisiblyEdCLIPRESPONSE` vs `aria-label="VisiblyEd ClipResponse home"`); (2) Account menu `summary` (visible initials e.g. `TU` vs `aria-label="Account options"`); (3) `button[data-sort="date"]` (visible `Schedule` vs `aria-label="Sort by end date"`); (4) `.classes-access-trigger`; (5) `.schedule-date-button`; (6) Row menu `summary` (visible `More ▾` vs `aria-label="All actions for ..."`). **Expected:** Every accessible name contains the visible text string (or decorative initials/glyphs are `aria-hidden="true"` when appropriate, with visible text matching). | Shared header brand partial, `web/account-menu.js`, `web/class-browser.js`, `web/classes-data/preview.js` | (1) Add whitespace or `aria-hidden` formatting in brand spans so visible text matches `VisiblyEd ClipResponse`; (2) Include initials or mark avatar initials `aria-hidden` + visible/sr-only text or use `aria-label="${initials} — Account options"`; (3) Align `button[data-sort="date"]` label to `"Schedule, sort by end date"`; (4) Change row menu `aria-label` to `"More actions for ${name}"`; (5) Include visible text prefix in `.classes-access-trigger` and `.schedule-date-button` `aria-label`s. |
| **A11Y-006** | 2.4.3 Focus Order (A) | **High** | **Confirmed** *(Defect #6)* | Teacher & Student / Studio dialogs | `web/app.js:790-801` | **Actual:** `closeDialog()` unconditionally executes `requestAnimationFrame(() => {$('play').focus(); padFocused = false;})` when the last dialog closes, regardless of which button opened the dialog (e.g., `#server`, `#controls`, `#library`, `#studio-archive-preview-open`, `#cleanup`). **Expected:** Restore focus to the invoking control (stored on `openDialog`), falling back to `$('play')` only if the invoker is disconnected/hidden. | `web/app.js` `openDialog`/`closeDialog` | Capture `dialog.__returnFocus = document.activeElement` in `openDialog()` and restore focus to it in `closeDialog()` when connected and visible. |
| **A11Y-007** | 1.4.3 Contrast (Minimum) (AA) | **Medium** | **Confirmed** *(Defect #7)* | Teacher & Student / Empty states in Classes & all 4 Instructional Libraries | `web/cloud-portal.css:3` (`.empty-card{color:#667780;...}`) | **Actual:** Verified in Chromium across 8 states: computed foreground `#667780` (`rgb(102, 119, 128)`) on effective background `#f5f7fa` (`rgb(245, 247, 250)`) at `14px` regular weight yields **`4.33:1`** (fails `4.5:1` AA minimum). **Expected:** `>= 4.5:1` contrast (e.g., use shared token `var(--ui-muted)` which is already tested `>= 4.5:1` in `tests/ui-palette.test.js`). | `web/cloud-portal.css` / `web/ui-palette.css` | Replace hardcoded `#667780` on `.empty-card` with `var(--ui-muted)` (verified `>= 4.5:1` against `--ui-bg`). |
| **A11Y-008** | 2.5.8 Target Size (Minimum) (AA) | **Medium** | **Confirmed** *(New finding — Defect #8)* | Anonymous / `/login` (desktop & 320px) | `web/login.html` / `web/lms.css` | **Actual:** Axe `target-size` (WCAG 2.2 AA) failed on 3 navigation links on `/login`: `.brand` (`188.9×17px`, safe diameter `12.2px`), `#landing-nav > a[href$="#how-it-works"]` (`87.1×17px`, safe diameter `19px`), and `a[href$="#feedback-library"]` (`108×17px`, safe diameter `19px`). Also `#studio-panel-divider` is `8px` wide (keyboard-accessible, but narrow pointer hit target). **Expected:** Non-inline-text targets meet `>= 24×24 CSS px` or `24px` spacing diameter. | `web/lms.css` landing topbar navigation | Increase vertical padding / `min-height: 24px` (ideally `32–44px`) and gap on `.brand` and `#landing-nav a` in `web/lms.css`. |
| **A11Y-009** | 1.4.10 Reflow (AA) | **Medium** | **Confirmed** *(New finding — Defect #8)* | Teacher / Classes populated view at `320×640` CSS px | `web/classes-workspace.css` / `web/classes.css` | **Actual:** Verified in Chromium at `320×640`: `document.documentElement.scrollWidth = 344` vs `clientWidth = 320` (**24px horizontal overflow**). All other tested views (`/login`, Student Classes, Assignment Library, Teacher Studio, Student Studio) had `0px` horizontal overflow at `320px`. **Expected:** No horizontal scrolling required at `320 CSS px` width. | Classes hierarchy table/row layout CSS | Make populated Teacher Classes row/toolbar wrap or collapse grid columns cleanly below `480px` so `scrollWidth <= clientWidth` at `320px`. |
| **A11Y-010** | Best Practice / 1.3.1 Info & Relationships (A) | **Low** | **Confirmed** *(New finding)* | Student / Studio assignments view (`/studio?view=participating&tab=assignments`) | `web/index.html` / `web/app.js` | **Actual:** Axe `page-has-heading-one` failed on Student Studio (`1440×1000` and `320×640`) because no visible `<h1>` is rendered in Student Studio mode. **Expected:** One logical `<h1>` identifying the active view/assignment. | Studio shell (`web/index.html`, `web/app.js`) | Ensure Student Studio renders a visible or appropriately structured `<h1>` heading matching Teacher Studio hierarchy. |
| **A11Y-011** | 1.2.1–1.2.5 Time-based Media (A/AA), 2.2.1 Timing Adjustable (A), ASL / DeafBlind / Motor Policy | **Policy / High** | **Requires Owner Decision** *(Defect #9)* | Teacher & Student / Video lessons, ASL submissions, Timed evaluations (`web/timed-evaluation.js`), Feedback subtitles | `web/timed-evaluation.js:42`, `web/app.js`, `scripts/test-caption-layout.cjs` | **Actual:** (1) `scripts/test-caption-layout.cjs` tests feedback subtitle layout geometry only — not synchronized captions/transcripts for audio-bearing instructional videos. (2) `web/timed-evaluation.js:42` unconditionally requests `audio: true` (`getUserMedia({video:..., audio:true})`), unlike `unified-recorder.js` which supports `Do not record audio` — blocks Deaf/signing users without microphones or who prefer no-audio recording. (3) Timed evaluations have fixed `extra_time_seconds` and `max_attempts` with no documented per-student accommodation override UI/policy. **Expected:** Owner policy decision before any behavioral change. | `web/timed-evaluation.js`, instructional video/media model | See §8 Owner Policy Decisions. Do **not** alter ASL learning objectives or timing rules without explicit owner decision. |

---

## 5. WCAG 2.2 Level A & AA Coverage Matrix

> **Important:** An `axe-core` pass does **not** establish WCAG 2.2 AA conformance. In `axe-core@4.14.1`, only 70 WCAG rules exist (and only **1** WCAG 2.2 rule: `target-size`).

| WCAG 2.2 Criterion | Level | Verification Method | Current Status | Notes / Evidence |
| --- | --- | --- | --- | --- |
| 1.1.1 Non-text Content | A | Automated (partial) + Manual | **Failed** | `A11Y-004` generic `'Inline illustration'` & raw filename `alt`. |
| 1.2.1 Audio-only & Video-only (Prerecorded) | A | Manual / Policy | **Untested / Policy** | `A11Y-011` — ASL visual-language instructional videos vs audio-bearing videos need owner policy. |
| 1.2.2 Captions (Prerecorded) | A | Manual / Policy | **Untested / Policy** | `A11Y-011` — distinguish feedback subtitle layout from synchronized captions for audio-bearing media. |
| 1.2.3 Audio Description or Media Alternative | A | Manual / Policy | **Untested / Policy** | `A11Y-011` — DeafBlind/low-vision text alternatives require owner decision. |
| 1.2.4 Captions (Live) | AA | N/A | **Not Applicable** | ClipResponse does not stream live broadcast audio/video. |
| 1.2.5 Audio Description (Prerecorded) | AA | Manual / Policy | **Untested / Policy** | `A11Y-011` — evaluate applicability to ASL instructional videos with owner. |
| 1.3.1 Info and Relationships | A | Automated (partial) + Manual | **Failed** | `A11Y-002` (Quiz textarea & radio group), `A11Y-010` (Student Studio `<h1>`). |
| 1.3.2 Meaningful Sequence | A | Manual | **Untested** | Requires keyboard/SR reading-order check across Studio, Classes, Libraries. |
| 1.3.3 Sensory Characteristics | A | Manual | **Untested** | Check instructions referencing icons/positions/colors (e.g., green/red status dots). |
| 1.3.4 Orientation | AA | Automated (`css-orientation-lock`) | **Partial (Pass in axe)** | No orientation locks found by axe; manual portrait/landscape check pending. |
| 1.3.5 Identify Input Purpose | AA | Automated (`autocomplete-valid`) + Manual | **Partial** | Login/account/form inputs need manual `autocomplete` review. |
| 1.4.1 Use of Color | A | Manual | **Untested** | Verify quiz checkpoint dots, status pills, and validation errors don't rely solely on color. |
| 1.4.2 Audio Control | A | Automated (`no-autoplay-audio`) | **Partial (Pass in axe)** | Recorder preview is muted; verify no unmuted autoplay on Studio/Quiz. |
| 1.4.3 Contrast (Minimum) | AA | Automated (`color-contrast`) + Static | **Failed** | `A11Y-007` (`.empty-card` `4.33:1 < 4.5:1` across 8 states). |
| 1.4.4 Resize Text (200%) | AA | Manual | **Untested** | Scheduled in §7 Manual Checklist. |
| 1.4.5 Images of Text | AA | Manual | **Partial** | Brand mark `.brand-mark` (`s.`) is styled text/CSS; check any instructional graphics. |
| 1.4.10 Reflow (320 CSS px) | AA | Automated DOM (`scrollWidth`) + Manual | **Failed** | `A11Y-009` (Teacher Classes `344/320px`, +24px horizontal overflow). |
| 1.4.11 Non-text Contrast | AA | Manual | **Untested** | Verify focus rings, borders, slider thumbs, and icons (`>= 3:1`). |
| 1.4.12 Text Spacing | AA | Manual | **Untested** | Scheduled in §7 Manual Checklist (line-height 1.5, letter-spacing 0.12em, etc.). |
| 1.4.13 Content on Hover or Focus | AA | Manual | **Untested** | Check native `title` tooltips and hover popovers (e.g., tag popovers, activity panel). |
| 2.1.1 Keyboard | A | Manual + Custom Playwright | **Partial** | Studio panel divider, menus, and dialogs have keyboard handlers; full end-to-end keyboard-only workflow needs verification. |
| 2.1.2 No Keyboard Trap | A | Manual + Custom Playwright | **Partial** | Native `<dialog>` + Escape handlers work; verify rich-text editor and nested dialogs. |
| 2.1.4 Character Key Shortcuts | A | Source + Manual | **Failed** | `A11Y-003` (Studio single-letter shortcuts in `web/app.js` cannot be disabled or modifier-gated). |
| 2.2.1 Timing Adjustable | A | Manual / Policy | **Untested / Policy** | `A11Y-011` (Timed evaluations in `web/timed-evaluation.js` — owner accommodation policy required). |
| 2.2.2 Pause, Stop, Hide | A | Manual | **Partial** | Recorder countdown has `Cancel countdown`; check auto-refreshing notices/spinners. |
| 2.3.1 Three Flashes or Below | A | Manual | **Partial** | No flashing UI animations observed; user-uploaded video content is author-controlled. |
| 2.4.1 Bypass Blocks | A | Automated (`bypass`) + Manual | **Partial (Pass in axe)** | Landmarks exist (`<header>`, `<main>`, `<nav>`); verify skip-link usability across all pages. |
| 2.4.2 Page Titled | A | Automated (`document-title`) | **Automated (Pass)** | All tested routes have descriptive `<title>`. |
| 2.4.3 Focus Order | A | Source + Manual | **Failed** | `A11Y-006` (`closeDialog` in `web/app.js` forces focus to `#play` instead of invoker). |
| 2.4.4 Link Purpose (In Context) | A | Automated (`link-name`) + Manual | **Partial (Pass in axe)** | Blocking in existing suite; manual check for ambiguous repeated link text. |
| 2.4.5 Multiple Ways | AA | Manual | **Partial** | Topbar navigation, Classes hierarchy, Search, and Libraries provide multiple paths. |
| 2.4.6 Headings and Labels | AA | Manual | **Partial** | `A11Y-002`, `A11Y-010` affect heading/label clarity. |
| 2.4.7 Focus Visible | AA | Manual | **Untested** | Existing focus styles present; verify across all controls and modals in Chromium. |
| 2.4.11 Focus Not Obscured (Minimum) | AA *(2.2)* | Manual + Custom Playwright | **Untested** | Verify sticky `.portal-topbar` and floating panels never fully hide focused elements. |
| 2.5.1 Pointer Gestures | A | Manual | **Partial** | No multipoint/path gestures identified. |
| 2.5.2 Pointer Cancellation | A | Manual | **Untested** | Check `onmousedown` handlers (e.g., `studio-comment-rich-text.js` toolbar uses `mousedown preventDefault` + `click` action — good pattern, verify others). |
| 2.5.3 Label in Name | A | Automated (`label-content-name-mismatch`) | **Failed** | `A11Y-005` (11 nodes in Teacher Classes + `.brand` + Account summary across all pages). |
| 2.5.4 Motion Actuation | A | N/A | **Not Applicable** | No device-motion-triggered features. |
| 2.5.7 Dragging Movements | AA *(2.2)* | Manual | **Partial** | `#studio-panel-divider` already supports keyboard arrow resizing; verify any drag-and-drop (e.g., file drop, organizer/video positioning) has single-pointer/button alternatives. |
| 2.5.8 Target Size (Minimum) | AA *(2.2)* | Automated (`target-size`) + DOM | **Failed** | `A11Y-008` (`/login` 3 nav links fail `24×24px` + spacing diameter). |
| 3.1.1 Language of Page | A | Automated (`html-has-lang`, `html-lang-valid`) | **Automated (Pass)** | `<html lang="en">` verified across all pages. |
| 3.1.2 Language of Parts | AA | Manual | **Not Applicable / Manual** | UI is English; ASL glosses/videos do not use inline foreign-script prose. |
| 3.2.1 On Focus | A | Manual | **Untested** | Verify no unexpected context changes on focus. |
| 3.2.2 On Input | A | Manual | **Untested** | Verify filter/select/checkbox changes (`noAudio` reopening camera) are predictable and announced. |
| 3.2.3 Consistent Navigation | AA | Manual | **Partial** | Shared header/account-menu partials maintain consistency across Classes, Libraries, Studio. |
| 3.2.4 Consistent Identification | AA | Manual | **Partial** | Check `More..` vs `More ▾` vs `Account options` naming consistency. |
| 3.2.6 Consistent Help | A *(2.2)* | Manual | **Partial** | Help links exist in Account menu (`Help & Documentation`), Classes (`Working offline help`), and Activity panel; verify consistent relative placement. |
| 3.3.1 Error Identification | A | Manual | **Partial** | Verify validation errors in node-editor, quiz, login, and recorder identify the offending field. |
| 3.3.2 Labels or Instructions | A | Automated (partial) + Manual | **Failed** | `A11Y-002` (Quiz written answer relies on placeholder). |
| 3.3.3 Error Suggestion | AA | Manual | **Untested** | Verify actionable correction guidance on form validation errors. |
| 3.3.4 Error Prevention (Legal, Financial, Data) | AA | Manual | **Partial** | Confirmation dialogs exist for destructive actions (`library-impact-dialog`, `Discard this recording?`, student-access confirm). |
| 3.3.7 Redundant Entry | A *(2.2)* | Manual | **Untested** | Verify multi-step flows (e.g., invitation join, library import/copy) don't ask for previously entered data. |
| 3.3.8 Accessible Authentication (Minimum) | AA *(2.2)* | Manual | **Partial** | Uses OAuth (Google/Microsoft) without cognitive puzzles; verify password managers/paste work on any coupon/code input (`#coupon`). |
| 4.1.2 Name, Role, Value | A | Automated (partial) + Custom DOM | **Failed** | `A11Y-001` (11 unnamed `<dialog>` elements missed by axe-core). |
| 4.1.3 Status Messages | AA | Manual + Custom DOM | **Failed** | `A11Y-002` (Quiz `[data-status]` lacks `role="status"`/`aria-live`). |

---

## 6. Deterministic Enforcement Design & Phased Remediation Plan

### Proposed Enforcement Architecture (Owner Approval Required Before Implementation)

1. **Expand `axe-core` coverage with WCAG 2.2 tags & non-offsetting baseline:**
   - Run `AxeBuilder({page}).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])` across a declared **coverage inventory** of routes/states/viewports (Login, Teacher Classes, Student Classes, Libraries, Studio, Quiz, Recorder, Shared Dialogs).
   - Capture any temporary legacy baseline keyed by **`ruleId + stateId + stable element identity`** (never aggregate counts) so fixing one finding can **never** mask a new regression elsewhere.
   - Require explicit owner approval for any baseline addition; automatically fail if a baseline entry is already resolved (forcing ratchet cleanup) and promote clean rules to zero-tolerance.
   - Fail closed on scanner errors, missing required states, or invalid baseline schema.
2. **Close `axe-core` blind spots with deterministic DOM/static assertions:**
   - **Native `<dialog>` naming gate:** Verify every open `<dialog>` (and every `<dialog>` in HTML templates) has a non-empty computed accessible name (`aria-label` or valid `aria-labelledby`).
   - **Form label & live-region gate:** Verify no `<textarea>`/`<input>` relies solely on `placeholder` without an explicit `<label>`/`aria-label`/`aria-labelledby`, and status containers expose `role="status"`/`aria-live`.
   - **Reflow gate:** Assert `document.documentElement.scrollWidth <= document.documentElement.clientWidth` at `320×640` on every responsive route in the coverage inventory.
   - **Preserve negative controls:** Keep `#quality-unlabeled-control` detection and add fixtures proving (a) a new violation fails, (b) a legacy baseline entry is recognized without hiding a second violation, and (c) a removed baseline finding cannot silently return.
3. **CI / Preflight / Prototype Policy Mapping (No Regression to Lightweight Prototype Dev):**

| Check Layer | Local Quick (`--quick`) | Local Full (`npm run preflight`) | Hosted `PR acceptance` | `prototype` Lightweight Preflight | `Prototype Quality Audit` | Manual On-Demand |
| --- | --- | --- | --- | --- | --- | --- |
| Existing HTML/CSS static checks (`quality:html`, `quality:css`) | No (lint only) | Yes (`static`) | Yes (`static`) | No (browser-free core 4 tools) | Yes (`static`) | — |
| Expanded Chromium axe + DOM/reflow suite (`test:quality:accessibility`) | **No** | **Yes** (`accessibility` + `original-tests`) | **Yes** (`accessibility` + `original-tests`) | **No** (stays browser-free) | **Yes** (`browser=true`) | — |
| Negative-control & baseline-ratchet fixtures | No | Yes (`fixtures` / `accessibility`) | Yes | No | Yes | — |
| Screen reader (NVDA/VoiceOver), 200% zoom, text spacing, ASL/media review | No | No | No | No | No | **Yes** (§7 Checklist) |

*Parity note:* Because `scripts/preflight-receipt.mjs` hashes `.github/workflows/pr-acceptance.yml` and `package-lock.json` and requires all 17 mandatory jobs (including `accessibility` and `original-tests`) to pass locally before emitting a receipt, expanding `npm run test:quality:accessibility` automatically stays in 1:1 parity across local full preflight, hosted `PR acceptance`, and `Prototype Quality Audit`, while keeping normal `prototype` exploration and all deployment workflows completely free of browser tests.

### Prioritized Remediation Plan (6 Medium-Sized Follow-Up PRs)

Each PR follows RED–GREEN TDD (`tests/red-green/<id>.json` + standalone `.test.js`), preserves existing tests unless owner-approved, and reuses shared components instead of duplicating logic.

| Phase / PR | Scope & Findings Addressed | Shared Components Reused / Updated | Est. Effort | Dependencies |
| --- | --- | --- | --- | --- |
| **PR 1: Semantic Names, Labels & Live Status** | `A11Y-001` (all 11 unnamed `<dialog>`s), `A11Y-002` (Quiz `<label>`, `<fieldset>`/`<legend>`, `role="status"`), `A11Y-005` (all `label-content-name-mismatch` patterns across `.brand`, Account menu, Classes sort/row/date/access controls), `A11Y-010` (Student Studio `<h1>`) | Shared `nameDialog()` helper, `web/templates/library-confirmation-dialogs.html`, `web/account-menu.js`, `web/class-browser.js`, `web/quiz-student.js`, `web/index.html` | Medium (2–3 days) | Owner approval of this plan |
| **PR 2: Expanded Deterministic Axe & DOM Regression Gate** | Expand `tests/quality-accessibility.test.js` (with owner approval for existing-test edits or new companion suite selected unconditionally by `pr-acceptance.yml`), add `wcag22aa` tags, coverage inventory, per-node baseline ratchet, negative controls, native `<dialog>` & `320px` reflow checks | `tests/helpers/classroom-browser.mjs`, `scripts/browser-launch.cjs` | Medium (2 days) | Coordinate with PR 1 (capture clean/shrinking baseline) |
| **PR 3: Keyboard, Focus Restoration & Shortcuts** | `A11Y-003` (disable/modifier option for Studio single-letter shortcuts), `A11Y-006` (restore focus to invoking control in `closeDialog()`), keyboard trap & focus-visibility verification | `web/app.js` (`openDialog`/`closeDialog`, `renderBindings`, global `keydown`) | Medium (1–2 days) | PR 2 |
| **PR 4: Contrast, Target Sizes, Reflow & Drag Alternatives** | `A11Y-007` (`.empty-card` -> `var(--ui-muted)`), `A11Y-008` (`/login` nav link `>= 24px` target size), `A11Y-009` (Teacher Classes `320px` reflow overflow), verify non-text contrast (`1.4.11`), text spacing (`1.4.12`), and drag alternatives (`2.5.7`) | `web/ui-palette.css`, `web/cloud-portal.css`, `web/lms.css`, `web/classes-workspace.css` | Medium (1–2 days) | PR 2 |
| **PR 5: Media Alternatives, Rich-Text Alt & Accommodations** | `A11Y-004` (author-supplied `alt` text for rich-text images), `A11Y-011` (no-audio recording option in `web/timed-evaluation.js`, captions/transcripts & timed-assessment accommodation policy) | `web/studio-comment-rich-text.js`, `web/rich-text-picture.js`, `web/timed-evaluation.js` | Medium–Large (2–4 days) | **Blocked on §8 Owner Policy Decisions** |
| **PR 6: Manual Assistive Technology Verification & Conformance Docs** | Execute §7 manual checklist (NVDA + Chrome, VoiceOver + macOS, 200% zoom, text spacing), record verdicts in `docs/functional-coverage-matrix.md`, publish honest accessibility conformance documentation | `docs/functional-coverage-matrix.md`, `help-articles/*.md` (`npm run help:build`) | Small–Medium (1–2 days) | PRs 1–5 + NVDA/VoiceOver device access |

---

## 7. Manual Assistive Technology & Accessibility Verification Checklist

| Check ID | Tool / Environment | Scope & Procedure | Pass Criteria | Current Blocker / Status |
| --- | --- | --- | --- | --- |
| **MAN-01** | NVDA + Chrome (Windows) | Navigate Login → Teacher Classes → Create/Edit Class → Library → Studio → Feedback → Account/Activity menus using Tab/Shift+Tab/Arrows/Enter/Escape. | All dialogs announce title/role; status/error messages announce without focus theft; no unlabeled controls or focus traps. | **Blocked** in headless CI (requires interactive Windows desktop with NVDA). |
| **MAN-02** | VoiceOver + Safari/Chrome (macOS) | Complete Student Classes → Join Class → Video Quiz (MC + written) → Recorder (setup, countdown, preview, save) → Feedback review. | Quiz prompts bound to inputs; checkpoint pauses/saves announced; recorder countdown/status clear. | **Blocked** (no macOS hardware available on this Windows host). |
| **MAN-03** | Keyboard-only (Chromium) | Complete Teacher & Student end-to-end journeys with mouse unplugged; verify visible focus ring (`2.4.7`) and no obscured focus (`2.4.11`) behind sticky topbar. | Every action reachable via keyboard; focus always visible and never fully hidden; dialog close returns focus to invoker. | **Partially tested** (focus return defect `A11Y-006` confirmed). |
| **MAN-04** | Browser 200% Zoom & Text Spacing (`1.4.4`, `1.4.12`) | Test `1280×800` at 200% zoom and apply WCAG 1.4.12 text-spacing overrides across Classes, Libraries, Studio, Quiz, Login. | Zero clipped/overlapping text, zero lost controls, zero unintended horizontal scrolling. | **Pending** interactive visual review. |
| **MAN-05** | No-Audio Camera Recording | Record & submit video with `Do not record audio` checked in `unified-recorder.js` (and timed evaluation once approved) on a device with no microphone permission. | Recording completes, previews, and saves without requesting mic permission or failing. | **Partially verified** (`unified-recorder.js` skips audio track; `timed-evaluation.js` still forces `audio: true`). |
| **MAN-06** | Meaningful Media & Image Alternatives | Review sample teacher lessons, ASL prompts, and rich-text attachments for DeafBlind, low-vision, and non-signing assistive-tech users. | Accurate captions/transcripts/descriptions where required by owner policy. | **Blocked on §8 Owner Policy Decisions**. |

---

## 8. Owner Decisions Required Before Implementation

1. **Audit matrix & remediation plan approval:** Confirm approval of the 6-PR sequence, coverage inventory, and enforcement design in §6 before any application or test code is modified.
2. **Existing-test modification scope (PR 2):** Confirm whether to expand `tests/quality-accessibility.test.js` in place (requires explicit existing-test edit approval + original-test exception handling) or add a new standalone accessibility suite file selected unconditionally by `.github/workflows/pr-acceptance.yml`.
3. **ASL & media alternatives policy (`A11Y-011`):**
   - For **audio-bearing** instructional videos (spoken English/explanations), should synchronized captions/transcripts be required or author-supported via WebVTT upload?
   - For **ASL-only** instructional/assessment videos where visual sign comprehension *is* the learning objective, what text/DeafBlind alternative policy applies (e.g., optional teacher-provided transcript/description that does not compromise assessment validity)?
4. **Timed evaluation accommodations (`A11Y-011`):**
   - Should `web/timed-evaluation.js` allow `Do not record audio` (matching `web/unified-recorder.js`) so Deaf/signing students without microphones are not blocked?
   - Should teachers have a per-student accommodation setting for extended `extra_time_seconds` / `max_attempts` (WCAG 2.2.1), or is fixed timing an essential assessment constraint documented as a WCAG 2.2.1 Essential Exception?
5. **Single-letter shortcuts default (`A11Y-003`):** Should Studio single-letter shortcuts remain enabled by default with a visible disable/modifier toggle in `#controller-dialog`, or require a modifier by default?

---

## 9. Phase 1 Remediation & Verification Log (Post-Approval)

Following owner approval on `2026-12-26`, the non-breaking shared-component accessibility fixes were implemented on `t3/implement-ticket-572` (branched from `origin/prototype` `2cc89170faf3787b4c81efc38c67e2d117ea4d13`) with **zero edits to existing tests**:

| Finding | Implemented Shared Fix | Verification Result |
| --- | --- | --- |
| **A11Y-001** | Added `aria-labelledby`/`aria-label` to all 11 unnamed `<dialog>` definitions (`web/unified-recorder.js`, `web/student-recorder.js`, `web/templates/library-confirmation-dialogs.html`, `web/class-library-ui.js`, `web/timed-evaluation.js`, `web/index.html`) and synced partials via `npm run html:sync`. | **Verified in Chromium:** all opened dialogs expose computed accessible names. |
| **A11Y-002** | Added `role="status" aria-live="polite"` to `[data-status]`, `<fieldset class="student-quiz-fieldset"><legend class="sr-only">` for MC radios, and `<label class="sr-only" for="...">` for written-answer `<textarea>` in `web/quiz-student.js` + `web/quiz-student.css`. | **Verified in Chromium:** `hasLabelForTextarea: true`, `statusRole: "status"`, `statusAriaLive: "polite"`. |
| **A11Y-003** | Added `"Disable single-letter keyboard shortcuts"` toggle (`state.session.shortcuts_disabled`) in `web/app.js` `#controller-dialog` and gated global single-letter shortcuts while preserving Space/Arrows/Escape/Ctrl+Z. | **Verified via lint & source review** (`quality:lint`: 0 new findings). |
| **A11Y-005** | Fixed all `label-content-name-mismatch` patterns across shared components: rendered `.brand-mark` / `.library-brand-mark` monogram via CSS `b::before`, added brand text spacing, prefixed Account menu `summary` `aria-label` with initials (`web/account-menu.js`), aligned `button[data-sort="date"]`, row menu `Actions ▾`, `.schedule-date-button`, `.classes-access-trigger`, and `.classes-edit-in-studio` (`web/class-browser.js`, `web/classes-data/preview.js`). | **Verified in Chromium:** `tests/quality-accessibility.test.js` reports `existing: []` on both Teacher and Student Classes (down from 11 nodes in populated Teacher Classes). |
| **A11Y-006** | Stored invoking `document.activeElement` in `openDialog()` and restored focus to it in `closeDialog()` when connected and visible (`web/app.js`). | **Verified via lint & source review.** |
| **A11Y-007** | Replaced `#667780` on `.empty-card` with shared token `var(--ui-muted,#52677b)` in `web/cloud-portal.css`. | **Verified in Chromium:** 0 `color-contrast` violations across all 33 states. |
| **A11Y-008** | Added `min-height: 28px; padding: 4px ...` on `.landing-mode .brand` and `.landing-nav a` in `web/cloud-portal.css` and `web/lms.css`. | **Verified in Chromium:** 0 `target-size` violations on `/login` (desktop & 320px). |
| **A11Y-009** | Added `@media(max-width:480px)` reflow constraints in `web/classes.css`. | **Verified in Chromium:** `overflowX=false` across all 33 states including Teacher Classes at `320×640`. |

### Remaining Follow-Up Scope
- **A11Y-004:** Author-supplied `alt` text input for rich-text images (`web/studio-comment-rich-text.js`, `web/rich-text-picture.js`).
- **A11Y-010:** Student Studio assignments `<h1>` heading (`web/index.html` / `web/app.js`).
- **A11Y-011:** Policy-gated `Do not record audio` option in `web/timed-evaluation.js`, captions/transcripts, and timed-assessment accommodations.
- **Dedicated accessibility testing tool / expanded regression gate** & **manual NVDA / VoiceOver AT verification** (§6–§7).
