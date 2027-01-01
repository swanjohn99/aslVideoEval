import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {classRow, contentRow, createClassContent} from '../../classroom-functional/support.mjs';

function phase(step, action, lookFor) {
  if (process.env.ASL_BROWSER_VERBOSE !== '1') return;
  console.log(`[library-lifecycle-e2e] Step ${step} — ${action}`);
  console.log(`[library-lifecycle-e2e]   Look for: ${lookFor}`);
}

async function gotoReady(page, url) {
  await page.goto(url, {timeout: 45000});
}

async function waitInstructionalReady(page) {
  await page.locator('[data-refresh]:enabled').waitFor({state: 'attached'});
  await page.locator('[data-create-template]').waitFor({state: 'visible'});
}

async function waitServerLibraryEntries(page, blobType, predicate, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const ok = await page.evaluate(async ({type, expected}) => {
      const res = await fetch('/api/classes-data/teacher/library/revisions?type=' + encodeURIComponent(type));
      if (!res.ok) return false;
      const {entries} = await res.json();
      if (typeof expected === 'number') return entries.length === expected;
      return entries.length >= expected.min;
    }, {type: blobType, expected: predicate});
    if (ok) return;
    await page.waitForTimeout(150);
  }
  throw Error(`Timed out waiting for ${blobType} server library entries (${JSON.stringify(predicate)})`);
}

async function readServerLibrary(page, blobType) {
  return page.evaluate(async type => {
    const {decodeLibraryEntry} = await import('/classes-data/workspace-compression-worker.js');
    const manifest = await fetch('/api/classes-data/teacher/library/revisions?type=' + encodeURIComponent(type));
    if (!manifest.ok) throw Error('Library manifest failed: ' + manifest.status);
    const {entries} = await manifest.json();
    return Promise.all(entries.map(async row => {
      const res = await fetch('/api/classes-data/teacher/library/' + encodeURIComponent(row.entry_id));
      if (!res.ok) throw Error('Library entry failed: ' + res.status);
      const doc = await decodeLibraryEntry(new Uint8Array(await res.arrayBuffer()));
      return {id: doc.id, title: doc.title, favorite: Boolean(doc.favorite), tags: doc.tags || [], revision: row.revision};
    }));
  }, blobType);
}

test('LIB-1: Instructional Libraries support standalone CRUD, favorites/search, duplicate, delete and read-only isolation', {timeout: 240000}, async t => {
  const {session} = await classroomBrowser(t);
  const {context, page} = await session('teacher');
  const types = [
    {route: 'class', blobType: 'class', label: 'Class Library'},
    {route: 'unit', blobType: 'unit', label: 'Unit Library'},
    {route: 'lesson', blobType: 'lesson', label: 'Lesson Library'},
    {route: 'assignment', blobType: 'assignment', label: 'Assignment Library'},
  ];

  for (let i = 0; i < types.length; i++) {
    const {route, blobType, label} = types[i];
    const baseTitle = `Starter ${route} 632`;
    const renamedTitle = `Renamed ${route} 632`;
    const copyTitle = `${renamedTitle} copy`;

    phase(`${i + 1}a`, `Open ${label}, cancel creating an entry, then create "${baseTitle}".`,
      `No entry appears after Cancel; "${baseTitle}" appears and syncs after Save.`);
    await gotoReady(page, '/library?type=' + route);
    await waitInstructionalReady(page);

    await page.locator('[data-create-template]').click();
    let dialog = page.locator('dialog.classes-node-editor[open]');
    await dialog.waitFor({state: 'visible'});
    await dialog.locator('[data-name]').fill('Canceled ' + route);
    page.once('dialog', d => d.accept());
    await dialog.locator('[data-cancel]').click();
    await dialog.waitFor({state: 'detached'});
    assert.equal(await page.locator('[data-library-entry-id]').count(), 0, `${label}: canceled create must not persist`);

    await page.locator('[data-create-template]').click();
    dialog = page.locator('dialog.classes-node-editor[open]');
    await dialog.locator('[data-name]').fill(baseTitle);
    await dialog.locator('[data-save]').click();
    await dialog.waitFor({state: 'detached'});
    await waitServerLibraryEntries(page, blobType, 1);

    const card = page.locator('[data-library-entry-id]').first();
    await card.waitFor({state: 'visible'});
    const entryId = await card.getAttribute('data-library-entry-id');
    assert.ok(entryId, `${label}: created entry has stable ID`);

    phase(`${i + 1}b`, `Cancel renaming "${baseTitle}", then rename it to "${renamedTitle}", favorite it, and test filters.`,
      `Original title stays after Cancel; "${renamedTitle}" appears after Save and matches Favorites + Search.`);
    await card.locator('[data-rename]').click();
    dialog = page.locator('dialog.classes-node-editor[open]');
    await dialog.locator('[data-name]').fill('Aborted rename');
    page.once('dialog', d => d.accept());
    await dialog.locator('[data-cancel]').click();
    await dialog.waitFor({state: 'detached'});
    assert.equal(await card.locator('[data-title]').first().textContent(), baseTitle);

    await card.locator('[data-rename]').click();
    dialog = page.locator('dialog.classes-node-editor[open]');
    await dialog.locator('[data-name]').fill(renamedTitle);
    await dialog.locator('[data-save]').click();
    await dialog.waitFor({state: 'detached'});
    await page.waitForFunction(
      ({id, expected}) => document.querySelector(`[data-library-entry-id="${id}"] [data-title]`)?.textContent === expected,
      {id: entryId, expected: renamedTitle}
    );

    const expandedToggle = card.locator('[data-class-focus-key][aria-expanded="true"]').first();
    if (await expandedToggle.count()) await expandedToggle.click();
    await card.getByTestId('favorite-library-entry').click();
    await page.locator('[data-refresh]:enabled').waitFor({state: 'attached'});
    await page.getByTestId('filter-library-favorites').click();
    await page.locator(`[data-library-entry-id="${entryId}"]`).waitFor({state: 'visible'});
    assert.equal(await page.locator(`[data-library-entry-id="${entryId}"]`).count(), 1);
    await page.locator('[data-search]').fill('no-such-match-632');
    assert.equal(await page.locator('[data-library-entry-id]').count(), 0);
    await page.locator('[data-search]').fill(renamedTitle);
    assert.equal(await page.locator(`[data-library-entry-id="${entryId}"]`).count(), 1);
    await page.locator('[data-search]').fill('');
    await page.getByTestId('filter-library-favorites').click();

    phase(`${i + 1}c`, `Duplicate "${renamedTitle}", cancel deleting the original, then confirm deleting the original.`,
      `Two distinct cards exist after Copy; original stays after Cancel delete and disappears after Confirm delete.`);
    await page.locator('[data-refresh]:enabled').waitFor({state: 'attached'});
    await card.locator('.browser-actions > summary').click();
    await card.locator('.browser-actions .row-menu-options button').filter({hasText: /^Copy /}).first().click();
    await waitServerLibraryEntries(page, blobType, 2);
    await page.waitForFunction(() => document.querySelectorAll('[data-library-entry-id]').length === 2);
    assert.equal(await page.locator('[data-library-entry-id]').count(), 2);

    const originalCard = page.locator(`[data-library-entry-id="${entryId}"]`);
    const openMenu = async () => {
      const details = originalCard.locator('.browser-actions').first();
      if (!(await details.evaluate(el => el.open))) await details.locator('> summary').click();
    };
    await openMenu();
    const cancelDeleteDialog = new Promise(resolve => page.once('dialog', async d => { await d.dismiss(); resolve(); }));
    await originalCard.locator('[data-delete]').click();
    await cancelDeleteDialog;
    await page.locator('[data-refresh]:enabled').waitFor({state: 'attached'});
    assert.equal(await page.locator(`[data-library-entry-id="${entryId}"]`).count(), 1, `${label}: canceled delete keeps entry`);

    await openMenu();
    const confirmDeleteDialog = new Promise(resolve => page.once('dialog', async d => { await d.accept(); resolve(); }));
    await originalCard.locator('[data-delete]').click();
    await confirmDeleteDialog;
    await waitServerLibraryEntries(page, blobType, 1);
    await originalCard.waitFor({state: 'detached'});
    assert.equal(await page.locator(`[data-library-entry-id="${entryId}"]`).count(), 0, `${label}: confirmed delete removes entry`);

    const reader = await context.newPage();
    await gotoReady(reader, '/library?type=' + route);
    await reader.locator('[data-refresh]:enabled').waitFor({state: 'attached'});
    assert.equal(await reader.locator('[data-create-template]').isDisabled(), true, `${label}: second tab must be read-only`);
    assert.equal(await reader.locator('[data-library-entry-id]').count(), 1);
    await reader.close();

    const persisted = await readServerLibrary(page, blobType);
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].title, copyTitle);
    assert.notEqual(persisted[0].id, entryId);
    assert.equal(persisted[0].favorite, true);
  }

  phase('5', 'Reopen each instructional Library in a fresh browser session.',
    'Each Library shows only its persisted duplicated favorite entry.');
  const fresh = await session('teacher');
  for (const {route} of types) {
    await gotoReady(fresh.page, '/library?type=' + route);
    await waitInstructionalReady(fresh.page);
    const cards = fresh.page.locator('[data-library-entry-id]');
    assert.equal(await cards.count(), 1, `${route}: fresh session has exactly 1 persisted entry`);
    assert.equal(await cards.first().locator('[data-title]').first().textContent(), `Renamed ${route} 632 copy`);
  }
});

test('LIB-1: Standalone Teacher Response Library supports create, cancel/save edit, favorite, search, duplicate, delete and fresh-session persistence', {timeout: 120000}, async t => {
  const {session} = await classroomBrowser(t);
  const {page} = await session('teacher');

  phase('1', 'Open standalone Teacher Feedback Library and create a new entry.',
    'The entry appears in the list after Save.');
  await gotoReady(page, '/library?type=feedback');
  await waitInstructionalReady(page);
  await page.locator('[data-create-template]').click();
  await page.getByTestId('response-editor-title').fill('Handshape check 632');
  await page.getByTestId('response-editor-description').fill('Keep your wrist relaxed and fingers clear.');
  await page.getByTestId('response-editor-save').click();
  await waitServerLibraryEntries(page, 'response', 1);
  const card = page.locator('[data-library-entry-id]').first();
  await card.waitFor({state: 'visible'});
  const entryId = await card.getAttribute('data-library-entry-id');
  assert.ok(entryId);

  phase('2', 'Edit the response entry, cancel the edit, then save a renamed title and toggle favorite.',
    'Canceled edit keeps the original title; saved edit and favorite filter work.');
  const target = page.locator(`[data-library-entry-id="${entryId}"]`);
  await target.getByTestId('toggle-response-editor').click();
  await page.getByTestId('response-editor-title').fill('Canceled response title');
  page.once('dialog', d => d.accept());
  await page.getByTestId('response-editor-cancel').click();
  assert.equal(await target.locator('[data-title]').first().textContent(), 'Handshape check 632');

  await target.getByTestId('toggle-response-editor').click();
  await page.getByTestId('response-editor-title').fill('Handshape check revised');
  await page.getByTestId('response-editor-save').click();
  await page.waitForFunction(
    id => document.querySelector(`[data-library-entry-id="${id}"] [data-title]`)?.textContent === 'Handshape check revised',
    entryId
  );

  await target.getByTestId('favorite-library-entry').click();
  await target.locator('[data-testid="favorite-library-entry"][aria-pressed="true"]').waitFor();
  await page.getByTestId('filter-library-favorites').click();
  await page.locator(`[data-library-entry-id="${entryId}"]`).waitFor({state: 'visible'});
  assert.equal(await page.locator(`[data-library-entry-id="${entryId}"]`).count(), 1);
  await page.locator('[data-search]').fill('nonexistent-632');
  assert.equal(await page.locator('[data-library-entry-id]').count(), 0);
  await page.locator('[data-search]').fill('');
  await page.getByTestId('filter-library-favorites').click();

  phase('3', 'Duplicate the entry, cancel delete on the original, then confirm delete.',
    'Only the duplicate survives and persists after opening a fresh session.');
  await page.locator('[data-refresh]:enabled').waitFor({state: 'attached'});
  await target.locator('.browser-actions > summary').click();
  await target.locator('.browser-actions .row-menu-options button').filter({hasText: /^Copy /}).first().click();
  await waitServerLibraryEntries(page, 'response', 2);
  await page.waitForFunction(() => document.querySelectorAll('[data-library-entry-id]').length === 2);

  const openMenu = async () => {
    const details = target.locator('.browser-actions').first();
    if (!(await details.evaluate(el => el.open))) await details.locator('> summary').click();
  };
  await openMenu();
  const cancelDelete = new Promise(resolve => page.once('dialog', async d => { await d.dismiss(); resolve(); }));
  await target.locator('[data-delete]').click();
  await cancelDelete;
  await page.locator('[data-refresh]:enabled').waitFor({state: 'attached'});
  assert.equal(await page.locator(`[data-library-entry-id="${entryId}"]`).count(), 1);

  await openMenu();
  const confirmDelete = new Promise(resolve => page.once('dialog', async d => { await d.accept(); resolve(); }));
  await target.locator('[data-delete]').click();
  await confirmDelete;
  await waitServerLibraryEntries(page, 'response', 1);
  await target.waitFor({state: 'detached'});
  assert.equal(await page.locator('[data-library-entry-id]').count(), 1);

  const fresh = await session('teacher');
  await gotoReady(fresh.page, '/library?type=feedback');
  await waitInstructionalReady(fresh.page);
  await fresh.page.locator('[data-library-entry-id]').first().waitFor({state: 'visible'});
  assert.equal(await fresh.page.locator('[data-library-entry-id]').count(), 1);
  assert.match(await fresh.page.locator('[data-library-entry-id]').first().locator('[data-title]').first().textContent(), /Handshape check revised/);
});

test('LIB-2: Classes Link, Copy, source update propagation and Detach keep linked and independent nodes accurate across reload', {timeout: 180000}, async t => {
  const {session} = await classroomBrowser(t);
  const {context, page} = await session('teacher');

  phase('1', 'Create a source assignment in Assignment Library.',
    'The source assignment is saved and ready for Link and Copy.');
  const libPage = await context.newPage();
  await gotoReady(libPage, '/library?type=assignment');
  await waitInstructionalReady(libPage);
  await libPage.locator('[data-create-template]').click();
  let dialog = libPage.locator('dialog.classes-node-editor[open]');
  await dialog.locator('[data-name]').fill('Shared Fingerspelling v1');
  await dialog.locator('[data-save]').click();
  await dialog.waitFor({state: 'detached'});
  await waitServerLibraryEntries(libPage, 'assignment', 1);
  const libEntryId = await libPage.locator('[data-library-entry-id]').first().getAttribute('data-library-entry-id');

  phase('2', 'In Classes, add the Library assignment twice: once as Link and once as Copy.',
    'Linked item displays the linked-source badge; copied item is independent without a link badge.');
  const {classId, unitId} = await createClassContent(page, {
    className: 'ASL 201', unitName: 'Week 1', kind: 'lesson', itemName: 'Warmup'
  });
  const unit = classRow(page, unitId);
  const addFromLibrary = async mode => {
    await unit.getByTestId('add-assignment-menu').locator('summary').click();
    await page.locator('.hierarchy-add-menu[open] .row-menu-options button').last().click();
    const picker = page.locator('dialog.unit-library-dialog[open]');
    await picker.waitFor({state: 'visible'});
    await picker.locator(`[data-${mode}]`).first().click();
    await picker.waitFor({state: 'detached'});
    await page.getByText('All changes saved', {exact: true}).waitFor({state: 'attached'});
  };
  await addFromLibrary('link');
  await addFromLibrary('copy');

  const panel = page.locator(`#unit-panel-${unitId}`);
  await page.waitForFunction(id => document.querySelectorAll(`#unit-panel-${id} [data-content-id]`).length === 3, unitId);
  const linkedRows = panel.locator('[data-content-id]:has([data-linked-source], a[href*="/library?type=assignment"])');
  assert.equal(await linkedRows.count(), 1, 'Exactly one item is linked');
  const linkedId = await linkedRows.first().getAttribute('data-content-id');
  const allIds = await panel.locator('[data-content-id]').evaluateAll(els => els.map(el => el.dataset.contentId));
  const copiedId = allIds.find(id => id !== linkedId && id !== allIds[0]);
  assert.ok(linkedId && copiedId && linkedId !== copiedId && linkedId !== libEntryId && copiedId !== libEntryId);

  phase('3', 'Rename the source assignment in Assignment Library to v2 and reload Classes.',
    'Linked item updates to v2; copied item remains at v1.');
  const libCard = libPage.locator(`[data-library-entry-id="${libEntryId}"]`);
  await libCard.locator('[data-rename]').click();
  dialog = libPage.locator('dialog.classes-node-editor[open]');
  await dialog.locator('[data-name]').fill('Shared Fingerspelling v2');
  await Promise.all([
    libPage.waitForResponse(r => r.request().method() === 'PUT' && r.url().includes('/api/classes-data/teacher/library/' + libEntryId)),
    dialog.locator('[data-save]').click()
  ]);
  await dialog.waitFor({state: 'detached'});

  await page.reload({timeout: 45000});
  await classRow(page, classId).locator('[data-class-focus-key]').click();
  await classRow(page, unitId).locator('[data-class-focus-key]').click();
  await contentRow(page, linkedId).waitFor({state: 'visible'});
  await page.waitForFunction(
    id => document.querySelector(`[data-content-id="${id}"] [data-title]`)?.textContent === 'Shared Fingerspelling v2',
    linkedId
  );
  assert.equal(await contentRow(page, copiedId).locator('[data-title]').textContent(), 'Shared Fingerspelling v1');

  phase('4', 'Detach the linked assignment in Classes, rename source to v3, and reload Classes.',
    'Detached item stays at v2 without a link badge while the Library source holds v3.');
  const linkedRow = contentRow(page, linkedId);
  await linkedRow.locator('.browser-actions > summary').click();
  page.once('dialog', d => d.accept());
  await linkedRow.locator('.browser-actions .row-menu-options button').filter({hasText: 'Detach'}).click();
  await page.waitForFunction(
    id => !document.querySelector(`[data-content-id="${id}"] a[href*="/library?type=assignment"]`),
    linkedId
  );
  await page.getByText('All changes saved', {exact: true}).waitFor({state: 'attached'});

  await libCard.locator('[data-rename]').click();
  dialog = libPage.locator('dialog.classes-node-editor[open]');
  await dialog.locator('[data-name]').fill('Shared Fingerspelling v3');
  await Promise.all([
    libPage.waitForResponse(r => r.request().method() === 'PUT' && r.url().includes('/api/classes-data/teacher/library/' + libEntryId)),
    dialog.locator('[data-save]').click()
  ]);
  await dialog.waitFor({state: 'detached'});

  await page.reload({timeout: 45000});
  await classRow(page, classId).locator('[data-class-focus-key]').click();
  await classRow(page, unitId).locator('[data-class-focus-key]').click();
  await contentRow(page, linkedId).waitFor({state: 'visible'});
  assert.equal(await contentRow(page, linkedId).locator('[data-title]').textContent(), 'Shared Fingerspelling v2');
  assert.equal(await contentRow(page, copiedId).locator('[data-title]').textContent(), 'Shared Fingerspelling v1');
  assert.equal(await contentRow(page, linkedId).locator('a[href*="/library?type=assignment"]').count(), 0);
  const [sourceEntry] = await readServerLibrary(libPage, 'assignment');
  assert.equal(sourceEntry.title, 'Shared Fingerspelling v3');
});
