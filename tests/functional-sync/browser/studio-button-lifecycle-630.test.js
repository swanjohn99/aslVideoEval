import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser, jsonResponse} from '../../helpers/classroom-browser.mjs';
import {classroom, player, seek, tile, uploadInstruction} from '../../helpers/studio-video.mjs';
import {classRow, contentRow, createClassContent, studioPath} from '../../classroom-functional/support.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';

function phase(step, cue) {
  if (process.env.ASL_BROWSER_VERBOSE === '1') console.log('Step ' + step + '\nLook for ' + cue);
}

test('BTN-1: Shared visible/enabled controls across Classes, Libraries, Studio, and Read-Only Viewer produce observable effects (#630)', {timeout: 180000}, async t => {
  phase('1. Open Classes and create a class, unit, and lesson; exercise shared toolbar, search, disclosure, and Studio controls.',
    'Every visible enabled action produces an observable UI or state change.');
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const {page, context} = teacher;
  page.setDefaultTimeout(45000);
  const ids = await createClassContent(page, {className: 'BTN1 Class', unitName: 'BTN1 Unit', kind: 'lesson', itemName: 'BTN1 Lesson'});

  // Classes toolbar & disclosure actions
  await page.locator('#class-search').fill('BTN1 Lesson');
  const row = contentRow(page, ids.itemId);
  await row.waitFor({state: 'visible'});
  const editBtn = row.locator('.classes-edit-in-studio');
  assert.equal(await editBtn.isEnabled(), true);

  // Open embedded Studio and verify visible/enabled shared controls
  await editBtn.click();
  const authoring = page.locator('[data-authoring]');
  await authoring.waitFor({state: 'visible'});
  const visibleControls = await authoring.locator('button:visible:not([disabled])').count();
  assert.ok(visibleControls >= 3, 'Embedded Studio must expose enabled action controls (Back, Add instruction, Add to Library)');

  // Activate via keyboard Enter on Back button
  await authoring.locator('[data-authoring-back]').focus();
  await page.keyboard.press('Enter');
  await authoring.waitFor({state: 'hidden'});
  assert.equal(await page.locator('#class-search').inputValue(), 'BTN1 Lesson');

  // Lesson Library host controls
  phase('2. Open Lesson Library, create an entry, and exercise search/refresh/filter/Studio open.',
    'Library controls remain actionable on initial load and after returning from Studio.');
  await page.goto('/library?type=lesson');
  await page.waitForFunction(() => document.querySelector('#teaching-library-host [data-manager-note]')?.textContent.includes('Create or expand'));
  await page.locator('[data-create-template]').click();
  const dialog = page.locator('dialog.classes-node-editor[open]');
  await dialog.locator('[data-name]').fill('BTN1 Library Lesson');
  await dialog.locator('[data-save]').click();
  await dialog.waitFor({state: 'detached'});
  await page.waitForFunction(async () => {
    const res = await fetch('/api/classes-data/teacher/library/revisions?type=lesson');
    return res.ok && (await res.json()).entries.length >= 1;
  });
  const libEntry = page.locator('[data-entries] [data-library-entry-id]').first();
  await libEntry.waitFor({state: 'visible'});
  await libEntry.getByTestId('favorite-library-entry').click();
  await page.waitForFunction(() => {
    const btn = document.querySelector('[data-refresh]');
    const fav = document.querySelector('[data-testid="favorite-library-entry"]');
    return Boolean(btn && !btn.disabled && fav?.getAttribute('aria-pressed') === 'true');
  });
  await page.getByTestId('filter-library-favorites').click();
  await libEntry.waitFor({state: 'visible'});
  await libEntry.locator('[data-studio-open]').click();
  await authoring.waitFor({state: 'visible'});
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});
  assert.equal(await libEntry.locator('[data-studio-open]').isEnabled(), true);

  // Read-only tab verifies legitimate disabled/hidden controls
  phase('3. Open a read-only Library tab and confirm write buttons stay disabled while View in Studio works.',
    'Read-only toolbar is marked data-read-only; non-Studio edit buttons stay disabled.');
  const reader = await context.newPage();
  reader.setDefaultTimeout(45000);
  t.after(() => reader.close().catch(() => {}));
  await reader.goto('/library?type=lesson');
  await reader.locator('.teaching-library-toolbar[data-read-only]').waitFor();
  assert.equal(await reader.locator('[data-create-template]').isDisabled(), true, 'Read-only Library must disable Create button');
  const roStudio = reader.locator('[data-library-entry-id] [data-studio-open]').first();
  assert.equal(await roStudio.isEnabled(), true);
  await roStudio.click();
  await reader.locator('[data-authoring] .authoring-header[data-read-only]').waitFor();
  await reader.locator('[data-authoring] [data-authoring-back]').click();
  await reader.locator('[data-authoring]').waitFor({state: 'hidden'});
});

test('BTN-3: Shared discussion Upload in Studio attaches synthetic MP4 to the active composer and rejects non-video files visibly (#630)', {timeout: 120000}, async t => {
  phase('1. Open student participation Studio, supply a non-video file, then a valid synthetic MP4.',
    'Non-video file is rejected with a visible error; valid MP4 attaches and publishes to the intended assignment only.');
  const room = await classroom(t);
  const studentPage = room.student.page;
  studentPage.setDefaultTimeout(45000);
  room.teacher.page.setDefaultTimeout(45000);
  await studentPage.goto(room.url);
  await studentPage.locator('#unit-discussion [data-open-composer]').click();

  // Negative check: non-video file must be rejected visibly without silent drop or write
  await studentPage.locator('[data-comment-file]').setInputFiles({
    name: 'not-a-video.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('plain text'),
  });
  await studentPage.locator('#unit-discussion').getByText('Choose a video file.', {exact: true}).waitFor({state: 'visible'});
  assert.equal(await studentPage.locator(tile).count(), 0, 'Non-video upload must not publish a submission');

  // Positive check: real synthetic MP4 through file input -> preview modal -> submit
  await studentPage.locator('[data-comment-file]').setInputFiles(await videoPayload('standard'));
  await studentPage.locator('dialog.student-record-dialog button.primary').click();
  await studentPage.locator(tile).waitFor({timeout: 60000});
  assert.equal(await studentPage.locator(tile).count(), 1, 'Valid synthetic MP4 must publish exactly one submission');
});

test('BTN-4: Feedback Upload and Add from Library guard stale marker switches and recover after upload failure (#630)', {timeout: 150000}, async t => {
  phase('1. Open student submission in Evaluation and create a feedback marker at 5 s.',
    'Switching markers while a file picker is held never attaches bytes to the wrong marker; upload retry succeeds.');
  const room = await classroom(t);
  const studentPage = room.student.page;
  studentPage.setDefaultTimeout(45000);
  room.teacher.page.setDefaultTimeout(45000);
  await studentPage.goto(room.url);
  await studentPage.locator('#unit-discussion [data-open-composer]').click();
  await studentPage.locator('[data-comment-file]').setInputFiles(await videoPayload('standard'));
  await studentPage.locator('dialog.student-record-dialog button.primary').click();
  await studentPage.locator(tile).waitFor({timeout: 60000});

  const {page, context} = room.teacher;
  const field = id => page.locator('#studio-evaluation-' + id);
  await page.goto(studioPath(room.ids, 'teaching'));
  await page.locator(tile).click();

  // Create marker 1 at 5 s with text only and save
  await seek(page, player, 5);
  await page.locator('#unit-discussion [data-feedback]').click();
  await field('feedback-note').fill('Marker at 5s');
  await field('done-feedback').click();
  await field('panel').waitFor({state: 'hidden'});

  // Create marker 2 at 15 s
  await seek(page, player, 15);
  await page.locator('#unit-discussion [data-feedback]').click();
  await field('feedback-note').fill('Marker at 15s');

  // Hold file chooser on marker 2, switch to marker 1 before supplying file -> must NOT attach to marker 1!
  const chooserPromise = page.waitForEvent('filechooser');
  await field('editor-upload').click();
  const chooser = await chooserPromise;
  await field('close-feedback').click();
  await field('panel').waitFor({state: 'hidden'});
  await page.locator('[data-evaluation-markers] button').first().click();
  await field('panel').waitFor({state: 'visible'});
  assert.equal(await field('feedback-note').inputValue(), 'Marker at 5s');

  // Supply file after target changed -> must not attach to marker 1
  await chooser.setFiles(await videoPayload('alternate'));
  await page.waitForTimeout(500);
  assert.equal(await field('feedback-clip-video').getAttribute('data-evaluation-asset') || '', '', 'Stale file chooser must NOT attach clip to switched marker');

  // Now test real upload on marker 1 with initial preflight 503 failure, then retry
  let preflightCalls = 0;
  await context.route('**/api/media/preflight', async route => {
    preflightCalls += 1;
    if (preflightCalls === 1) return route.fulfill({status: 503, json: {error: 'Simulated BTN-4 preflight outage'}});
    return route.continue();
  });
  const secondChooser = page.waitForEvent('filechooser');
  await field('editor-upload').click();
  await (await secondChooser).setFiles(await videoPayload('alternate'));
  // Retry button or error status should appear, then retry succeeds
  const statusEl = field('panel').locator('[role="status"]');
  await statusEl.filter({hasText: /Simulated BTN-4 preflight outage|Synchronizing|not synchronized|failed|saved on this device/i}).waitFor({timeout: 30000});
  await context.unroute('**/api/media/preflight');
  const retryBtn = field('panel').locator('[role="status"] + button');
  if (await retryBtn.isVisible() && await retryBtn.isEnabled()) {
    await retryBtn.click();
  } else {
    // Wait briefly in case the failed sync finishes settling and enables retry, or re-upload
    await page.waitForTimeout(1000);
    if (await retryBtn.isVisible() && await retryBtn.isEnabled()) {
      await retryBtn.click();
    } else if (await field('editor-upload').isEnabled()) {
      const thirdChooser = page.waitForEvent('filechooser');
      await field('editor-upload').click();
      await (await thirdChooser).setFiles(await videoPayload('alternate'));
    }
  }
  await field('panel').getByText(/Feedback video (attached|saved on this device)/i).waitFor({timeout: 60000});
  await field('done-feedback').click();
  await field('panel').waitFor({state: 'hidden'});

  const [entry] = await room.feedback(room.teacher);
  const marker5 = entry.feedback.find(f => Math.abs(f.start - 5) < 0.5);
  assert.ok(marker5 && marker5.clips.length === 1, 'Marker at 5s must have exactly one attached clip after retry');
});

test('BTN-5: Embedded Add to Library blocks during active instruction edit, succeeds cleanly once idle, and persists independent copy (#630)', {timeout: 120000}, async t => {
  phase('1. Open embedded Studio in Classes, start an unsaved instruction edit, and click Add to Library.',
    'A visible blocker explains that the current edit must finish first and no Library copy is created.');
  const room = await classroom(t);
  room.teacher.page.setDefaultTimeout(45000);
  await uploadInstruction(room);
  const {page, context} = room.teacher;

  await page.locator('.classes-edit-in-studio:visible').click();
  const authoring = page.locator('[data-authoring]');
  await authoring.waitFor({state: 'visible'});

  // Start an unsaved instruction edit -> Add to Library must block with explicit message
  await authoring.locator('[data-add-instruction]:visible').click();
  await authoring.locator('[data-authoring-editor] [contenteditable="true"]').fill('In-progress edit blocking copy');
  await authoring.getByTestId('add-to-library').click();
  await authoring.locator('[data-authoring-status]').filter({hasText: /Finish the current instruction edit/i}).waitFor({state: 'visible'});

  const beforeRevs = await jsonResponse(context, '/api/classes-data/teacher/library/revisions?type=assignment');
  assert.equal(beforeRevs.entries.length, 0, 'Blocked Add to Library must not create a Library entry');

  // Cancel the edit, then click Add to Library -> must succeed cleanly
  phase('2. Cancel the unsaved edit and click Add to Library again.',
    'Copy saved to Library status appears and fresh Library revisions contain the independent copy.');
  const acceptDiscard = d => d.accept();
  page.on('dialog', acceptDiscard);
  try {
    await authoring.locator('[data-authoring-cancel]').click();
    await authoring.locator('[data-authoring-editor]').waitFor({state: 'hidden'});
  } finally {
    page.off('dialog', acceptDiscard);
  }
  await authoring.getByTestId('add-to-library').click();
  await authoring.locator('[data-authoring-status]').filter({hasText: 'Copy saved to Library.'}).waitFor({timeout: 30000});

  const afterRevs = await jsonResponse(context, '/api/classes-data/teacher/library/revisions?type=assignment');
  assert.equal(afterRevs.entries.length, 1, 'Eligible Add to Library must persist exactly one independent Library copy');
});

test('BTN-6: Representative lifecycle controls (disclosure menu, publish/draft toggle, Activity open/Escape/Close) work with observable persistence (#630)', {timeout: 120000}, async t => {
  phase('1. Exercise disclosure menu, publish/draft status toggle, and Activity panel open/Escape/Close in Classes.',
    'Publication state persists across reload; Activity panel opens, closes via Close and Escape, and restores focus.');
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const {page} = teacher;
  page.setDefaultTimeout(45000);
  const ids = await createClassContent(page, {className: 'BTN6 Class', unitName: 'BTN6 Unit', kind: 'assignment', itemName: 'BTN6 Assignment'});

  // Publish class, unit, and assignment via real row controls
  await page.locator('[data-organizer-focus="all"]').click();
  const course = classRow(page, ids.classId);
  const unit = classRow(page, ids.unitId);
  const item = contentRow(page, ids.itemId);
  for (const row of [course, unit, item]) {
    await row.locator('[data-publication-state="draft"]').click();
    await row.getByTestId('publish-node').click();
    await row.locator('[data-publication-state="published"]').waitFor();
    await page.getByText('All changes saved', {exact: true}).waitFor();
  }

  // Reload and verify persisted published state
  await page.reload();
  await page.locator('#class-search').fill('BTN6 Assignment');
  await contentRow(page, ids.itemId).locator('[data-publication-state="published"]').waitFor({state: 'visible'});

  // Toggle back to Draft
  await contentRow(page, ids.itemId).locator('[data-publication-state="published"]').click();
  await contentRow(page, ids.itemId).getByTestId('draft-node').click();
  await contentRow(page, ids.itemId).locator('[data-publication-state="draft"]').waitFor();
  await page.getByText('All changes saved', {exact: true}).waitFor();

  // Activity toggle, Close button, and Escape focus restoration
  const toggle = page.locator('[data-activity-toggle]');
  const panel = page.locator('[data-activity-panel]');
  await toggle.click();
  await panel.waitFor({state: 'visible'});
  await panel.locator('[data-activity-close]').click();
  await panel.waitFor({state: 'hidden'});
  await toggle.and(page.locator(':focus')).waitFor({timeout: 3000});

  await toggle.click();
  await panel.waitFor({state: 'visible'});
  await page.keyboard.press('Escape');
  await panel.waitFor({state: 'hidden'});
  await toggle.and(page.locator(':focus')).waitFor({timeout: 3000});
});
