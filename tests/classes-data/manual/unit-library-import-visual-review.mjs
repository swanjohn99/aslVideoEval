// Automated-execution, visual-verification walkthrough for #621:
// Unit Library local-first ZIP export/import, offline local video playback,
// and optional duplicate detection preview dialog.
//
// Run directly (headed / slow-mo / verbose):
//   node tests/classes-data/manual/unit-library-import-visual-review.mjs --verbose
// Or via browser-test-runner:
//   node scripts/browser-test-runner.mjs --script tests/classes-data/manual/unit-library-import-visual-review.mjs --head --slow-mo 500 --verbose
import {readFile} from 'node:fs/promises';
import {setTimeout as hold} from 'node:timers/promises';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';

const verbose = process.argv.includes('--verbose') || process.env.VERBOSE === '1' || process.env.BROWSER_VERBOSE === '1';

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

async function createSeedUnitWithVideo(page) {
  await page.locator('#add-class').click();
  const dialog = page.locator('dialog[open]').last();
  await dialog.waitFor();
  await dialog.locator('input').first().fill('Unit 1 Fingerspelling');
  await dialog.locator('button[type="submit"], button.primary').first().click();
  await dialog.waitFor({state: 'hidden'});

  const card = page.locator('[data-library-entry-id]').first();
  await card.waitFor();
  const toggle = card.locator('.accordion-toggle');
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await card.locator('[data-testid="add-library-lesson"]').click();
  const lessonDialog = page.locator('dialog[open]').last();
  await lessonDialog.waitFor();
  await lessonDialog.locator('input').first().fill('Alphabet Demo');
  await lessonDialog.locator('button[type="submit"], button.primary').first().click();
  await lessonDialog.waitFor({state: 'hidden'});

  await card.locator('.classes-edit-in-studio:visible').first().click();
  const author = page.locator('[data-authoring]');
  await author.locator('[data-add-instruction]:visible').click();
  await author.locator('[data-authoring-file]').setInputFiles(await videoPayload('standard'));
  await page.locator('dialog.student-record-dialog button.primary').click();
  await author.locator('.unit-video-tile').waitFor({timeout: 60000});
  await author.locator('[data-authoring-back]').click();
  await page.locator('#notice').waitFor();
}

export async function runUnitLibraryImportVisualReview() {
  const cleanups = [];
  const t = {after: fn => cleanups.unshift(fn)};
  try {
    console.log('=== Unit Library Local-First Import/Export & Duplicate Preview Visual Walkthrough (#621) ===');
    if (verbose) {
      console.log('Verbose reviewer guide enabled. Each step explains what the automation is doing and what to verify visually.');
    }

    const {app, session} = await classroomBrowser(t);
    const teacher = await session('teacher');
    const page = teacher.page;
    const unitUrl = app.url + '/library?type=unit';
    await page.goto(unitUrl);
    await page.locator('#add-class').waitFor();

    reportStep(
      1,
      'Seed Unit Library with a lesson and video',
      'Creating "Unit 1 Fingerspelling" with lesson "Alphabet Demo" and attaching a synthetic MP4 video.',
      'A single "Unit 1 Fingerspelling" card appears in Unit Library after returning from Studio.',
      'The unit card is visible, saved, and contains 1 lesson.'
    );
    await createSeedUnitWithVideo(page);
    await hold(1000);

    reportStep(
      2,
      'Export Unit Library to a .zip archive',
      'Opening More.. menu and clicking "Export library (.zip)".',
      'Status bar updates to "Exported 1 entries, 1 videos, and 0 attachments." and downloads a .zip file.',
      'Export completes cleanly with 1 entry and 1 video.'
    );
    await page.locator('.teaching-menu > summary').click();
    const downloadPromise = page.waitForEvent('download');
    await page.locator('[data-library-export]').click();
    const download = await downloadPromise;
    const zipBytes = await readFile(await download.path());
    await page.waitForFunction(() => document.querySelector('[data-status]')?.textContent?.startsWith('Exported'));
    if (verbose) console.log(`  DOWNLOADED ARCHIVE: ${download.suggestedFilename()} (${zipBytes.length} bytes)`);
    await hold(1800);

    reportStep(
      3,
      'Re-import identical .zip with default "Skip identical entries (recommended)" checked',
      'Selecting the exported .zip in the hidden file input to trigger pre-staging duplicate analysis.',
      'A single preview dialog opens showing "0 new, 1 identical, 0 matching title with different content" and the checkbox "Skip identical entries (recommended)" is CHECKED by default.',
      'After clicking Import, status bar shows "Skipped 1 identical unit; nothing new to import." and the list still has ONLY 1 unit card.'
    );
    await page.locator('[data-library-import-file]').setInputFiles({
      name: download.suggestedFilename() || 'clipresponse-unit-library.zip',
      mimeType: 'application/zip',
      buffer: zipBytes
    });
    const previewDialog = page.getByTestId('library-import-preview-dialog');
    await previewDialog.waitFor();
    await hold(2500);
    await page.getByTestId('confirm-library-import').click();
    await page.waitForFunction(() => document.querySelector('[data-status]')?.textContent?.includes('Skipped 1 identical'));
    await hold(1800);

    reportStep(
      4,
      'Go OFFLINE and re-import with "Skip identical entries" UNCHECKED (local-first independent copy)',
      'Switching the browser context offline, selecting the same .zip, unchecking "Skip identical entries (recommended)", and clicking Import.',
      'With the browser offline, a SECOND independent "Unit 1 Fingerspelling" card appears IMMEDIATELY in the list and the status bar shows "Saved locally; sync pending." (no server round trip needed).',
      '2 unit cards appear immediately offline without blocking or erroring.'
    );
    await page.context().setOffline(true);
    await page.locator('[data-library-import-file]').setInputFiles({
      name: download.suggestedFilename() || 'clipresponse-unit-library.zip',
      mimeType: 'application/zip',
      buffer: zipBytes
    });
    await previewDialog.waitFor();
    await page.getByTestId('import-skip-identical').uncheck();
    await hold(1800);
    await page.getByTestId('confirm-library-import').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-library-entry-id]').length === 2);
    await hold(2000);

    reportStep(
      5,
      'Play newly imported video immediately from local storage while STILL OFFLINE',
      'Expanding the newly imported 2nd unit card, opening its lesson in embedded Studio, and starting video playback while offline.',
      'The imported video loads and plays smoothly from local IndexedDB storage before any server upload has happened.',
      'Video frames advance cleanly without network errors or infinite loading spinners.'
    );
    const importedCard = page.locator('[data-library-entry-id]').last();
    const toggle = importedCard.locator('.accordion-toggle');
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    await importedCard.locator('.classes-edit-in-studio:visible').first().click();
    const author = page.locator('[data-authoring]');
    await author.locator('.unit-video-tile').first().click();
    const player = author.locator('[data-authoring-player]');
    await player.waitFor();
    await player.evaluate(el => el.play().catch(() => {}));
    await hold(2800);
    await author.locator('[data-authoring-back]').click();

    reportStep(
      6,
      'Reconnect network and verify asynchronous background upload & server sync',
      'Restoring network connectivity and refreshing so the queued video upload and library entry commit finish in the background.',
      'The "Saved locally; sync pending." message clears and both independent "Unit 1 Fingerspelling" cards remain saved.',
      'No rejected/conflict badges appear; both units are synced cleanly.'
    );
    await page.context().setOffline(false);
    await page.locator('[data-refresh]').click().catch(() => {});
    await page.waitForFunction(
      () => !document.querySelector('[data-status]')?.textContent?.includes('sync pending'),
      {timeout: 30000}
    ).catch(() => {});
    await hold(2000);

    console.log('\n=== Visual walkthrough complete. Record your human visual pass/fail verdict. ===');
  } finally {
    for (const close of cleanups) await close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await runUnitLibraryImportVisualReview();
}
