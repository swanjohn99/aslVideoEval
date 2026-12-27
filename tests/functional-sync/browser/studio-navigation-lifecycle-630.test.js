import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser, jsonResponse} from '../../helpers/classroom-browser.mjs';
import {classroom, items, player, seek, tile, uploadInstruction} from '../../helpers/studio-video.mjs';
import {addClassChild, classRow, contentRow, createClassContent, studioPath} from '../../classroom-functional/support.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';

function phase(step, cue) {
  if (process.env.ASL_BROWSER_VERBOSE === '1') console.log('Step ' + step + '\nLook for ' + cue);
}

async function createLibraryTemplate(page, type, title) {
  await page.goto('/library?type=' + type);
  await page.locator('#teaching-library-host [data-manager-note]').waitFor();
  await page.waitForFunction(() => document.querySelector('#teaching-library-host [data-manager-note]')?.textContent.includes('Create or expand'));
  await page.locator('[data-create-template]').click();
  const dialog = page.locator('dialog.classes-node-editor[open]');
  await dialog.locator('[data-name]').fill(title);
  await dialog.locator('[data-save]').click();
  await dialog.waitFor({state: 'detached'});
  await page.waitForFunction(async t => {
    const res = await fetch('/api/classes-data/teacher/library/revisions?type=' + encodeURIComponent(t));
    return res.ok && (await res.json()).entries.length >= 1;
  }, type);
  const entry = page.locator('[data-entries] [data-library-entry-id]').first();
  if (type === 'class') {
    await entry.getByTestId('add-unit-menu').locator('summary').click();
    await entry.getByTestId('add-library-unit').click();
    await dialog.locator('[data-name]').fill('Unit 1');
    await dialog.locator('[data-save]').click();
    await dialog.waitFor({state: 'detached'});
    await page.waitForFunction(() => document.querySelector('#teaching-library-host [data-manager-note]')?.textContent.includes('Create or expand'));
    await entry.getByTestId('add-lesson-menu').locator('summary').click();
    await entry.getByTestId('add-library-lesson').click();
    await dialog.locator('[data-name]').fill('Nested Lesson');
    await dialog.locator('[data-save]').click();
    await dialog.waitFor({state: 'detached'});
    await page.waitForFunction(() => document.querySelector('#teaching-library-host [data-manager-note]')?.textContent.includes('Create or expand'));
  } else if (type === 'unit') {
    await entry.getByTestId('add-lesson-menu').locator('summary').click();
    await entry.getByTestId('add-library-lesson').click();
    await dialog.locator('[data-name]').fill('Nested Lesson');
    await dialog.locator('[data-save]').click();
    await dialog.waitFor({state: 'detached'});
    await page.waitForFunction(() => document.querySelector('#teaching-library-host [data-manager-note]')?.textContent.includes('Create or expand'));
  }
  return entry;
}

test('NAV-1: Repeated embedded Studio exit/reentry and draft cancel across Classes and all four Libraries (#630)', {timeout: 240000}, async t => {
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const {page, context} = teacher;
  page.setDefaultTimeout(45000);

  const hosts = [
    {
      label: 'Classes',
      setup: async () => {
        const ids = await createClassContent(page, {className: 'NAV1 Class', unitName: 'NAV1 Unit', kind: 'lesson', itemName: 'NAV1 Lesson'});
        await page.locator('#class-search').fill('NAV1 Lesson');
        return {
          search: page.locator('#class-search'),
          expectedSearch: 'NAV1 Lesson',
          launcher: contentRow(page, ids.itemId).locator('.classes-edit-in-studio'),
          expectedBack: '← Back to Classes',
        };
      },
    },
    {label: 'Class Library', type: 'class', title: 'NAV1 Class Template', expectedBack: '← Back to Class Library'},
    {label: 'Unit Library', type: 'unit', title: 'NAV1 Unit Template', expectedBack: '← Back to Unit Library'},
    {label: 'Lesson Library', type: 'lesson', title: 'NAV1 Lesson Template', expectedBack: '← Back to Lesson Library'},
    {label: 'Assignment Library', type: 'assignment', title: 'NAV1 Assignment Template', expectedBack: '← Back to Assignment Library'},
  ];

  const authoring = page.locator('[data-authoring]');
  const backBtn = authoring.locator('[data-authoring-back]');

  for (const host of hosts) {
    phase(`NAV-1 (${host.label}): Enter Studio repeatedly and exit via Back button and browser Back.`,
      'Each return restores the originating workspace, URL, search filter, and usable launcher without opening a new tab.');
    let search, expectedSearch, launcher, expectedBack;
    if (host.setup) {
      ({search, expectedSearch, launcher, expectedBack} = await host.setup());
    } else {
      const entry = await createLibraryTemplate(page, host.type, host.title);
      search = page.locator('[data-search]');
      expectedSearch = host.type === 'class' || host.type === 'unit' ? 'Nested Lesson' : host.title;
      await search.fill(expectedSearch);
      launcher = entry.locator('[data-studio-open]').first();
      expectedBack = host.expectedBack;
    }

    const originUrl = page.url();
    const pagesBefore = context.pages().length;

    // Round trip 1: Enter -> open draft -> cancel draft -> labeled Back
    await launcher.click();
    await authoring.waitFor({state: 'visible'});
    assert.equal(await backBtn.textContent(), expectedBack, `${host.label}: Back label must match host`);
    assert.equal(context.pages().length, pagesBefore, `${host.label}: must not open a new tab`);
    await authoring.locator('[data-add-instruction]:visible').click();
    const editor = authoring.locator('[data-authoring-editor]');
    await editor.waitFor({state: 'visible'});
    await editor.locator('[contenteditable="true"]').fill('Discarded NAV-1 draft');
    const acceptDiscard = d => d.accept();
    page.on('dialog', acceptDiscard);
    try {
      await editor.locator('[data-authoring-cancel]').click();
      await editor.waitFor({state: 'hidden'});
    } finally {
      page.off('dialog', acceptDiscard);
    }
    await backBtn.click();
    await authoring.waitFor({state: 'hidden'});
    assert.equal(page.url(), originUrl, `${host.label}: URL must be unchanged after labeled Back`);
    assert.equal(await search.inputValue(), expectedSearch, `${host.label}: search must persist after labeled Back`);

    // Round trip 2: Re-enter -> browser Back (popstate)
    await launcher.click();
    await authoring.waitFor({state: 'visible'});
    await page.goBack();
    await authoring.waitFor({state: 'hidden'});
    assert.equal(page.url(), originUrl, `${host.label}: URL must be unchanged after browser Back`);
    assert.equal(await search.inputValue(), expectedSearch, `${host.label}: search must persist after browser Back`);

    // Round trip 3: Re-enter a third time -> labeled Back
    await launcher.click();
    await authoring.waitFor({state: 'visible'});
    assert.equal(await authoring.locator('[data-add-instruction]:visible').isEnabled(), true, `${host.label}: editor must remain active on 3rd entry`);
    await backBtn.click();
    await authoring.waitFor({state: 'hidden'});
    assert.equal(context.pages().length, pagesBefore, `${host.label}: tab count must stay constant`);
    assert.equal(await launcher.isEnabled(), true, `${host.label}: launcher must remain enabled after repeated exits`);
  }
});

test('NAV-2: Read-only View in Studio repeated round trips isolate unsaved drafts and emit zero writes (#630)', {timeout: 120000}, async t => {
  phase('1. Save an instruction video in Classes and hold an unsaved draft in tab 1.',
    'Tab 2 opens as read-only and never sees the unsaved draft or emits write requests.');
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const {page, context} = teacher;
  page.setDefaultTimeout(45000);
  const ids = await createClassContent(page, {className: 'NAV2 Class', unitName: 'NAV2 Unit', kind: 'assignment', itemName: 'NAV2 Assignment'});
  await uploadInstruction({teacher});

  // Hold an unsaved draft in tab 1
  await contentRow(page, ids.itemId).locator('.classes-edit-in-studio').click();
  const editAuthoring = page.locator('[data-authoring]');
  await editAuthoring.waitFor({state: 'visible'});
  await editAuthoring.locator('[data-add-instruction]:visible').click();
  await editAuthoring.locator('[data-authoring-editor] [contenteditable="true"]').fill('Unpublished tab-1 secret draft');

  // Open read-only tab 2
  const reader = await context.newPage();
  reader.setDefaultTimeout(45000);
  t.after(() => reader.close().catch(() => {}));
  await reader.goto('/classes');
  await reader.locator('#notice').filter({hasText: 'Read-only tab'}).waitFor();
  await reader.locator('#class-search').fill('NAV2 Assignment');
  const launch = contentRow(reader, ids.itemId).locator('.classes-edit-in-studio');
  assert.equal(await launch.textContent(), 'View in Studio');

  const writes = [];
  reader.on('request', req => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method()) && /\/api\/(classes-data|uploads|media)\//.test(req.url())) {
      writes.push(`${req.method()} ${req.url()}`);
    }
  });

  const roAuthoring = reader.locator('[data-authoring]');
  const roBack = roAuthoring.locator('[data-authoring-back]');
  phase('2. Repeatedly enter View in Studio and exit via Back button and browser Back.',
    'Playback and seeking work on every visit; zero mutation requests occur and no draft leaks.');
  for (const exit of ['button', 'popstate', 'button']) {
    await launch.click();
    await roAuthoring.locator('.authoring-header[data-read-only]').waitFor();
    assert.equal(await roAuthoring.getByText('Unpublished tab-1 secret draft').count(), 0, 'Unsaved draft must not leak to read-only viewer');
    assert.equal(await roAuthoring.locator('[data-add-instruction]:visible').count(), 0, 'Read-only viewer must not expose add-instruction');
    await roAuthoring.locator('.unit-video-tile').click();
    assert.deepEqual(await seek(reader, '[data-authoring] .unit-player video', 20), [120, 20]);
    if (exit === 'button') await roBack.click();
    else await reader.goBack();
    await roAuthoring.waitFor({state: 'hidden'});
    assert.equal(await reader.locator('#class-search').inputValue(), 'NAV2 Assignment');
  }
  assert.deepEqual(writes, [], 'Read-only View in Studio must emit zero write requests');
});

test('NAV-3: Feedback Save to Library opens real dialog repeatedly, excludes private note, persists on fresh readback, and keeps Evaluation intact (#630)', {timeout: 150000}, async t => {
  phase('1. Submit a student video and open timestamp feedback with public note, private note, and synced clip.',
    'Save to Library opens the real Teacher Response Library dialog in the same tab.');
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
  await seek(page, player, 5);
  await page.locator('#unit-discussion [data-feedback]').click();

  const publicNote = 'Public handshape feedback for NAV-3';
  const privateNote = 'Confidential teacher rubric note NAV-3';
  await field('feedback-note').fill(publicNote);
  await field('panel').locator('details.private-details summary').click();
  await field('private-note').fill(privateNote);
  const chooser = page.waitForEvent('filechooser');
  await field('editor-upload').click();
  await (await chooser).setFiles(await videoPayload('alternate'));
  await field('panel').getByText('Feedback video attached.', {exact: true}).waitFor({timeout: 60000});

  const pagesBefore = context.pages().length;
  const originUrl = page.url();
  const library = page.locator('#shared-response-library-dialog');
  const saveToLibraryBtn = field('feedback-save-library');

  phase('2. Open Save to Library, verify public-only content, close via button and Escape, then reopen and save.',
    'Private note is absent; repeated open works; saved entry appears in fresh Library readback.');
  // First open + close via button
  await saveToLibraryBtn.click();
  await library.waitFor({state: 'visible'});
  assert.equal(context.pages().length, pagesBefore, 'Save to Library must stay in the same tab');
  const editorText = await library.locator('#teaching-library-description').innerText();
  assert.ok(editorText.includes(publicNote), 'Library editor must receive the public feedback note');
  assert.ok(!editorText.includes(privateNote), 'Library editor must NEVER receive private instructor notes');
  const acceptDialog = d => d.accept();
  page.on('dialog', acceptDialog);
  try {
    await library.locator('#teaching-library-close').click();
    await library.waitFor({state: 'hidden'});

    // Second open + close via Escape
    await saveToLibraryBtn.click();
    await library.waitFor({state: 'visible'});
    await page.keyboard.press('Escape');
    await library.waitFor({state: 'hidden'});
  } finally {
    page.off('dialog', acceptDialog);
  }

  // Third open + Save
  await saveToLibraryBtn.click();
  await library.waitFor({state: 'visible'});
  await library.locator('#teaching-library-title').fill('NAV-3 Saved Response');
  await library.locator('#teaching-library-save').click();
  await library.locator('[data-entry-id]').waitFor({timeout: 30000});
  await library.locator('#teaching-library-close').click();
  await library.waitFor({state: 'hidden'});

  // Fresh server readback via Teacher Response Library workspace-metadata API
  const workspaceMeta = await jsonResponse(context, '/api/teacher/workspace-metadata');
  const saved = (workspaceMeta.state?.library || []).find(entry => entry.title === 'NAV-3 Saved Response');
  assert.ok(saved, 'Saved response must persist in fresh Teacher Response Library readback');
  assert.ok(saved.asset_id, 'Saved response must retain the media asset ID');
  assert.ok(JSON.stringify(saved.rich_description || saved.description).includes(publicNote), 'Persisted entry must keep public note');
  assert.ok(!JSON.stringify(saved).includes(privateNote), 'Persisted entry must exclude private note');

  phase('3. Verify Evaluation context stayed intact with no implicit publish.',
    'Public and private notes, Add from Library control, and URL remain intact; student sees no published feedback.');
  assert.equal(page.url(), originUrl);
  assert.equal(await field('feedback-note').inputValue(), publicNote);
  assert.equal(await field('private-note').inputValue(), privateNote);
  assert.equal(await field('editor-library').isEnabled(), true, 'Add from Library must remain usable');
  assert.deepEqual(await room.feedback(room.student), [], 'Save to Library must not implicitly publish feedback');
});

test('NAV-4: Real Student Access dialog guards in-flight removal against Close/Escape, surfaces 503 error, reopens cleanly, and retries once (#630)', {timeout: 120000}, async t => {
  phase('1. Open Student Access in Classes and fail the first member removal with 503.',
    'Dialog resists header Close, footer Close, and Escape while removal is in flight, shows error on failure, and retries once cleanly.');
  const room = await classroom(t);
  const {page} = room.teacher;
  page.setDefaultTimeout(45000);

  let deleteAttempts = 0;
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/api/classes-data/teacher/classes/' + room.ids.classId + '/members', async route => {
    if (route.request().method() !== 'DELETE') return route.continue();
    deleteAttempts += 1;
    if (deleteAttempts === 1) {
      held.resolve();
      await release.promise;
      return route.fulfill({status: 503, json: {error: 'Temporary NAV-4 removal outage'}});
    }
    return route.continue();
  });

  const launch = classRow(page, room.ids.classId).locator('.classes-access-trigger');
  const dialog = page.locator('dialog[open]').filter({has: page.locator('[data-granted-list]')});
  await launch.click();
  const removeBtn = dialog.locator('[data-granted-list] [data-action]').first();
  await removeBtn.waitFor({state: 'visible'});
  await removeBtn.click();
  await page.locator('dialog[open] [data-confirm-ok]').click();
  await held.promise;

  // While removal is in flight, Close and Escape must not dismiss the dialog
  if (await dialog.locator('[data-close]').isEnabled()) await dialog.locator('[data-close]').click();
  if (await dialog.locator('[data-footer-close]').isEnabled()) await dialog.locator('[data-footer-close]').click();
  await page.keyboard.press('Escape');
  assert.equal(await dialog.isVisible(), true, 'Student Access dialog must resist dismissal while removal is in flight');

  release.resolve();
  await dialog.getByText(/Temporary NAV-4 removal outage|could not|failed/i).waitFor({state: 'visible'});
  // Dismiss cleanly after failure, reopen cleanly, and verify retry removes the member once
  await dialog.locator('[data-footer-close]').click();
  await dialog.waitFor({state: 'hidden'});
  await launch.click();
  const retryRemove = dialog.locator('[data-granted-list] [data-action]').first();
  await retryRemove.waitFor({state: 'visible'});
  await retryRemove.click();
  await page.locator('dialog[open] [data-confirm-ok]').click();
  await dialog.locator('[data-denied-list] [data-action]').first().waitFor({state: 'visible'});
  assert.equal(deleteAttempts, 2, 'Exactly one failed DELETE and one clean retry should occur');
  await dialog.locator('[data-close]').click();
  await dialog.waitFor({state: 'hidden'});
});

test('NAV-5: Navigating Back while local durable save is pending preserves other item and syncs once on reconnect (#630)', {timeout: 120000}, async t => {
  phase('1. Create two lessons, edit Lesson A offline, and navigate Back to Classes.',
    'Pending local save does not block browsing Lesson B; reconnecting commits Lesson A once.');
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const {page, context} = teacher;
  page.setDefaultTimeout(45000);
  const ids = await createClassContent(page, {className: 'NAV5 Class', unitName: 'NAV5 Unit', kind: 'lesson', itemName: 'Pending Lesson A'});
  await addClassChild(page, classRow(page, ids.unitId), 'lesson', 'Unaffected Lesson B');

  // Open Lesson A, go offline, add a text instruction so local durable save is pending
  await page.locator('#class-search').fill('Pending Lesson A');
  const launchA = contentRow(page, ids.itemId).locator('.classes-edit-in-studio');
  await launchA.click();
  const authoring = page.locator('[data-authoring]');
  await authoring.waitFor({state: 'visible'});
  await context.setOffline(true);
  await authoring.locator('[data-add-instruction]:visible').click();
  await authoring.locator('[data-authoring-editor] [contenteditable="true"]').fill('NAV-5 offline instruction');
  await authoring.locator('[data-authoring-editor] [data-submit]').click();
  await authoring.locator('[data-comments]').getByText('NAV-5 offline instruction').waitFor({state: 'visible'});

  // Navigate Back while offline
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  // Browse other item while offline
  await page.locator('#class-search').fill('Unaffected Lesson B');
  await page.getByText('Unaffected Lesson B').waitFor({state: 'visible'});

  // Reconnect and reload
  await context.setOffline(false);
  await page.waitForFunction(() => document.querySelector('#save')?.disabled === false || document.body.textContent?.includes('All changes saved'), {timeout: 30000});
  if (await page.locator('#save').isEnabled()) await page.locator('#save').click();
  await page.getByText('All changes saved', {exact: true}).waitFor({timeout: 60000});

  const savedItems = await items({teacher, ids});
  const itemA = savedItems.find(entry => entry.id === ids.itemId);
  const itemB = savedItems.find(entry => entry.title === 'Unaffected Lesson B');
  assert.ok(itemA, 'Lesson A must exist after reconnect');
  assert.ok(itemB, 'Lesson B must exist after reconnect');
  const nav5Comments = (itemA.comments || []).filter(c => JSON.stringify(c).includes('NAV-5 offline instruction'));
  assert.equal(nav5Comments.length, 1, 'Lesson A must receive exactly one write for the pending offline instruction');
  assert.equal((itemB.comments || []).length, 0, 'Lesson B must remain completely unaffected');
});
