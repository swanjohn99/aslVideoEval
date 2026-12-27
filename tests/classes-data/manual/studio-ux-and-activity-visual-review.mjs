// Automated-execution, visual-verification walkthrough for V-UX-1 / V-CONF-1:
// Older/non-technical teacher usability, readable controls, Activity popup
// non-interruption, and desktop (1440px) + narrow mobile (390px) inspection.
//
// Run live (headed / slow-mo / verbose):
//   node scripts/browser-test-runner.mjs --script tests/classes-data/manual/studio-ux-and-activity-visual-review.mjs --head --slow-mo 500 --verbose
import {setTimeout as hold} from 'node:timers/promises';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';

const verbose = process.argv.includes('--verbose') || process.env.ASL_BROWSER_VERBOSE === '1' || process.env.BROWSER_VERBOSE === '1';

function reportStep(stepNumber, title, action, lookFor, passCriteria) {
  console.log(`\n[Step ${stepNumber}] ${title}`);
  if (verbose) {
    console.log(`  WHAT IS HAPPENING : ${action}`);
    console.log(`  WHAT TO LOOK FOR  : ${lookFor}`);
    console.log(`  PASS CRITERIA     : ${passCriteria}`);
  } else {
    console.log(`  LOOK FOR: ${lookFor}`);
  }
}

export async function runStudioUxAndActivityVisualReview() {
  const cleanups = [];
  const t = {after: fn => cleanups.unshift(fn)};
  try {
    console.log('=== Teacher Usability, Activity Popup & Responsive Layout Visual Walkthrough (V-UX-1 / V-CONF-1) ===');
    const {app, session} = await classroomBrowser(t);
    const {page} = await session('teacher');

    reportStep(
      1,
      'Inspect Teacher Classes readability & toolbar clarity at Desktop (1440 x 1000)',
      'Opening Teacher Classes and creating a sample class to inspect control size, contrast, and labeling.',
      'Primary buttons ("+ Add class", Account menu, Activity button) have clear text labels, generous click targets, and high contrast.',
      'No tiny icon-only mystery buttons; keyboard Tab focus ring is clearly visible.'
    );
    await page.setViewportSize({width: 1440, height: 1000});
    await page.goto(app.url + '/classes');
    await page.locator('#add-class').waitFor();
    await page.locator('#add-class').click();
    const dialog = page.locator('dialog[open]').last();
    await dialog.waitFor();
    await dialog.locator('input').first().fill('ASL 101 Usability Check');
    await dialog.locator('button[type="submit"], button.primary').first().click();
    await dialog.waitFor({state: 'hidden'});
    await page.keyboard.press('Tab');
    await hold(2000);

    reportStep(
      2,
      'Open and close the shared Activity popup without resizing the workspace',
      'Clicking the Activity button beside the account initials, then closing it.',
      'The Activity popup overlays cleanly beside the header without shifting or resizing the Classes list, uses text alongside status indicators, and closes cleanly.',
      'Zero workspace reflow; clear empty/status wording.'
    );
    const activityBtn = page.locator('[data-activity-toggle], #activity-button, [aria-label="Activity"]').first();
    if (await activityBtn.count()) {
      await activityBtn.click();
      await hold(2200);
      await page.keyboard.press('Escape');
      await hold(1200);
    }

    reportStep(
      3,
      'Inspect Teacher Studio at Desktop (1440 x 1000) and check absence of persistent footer clutter',
      'Opening Teacher Studio to inspect header controls, navigation panel, and clean workspace height.',
      'No persistent keyboard-shortcut or review-progress footer occupies the bottom of the screen; Activity button sits beside account initials.',
      'Clean layout, legible typography, and obvious controls.'
    );
    await page.goto(app.url + '/index.html');
    await page.waitForLoadState('domcontentloaded');
    await hold(2500);

    reportStep(
      4,
      'Inspect narrow / mobile width (390 x 844) in Teacher Classes',
      'Resizing viewport to 390 x 844 and returning to Teacher Classes.',
      'Controls remain reachable without horizontal clipping, text stays legible, and class row remains readable.',
      'No clipped buttons or unreadable overlapping text at 390 px.'
    );
    await page.setViewportSize({width: 390, height: 844});
    await page.goto(app.url + '/classes');
    await page.locator('#add-class').waitFor();
    await hold(2500);

    console.log('\n=== V-UX-1 / V-CONF-1 visual walkthrough complete. Record your human verdict in docs/functional-coverage-matrix.md. ===');
  } finally {
    for (const fn of cleanups) await fn();
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('studio-ux-and-activity-visual-review.mjs')) {
  await runStudioUxAndActivityVisualReview();
}
