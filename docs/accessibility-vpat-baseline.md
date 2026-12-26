# ClipResponse Accessibility Conformance Report — VPAT 2.5 Baseline & DHS Trusted Tester Evidence Register

**VPAT® Version 2.5 (WCAG + Revised Section 508 Edition — Working Baseline Draft)**

> **DISCLAIMER — WORKING BASELINE DRAFT (NOT A FINAL CONFORMANCE CLAIM):**
> This document is an internal government-audit preparation baseline and evidence register. It is **not** a published Accessibility Conformance Report (ACR) and does **not** constitute a final claim of WCAG 2.2 Level AA or Revised Section 508 conformance. Final conformance ratings require completion of:
> 1. Manual assistive technology (AT) verification with **NVDA**, **JAWS**, and **VoiceOver** plus keyboard-only, 200% zoom, and text-spacing testing (see Section 5).
> 2. Remaining open Phase 2+ remediations (`A11Y-004`, `A11Y-010`, and policy-gated `A11Y-011`).
> 3. Formal product-owner sign-off on ASL media alternatives and timed-evaluation accommodation policies (see Section 6).

---

## 1. Report Metadata & Evaluation Scope

| Field | Value |
| --- | --- |
| **Name of Product / Version** | ClipResponse (VisiblyEd ClipResponse) — `origin/prototype` (`2cc89170faf3787b4c81efc38c67e2d117ea4d13`) + Phase 1 accessibility fixes on `t3/implement-ticket-572` |
| **Report Date** | `2026-12-26` (baseline audit captured `2026-12-26T18:00:17Z`, updated with Phase 1 remediation results on `2026-12-26`) |
| **Product Description** | Web-based American Sign Language (ASL) video evaluation, classroom management, instructional library, video quiz, camera recorder, timed evaluation, and offline archive platform for teachers and students. |
| **Contact Information** | Internal Engineering / Accessibility Audit Preparation (reference ticket `#572`; source audit: `docs/accessibility-audit-572.md`) |
| **Notes** | Phase 1 remediations (`A11Y-001`, `A11Y-002`, `A11Y-003`, `A11Y-005`, `A11Y-006`, `A11Y-007`, `A11Y-008`, `A11Y-009`) were implemented in shared components with zero modifications to existing test files. Automated `axe-core` coverage accounts for 70 WCAG rules (including only 1 of 6 new WCAG 2.2 A/AA criteria: `target-size`), so automated passes are supplemented by custom Chromium DOM/computed-style checks and gated on manual AT verification. |
| **Evaluation Methods Used** | 1. **Automated browser scanning:** Playwright `1.64.1` / Chromium `156.0.8078.4` (`win32-x64`, Node `v24.20.0`) with `axe-core@4.14.1` (`@axe-core/playwright@4.14.1`) configured with tags `['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']` across **33 rendered states** at desktop (`1440×1000`), narrow (`390×844`), and reflow (`320×640`) viewports in an isolated local dev server (`autoLogin: false`, synthetic `teacher`/`student` accounts).<br>2. **Custom Chromium DOM & computed-style inspection:** Direct runtime verification of open `<dialog>` accessible names, `.empty-card` computed contrast, interactive target sizes (`<24×24px`), horizontal overflow (`scrollWidth > clientWidth` at `320×640`), quiz form label/fieldset/live-region semantics, and rich-text image `alt` attributes.<br>3. **Static & CI quality checks:** `npm run test:quality:accessibility`, `tests/ui-contrast.test.js`, `tests/ui-palette.test.js`, `html-validate@11.29.0` (`scripts/quality/html.mjs` across 24 HTML files), `stylelint@18.2.0` (`scripts/quality/css.mjs` across 22 CSS files), and source code inspection.<br>4. **Manual AT & DHS Trusted Tester verification:** **Pending** (NVDA, JAWS, VoiceOver, 200% zoom, WCAG 1.4.12 text spacing, Archive playback, Offline/sync error states, and live Timed Evaluation recording). |

### Applicable Standards / Guidelines

This report covers the degree of conformance for the following accessibility standards and guidelines:

| Standard / Guideline | Included In Report |
| --- | --- |
| [Web Content Accessibility Guidelines 2.0](https://www.w3.org/TR/2008/REC-WCAG20-20081211/) | Level A (Yes), Level AA (Yes), Level AAA (No) |
| [Web Content Accessibility Guidelines 2.1](https://www.w3.org/TR/WCAG21/) | Level A (Yes), Level AA (Yes), Level AAA (No) |
| [Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/) | Level A (Yes), Level AA (Yes), Level AAA (No) |
| [Revised Section 508 standards](https://www.access-board.gov/ict/) published January 18, 2017 and corrected January 22, 2018 | Yes (Chapters 3, 4, 5, and 6; WCAG 2.0 A/AA incorporated by reference via E205.4 / E207.2) |

### Terms

The terms used in the Conformance Level information are defined as follows:

| Term | Definition |
| --- | --- |
| **Supports** | The functionality of the product has at least one method that meets the criterion without known defects or meets with equivalent facilitation, supported by current automated/DOM verification (subject to final manual AT confirmation where applicable). |
| **Partially Supports** | Some functionality of the product does not meet the criterion, or a known defect/remediation gap remains open in one or more workflows. |
| **Does Not Support** | The majority of product functionality does not meet the criterion. |
| **Not Applicable** | The criterion is not relevant to the product. |
| **Pending Manual AT** | *(Working-draft internal status)* Automated/static checks have passed or do not cover this criterion; final conformance cannot be claimed until manual assistive technology (NVDA, JAWS, VoiceOver), interactive keyboard/visual checks, or owner policy sign-off is completed. Must be resolved to a standard VPAT 2.5 term before publishing a final ACR. |

---

## 2. WCAG 2.2 Report (Tables 1 & 2)

Tables 1 and 2 also document conformance with Revised Section 508:
- **Chapter 5 — 501.1 Scope, 504.2 Content Creation or Editing**
- **Chapter 6 — 602.3 Electronic Support Documentation**

### Table 1: Success Criteria, Level A

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| **1.1.1 Non-text Content** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Partially Supports** | Standard UI controls and icons pass automated `axe-core` checks (`image-alt`, `role-img-alt`, `svg-img-alt`) across all 33 rendered states. **Open defect (`A11Y-004`):** Rich-text inline images hardcode `img.alt = 'Inline illustration'` (`web/studio-comment-rich-text.js:90`) and uploaded raster attachments set `img.alt = node.name` (`web/rich-text-picture.js:5`, exposing raw filenames such as `IMG_1234.jpg`) with no author UI to enter meaningful alternative text or mark decorative images (`alt=""`). Scheduled for PR 5. |
| **1.2.1 Audio-only and Video-only (Prerecorded)** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | **Policy-gated (`A11Y-011`):** ClipResponse hosts both audio-bearing instructional videos and ASL visual-language instructional/assessment videos (video-only or silent signing). No enforced workflow currently provides text/audio alternatives for video-only media. Requires owner policy sign-off (Section 6) distinguishing ASL assessment validity from DeafBlind/low-vision alternatives. |
| **1.2.2 Captions (Prerecorded)** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | **Policy-gated (`A11Y-011`):** `scripts/test-caption-layout.cjs` verifies feedback subtitle layout geometry only and does not verify synchronized captions (e.g., WebVTT) for audio-bearing instructional videos. Requires owner policy decision on author-supplied captions/transcripts for spoken-audio lessons (Section 6). |
| **1.2.3 Audio Description or Media Alternative (Prerecorded)** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | **Policy-gated (`A11Y-011`):** No standardized audio description or full text alternative mechanism is currently enforced for prerecorded instructional videos. Requires owner policy sign-off for DeafBlind and low-vision learners (Section 6). |
| **1.3.1 Info and Relationships** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Partially Supports** | **Phase 1 fix (`A11Y-002`):** Verified in Chromium that `web/quiz-student.js` + `web/quiz-student.css` now wrap multiple-choice radios in `<fieldset class="student-quiz-fieldset"><legend class="sr-only">` and bind written-answer `<textarea>` to `<label class="sr-only" for="...">` (`hasLabelForTextarea: true`). Landmarks (`<header>`, `<main>`, `<nav>`) pass `axe-core` across 33 states. **Open defect (`A11Y-010`):** Student Studio assignments view (`/studio?view=participating&tab=assignments`) lacks an `<h1>` heading (flagged by axe `page-has-heading-one` at `1440×1000` and `320×640`). Manual AT verification of semantic structure across all workflows pending. |
| **1.3.2 Meaningful Sequence** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Not verifiable by `axe-core`. Requires manual keyboard and screen-reader (NVDA, JAWS, VoiceOver) reading-order verification across Classes, Libraries, Studio split-pane layout, Quiz, Recorder, Timed Evaluation, and Archive. |
| **1.3.3 Sensory Characteristics** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Not verifiable by `axe-core`. Requires manual content and UI copy review to confirm instructions do not rely solely on shape, size, visual location, orientation, or color (e.g., status dots or icon-only cues). |
| **1.4.1 Use of Color** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Not verifiable by `axe-core`. Requires manual visual verification that quiz checkpoint indicators, class/submission status pills, and form validation states convey information via text/patterns in addition to color. |
| **1.4.2 Audio Control** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Automated `axe-core` `no-autoplay-audio` passed across all 33 rendered states; recorder preview is muted by default. Manual verification of Studio, Quiz, Timed Evaluation, and Archive playback for unexpected unmuted audio >3 seconds is pending. |
| **2.1.1 Keyboard** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | `#studio-panel-divider` supports keyboard resizing (`tabindex="0"` + Arrow keys), Account menu supports Escape close, and native `<dialog>` controls are keyboard-reachable. Full end-to-end keyboard-only task completion across Teacher and Student journeys (including rich-text comments, Recorder, Timed Evaluation, and Archive) is pending (`MAN-03`). |
| **2.1.2 No Keyboard Trap** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Native `<dialog>` elements and Account/Activity popups close cleanly via Escape in tested Chromium states. Manual keyboard-trap testing of the Studio rich-text editor, nested dialogs, and Archive playback is pending (`MAN-03`). |
| **2.1.4 Character Key Shortcuts** (Level A)<br>*WCAG 2.1, 2.2* | **Partially Supports** | **Phase 1 fix (`A11Y-003`):** Added `"Disable single-letter keyboard shortcuts"` toggle (`state.session.shortcuts_disabled`) in `web/app.js` `#controller-dialog`, gating global single-letter shortcuts while preserving Space/Arrows/Escape/Ctrl+Z (verified via `quality:lint` and source review). Rated Partially Supports pending interactive keyboard/AT verification and owner confirmation of the default state (Section 6). |
| **2.2.1 Timing Adjustable** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | **Policy-gated (`A11Y-011`):** `web/timed-evaluation.js` enforces `extra_time_seconds` and `max_attempts` with no per-student accommodation override UI. Requires owner decision on per-student extended-time accommodations vs documenting fixed timing as a WCAG 2.2.1 Essential Exception (Section 6). |
| **2.2.2 Pause, Stop, Hide** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Recorder countdown provides a `Cancel countdown` control. Manual verification of any auto-updating activity notices, sync spinners, or timed banners across all views is pending. |
| **2.3.1 Three Flashes or Below Threshold** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | No flashing UI animations were observed across the 33 audited Chromium states; user-uploaded video content is author-controlled. Formal manual visual verification of all transitions and recording states is pending. |
| **2.4.1 Bypass Blocks** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Automated `axe-core` `bypass` passed across all 33 rendered states (`<header>`, `<main>`, `<nav>` landmarks present). Manual keyboard and screen-reader verification of skip-navigation links and landmark navigation across all routes is pending. |
| **2.4.2 Page Titled** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Supports** | Automated `axe-core` `document-title` passed across all 33 rendered states; descriptive `<title>` elements verified on Login, Teacher/Student Classes, Invite, Instructional Libraries, Response Library, Studio, and Quiz. |
| **2.4.3 Focus Order** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | **Phase 1 fix (`A11Y-006`):** `openDialog()` in `web/app.js` now captures `document.activeElement` and `closeDialog()` restores focus to the invoking control when connected and visible (previously forced focus to `#play`), verified via lint and source review. Full manual Tab/Shift+Tab order and dialog-return verification across all workflows is pending (`MAN-01`, `MAN-02`, `MAN-03`). |
| **2.4.4 Link Purpose (In Context)** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Blocking `link-name` check in `tests/quality-accessibility.test.js` and full `axe-core` scan passed across all 33 rendered states. Manual review of repeated or icon-adjacent links in context is pending. |
| **2.5.1 Pointer Gestures** (Level A)<br>*WCAG 2.1, 2.2* | **Supports** | No multipoint (e.g., pinch-zoom) or path-based gesture interactions are required by ClipResponse; all UI actions operate via single-pointer clicks/taps or keyboard. |
| **2.5.2 Pointer Cancellation** (Level A)<br>*WCAG 2.1, 2.2* | **Pending Manual AT** | `web/studio-comment-rich-text.js` toolbar uses `mousedown` `preventDefault` with `click` up-event execution. Full manual audit of remaining pointer handlers across Studio, Classes, and Recorder is pending. |
| **2.5.3 Label in Name** (Level A)<br>*WCAG 2.1, 2.2* | **Supports** | **Phase 1 fix (`A11Y-005`):** Remediated all 6 shared `label-content-name-mismatch` patterns across `.brand`/`.library-brand`, Account menu `summary`, `button[data-sort="date"]`, row menu `Actions ▾`, `.schedule-date-button`, `.classes-access-trigger`, and `.classes-edit-in-studio` (`web/account-menu.js`, `web/class-browser.js`, `web/classes-data/preview.js`, header partials). Verified in Chromium: `0` `label-content-name-mismatch` violations across all 33 states and `existing: []` in `tests/quality-accessibility.test.js` (down from 11 nodes in populated Teacher Classes). Confirm with voice-control / AT during manual pass. |
| **2.5.4 Motion Actuation** (Level A)<br>*WCAG 2.1, 2.2* | **Not Applicable** | ClipResponse does not use device motion (accelerometer/gyroscope) or user motion to trigger functionality. |
| **3.1.1 Language of Page** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Supports** | Automated `axe-core` `html-has-lang` and `html-lang-valid` passed across all 33 rendered states (`<html lang="en">` verified on all routes). |
| **3.2.1 On Focus** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Not verifiable by `axe-core`. Requires manual keyboard/AT verification that moving focus to any interactive control does not trigger unexpected context changes. |
| **3.2.2 On Input** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Requires manual verification that changing form controls (filters, sort menus, and `Do not record audio` checkbox reopening the camera stream in `unified-recorder.js`) behaves predictably and is announced to AT. |
| **3.2.6 Consistent Help** (Level A)<br>*WCAG 2.2* | **Pending Manual AT** | Help links are provided in the Account menu (`Help & Documentation`), Classes (`Working offline help`), and Activity panel. Manual verification of consistent relative ordering across every page template is pending. |
| **3.3.1 Error Identification** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Login error and `classes-node-editor` validation error states were rendered in Chromium with 0 axe errors. Manual verification that all form validation errors (login, node editor, quiz, recorder, timed evaluation) identify the specific field in text and are announced to AT is pending. |
| **3.3.2 Labels or Instructions** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | **Phase 1 fix (`A11Y-002`):** Remediated Quiz written-answer `<textarea>` (previously placeholder-only) with `<label class="sr-only" for="...">` and grouped MC radios in `<fieldset><legend>` in `web/quiz-student.js` (verified in Chromium: `hasLabelForTextarea: true`). Manual review of labels, required-field indicators, and format instructions across all remaining forms is pending. |
| **3.3.7 Redundant Entry** (Level A)<br>*WCAG 2.2* | **Pending Manual AT** | Requires manual verification across multi-step user journeys (invitation join, class/library creation, library import/copy, and submission flows) to confirm previously entered data is auto-populated or selectable. |
| **4.1.1 Parsing** (Level A)<br>*WCAG 2.0 & 2.1; Revised 508; Obsolete and removed in WCAG 2.2* | **Supports** | Per WCAG 2.2 and VPAT 2.5 guidance, 4.1.1 is always satisfied for WCAG 2.2. For WCAG 2.0/2.1 and Revised Section 508, `scripts/quality/html.mjs` runs `html-validate@11.29.0` on 24 HTML files in CI, and `axe-core` `duplicate-id-aria` passed across all 33 rendered states. |
| **4.1.2 Name, Role, Value** (Level A)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Partially Supports** | **Phase 1 fix (`A11Y-001`):** Added `aria-labelledby`/`aria-label` to all 11 previously unnamed `<dialog>` elements (`web/unified-recorder.js:16`, `web/student-recorder.js:7`, `web/templates/library-confirmation-dialogs.html:1-2`, `web/class-library-ui.js:674`, `web/timed-evaluation.js:29`, `web/index.html:191-193,224-225`) and synced partials via `npm run html:sync`; verified in Chromium that all opened dialogs expose computed accessible names. Blocking `button-name` and ARIA rules passed across 33 states. Rated Partially Supports pending manual AT verification of custom widgets, rich-text editor, Archive preview contents, offline/sync states, and live Timed Evaluation DOM. |

### Table 2: Success Criteria, Level AA

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| **1.2.4 Captions (Live)** (Level AA)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Not Applicable** | ClipResponse does not transmit live synchronized broadcast audio or video. |
| **1.2.5 Audio Description (Prerecorded)** (Level AA)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | **Policy-gated (`A11Y-011`):** Applicability of prerecorded audio description to ASL visual-language instructional/assessment videos vs spoken-audio lessons requires owner policy sign-off (Section 6). |
| **1.3.4 Orientation** (Level AA)<br>*WCAG 2.1, 2.2* | **Pending Manual AT** | Automated `axe-core` `css-orientation-lock` passed across all 33 rendered states. Manual portrait and landscape verification on narrow/mobile viewports is pending. |
| **1.3.5 Identify Input Purpose** (Level AA)<br>*WCAG 2.1, 2.2* | **Pending Manual AT** | Automated `axe-core` `autocomplete-valid` passed across all 33 states. Manual audit of login, account, and user-profile inputs for appropriate HTML `autocomplete` attributes is pending. |
| **1.4.3 Contrast (Minimum)** (Level AA)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Supports** | **Phase 1 fix (`A11Y-007`):** Replaced hardcoded `#667780` (`4.33:1` on `#f5f7fa`) on `.empty-card` with shared token `var(--ui-muted,#52677b)` in `web/cloud-portal.css`. Verified in Chromium: `0` `color-contrast` violations across all 33 rendered states. Static palette luminance tests (`tests/ui-contrast.test.js`, `tests/ui-palette.test.js`) pass in CI. Confirm dynamic overlays, Archive, and offline states during manual pass. |
| **1.4.4 Resize Text** (Level AA)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Not automated in the baseline pass. Scheduled for manual visual verification at 200% browser zoom (`1280×800` -> `640×400` CSS px) across all workflows (`MAN-04`). |
| **1.4.5 Images of Text** (Level AA)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | The brand monogram (`.brand-mark` / `.library-brand-mark`) is rendered as styled CSS text. Manual audit of help documentation and any instructional graphics is pending. |
| **1.4.10 Reflow** (Level AA)<br>*WCAG 2.1, 2.2* | **Partially Supports** | **Phase 1 fix (`A11Y-009`):** Added `@media(max-width:480px)` reflow rules in `web/classes.css`, eliminating the `+24px` horizontal overflow (`344/320px`) on populated Teacher Classes. Verified in Chromium: `overflowX=false` (`scrollWidth <= clientWidth`) across all 33 rendered states at `320×640`. Rated Partially Supports pending manual verification for zero loss of content/functionality at 320 CSS px and testing of Archive and live Timed Evaluation views. |
| **1.4.11 Non-text Contrast** (Level AA)<br>*WCAG 2.1, 2.2* | **Pending Manual AT** | Not verifiable by `axe-core`. Requires manual contrast measurement (`>= 3:1`) of focus outlines, form input borders, video scrubber/slider thumbs, active states, and meaningful icons. |
| **1.4.12 Text Spacing** (Level AA)<br>*WCAG 2.1, 2.2* | **Pending Manual AT** | Automated `axe-core` `avoid-inline-spacing` passed across all 33 states. Manual verification applying WCAG 1.4.12 CSS overrides (line-height `1.5`, paragraph spacing `2×`, letter-spacing `0.12em`, word-spacing `0.16em`) is scheduled in `MAN-04`. |
| **1.4.13 Content on Hover or Focus** (Level AA)<br>*WCAG 2.1, 2.2* | **Pending Manual AT** | Requires manual inspection of native `title` tooltips, tag popovers, and activity panels to verify dismissible, hoverable, and persistent behavior. |
| **2.4.5 Multiple Ways** (Level AA)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Topbar navigation, Classes hierarchy, Search, and Instructional Libraries provide multiple navigation paths; formal manual review across all routes is pending. |
| **2.4.6 Headings and Labels** (Level AA)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Partially Supports** | Phase 1 improved Quiz labels/legends (`A11Y-002`) and dialog names (`A11Y-001`). **Open defect (`A11Y-010`):** Student Studio assignments view lacks a visible/structured `<h1>` heading. Manual review of heading hierarchy and label clarity across all pages is pending. |
| **2.4.7 Focus Visible** (Level AA)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Focus ring styles exist in CSS; full keyboard-only visual verification across all controls, dialogs, and custom Studio widgets is pending (`MAN-03`). |
| **2.4.11 Focus Not Obscured (Minimum)** (Level AA)<br>*WCAG 2.2* | **Pending Manual AT** | Not verifiable by `axe-core`. Requires manual keyboard and Playwright verification that the sticky `.portal-topbar` and floating panels never completely hide focused elements during Tab/Shift+Tab navigation (`MAN-03`). |
| **2.5.7 Dragging Movements** (Level AA)<br>*WCAG 2.2* | **Pending Manual AT** | `#studio-panel-divider` supports keyboard arrow resizing. Manual verification is pending to confirm every drag interaction (file drop zones, organizer/video positioning, timeline scrubbing) has a single-pointer or button alternative. |
| **2.5.8 Target Size (Minimum)** (Level AA)<br>*WCAG 2.2* | **Partially Supports** | **Phase 1 fix (`A11Y-008`):** Added `min-height: 28px; padding: 4px ...` on `.landing-mode .brand` and `.landing-nav a` in `web/cloud-portal.css` and `web/lms.css`. Verified in Chromium: `0` `axe-core` `target-size` violations on `/login` (desktop & `320px`) and across all 33 audited states. Rated Partially Supports pending manual review of `#studio-panel-divider` (`8px` pointer width) and native `13×13px` recorder checkbox spacing/user-agent exceptions. |
| **3.1.2 Language of Parts** (Level AA)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Application UI is English. Manual audit is pending to verify whether any non-English prose or instructional passages appear without `lang` attributes (ASL gloss notation in English script does not require a foreign-script `lang` attribute). |
| **3.2.3 Consistent Navigation** (Level AA)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Shared header and account-menu partials maintain consistent navigation order across Classes, Libraries, and Studio; formal manual verification across all routes is pending. |
| **3.2.4 Consistent Identification** (Level AA)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Phase 1 aligned row menu (`Actions ▾`) and Account menu labels (`A11Y-005`). Manual verification of consistent naming/iconography across all repeated controls is pending. |
| **3.3.3 Error Suggestion** (Level AA)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Requires manual verification that form validation errors across Login, Classes node editor, Quiz, Recorder, and Timed Evaluation provide actionable correction guidance where known. |
| **3.3.4 Error Prevention (Legal, Financial, Data)** (Level AA)<br>*WCAG 2.0, 2.1, 2.2; Revised 508* | **Pending Manual AT** | Destructive and high-impact actions use confirmation dialogs (`library-impact-dialog`, `Discard this recording?`, student-access confirmation). Formal manual verification of all user-data modification and student-submission flows is pending. |
| **3.3.8 Accessible Authentication (Minimum)** (Level AA)<br>*WCAG 2.2* | **Pending Manual AT** | Authentication uses Google and Microsoft OAuth without cognitive function tests or CAPTCHAs. Manual verification of password-manager and clipboard-paste compatibility on invite/coupon inputs (e.g., `#coupon`) is pending. |
| **4.1.3 Status Messages** (Level AA)<br>*WCAG 2.1, 2.2* | **Partially Supports** | **Phase 1 fix (`A11Y-002`):** Added `role="status" aria-live="polite"` to `[data-status]` in `web/quiz-student.js`, verified in Chromium (`statusRole: "status"`, `statusAriaLive: "polite"`). Activity popup also uses `role="status" aria-live="polite"`. Rated Partially Supports pending manual AT announcement verification across Quiz, Recorder countdown/upload, Offline/sync errors, and Studio feedback saves. |

---

## 3. Revised Section 508 Report

### Chapter 3: Functional Performance Criteria (FPC)

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| **302.1 Without Vision** | **Partially Supports** | Phase 1 remediated unnamed `<dialog>`s (`A11Y-001`), Quiz form/live-region semantics (`A11Y-002`), and focus return (`A11Y-006`). Open gaps: rich-text image `alt` text (`A11Y-004`), Student Studio `<h1>` (`A11Y-010`), ASL/media text alternatives (`A11Y-011`), and full NVDA/JAWS/VoiceOver verification. |
| **302.2 With Limited Vision** | **Partially Supports** | Phase 1 resolved `.empty-card` contrast (`A11Y-007`) and Teacher Classes `320px` reflow (`A11Y-009`). Pending: 200% browser zoom (`1.4.4`), text spacing (`1.4.12`), non-text contrast (`1.4.11`), and low-vision media alternatives (`A11Y-011`). |
| **302.3 Without Perception of Color** | **Pending Manual AT** | Contrast checks pass (`1.4.3`), but manual verification of color-independent status pills, quiz checkpoint dots, and validation states (`1.4.1`) is pending. |
| **302.4 Without Hearing** | **Partially Supports** | Core ASL video evaluation workflows are visual-first, and `web/unified-recorder.js` supports `Do not record audio`. **Open policy/engineering gap (`A11Y-011`):** `web/timed-evaluation.js:42` unconditionally requests `audio: true` (`getUserMedia({video:..., audio:true})`), blocking Deaf/signing users without microphones; additionally, synchronized captions for audio-bearing instructional videos require owner policy sign-off. |
| **302.5 With Limited Hearing** | **Partially Supports** | Same considerations as 302.4: audio-bearing instructional videos require owner policy for synchronized captions/transcripts (`A11Y-011`), and timed-evaluation recording should not force microphone permission. |
| **302.6 Without Speech** | **Partially Supports** | ClipResponse does not require speech input; however, `web/timed-evaluation.js:42` unconditionally requests microphone access (`audio: true`), which must be gated by an opt-out/no-audio option (`A11Y-011`). |
| **302.7 With Limited Manipulation** | **Partially Supports** | Phase 1 resolved `/login` target sizes (`A11Y-008`), `Label in Name` for voice-control users (`A11Y-005`), and single-letter shortcut disable toggle (`A11Y-003`). Pending: full keyboard-only verification (`2.1.1`), focus visibility/non-obscuration (`2.4.7`, `2.4.11`), drag alternatives (`2.5.7`), and timed-evaluation accommodations (`2.2.1` / `A11Y-011`). |
| **302.8 With Limited Reach and Strength** | **Supports** | Web-based software with no hardware reach/strength or device-motion (`2.5.4`) requirements; inherits keyboard and single-pointer improvements from 302.7. |
| **302.9 With Limited Language, Cognitive, and Learning Abilities** | **Pending Manual AT** | Clear navigation, confirmation dialogs (`3.3.4`), and OAuth login (`3.3.8`) are present. Pending: manual review of error identification/suggestions (`3.3.1`, `3.3.3`), consistent help (`3.2.6`), redundant entry (`3.3.7`), and timed-evaluation accommodations (`2.2.1`). |

### Chapter 4: Hardware

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| **401–415 Hardware** | **Not Applicable** | ClipResponse is a web-based software application and does not include hardware components. |

### Chapter 5: Software

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| **501.1 Scope — Incorporation of WCAG 2.0 AA** | **See WCAG 2.2 Tables 1 & 2** | Web application functionality is evaluated under E205.4 / E207.2 against WCAG 2.0/2.1/2.2 Level A & AA in Section 2. |
| **502 Interoperability with Assistive Technology** | **Not Applicable** | Web content rendered in standard browsers; platform software AT APIs are provided by the host browser/OS. |
| **503 Applications** | **Not Applicable** | Web application (no native desktop/mobile binary). |
| **504 Authoring Tools** | **Partially Supports** | Teachers author classes, libraries, quizzes, feedback comments, and rich-text attachments. **Open gaps:** rich-text editor does not yet prompt for or store image `alt` text (`A11Y-004`), and instructional video authoring does not yet enforce caption/transcript/media-alternative metadata (`A11Y-011`). |

### Chapter 6: Support Documentation and Services

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| **602.2 Accessibility and Compatibility Features** | **Pending Manual AT** | End-user help articles live in `help-articles/*.md` (built via `npm run help:build`). Accessibility feature documentation (keyboard shortcuts toggle, no-audio recording, AT compatibility) is scheduled for PR 6 after manual AT verification. |
| **602.3 Electronic Support Documentation** | **Pending Manual AT** | Help documentation is delivered electronically in HTML; formal accessibility audit of rendered help articles against WCAG 2.2 AA is scheduled for PR 6. |
| **602.4 Alternate Formats for Non-Electronic Support Documentation** | **Not Applicable** | Support documentation is provided electronically. |
| **603.2 Information on Accessibility and Compatibility Features** | **Pending Manual AT** | To be published alongside the final ACR after manual AT and owner policy sign-off (PR 6). |
| **603.3 Accommodation of Communication Needs** | **Pending Manual AT** | Support communication channels (text-based/accessible contact methods) to be confirmed with the product owner prior to final ACR publication. |

---

## 4. Open Defect & Remediation Traceability Summary

| Finding ID | WCAG / 508 Criteria | Phase 1 Status (`t3/implement-ticket-572`) | Remaining Action Required for Final ACR |
| --- | --- | --- | --- |
| **A11Y-001** | 4.1.2 (A) | **Remediated & Verified in Chromium** (all 11 `<dialog>`s named) | Confirm screen-reader dialog announcements in NVDA, JAWS, VoiceOver (`MAN-01`, `MAN-02`). |
| **A11Y-002** | 1.3.1 (A), 3.3.2 (A), 4.1.3 (AA) | **Remediated & Verified in Chromium** (Quiz `<label>`, `<fieldset>`/`<legend>`, `role="status"`) | Confirm live-region announcements and form traversal in NVDA, JAWS, VoiceOver (`MAN-02`). |
| **A11Y-003** | 2.1.4 (A) | **Remediated (Lint & Source Verified)** (`#controller-dialog` disable toggle) | Confirm keyboard usability in Chromium/AT; obtain owner decision on default state (Section 6). |
| **A11Y-004** | 1.1.1 (A), 504.2 | **Open** (deferred to PR 5) | Add author-supplied `alt` text input (and decorative `alt=""` option) in `web/studio-comment-rich-text.js` and `web/rich-text-picture.js`. |
| **A11Y-005** | 2.5.3 (A) | **Remediated & Verified in Chromium** (`0` violations across 33 states) | Spot-check with speech-input / AT during manual pass. |
| **A11Y-006** | 2.4.3 (A) | **Remediated (Lint & Source Verified)** (`openDialog`/`closeDialog` focus return) | Verify focus restoration across all Studio dialogs with keyboard & AT (`MAN-01`, `MAN-03`). |
| **A11Y-007** | 1.4.3 (AA) | **Remediated & Verified in Chromium** (`0` contrast violations across 33 states) | Spot-check Archive, offline, and overlay states during manual pass. |
| **A11Y-008** | 2.5.8 (AA) | **Remediated & Verified in Chromium** (`0` target-size violations on `/login`) | Verify `#studio-panel-divider` and native checkbox exceptions during manual pass. |
| **A11Y-009** | 1.4.10 (AA) | **Remediated & Verified in Chromium** (`overflowX=false` across 33 states at `320×640`) | Verify zero content/functionality loss at 320px and test Archive/Timed Evaluation views. |
| **A11Y-010** | 1.3.1 (A), 2.4.6 (AA) | **Open** (deferred to follow-up PR) | Add logical `<h1>` heading to Student Studio assignments view (`web/index.html` / `web/app.js`). |
| **A11Y-011** | 1.2.1–1.2.5 (A/AA), 2.2.1 (A), 302.4/302.6 | **Open — Blocked on Owner Policy** | Obtain owner sign-off (Section 6) on `timed-evaluation.js` no-audio recording, audio-bearing video captions, ASL media alternatives, and timed-assessment accommodations. |

---

## 5. DHS Trusted Tester (v5.1.3) / ANDI / Accessibility Insights Manual Verification Protocol

Automated `axe-core` scanning cannot verify keyboard operability, screen-reader announcements, reading order, 200% zoom, text spacing, focus obscuration, or meaningful media alternatives. Before promoting this baseline to a final ACR, execute the following protocol across all **8 ClipResponse ASL workflows**.

### 5.1 Toolchain & Assistive Technology Matrix

| Layer | Required Tools / Environments | Purpose |
| --- | --- | --- |
| **Inspection Bookmarklets & Extensions** | **DHS ANDI** (Modules: Focusable Elements, Graphics/Images, Links/Buttons, Structures, Color Contrast, Hidden Content, Live Regions) + **Accessibility Insights for Web** (FastPass, Assessment, Tab Stops, Headings, Landmarks) | Standardized DHS Trusted Tester v5.1.3 DOM, focus-order, landmark, heading, and live-region verification. |
| **Windows Screen Readers** | **NVDA (latest) + Chrome** and **JAWS (latest) + Chrome/Edge** | Government-audit screen-reader parity for Teacher and Student workflows (`MAN-01`). |
| **macOS Screen Reader** | **VoiceOver + Safari** (and Chrome spot-check) | Cross-platform AT verification for Student Quiz, Recorder, and Feedback workflows (`MAN-02`). |
| **Visual / Zoom / Reflow** | Chromium desktop at `1280×800` **200% browser zoom**, `320×640` CSS px reflow, and **WCAG 1.4.12 Text Spacing** bookmarklet | Verifies `1.4.4`, `1.4.10`, `1.4.11`, `1.4.12`, `1.4.13`, `2.4.7`, `2.4.11` (`MAN-04`). |
| **Hardware-Constrained Media** | Device/profile with **no microphone** (camera-only) | Verifies Deaf/signing user camera-only recording (`MAN-05`). |

### 5.2 Workflow-Specific DHS Trusted Tester Protocol

| Workflow ID | ClipResponse ASL Workflow & Routes | DHS Trusted Tester Test IDs | ANDI / Accessibility Insights / AT Verification Steps |
| --- | --- | --- | --- |
| **WF-01** | **Authentication & Invitation Join** (`/login`, `/invite?code=...`) | `4.A` (Keyboard), `5.A` (Forms), `6.A` (Links), `12.A` (Page Title), `13.A` (Contrast), `14.A` (Language), `18.A` (Resize/Reflow) | Run Accessibility Insights Tab Stops on `/login` and `/invite`; verify OAuth buttons, `#coupon` paste/password-manager support (`3.3.8`), target sizes (`>= 24×24px`), error identification (`3.3.1`), and `200%` zoom without clipping. |
| **WF-02** | **Classes Workspace (Teacher & Student)** (`/classes`, create/edit class dialog, read-only duplicate tab) | `4.A`–`4.D` (Keyboard/Focus), `5.A`–`5.D` (Forms/Errors), `10.A`–`10.C` (Headings/Landmarks), `13.A`–`13.C` (Contrast), `18.A` (Reflow) | Verify `classes-node-editor` dialog announces title (`Create class`) in NVDA/JAWS/VoiceOver, validation errors link to fields, `Actions ▾` and `Schedule` controls match visible text (`2.5.3`), read-only duplicate banner is announced, and `320×640` + `200%` zoom preserve all controls. |
| **WF-03** | **Instructional & Response Libraries** (Class, Unit, Lesson, Assignment libraries; Response Library; picker & confirmation dialogs) | `4.A`–`4.D` (Keyboard/Focus), `6.A` (Links), `10.A` (Headings), `15.A` (Language/Consistent Nav), `16.A` (Dialogs/ARIA) | Open Library picker (`web/class-library-ui.js`), `library-impact-dialog`, and `library-choice-dialog`; verify ANDI Focusable Elements & Screen Reader dialog name/role announcement, Escape dismissal, and focus restoration to invoking control. |
| **WF-04** | **Studio (Teacher & Student Evaluation & Feedback)** (`/studio`, `#studio-panel-divider`, `#controller-dialog`, rich-text comments, local/review dialogs) | `4.A`–`4.F` (Keyboard, Focus Order, Focus Visible, Shortcuts), `7.A` (Images), `10.A` (Headings), `16.A` (ARIA/Dialogs), `19.A` (Pointer/Drag) | Verify `#studio-panel-divider` keyboard arrow resizing (`2.1.1`, `2.5.7`); toggle `"Disable single-letter keyboard shortcuts"` in `#controller-dialog` and confirm single-letter keys stop firing while Space/Arrows/Escape work (`2.1.4`); open and close `#server-dialog`, `#controller-dialog`, `#cleanup-dialog`, `#clip-dialog`, `#library-edit-dialog` confirming title announcement and focus return to invoker (`2.4.3`, `4.1.2`); verify Student Studio `<h1>` once `A11Y-010` lands and rich-text image `alt` once `A11Y-004` lands; check sticky `.portal-topbar` never hides focus (`2.4.11`). |
| **WF-05** | **Video Quiz (Student Checkpoints)** (Multiple-choice & written-answer checkpoints) | `4.A` (Keyboard), `5.A`–`5.D` (Form Labels/Groups/Errors), `16.A` (Live Regions / `4.1.3`) | Using NVDA, JAWS, and VoiceOver, navigate MC checkpoint radios confirming `<fieldset>`/`<legend>` question prompt is announced; navigate written-answer `<textarea>` confirming `<label>` association; trigger checkpoint lock, save, and error states verifying `[data-status]` (`role="status" aria-live="polite"`) announces without stealing focus. |
| **WF-06** | **Video Recorder** (`unified-recorder.js` setup, countdown, preview, `student-recorder.js` popup) | `4.A`–`4.D` (Keyboard/Focus), `5.A` (Form Controls), `16.A` (Dialogs/Live Regions), `17.A` (Media/Controls) | Verify both recorder `<dialog>`s announce their titles; test `Do not record audio` checkbox on a **no-microphone** profile confirming camera recording, preview, and save succeed without mic permission errors (`MAN-05`); test `Cancel countdown` via keyboard (`2.2.2`); verify status changes announce to AT. |
| **WF-07** | **Timed Evaluation** (`timed-evaluation.js` live attempt claim, recording, timer) | `4.A` (Keyboard), `8.A` (Timing `2.2.1`), `16.A` (Dialogs/Status), `17.A` (Media) | Verify timed-evaluation `<dialog>` announces title; test camera-only recording once `A11Y-011` no-audio policy is implemented; verify timer warnings, `extra_time_seconds`, and `max_attempts` behavior against owner WCAG 2.2.1 policy decision. |
| **WF-08** | **Archive Playback & Offline / Pending-Sync States** (`#studio-archive-preview`, `.cliparchive` bundle, Service Worker offline shell) | `4.A`–`4.D` (Keyboard/Focus), `13.A` (Contrast), `16.A` (Live Regions), `18.A` (Reflow) | Generate and open a signed `.cliparchive` bundle; verify `#studio-archive-preview` (`aria-label="Archived classes"`) inner search/playback controls with keyboard, ANDI, and AT. Trigger Service Worker offline mode + queued upload failure; verify offline/sync banners announce via `role="status"`/`role="alert"` and meet contrast (`1.4.3`). |

### 5.3 Manual Evidence Register (To Be Populated During Audit Execution)

| Workflow ID | Check ID | Environment (OS / Browser / AT) | Tester | Date (UTC) | Result (`Pass` / `Fail` / `Blocked`) | Evidence Artifact / Defect Ticket |
| --- | --- | --- | --- | --- | --- | --- |
| WF-01 | MAN-01 / MAN-03 / MAN-04 | Windows / Chrome / NVDA + ANDI | *Pending* | *Pending* | **Pending** | — |
| WF-02 | MAN-01 / MAN-03 / MAN-04 | Windows / Chrome / NVDA + JAWS | *Pending* | *Pending* | **Pending** | — |
| WF-03 | MAN-01 / MAN-03 | Windows / Chrome / NVDA + ANDI | *Pending* | *Pending* | **Pending** | — |
| WF-04 | MAN-01 / MAN-03 / MAN-04 | Windows / Chrome / NVDA + JAWS | *Pending* | *Pending* | **Pending** | Open: `A11Y-004`, `A11Y-010` |
| WF-05 | MAN-02 / MAN-03 | macOS / Safari / VoiceOver + Windows NVDA | *Pending* | *Pending* | **Pending** | — |
| WF-06 | MAN-02 / MAN-05 | macOS / Safari / VoiceOver + No-Mic Profile | *Pending* | *Pending* | **Pending** | — |
| WF-07 | MAN-05 / MAN-06 | Windows / Chrome / NVDA + No-Mic Profile | *Pending* | *Pending* | **Blocked on Policy** | Blocked on `A11Y-011` |
| WF-08 | MAN-01 / MAN-04 | Windows / Chrome / NVDA (Offline SW + `.cliparchive`) | *Pending* | *Pending* | **Pending** | Requires offline & archive test fixtures |

---

## 6. ASL-Specific & Timed Evaluation Policy Decisions Register (`A11Y-011` & `A11Y-003`)

Because ClipResponse is an **American Sign Language (ASL)** instructional and assessment platform, mechanical application of generic media and timing rules can unintentionally compromise ASL assessment validity or exclude Deaf/DeafBlind learners. The following policy decisions require explicit product-owner sign-off before PR 5 implementation and final ACR publication.

### 6.1 Policy Decision Matrix

| Policy ID | Topic & Relevant Standards | Current Observed Behavior | Options for Owner Decision | Status |
| --- | --- | --- | --- | --- |
| **POL-01** | **Audio-Bearing Instructional Videos** (Spoken English / Explanations)<br>*WCAG 1.2.2 (A), 1.2.1 (A); 508 302.4, 302.5* | `scripts/test-caption-layout.cjs` checks feedback subtitle layout geometry only; ClipResponse does not currently require or validate synchronized captions (WebVTT) or transcripts on uploaded spoken-audio lessons. | **Option A (Recommended):** Support WebVTT caption upload/toggle and optional transcript attachment on teacher instructional videos, with an authoring prompt when an audio track is detected.<br>**Option B:** Document teacher-uploaded media as user-generated content with institutional authoring guidance (still leaves WCAG 1.2.2 / 504.2 gap for platform-provided authoring). | **Pending Owner Sign-Off** |
| **POL-02** | **ASL Visual-Language Assessment & Instructional Videos** (Silent / Sign-Only)<br>*WCAG 1.2.1 (A), 1.2.3 (A), 1.2.5 (AA); 508 302.1, 302.2* | In ASL receptive-skills assessments, providing an English transcript or audio description of the signed prompt would invalidate the assessment of visual sign comprehension. Conversely, DeafBlind and low-vision learners require accessible alternatives for non-assessment instructional content and accommodations. | **Option A (Recommended):** Distinguish **Instructional ASL Media** (support teacher-provided text transcript/description for DeafBlind/low-vision learners) from **Receptive ASL Assessments** (document assessment-validity exception in ACR while supporting teacher-managed per-student accommodation alternatives where required by institutional IEP/ADA plans).<br>**Option B:** Provide optional teacher-authored description fields on all video items without distinguishing assessment vs instructional modes. | **Pending Owner Sign-Off** |
| **POL-03** | **Deaf / Hard-of-Hearing & Non-Speaking Timed Evaluation Recording**<br>*508 302.4, 302.6; Usability/Access Parity* | `web/unified-recorder.js` already supports `Do not record audio` (allowing camera-only recording without a microphone). However, `web/timed-evaluation.js:42` unconditionally requests `getUserMedia({video:..., audio:true})`, blocking Deaf/signing students who lack a microphone or decline mic permission. | **Option A (Recommended):** Add the same `Do not record audio` preference / camera-only fallback to `web/timed-evaluation.js` so signing students without microphones can complete timed evaluations.<br>**Option B:** Keep `audio: true` mandatory (creates an avoidable barrier for Deaf/signing users without microphones). | **Pending Owner Sign-Off** |
| **POL-04** | **Timed Evaluation Timing & Attempts Accommodations**<br>*WCAG 2.2.1 Timing Adjustable (A); 508 302.7, 302.9* | `web/timed-evaluation.js` enforces assignment-wide `extra_time_seconds` and `max_attempts` with no per-student accommodation override UI. | **Option A (Recommended):** Add a teacher-controlled per-student accommodation override (extended time multiplier / extra seconds / extra attempts) to satisfy WCAG 2.2.1 and institutional ADA/504 accommodations without weakening standard timed assessments.<br>**Option B:** Document timed evaluations under the **WCAG 2.2.1 Essential Exception** (time limit is an essential part of the ASL fluency assessment) and require institutions to assign separate accommodated copies. | **Pending Owner Sign-Off** |
| **POL-05** | **Studio Single-Letter Keyboard Shortcuts Default (`A11Y-003`)**<br>*WCAG 2.1.4 Character Key Shortcuts (A)* | Phase 1 added a persistent `"Disable single-letter keyboard shortcuts"` toggle (`state.session.shortcuts_disabled`) in `#controller-dialog`, leaving single-letter shortcuts enabled by default for existing teacher muscle memory. | **Option A (Recommended — Current Phase 1 Behavior):** Keep single-letter shortcuts enabled by default with the persistent disable toggle clearly accessible in `#controller-dialog` (satisfies WCAG 2.1.4 "Turn off" mechanism).<br>**Option B:** Require a modifier key (`Alt`/`Ctrl`) or disable single-letter shortcuts by default for all users. | **Pending Owner Sign-Off** |

### 6.2 Owner Sign-Off Record

| Policy ID | Approved Option | Approver Name & Role | Date | Notes |
| --- | --- | --- | --- | --- |
| POL-01 | *Pending* | *Pending* | *Pending* | — |
| POL-02 | *Pending* | *Pending* | *Pending* | — |
| POL-03 | *Pending* | *Pending* | *Pending* | — |
| POL-04 | *Pending* | *Pending* | *Pending* | — |
| POL-05 | *Pending* | *Pending* | *Pending* | — |

---

## 7. Reference Artifacts

- **Source Audit & Phased Remediation Plan:** `docs/accessibility-audit-572.md`
- **Existing Automated Accessibility Suite:** `tests/quality-accessibility.test.js` (`npm run test:quality:accessibility`)
- **Static Palette & Contrast Tests:** `tests/ui-contrast.test.js`, `tests/ui-palette.test.js`
- **Static HTML/CSS Quality Gates:** `scripts/quality/html.mjs` (`html-validate@11.29.0`), `scripts/quality/css.mjs` (`stylelint@18.2.0`)
- **CI / Preflight Parity Configuration:** `.github/workflows/pr-acceptance.yml`, `scripts/preflight-receipt.mjs`, `.github/workflows/prototype-quality-audit.yml`
