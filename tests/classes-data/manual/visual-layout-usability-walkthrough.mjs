// Headed / manual visual walkthrough for #633 VIS-4:
// Older / non-technical teacher usability, keyboard/zoom reflow, readable controls,
// pending/Activity clarity, responsive layout, and actual button actionability.
//
// Run live (headed / slow-mo / verbose):
//   node scripts/browser-test-runner.mjs --script tests/classes-data/manual/visual-layout-usability-walkthrough.mjs --head --slow-mo 500 --verbose
import {join} from 'node:path';
import {setTimeout as hold} from 'node:timers/promises';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {createClassContent} from '../../classroom-functional/support.mjs';
import {
  MOBILE_VIEWPORT,
  ZOOM_200_VIEWPORT,
  attachConsoleTracker,
  captureDeterministicCheckpoint,
  currentGitSha,
  gotoPage,
  isVerboseBrowserRun,
  writeVisualManifest,
} from '../../helpers/visual-layout-checks.mjs';

const OUTPUT_DIR = process.env.ASL_VISUAL_WALKTHROUGH_DIR || join('test-results', 'visual-walkthrough');
const PAUSE_MS = process.env.ASL_WALKTHROUGH_FAST === '1' ? 150 : 1800;

function reportStep(stepNumber, total, title, action, lookFor, passCriteria) {
  console.log(`\n[VIS-4 Step ${stepNumber}/${total}] ${title}`);
  if (isVerboseBrowserRun()) {
    console.log(`  STEP          : ${action}`);
    console.log(`  LOOK FOR      : ${lookFor}`);
    console.log(`  PASS CRITERIA : ${passCriteria}`);
  } else {
    console.log(`  LOOK FOR: ${lookFor}`);
  }
}

export async function runVisualLayoutUsabilityWalkthrough() {
  const cleanups = [];
  const t = {after: fn => cleanups.unshift(fn)};
  const checkpoints = [];
  try {
    console.log('=== Visual Layout & Usability Walkthrough (#633 VIS-4, aligned with V-UX-1 & #572) ===');
    const {app, session} = await classroomBrowser(t);
    const anon = await session('teacher');
    await anon.context.clearCookies();
    const anonTracker = attachConsoleTracker(anon.page);

    const teacher = await session('teacher');
    const page = teacher.page;
    const teacherTracker = attachConsoleTracker(page);

    // Step 1: Signed-out portal clarity
    reportStep(
      1, 6,
      'Signed-out landing page clarity (1280x800)',
      'Opening the signed-out home page to check typography, contrast, and sign-in button clarity.',
      'Styled header bar, clear "Sign in to ClipResponse" card, and readable typography without unstyled default links.',
      'No unstyled Times New Roman fallback, no overlapping navigation links, and sign-in actions are immediately obvious.'
    );
    await anon.page.setViewportSize({width: 1280, height: 800});
    await gotoPage(anon.page, app.url + '/');
    await anon.page.locator('#login-card').waitFor();
    checkpoints.push(await captureDeterministicCheckpoint(anon.page, {
      dir: OUTPUT_DIR,
      name: 'step1-portal-1280x800',
      route: '/',
      viewport: {width: 1280, height: 800},
      ...anonTracker.snapshot(),
    }));
    await hold(PAUSE_MS);

    // Step 2: Teacher Classes at 1024x768 with long class title and keyboard Tab focus
    reportStep(
      2, 6,
      'Teacher Classes toolbar, search field & keyboard focus (1024x768)',
      'Creating a class with a long realistic title, inspecting the 1024px toolbar, and pressing Tab to inspect focus.',
      'Search bar stays wide and readable, "Create class" and "More.." buttons do not collide, and keyboard focus outline is clearly visible.',
      'No crushed search field, no overlapping buttons, and unmistakable focus indicator on Tab.'
    );
    const ids = await createClassContent(page, {
      className: 'ASL 205 Intermediate Narrative & Visual Storytelling — Spring',
      unitName: 'Unit 2: Classifiers and Spatial Grammar',
      kind: 'assignment',
      itemName: 'Personal Story Video Submission',
      publish: true,
    });
    await page.setViewportSize({width: 1024, height: 768});
    await gotoPage(page, app.url + '/classes');
    await page.locator('#add-class:enabled').waitFor();
    await page.keyboard.press('Tab');
    checkpoints.push(await captureDeterministicCheckpoint(page, {
      dir: OUTPUT_DIR,
      name: 'step2-classes-1024x768',
      route: '/classes',
      viewport: {width: 1024, height: 768},
      allowlistSelectors: ['#notice'],
      ...teacherTracker.snapshot(),
    }));
    await hold(PAUSE_MS);

    // Step 3: Dialogs & popovers (Activity popup + Node Editor + Escape close)
    reportStep(
      3, 6,
      'Activity popup & Create Class dialog dismissal (1024x768)',
      'Opening the Activity panel and Create Class dialog, checking readability and Escape/Close dismissal.',
      'Activity popup overlays without shifting the class list; Create Class dialog fits inside the window with clear Save and Cancel buttons.',
      'Zero horizontal clipping, clear labels, and Escape returns focus cleanly without losing place.'
    );
    const activityBtn = page.locator('[data-activity-toggle]:visible');
    if (await activityBtn.count()) {
      await activityBtn.click();
      await page.locator('#background-activity-panel:not([hidden])').waitFor();
      checkpoints.push(await captureDeterministicCheckpoint(page, {
        dir: OUTPUT_DIR,
        name: 'step3a-activity-popup-1024x768',
        route: '/classes',
        viewport: {width: 1024, height: 768},
        allowlistSelectors: ['#notice'],
        ...teacherTracker.snapshot(),
      }));
      await hold(PAUSE_MS);
      await page.locator('#background-activity-panel [data-activity-close]').click();
    }
    await page.locator('#add-class').click();
    await page.locator('dialog.classes-node-editor[open]').waitFor();
    checkpoints.push(await captureDeterministicCheckpoint(page, {
      dir: OUTPUT_DIR,
      name: 'step3b-node-editor-1024x768',
      route: '/classes',
      viewport: {width: 1024, height: 768},
      ...teacherTracker.snapshot(),
    }));
    await hold(PAUSE_MS);
    await page.keyboard.press('Escape');

    // Step 4: Lesson Library & Response Library readability at 1024x768
    reportStep(
      4, 6,
      'Lesson Library & Teacher Response Library headers (1024x768)',
      'Opening Lesson Library and Teacher Response Library (+ New entry) at 1024x768.',
      'Compact header bar with readable search box, obvious "+ New entry" button, and comfortably wide entry title input.',
      'No broken multi-row header stack, no truncated/crushed inputs, and Close/Cancel buttons are easy to click.'
    );
    await gotoPage(page, app.url + '/library?type=lesson');
    await page.locator('.class-search input[data-search]').waitFor();
    checkpoints.push(await captureDeterministicCheckpoint(page, {
      dir: OUTPUT_DIR,
      name: 'step4a-lesson-library-1024x768',
      route: '/library?type=lesson',
      viewport: {width: 1024, height: 768},
      ...teacherTracker.snapshot(),
    }));
    await hold(PAUSE_MS);

    await gotoPage(page, app.url + '/library?type=response');
    await page.locator('#teaching-library-new-entry').waitFor();
    await page.locator('#teaching-library-new-entry').click();
    await page.locator('#teaching-library-preview-panel:not([hidden])').waitFor();
    checkpoints.push(await captureDeterministicCheckpoint(page, {
      dir: OUTPUT_DIR,
      name: 'step4b-response-library-editor-1024x768',
      route: '/library?type=response',
      viewport: {width: 1024, height: 768},
      ...teacherTracker.snapshot(),
    }));
    await hold(PAUSE_MS);

    // Step 5: Teacher Studio workspace at 1280x800
    reportStep(
      5, 6,
      'Teacher Studio header & workspace clarity (1280x800)',
      'Opening Teacher Studio for the published assignment at 1280x800.',
      'Breadcrumb path does not collide with right-side status/Account/Activity buttons; controls have clear labels.',
      'No header overlap, clear status wording, and obvious navigation back to Classes.'
    );
    const studioRoute = '/studio?' + new URLSearchParams({
      view: 'teaching',
      tab: 'assignments',
      class: ids.classId,
      unit: ids.unitId,
      assignment: ids.itemId,
    });
    await page.setViewportSize({width: 1280, height: 800});
    await gotoPage(page, app.url + studioRoute);
    await page.locator('body > header.topbar').waitFor();
    checkpoints.push(await captureDeterministicCheckpoint(page, {
      dir: OUTPUT_DIR,
      name: 'step5-studio-1280x800',
      route: studioRoute,
      viewport: {width: 1280, height: 800},
      allowlistSelectors: ['#save-state'],
      ...teacherTracker.snapshot(),
    }));
    await hold(PAUSE_MS);

    // Step 6: 200% zoom reflow (640x400) & narrow mobile (390x844)
    reportStep(
      6, 6,
      '200% zoom reflow (640x400) and narrow mobile (390x844) legibility',
      'Inspecting Teacher Classes at 200% zoom equivalent (640x400) and mobile width (390x844).',
      'Primary actions remain reachable without sideways scrolling; text stays large and legible.',
      'Zero horizontal clipping, usable button sizes, and readable class list.'
    );
    await page.setViewportSize({width: ZOOM_200_VIEWPORT.width, height: ZOOM_200_VIEWPORT.height});
    await gotoPage(page, app.url + '/classes');
    await page.locator('#add-class:enabled').waitFor();
    checkpoints.push(await captureDeterministicCheckpoint(page, {
      dir: OUTPUT_DIR,
      name: 'step6a-classes-zoom200-640x400',
      route: '/classes',
      viewport: {width: ZOOM_200_VIEWPORT.width, height: ZOOM_200_VIEWPORT.height},
      allowlistSelectors: ['#notice'],
      ...teacherTracker.snapshot(),
    }));
    await hold(PAUSE_MS);

    await page.setViewportSize({width: MOBILE_VIEWPORT.width, height: MOBILE_VIEWPORT.height});
    checkpoints.push(await captureDeterministicCheckpoint(page, {
      dir: OUTPUT_DIR,
      name: 'step6b-classes-mobile-390x844',
      route: '/classes',
      viewport: {width: MOBILE_VIEWPORT.width, height: MOBILE_VIEWPORT.height},
      allowlistSelectors: ['#notice'],
      ...teacherTracker.snapshot(),
    }));
    await hold(PAUSE_MS);

    const reportPath = await writeVisualManifest(OUTPUT_DIR, 'walkthrough-report.json', {
      ticket: '#633',
      scenario: 'VIS-4',
      verdict: 'pending',
      sha: currentGitSha(),
      platform: process.platform,
      recordedAt: new Date().toISOString(),
      consoleErrors: {anon: anonTracker.consoleErrors, teacher: teacherTracker.consoleErrors},
      pageErrors: {anon: anonTracker.pageErrors, teacher: teacherTracker.pageErrors},
      checkpoints,
    });
    console.log(`\n=== VIS-4 walkthrough complete. Evidence saved to ${reportPath}. Record your human verdict in docs/functional-coverage-matrix.md. ===`);
  } finally {
    for (const fn of cleanups) await fn();
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('visual-layout-usability-walkthrough.mjs')) {
  await runVisualLayoutUsabilityWalkthrough();
}
