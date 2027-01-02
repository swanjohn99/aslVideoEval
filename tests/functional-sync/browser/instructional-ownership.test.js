import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {createPublishedAssignment, studioPath} from '../../classroom-functional/support.mjs';

async function open(context, path) {
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(path);
  return page;
}

async function assignmentStorage(page, accountId) {
  return page.evaluate(async accountId => {
    const {libraryNamespace} = await import('/classes-data/library-workspace.js');
    const {createIndexedClassStorage} = await import('/classes-data/workspace-store.js');
    const namespace = libraryNamespace({accountId, type: 'assignment'});
    const storage = createIndexedClassStorage(namespace, indexedDB, {recordStore: 'libraryEntries'});
    try { return await storage.readAll(); }
    finally { storage.close(); }
  }, accountId);
}

async function expectEditors(page, accountId, types) {
  const owners = await page.evaluate(async ({accountId, types}) => {
    const {namespaceKey, teacherClassNamespace} = await import('/classes-data/workspace-store.js');
    const {libraryLockPrefix} = await import('/classes-data/library-workspace.js');
    const names = [
      'clipresponse:classes2:' + encodeURIComponent(namespaceKey(teacherClassNamespace({accountId}))),
      'clipresponse:active-app:v1:' + encodeURIComponent(accountId),
      ...types.map(type => libraryLockPrefix(type) + encodeURIComponent(accountId))
    ];
    const {held} = await navigator.locks.query();
    return names.map(name => held.filter(lock => lock.name === name && lock.mode === 'exclusive').map(lock => lock.clientId));
  }, {accountId, types});
  assert.deepEqual(owners.map(ids => ids.length), [1, 1, 1, 1, 1, 1]);
  assert.equal(new Set(owners.flat()).size, 6, 'each editor and Evaluation must own its own lock in a distinct tab');
}

test('Evaluation coexists with five editors and a reader recovers an offline deletion only after takeover',
  {timeout: 180000}, async t => {
    const {session} = await classroomBrowser(t, {offlineShells: true});
    const teacher = await session('teacher');
    const {context} = teacher;
    const ids = await createPublishedAssignment(teacher);
    const {user} = await (await context.request.get('/api/auth/status')).json();
    const evaluation = await open(context, studioPath(ids, 'teaching'));
    await evaluation.locator('#unit-discussion').waitFor();
    const types = ['class', 'unit', 'lesson', 'assignment'];
    const editors = new Map();
    for (const type of types) {
      const page = await open(context, '/library?type=' + type);
      await page.locator('[data-create-template]:enabled').waitFor();
      editors.set(type, page);
    }
    await expectEditors(evaluation, user.id, types);

    const editor = editors.get('assignment');
    const title = 'Independent assignment';
    await editor.locator('[data-create-template]').click();
    const createDialog = editor.locator('dialog.classes-node-editor[open]');
    await createDialog.locator('[data-name]').fill(title);
    await createDialog.locator('[data-save]').click();
    await createDialog.waitFor({state: 'detached'});
    await editor.locator('article [data-delete]').waitFor({state: 'attached'});
    const reader = await open(context, '/library?type=assignment');
    await reader.locator('[data-manager-note]').filter({hasText: 'Read-only tab'}).waitFor();
    await reader.getByText(title, {exact: true}).waitFor();
    await editor.evaluate(() => navigator.serviceWorker.register('/library-offline-sw.js', {scope: '/library'}).then(() => undefined));
    for (const page of [editor, reader]) {
      await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/library-offline-sw.js'));
    }
    const writes = [];
    reader.on('request', request => {
      if (['DELETE', 'PUT'].includes(request.method()) && request.url().includes('/teacher/library/')) {
        writes.push([request.method(), request.headers()['x-save-id']]);
      }
    });
    const evalWrites = [];
    evaluation.on('request', request => {
      if (['DELETE', 'PUT'].includes(request.method()) && request.url().includes('/teacher/library/')) {
        evalWrites.push([request.method(), request.headers()['x-save-id']]);
      }
    });
    await context.setOffline(true);
    editor.once('dialog', dialog => dialog.accept());
    await editor.locator('article .browser-actions > summary').click();
    await editor.locator('article [data-delete]').click();
    await editor.getByText('Saved locally; sync pending.', {exact: true}).waitFor();
    const pending = await assignmentStorage(reader, user.id);
    const [record] = Object.values(pending.classes);
    assert.equal(record.outbox.deleted, true);
    assert.ok(record.outbox.save_id);
    await reader.reload();
    await reader.locator('[data-manager-note]').filter({hasText: 'Read-only tab'}).waitFor();
    await reader.locator('.teaching-menu > summary').click();
    await reader.locator('[data-refresh]:enabled').waitFor();
    await reader.locator('.teaching-menu > summary').click();
    assert.equal(await reader.getByRole('button', {name: 'Edit in Studio', exact: true}).count(), 0);
    assert.equal(await reader.getByRole('button', {name: 'View in Studio', exact: true}).isEnabled(), true);
    assert.deepEqual(await assignmentStorage(reader, user.id), pending);

    await editor.close();
    const evalRecovered = evaluation.waitForResponse(response =>
      response.request().method() === 'DELETE' && response.url().includes('/teacher/library/') && response.ok());
    await context.setOffline(false);
    await evalRecovered;
    assert.deepEqual(writes, [], 'a reader must not flush after its editor closes');
    assert.deepEqual(evalWrites, [['DELETE', record.outbox.save_id]]);
    const refreshed = reader.waitForResponse(response =>
      response.url().includes('/teacher/library/revisions?type=assignment') && response.ok());
    await reader.locator('.teaching-menu > summary').click();
    await reader.locator('[data-refresh]').click();
    await refreshed;
    await reader.locator('[data-refresh]:enabled').waitFor({state: 'attached'});
    assert.deepEqual(writes, [], 'a reader must not flush on refresh');
    await reader.reload();
    await reader.locator('[data-create-template]:enabled').waitFor();
    assert.deepEqual((await assignmentStorage(reader, user.id)).classes, {});
    assert.equal(await reader.getByText(title, {exact: true}).count(), 0);
    await expectEditors(evaluation, user.id, types);
  });

test('switching synthetic identities isolates Classes ownership and saved drafts in one browser profile',
  {timeout: 90000}, async t => {
    const {session} = await classroomBrowser(t);
    const {context, page} = await session('teacher');
    await page.goto('/classes?view=teaching');
    const firstId = await page.locator('meta[name="classes-account"]').getAttribute('content');
    await page.locator('#add-class').click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('[data-name]').fill('Private first account');
    await dialog.locator('[data-save]').click();
    await dialog.waitFor({state: 'detached'});
    await page.getByText('All changes saved', {exact: true}).waitFor();
    const firstClass = page.getByRole('button', {name: 'Expand to show units for Private first account'});
    await firstClass.waitFor();

    const second = await open(context, '/__dev/login?as=another-teacher&view=teaching&onboarding=0&next=/classes');
    await second.locator('#add-class:enabled').waitFor();
    const secondId = await second.locator('meta[name="classes-account"]').getAttribute('content');
    assert.ok(firstId && secondId && firstId !== secondId);
    assert.equal(await second.locator('.class-accordion-row').count(), 0);

    // Account-change watcher immediately reloads the first tab into the new account as read-only,
    // releasing the previous account's lock and isolating its drafts.
    await page.locator('#notice').filter({hasText: 'Read-only tab'}).waitFor();
    assert.equal(await page.locator('meta[name="classes-account"]').getAttribute('content'), secondId);
    assert.equal(await page.locator('#add-class').isDisabled(), true);
    assert.equal(await firstClass.count(), 0, 'the new account must not see the previous teacher’s draft');
    const held = await page.evaluate(async () => (await navigator.locks.query()).held
      .filter(lock => lock.name.startsWith('clipresponse:classes2:')).map(lock => lock.name));
    assert.equal(held.length, 1);
    assert.ok(held[0].includes(encodeURIComponent(secondId)));
  });
