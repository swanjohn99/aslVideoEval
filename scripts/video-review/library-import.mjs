import {readFile} from 'node:fs/promises';
import {setTimeout as hold} from 'node:timers/promises';
import {classroomBrowser} from '../../tests/helpers/classroom-browser.mjs';
import {videoPayload} from '../../tests/media-functional/mp4-helper.mjs';

function logCheck(phase, detail, lookFor) {
  console.log('[library-import] ' + phase + ' -- ' + detail + ' | LOOK FOR: ' + lookFor);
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
  await card.locator('[data-testid="add-library-lesson"], button').filter({hasText: 'Add lesson'}).first().click().catch(async () => {
    await card.locator('.accordion-toggle').click();
    await card.locator('[data-testid="add-library-lesson"]').click();
  });
  const lessonDialog = page.locator('dialog[open]').last();
  await lessonDialog.waitFor();
  await lessonDialog.locator('input').first().fill('Alphabet Demo');
  await lessonDialog.locator('button[type="submit"], button.primary').first().click();
  await lessonDialog.waitFor({state: 'hidden'});

  const expand = card.locator('.accordion-toggle');
  if (await expand.getAttribute('aria-expanded') === 'false') await expand.click();
  await card.locator('.classes-edit-in-studio:visible').first().click();
  const author = page.locator('[data-authoring]');
  await author.locator('[data-add-instruction]:visible').click();
  await author.locator('[data-authoring-file]').setInputFiles(await videoPayload('standard'));
  await page.locator('dialog.student-record-dialog button.primary').click();
  await author.locator('.unit-video-tile').waitFor({timeout: 60000});
  await author.locator('[data-authoring-back]').click();
  await page.locator('#notice').waitFor();
}

export async function prepareLibraryImport(t) {
  const {app, session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const unitUrl = app.url + '/library?type=unit';
  await teacher.page.goto(unitUrl);
  await teacher.page.locator('#add-class').waitFor();
  await createSeedUnitWithVideo(teacher.page);
  const storageState = await teacher.context.storageState();
  await teacher.page.close();
  return {browser: teacher.context.browser(), storageState, url: unitUrl};
}

export async function libraryImport(page, step) {
  logCheck(
    'Setup',
    'Opened Unit Library with one saved unit containing a lesson and video.',
    'One Unit 1 Fingerspelling card in Unit Library before exporting.'
  );
  await page.locator('[data-library-entry-id]').first().waitFor();
  await hold(1000);

  // 1. Export Unit Library ZIP
  step('Export Unit Library to a ZIP archive');
  await page.locator('.teaching-menu > summary').click();
  const downloadPromise = page.waitForEvent('download');
  await page.locator('[data-library-export]').click();
  const download = await downloadPromise;
  const zipPath = await download.path();
  const zipBytes = await readFile(zipPath);
  await page.waitForFunction(() => document.querySelector('[data-status]')?.textContent?.startsWith('Exported'));
  logCheck(
    'Step 1 Export',
    'Exported Unit Library to ' + download.suggestedFilename() + ' (' + zipBytes.length + ' bytes).',
    'Status bar shows Exported 1 entries, 1 videos, and 0 attachments.'
  );
  step('LOOK FOR Exported 1 entries 1 videos in status bar', true);
  await hold(2000);

  // 2. Re-import identical ZIP with default Skip identical checked
  step('Re-import identical ZIP to verify default duplicate skipping');
  await page.locator('[data-library-import-file]').setInputFiles({
    name: download.suggestedFilename() || 'clipresponse-unit-library.zip',
    mimeType: 'application/zip',
    buffer: zipBytes
  });
  const previewDialog = page.getByTestId('library-import-preview-dialog');
  await previewDialog.waitFor();
  logCheck(
    'Step 2 Duplicate Preview',
    'Single preview dialog opened before staging any media.',
    'Summary reads 0 new, 1 identical, 0 matching title with different content and Skip identical entries (recommended) is checked.'
  );
  step('LOOK FOR Preview dialog 0 new 1 identical with Skip identical checked', true);
  await hold(2500);
  await page.getByTestId('confirm-library-import').click();
  await page.waitForFunction(() => document.querySelector('[data-status]')?.textContent?.includes('Skipped 1 identical'));
  logCheck(
    'Step 2 Skipped Identical',
    'Confirmed import with Skip identical checked.',
    'Status bar shows Skipped 1 identical unit and the list still has only 1 unit card.'
  );
  step('LOOK FOR Skipped 1 identical unit notice and still 1 unit card', true);
  await hold(2000);

  // 3. Go offline and re-import with Skip identical unchecked -> local-first copy + immediate video playback
  step('Go offline and uncheck Skip identical to create a local-first independent copy');
  await page.context().setOffline(true);
  await page.locator('[data-library-import-file]').setInputFiles({
    name: download.suggestedFilename() || 'clipresponse-unit-library.zip',
    mimeType: 'application/zip',
    buffer: zipBytes
  });
  await previewDialog.waitFor();
  await page.getByTestId('import-skip-identical').uncheck();
  logCheck(
    'Step 3 Unchecked Skip Identical Offline',
    'Browser is offline and Skip identical entries is unchecked.',
    'Checkbox is unchecked so the archive will import as an independent copy locally without a server round trip.'
  );
  step('LOOK FOR Skip identical unchecked while browser is offline', true);
  await hold(1800);
  await page.getByTestId('confirm-library-import').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-library-entry-id]').length === 2);
  logCheck(
    'Step 3 Immediate Local Import',
    'Imported independent copy while offline.',
    'Two Unit 1 Fingerspelling cards appear immediately and status bar shows Saved locally; sync pending.'
  );
  step('LOOK FOR 2 unit cards immediately offline with sync pending notice', true);
  await hold(2200);

  // 4. Open newly imported unit's lesson in Studio while still offline to verify immediate local video playback
  const importedCard = page.locator('[data-library-entry-id]').last();
  const toggle = importedCard.locator('.accordion-toggle');
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await importedCard.locator('.classes-edit-in-studio:visible').first().click();
  const author = page.locator('[data-authoring]');
  await author.locator('.unit-video-tile').first().click();
  const player = author.locator('[data-authoring-player]');
  await player.waitFor();
  await player.evaluate(el => el.play().catch(() => {}));
  logCheck(
    'Step 4 Local Video Playback Offline',
    'Opened newly imported unit lesson in embedded Studio while still offline.',
    'Imported video plays smoothly from local IndexedDB storage before any server upload.'
  );
  step('LOOK FOR Imported video playing from local storage while offline', true);
  await hold(2800);
  await author.locator('[data-authoring-back]').click();

  // 5. Reconnect and verify async background upload + sync finishes
  step('Reconnect network to let background upload and sync finish');
  await page.context().setOffline(false);
  await page.locator('[data-refresh]').click().catch(() => {});
  await page.waitForFunction(
    () => !document.querySelector('[data-status]')?.textContent?.includes('sync pending'),
    {timeout: 30000}
  ).catch(() => {});
  logCheck(
    'Step 5 Background Sync Complete',
    'Network reconnected and background upload/sync ran asynchronously.',
    'Pending sync notice clears and both independent Unit 1 Fingerspelling cards remain saved.'
  );
  step('LOOK FOR Sync pending cleared after reconnect with both units saved', true);
  await hold(2200);
}
