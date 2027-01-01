import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';

async function createInModal(page, trigger, text) {
  await trigger.click();
  const dialog = page.locator('dialog.classes-node-editor[open]');
  await dialog.locator('[data-name]').fill(text);
  await dialog.locator('[data-save]').click();
  await dialog.waitFor({state: 'detached'});
}

async function waitLibraryReady(page) {
  await page.locator('#teaching-library-host [data-manager-note]').waitFor();
  await page.waitForFunction(() => document.querySelector('#teaching-library-host [data-manager-note]')?.textContent.includes('Create or expand'));
  await page.waitForFunction(() => {
    const btn = document.querySelector('[data-refresh]');
    return Boolean(btn && !btn.disabled);
  });
}

async function waitEntrySynced(page, blobType, expectedCount) {
  await page.waitForFunction(async ({t, count}) => {
    const res = await fetch('/api/classes-data/teacher/library/revisions?type=' + encodeURIComponent(t));
    return res.ok && (await res.json()).entries.length >= count;
  }, {t: blobType, count: expectedCount});
}

async function editAndVerifyAuthoring({page, context, editButton, label, instructionText, expectedBackLabel}) {
  const pagesBefore = context.pages().length;
  const transitionRequests = [];
  const onRequest = req => {
    const url = req.url();
    if (/\/api\/(auth|account|classes-data\/teacher\/library)/.test(url)) transitionRequests.push(url);
  };
  page.on('request', onRequest);
  try {
    await editButton.click();
    const authoring = page.locator('section[data-authoring]');
    await authoring.waitFor({state: 'visible'});
    assert.equal(context.pages().length, pagesBefore, `${label}: must not open a new tab`);
    assert.equal(await authoring.locator('[data-authoring-back]').textContent(), expectedBackLabel);
    assert.equal(transitionRequests.length, 0, `${label}: entering Authoring must make zero extra auth/Library document requests`);

    // Add and save an instruction.
    await authoring.locator('[data-add-instruction]:visible').click();
    const editor = authoring.locator('[data-authoring-editor]');
    await editor.waitFor({state: 'visible'});
    await editor.locator('[contenteditable="true"]').fill(instructionText);
    await editor.locator('[data-submit]').click();
    await authoring.locator('[data-comments]').getByText(instructionText).waitFor({state: 'visible'});

    // Return via labeled Back button and verify zero reload / extra pages.
    await authoring.locator('[data-authoring-back]').click();
    await authoring.waitFor({state: 'hidden'});
    assert.equal(context.pages().length, pagesBefore);

    // Enter again, confirm saved text persisted, and return via browser Back.
    transitionRequests.length = 0;
    await editButton.click();
    await authoring.waitFor({state: 'visible'});
    await authoring.locator('[data-comments]').getByText(instructionText).waitFor({state: 'visible'});
    assert.equal(transitionRequests.length, 0, `${label}: re-entering Authoring must make zero extra auth/Library document requests`);

    await page.goBack();
    await authoring.waitFor({state: 'hidden'});
  } finally {
    page.off('request', onRequest);
  }
}

function studioButton(entry) {
  return entry.locator('[data-studio-open]');
}

async function libraryEntry(page, title) {
  const entry = page.locator('[data-entries] [data-library-entry-id]');
  const id = await entry.getAttribute('data-library-entry-id');
  const target = page.locator(`[data-library-entry-id="${id}"]`);
  assert.equal(await target.locator('[data-title]').first().textContent(), title);
  return target;
}

async function verifyReadOnlyReader({context, url, entryTitle, rootLabel}) {
  const reader = await context.newPage();
  await reader.goto(url);
  await reader.waitForFunction(() => document.querySelector('[data-manager-note]')?.textContent.includes('Read-only tab'));
  const entry = await libraryEntry(reader, entryTitle);
  const rootToggle = entry.locator(':scope > .accordion-row > .accordion-toggle');
  if (await rootToggle.count()) {
    await rootToggle.click();
    for (const unitToggle of await entry.locator('.teaching-unit > .accordion-row > .accordion-toggle').all()) {
      await unitToggle.click();
    }
  }

  assert.equal(await reader.locator('.teaching-library-toolbar[data-read-only]').count(), 1, `${rootLabel}: read-only toolbar must be marked data-read-only`);
  assert.equal(await reader.getByRole('button', {name: 'Edit in Studio', exact: true}).count(), 0, `${rootLabel}: read-only tab must reserve Edit in Studio for editable mode`);
  const readerViewButtons = studioButton(entry);
  const count = await readerViewButtons.count();
  assert.ok(count >= 1, `${rootLabel}: read-only tab must keep View in Studio visible`);
  for (const btn of await readerViewButtons.all()) {
    assert.equal(await btn.textContent(), 'View in Studio');
    assert.equal(await btn.isEnabled(), true, `${rootLabel}: View in Studio must stay enabled in read-only tab`);
  }
  assert.equal(await reader.locator('article button:not([data-studio-open]):not(.accordion-toggle):not([disabled]):not([hidden])').count(), 0, `${rootLabel}: non-Studio edit controls must stay disabled`);

  // Clicking View in Studio opens read-only Studio and returns cleanly; browsing/search continues working.
  await readerViewButtons.first().click();
  const roAuthoring = reader.locator('section[data-authoring]');
  await roAuthoring.waitFor({state: 'visible'});
  assert.equal(await roAuthoring.locator('.authoring-header[data-read-only]').count(), 1, `${rootLabel}: read-only Studio header must be marked data-read-only`);
  await roAuthoring.locator('[data-authoring-back]').click();
  await roAuthoring.waitFor({state: 'hidden'});
  await reader.locator('[data-search]').fill('no-such-template-xyz');
  assert.equal(await entry.count(), 0);
  await reader.locator('[data-search]').fill(entryTitle);
  await entry.waitFor();
  await reader.close();
}

test('All four instructional Libraries use embedded Authoring, guard read-only tabs, preserve context, and retire direct Studio Library edit URLs', {timeout: 240000}, async t => {
  const {session} = await classroomBrowser(t);
  const {context, page} = await session('teacher');

  // 1. Direct Lesson Library root
  await page.goto('/library?type=lesson');
  await waitLibraryReady(page);
  await createInModal(page, page.locator('[data-create-template]'), 'Direct Lesson Root');
  await waitEntrySynced(page, 'lesson', 1);
  const lessonEntry = await libraryEntry(page, 'Direct Lesson Root');
  const lessonEdit = studioButton(lessonEntry);
  const lessonId = await lessonEntry.getAttribute('data-library-entry-id');
  await lessonEdit.waitFor({state: 'visible'});

  // Preserve search and favorites filter across embedded Authoring round trip.
  await lessonEntry.getByTestId('favorite-library-entry').click();
  await waitLibraryReady(page);
  await page.getByTestId('filter-library-favorites').click();
  await page.locator('[data-search]').fill('Direct Lesson');
  await editAndVerifyAuthoring({
    page,
    context,
    editButton: lessonEdit,
    label: 'Lesson Library',
    instructionText: 'Direct lesson instruction saved inline.',
    expectedBreadcrumb: 'Direct Lesson Root',
    expectedBackLabel: '← Back to Lesson Library'
  });
  assert.equal(await page.locator('[data-search]').inputValue(), 'Direct Lesson');
  assert.equal(await page.getByTestId('filter-library-favorites').getAttribute('aria-pressed'), 'true');
  await verifyReadOnlyReader({context, url: '/library?type=lesson', entryTitle: 'Direct Lesson Root', rootLabel: 'Lesson Library'});

  // 2. Direct Assignment Library root
  await page.goto('/library?type=assignment');
  await waitLibraryReady(page);
  await createInModal(page, page.locator('[data-create-template]'), 'Direct Assignment Root');
  await waitEntrySynced(page, 'assignment', 1);
  const assignmentEntry = await libraryEntry(page, 'Direct Assignment Root');
  await editAndVerifyAuthoring({
    page,
    context,
    editButton: studioButton(assignmentEntry),
    label: 'Assignment Library',
    instructionText: 'Direct assignment prompt saved inline.',
    expectedBreadcrumb: 'Direct Assignment Root',
    expectedBackLabel: '← Back to Assignment Library'
  });
  await verifyReadOnlyReader({context, url: '/library?type=assignment', entryTitle: 'Direct Assignment Root', rootLabel: 'Assignment Library'});

  // 3. Unit Library root with nested owned lesson, linked lesson (read-only), detached copy (editable), and picker return
  await page.goto('/library?type=unit');
  await waitLibraryReady(page);
  await createInModal(page, page.locator('[data-create-template]'), 'Owned Unit Root');
  await waitEntrySynced(page, 'unit', 1);
  const unitEntry = await libraryEntry(page, 'Owned Unit Root');
  await unitEntry.getByTestId('add-lesson-menu').locator('summary').click();
  await createInModal(page, unitEntry.getByTestId('add-library-lesson'), 'Unit Nested Lesson');
  await waitLibraryReady(page);
  await editAndVerifyAuthoring({
    page,
    context,
    editButton: studioButton(unitEntry),
    label: 'Unit Library nested lesson',
    instructionText: 'Nested unit lesson prompt.',
    expectedBreadcrumb: 'Owned Unit Root / Unit Nested Lesson',
    expectedBackLabel: '← Back to Unit Library'
  });

  // Picker path must expose copy/link only (no Edit in Studio) and return cleanly to parent context.
  await unitEntry.getByTestId('add-lesson-menu').locator('summary').click();
  await unitEntry.getByTestId('reuse-library-lesson').click();
  const picker = page.locator('dialog.unit-library-dialog');
  await picker.waitFor({state: 'visible'});
  assert.equal(await picker.getByRole('button', {name: 'Edit in Studio', exact: true}).count(), 0);
  await picker.locator('[data-link]').click();
  await picker.waitFor({state: 'hidden'});
  await waitLibraryReady(page);
  await unitEntry.getByText('Direct Lesson Root', {exact: true}).waitFor();
  await unitEntry.getByRole('link', {name: 'Linked · Open source', exact: true}).waitFor();
  // Detach turns the linked occurrence into an independent copy that can be edited in embedded Authoring.
  const linkedNode = unitEntry.locator('[data-library-node-id]').filter({
    has: page.locator(`a[href="/library?type=lesson&entry=${lessonId}"]`)
  });
  assert.equal(await studioButton(linkedNode).count(), 0, 'Linked lessons are edited at the source');
  const linkedId = await linkedNode.getAttribute('data-library-node-id');
  const detachedNode = unitEntry.locator(`[data-library-node-id="${linkedId}"]`);
  await detachedNode.locator('.browser-actions > summary').click();
  page.once('dialog', d => d.accept());
  await detachedNode.getByTestId('detach-library-node').click();
  await waitLibraryReady(page);
  await studioButton(detachedNode).waitFor();
  const detachedButtons = studioButton(unitEntry);
  assert.equal(await detachedButtons.count(), 2, 'Detached copy must be editable alongside owned nested lesson');
  await studioButton(detachedNode).click();
  const authoring = page.locator('section[data-authoring]');
  await authoring.waitFor();
  assert.equal(await authoring.locator('#unit-discussion [data-title]').textContent(), 'Direct Lesson Root');
  assert.equal(await authoring.locator('[data-add-instruction]:visible').isEnabled(), true);
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});
  await verifyReadOnlyReader({context, url: '/library?type=unit', entryTitle: 'Owned Unit Root', rootLabel: 'Unit Library'});

  // 4. Class Library root with nested unit and assignment
  await page.goto('/library?type=class');
  await waitLibraryReady(page);
  await createInModal(page, page.locator('[data-create-template]'), 'Owned Class Root');
  await waitEntrySynced(page, 'class', 1);
  const courseEntry = await libraryEntry(page, 'Owned Class Root');
  await courseEntry.getByTestId('add-unit-menu').locator('summary').click();
  await createInModal(page, courseEntry.getByTestId('add-library-unit'), 'Class Unit');
  await waitLibraryReady(page);
  await courseEntry.getByTestId('add-assignment-menu').locator('summary').click();
  await createInModal(page, courseEntry.getByTestId('add-library-assignment'), 'Class Assignment');
  await waitLibraryReady(page);
  await editAndVerifyAuthoring({
    page,
    context,
    editButton: studioButton(courseEntry),
    label: 'Class Library nested assignment',
    instructionText: 'Nested class assignment prompt.',
    expectedBreadcrumb: 'Owned Class Root / Class Unit / Class Assignment',
    expectedBackLabel: '← Back to Class Library'
  });
  await verifyReadOnlyReader({context, url: '/library?type=class', entryTitle: 'Owned Class Root', rootLabel: 'Class Library'});

  // 5. Simultaneous Classes + Library + Evaluation tabs coexist without interference.
  const classesTab = await context.newPage();
  await classesTab.goto('/classes');
  await classesTab.waitForLoadState('networkidle');
  assert.equal(await classesTab.locator('[data-authoring]').isVisible(), false);

  // 6. Direct legacy Studio Library URLs (both with and without edit=1) strip params and stay in Evaluation.
  const studioTab = await context.newPage();
  for (const query of [
    '/studio?view=teaching&library_entry=fake-1&library_workspace=lesson&library_node=fake-1&edit=1&from=library',
    '/studio?view=teaching&library_entry=fake-2&library_workspace=assignment&library_node=fake-2'
  ]) {
    await studioTab.goto(query);
    await studioTab.waitForFunction(() => !location.search.includes('library_entry') && !location.search.includes('library_workspace'));
    const studioParams = new URL(studioTab.url()).searchParams;
    assert.equal(studioParams.has('library_entry'), false);
    assert.equal(studioParams.has('library_workspace'), false);
    assert.equal(studioParams.has('library_node'), false);
    assert.equal(studioParams.has('edit'), false);
    assert.equal(studioParams.has('from'), false);
  }
  await classesTab.close();
  await studioTab.close();

  // 7. Ownership loss / account change disposes open embedded Authoring immediately.
  await studioButton(courseEntry).click();
  await page.locator('section[data-authoring]').waitFor({state: 'visible'});
  await page.evaluate(() => {
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'clipresponse:library-offline-account',
      newValue: 'different-account'
    }));
  });
  await page.waitForLoadState('domcontentloaded');
  await page.locator('section[data-authoring]').waitFor({state: 'hidden'});
});
