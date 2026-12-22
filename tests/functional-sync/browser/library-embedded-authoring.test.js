import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';

async function acceptPrompt(page, trigger, text) {
  const dialogPromise = page.waitForEvent('dialog');
  const clickPromise = trigger.click();
  const dialog = await dialogPromise;
  await dialog.accept(text);
  await clickPromise;
}

async function waitLibraryReady(page) {
  await page.locator('#teaching-library-host [data-manager-note]').waitFor();
  await page.waitForFunction(() => document.querySelector('#teaching-library-host [data-manager-note]')?.textContent.includes('Create or expand'));
  await page.waitForFunction(() => {
    const btn = document.querySelector('#teaching-library-host [data-refresh]');
    return Boolean(btn && !btn.disabled);
  });
}

async function waitEntrySynced(page, blobType, expectedCount) {
  await page.waitForFunction(async ({t, count}) => {
    const res = await fetch('/api/classes-data/teacher/library/revisions?type=' + encodeURIComponent(t));
    return res.ok && (await res.json()).entries.length >= count;
  }, {t: blobType, count: expectedCount});
}

async function editAndVerifyAuthoring({page, context, editButton, label, instructionText, expectedBreadcrumb, expectedBackLabel}) {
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
    await authoring.getByRole('button', {name: '+ Add instruction'}).click();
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

async function verifyReadOnlyReader({context, url, entryTitle, rootLabel}) {
  const reader = await context.newPage();
  await reader.goto(url);
  await reader.waitForFunction(() => document.querySelector('[data-manager-note]')?.textContent.includes('Read-only tab'));
  await reader.getByText(entryTitle, {exact: true}).first().waitFor();
  await reader.getByText(entryTitle, {exact: true}).first().click();

  assert.equal(await reader.locator('.teaching-library-toolbar[data-read-only]').count(), 1, `${rootLabel}: read-only toolbar must be marked data-read-only`);
  assert.equal(await reader.getByRole('button', {name: 'Edit in Studio', exact: true}).count(), 0, `${rootLabel}: read-only tab must reserve Edit in Studio for editable mode`);
  const readerViewButtons = reader.getByRole('button', {name: 'View in Studio', exact: true});
  const count = await readerViewButtons.count();
  assert.ok(count >= 1, `${rootLabel}: read-only tab must keep View in Studio visible`);
  for (let i = 0; i < count; i++) {
    assert.equal(await readerViewButtons.nth(i).isEnabled(), true, `${rootLabel}: View in Studio must stay enabled in read-only tab`);
  }
  assert.equal(await reader.locator('article button:not([data-studio-open]):not([disabled]):not([hidden])').count(), 0, `${rootLabel}: non-Studio edit controls must stay disabled`);

  // Clicking View in Studio opens read-only Studio and returns cleanly; browsing/search continues working.
  await readerViewButtons.first().click();
  const roAuthoring = reader.locator('section[data-authoring]');
  await roAuthoring.waitFor({state: 'visible'});
  assert.equal(await roAuthoring.locator('.authoring-header[data-read-only]').count(), 1, `${rootLabel}: read-only Studio header must be marked data-read-only`);
  await roAuthoring.locator('[data-authoring-back]').click();
  await roAuthoring.waitFor({state: 'hidden'});
  await reader.locator('[data-search]').fill('no-such-template-xyz');
  assert.equal(await reader.getByText(entryTitle, {exact: true}).count(), 0);
  await reader.locator('[data-search]').fill(entryTitle);
  await reader.getByText(entryTitle, {exact: true}).first().waitFor();
  await reader.close();
}

test('All four instructional Libraries use embedded Authoring, guard read-only tabs, preserve context, and retire direct Studio Library edit URLs', {timeout: 240000}, async t => {
  const {session} = await classroomBrowser(t);
  const {context, page} = await session('teacher');

  // 1. Direct Lesson Library root
  await page.goto('/library?type=lesson');
  await waitLibraryReady(page);
  await acceptPrompt(page, page.getByRole('button', {name: '+ Create lesson', exact: true}), 'Direct Lesson Root');
  await waitEntrySynced(page, 'lesson', 1);
  await page.getByText('Direct Lesson Root', {exact: true}).first().waitFor();
  const lessonEdit = page.getByRole('button', {name: 'Edit in Studio', exact: true});
  await lessonEdit.waitFor({state: 'visible'});

  // Preserve search and favorites filter across embedded Authoring round trip.
  await page.getByRole('button', {name: '☆ Favorite', exact: true}).click();
  await waitLibraryReady(page);
  await page.getByRole('button', {name: 'Favorites only', exact: true}).click();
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
  assert.equal(await page.getByRole('button', {name: 'Favorites only', exact: true}).getAttribute('aria-pressed'), 'true');
  await verifyReadOnlyReader({context, url: '/library?type=lesson', entryTitle: 'Direct Lesson Root', rootLabel: 'Lesson Library'});

  // 2. Direct Assignment Library root
  await page.goto('/library?type=assignment');
  await waitLibraryReady(page);
  await acceptPrompt(page, page.getByRole('button', {name: '+ Create assignment', exact: true}), 'Direct Assignment Root');
  await waitEntrySynced(page, 'assignment', 1);
  await page.getByText('Direct Assignment Root', {exact: true}).first().waitFor();
  await editAndVerifyAuthoring({
    page,
    context,
    editButton: page.getByRole('button', {name: 'Edit in Studio', exact: true}),
    label: 'Assignment Library',
    instructionText: 'Direct assignment prompt saved inline.',
    expectedBreadcrumb: 'Direct Assignment Root',
    expectedBackLabel: '← Back to Assignment Library'
  });
  await verifyReadOnlyReader({context, url: '/library?type=assignment', entryTitle: 'Direct Assignment Root', rootLabel: 'Assignment Library'});

  // 3. Unit Library root with nested owned lesson, linked lesson (read-only), detached copy (editable), and picker return
  await page.goto('/library?type=unit');
  await waitLibraryReady(page);
  await acceptPrompt(page, page.getByRole('button', {name: '+ Create unit', exact: true}), 'Owned Unit Root');
  await waitEntrySynced(page, 'unit', 1);
  await page.getByText('Owned Unit Root', {exact: true}).first().waitFor();
  await acceptPrompt(page, page.getByRole('button', {name: '+ lesson', exact: true}), 'Unit Nested Lesson');
  await waitLibraryReady(page);
  await editAndVerifyAuthoring({
    page,
    context,
    editButton: page.getByRole('button', {name: 'Edit in Studio', exact: true}),
    label: 'Unit Library nested lesson',
    instructionText: 'Nested unit lesson prompt.',
    expectedBreadcrumb: 'Owned Unit Root / Unit Nested Lesson',
    expectedBackLabel: '← Back to Unit Library'
  });

  // Picker path must expose copy/link only (no Edit in Studio) and return cleanly to parent context.
  await page.getByRole('button', {name: 'Add lesson from Library', exact: true}).click();
  const picker = page.locator('dialog.unit-library-dialog');
  await picker.waitFor({state: 'visible'});
  assert.equal(await picker.getByRole('button', {name: 'Edit in Studio', exact: true}).count(), 0);
  await picker.getByRole('button', {name: 'Add as Link', exact: true}).click();
  await picker.waitFor({state: 'hidden'});
  await waitLibraryReady(page);
  await page.getByText('Direct Lesson Root · Linked', {exact: true}).waitFor();
  // Detach turns the linked occurrence into an independent copy that can be edited in embedded Authoring.
  await page.getByRole('button', {name: 'Detach', exact: true}).click();
  await waitLibraryReady(page);
  const detachedButtons = page.getByRole('button', {name: 'Edit in Studio', exact: true});
  assert.equal(await detachedButtons.count(), 2, 'Detached copy must be editable alongside owned nested lesson');
  await verifyReadOnlyReader({context, url: '/library?type=unit', entryTitle: 'Owned Unit Root', rootLabel: 'Unit Library'});

  // 4. Class Library root with nested unit and assignment
  await page.goto('/library?type=class');
  await waitLibraryReady(page);
  await acceptPrompt(page, page.getByRole('button', {name: '+ Create class', exact: true}), 'Owned Class Root');
  await waitEntrySynced(page, 'class', 1);
  await page.getByText('Owned Class Root', {exact: true}).first().waitFor();
  await acceptPrompt(page, page.getByRole('button', {name: '+ unit', exact: true}), 'Class Unit');
  await waitLibraryReady(page);
  await acceptPrompt(page, page.getByRole('button', {name: '+ assignment', exact: true}), 'Class Assignment');
  await waitLibraryReady(page);
  await editAndVerifyAuthoring({
    page,
    context,
    editButton: page.getByRole('button', {name: 'Edit in Studio', exact: true}),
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
  await page.getByRole('button', {name: 'Edit in Studio', exact: true}).click();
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
