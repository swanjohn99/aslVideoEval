// Automated-execution, visual-verification walkthrough for V-ZIP-1 (#621):
// Wrong-type ZIP rejection before discard/refresh/media staging, preserved
// unsaved editor drafts, and immediate retry with a valid same-type ZIP.
//
// Run live (headed / slow-mo / verbose):
//   node scripts/browser-test-runner.mjs --script tests/classes-data/manual/library-zip-rejection-visual-review.mjs --head --slow-mo 500 --verbose
import {readFile} from 'node:fs/promises';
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

export async function runLibraryZipRejectionVisualReview() {
  const cleanups = [];
  const t = {after: fn => cleanups.unshift(fn)};
  try {
    console.log('=== Library ZIP Same-Type Rejection & Immediate Retry Visual Walkthrough (V-ZIP-1 / #621) ===');
    const {app, session} = await classroomBrowser(t);
    const {page} = await session('teacher');

    reportStep(
      1,
      'Create and export a Unit Library .zip archive',
      'Opening Unit Library, creating "Unit Export Sample", and exporting it as a .zip file.',
      'Unit Library shows "Unit Export Sample" and exports a .zip file cleanly.',
      'Status bar reports exported 1 entry.'
    );
    await page.goto(app.url + '/library?type=unit');
    await page.locator('#add-class').waitFor();
    await page.locator('#add-class').click();
    const unitDialog = page.locator('dialog[open]').last();
    await unitDialog.waitFor();
    await unitDialog.locator('input').first().fill('Unit Export Sample');
    await unitDialog.locator('button[type="submit"], button.primary').first().click();
    await unitDialog.waitFor({state: 'hidden'});
    await page.locator('[data-library-entry-id]').first().waitFor();
    await page.evaluate(() => { delete window.showSaveFilePicker; });
    await page.locator('.teaching-menu > summary').click();
    await page.locator('[data-library-export]:enabled').waitFor();
    const unitDownloadPromise = page.waitForEvent('download');
    await page.locator('[data-library-export]').click();
    const unitDownload = await unitDownloadPromise;
    const unitZipBytes = await readFile(await unitDownload.path());
    await hold(1200);

    reportStep(
      2,
      'Open Class Library, create a class, and export a valid Class Library .zip',
      'Switching to Class Library, creating "ASL 101 Template", and exporting a valid Class Library .zip for later retry.',
      'Class Library lists "ASL 101 Template" and exports a Class Library .zip.',
      'Class Library card is saved and valid Class .zip is downloaded.'
    );
    await page.goto(app.url + '/library?type=class');
    await page.locator('#add-class').waitFor();
    await page.locator('#add-class').click();
    const classDialog = page.locator('dialog[open]').last();
    await classDialog.waitFor();
    await classDialog.locator('input').first().fill('ASL 101 Template');
    await classDialog.locator('button[type="submit"], button.primary').first().click();
    await classDialog.waitFor({state: 'hidden'});
    await page.locator('[data-library-entry-id]').first().waitFor();
    await page.evaluate(() => { delete window.showSaveFilePicker; });
    await page.locator('.teaching-menu > summary').click();
    await page.locator('[data-library-export]:enabled').waitFor();
    const classDownloadPromise = page.waitForEvent('download');
    await page.locator('[data-library-export]').click();
    const classDownload = await classDownloadPromise;
    const classZipBytes = await readFile(await classDownload.path());
    await hold(1200);

    reportStep(
      3,
      'Import the WRONG-TYPE (Unit) .zip into Class Library',
      'Selecting the Unit Library .zip inside Class Library to verify pre-action metadata rejection.',
      'An immediate error message explains that the archive belongs to Unit Library, NO duplicate preview dialog opens, and "ASL 101 Template" stays intact.',
      'Clear error message appears; Class Library list remains unchanged with 1 entry.'
    );
    await page.locator('[data-library-import-file]').setInputFiles({
      name: 'clipresponse-unit-library.zip',
      mimeType: 'application/zip',
      buffer: unitZipBytes
    });
    await page.waitForFunction(() => {
      const err = document.querySelector('#error')?.textContent || '';
      const status = document.querySelector('[data-status]')?.textContent || '';
      return /unit|class|library/i.test(err + ' ' + status);
    });
    await hold(2500);

    reportStep(
      4,
      'Retry immediately with the valid Class Library .zip',
      'Without reloading the page, selecting the valid Class Library .zip.',
      'The duplicate preview dialog opens cleanly showing "0 new, 1 identical" and controls remain responsive.',
      'Immediate retry succeeds without requiring a page refresh.'
    );
    await page.locator('[data-library-import-file]').setInputFiles({
      name: 'clipresponse-class-library.zip',
      mimeType: 'application/zip',
      buffer: classZipBytes
    });
    const previewDialog = page.getByTestId('library-import-preview-dialog');
    await previewDialog.waitFor();
    await hold(2500);
    await page.getByTestId('confirm-library-import').click();
    await hold(1500);

    console.log('\n=== V-ZIP-1 visual walkthrough complete. Record your human verdict in docs/functional-coverage-matrix.md. ===');
  } finally {
    for (const fn of cleanups) await fn();
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('library-zip-rejection-visual-review.mjs')) {
  await runLibraryZipRejectionVisualReview();
}
