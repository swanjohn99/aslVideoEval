import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {setTimeout as hold} from 'node:timers/promises';
import {addClassChild, classRow, contentRow, syntheticVideo} from '../../tests/classroom-functional/support.mjs';

export function selectedChecks(suite) {
  const groups = {roles:['teacher','student'], classroom:['classroom'], media:['media'],
    library:['library'], offline:['offline'], accessibility:['accessibility']};
  if (suite === 'all') return Object.values(groups).flat();
  assert.ok(Object.hasOwn(groups, suite));
  return groups[suite];
}

export async function verifyRelease(page, sha) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.equal(await page.locator('body').getAttribute('data-prototype-commit'), sha);
  const request = page.context().request;
  const [worker, manifest] = await Promise.all(['/api/lifecycle/release','/lifecycle-release.json']
    .map(async path => (await request.get(path, {failOnStatusCode:true, maxRedirects:0})).json()));
  assert.match(worker.release_id, /^[a-f0-9]{64}$/);
  assert.equal(worker.release_id, manifest.release_id);
  return worker.release_id;
}

export async function openClasses(page, role, user, sha) {
  const path = '/api/classes-data/' + role + '/classes/revisions';
  const [sync] = await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === path), page.goto('/classes')]);
  assert.equal(sync.status(), 200);
  assert.equal(await page.locator('meta[name="classes-account"]').getAttribute('content'), user.id);
  const status = await (await page.context().request.get('/api/classes-data/status')).json();
  assert.equal(status.account_id, user.id);
  assert.equal(status.user.studio_view, role === 'teacher' ? 'teaching' : 'participating');
  if (role === 'teacher') await page.locator('#add-class:enabled').waitFor();
  else {
    await page.locator('#classes-header-controls h1').waitFor();
    assert.equal(await page.locator('#add-class').isVisible(), false);
  }
  return verifyRelease(page, sha);
}

export function ownedDocument(bytes, id, title) {
  const doc = JSON.parse(gunzipSync(bytes, {maxOutputLength: 8 * 1024 * 1024}));
  assert.equal(doc.id, id);
  assert.equal(doc.title, title);
  return doc;
}

async function disposable(page, library, step, check) {
  const title = 'Review ' + randomUUID();
  const prefix = '/api/classes-data/teacher/' + (library ? 'library/' : 'classes/');
  const origin = new URL(page.url()).origin;
  const api = page.context().request;
  if (library) {
    await page.goto('/library?type=lesson');
    await page.locator('[data-refresh]:enabled').waitFor({state:'attached'});
  }
  await page.locator(library ? '[data-create-template]' : '#add-class').click();
  const dialog = page.locator('dialog.classes-node-editor[open]');
  await dialog.locator('[data-name]').fill(title);
  const [response] = await Promise.all([
    page.waitForResponse(r => {
      const url = new URL(r.url());
      return url.origin === origin && url.pathname.startsWith(prefix) &&
        ['POST','PUT'].includes(r.request().method()) && r.request().headers()['x-base-revision'] === '0';
    }), dialog.locator('[data-save]').click()
  ]);
  assert.ok(response.ok());
  const path = new URL(response.url()).pathname;
  const id = path.slice(prefix.length);
  assert.match(id, /^[a-zA-Z0-9_-]{1,128}$/);
  const revisionHeader = library ? 'x-library-revision' : 'x-class-revision';
  async function read() {
    const saved = await api.get(path, {failOnStatusCode:true, maxRedirects:0});
    const revision = saved.headers()[revisionHeader];
    assert.match(revision, /^[1-9]\d*$/);
    return {revision, doc:ownedDocument(await saved.body(), id, title)};
  }
  try {
    await read();
    await dialog.waitFor({state:'detached'});
    await check(id, read);
  } finally {
    step('Remove only the new review entry and verify its disappearance');
    const {revision} = await read();
    const removed = await api.delete(path, {maxRedirects:0, headers:{
      Origin:origin, 'X-Base-Revision':revision, 'X-Save-Id':randomUUID()
    }});
    assert.ok(removed.ok());
    assert.equal((await api.get(path, {maxRedirects:0})).status(), 404);
  }
}

async function upload(page, item, read, step) {
  step('Open Studio and upload a generated video to the lesson');
  await item.locator('.classes-edit-in-studio').click();
  const root = page.locator('[data-authoring]');
  await root.locator('[data-add-instruction]:visible').click();
  const clip = await syntheticVideo(page);
  await root.locator('[data-authoring-file]').setInputFiles(clip);
  await page.locator('dialog.student-record-dialog').getByTestId('accept-video-preview').click();
  await root.locator('[data-instruction-action="replace-video"]').waitFor({timeout:60000});
  step('Select the saved instruction and verify the remote video bytes');
  await root.locator('.unit-comment:has([data-instruction-action="replace-video"])').click();
  await root.locator('[data-authoring-player]').waitFor();
  const until = Date.now() + 60000;
  while (Date.now() < until) {
    const {doc} = await read();
    const asset = doc.units[0].items[0].comments?.[0]?.asset_id;
    if (asset && !asset.startsWith('local:')) {
      const media = await page.context().request.get('/media/' + encodeURIComponent(asset), {maxRedirects:0});
      assert.equal(media.status(), 200);
      assert.ok((await media.body()).equals(clip.buffer));
      return;
    }
    await hold(500);
  }
  throw Error('Media sync timed out');
}

export async function exercise(name, page, step) {
  if (name === 'library') {
    step('Create a lesson template and check that it survives reload');
    await disposable(page, true, step, async id => {
      const card = page.locator('[data-library-entry-id="' + id + '"]');
      await card.waitFor();
      await page.reload();
      await card.waitFor();
    });
  } else if (name === 'media' || name === 'classroom') {
    step('Create a disposable class and unit using the teacher controls');
    await disposable(page, false, step, async (id, read) => {
      const course = classRow(page, id);
      await course.locator('[data-class-focus-key]').click();
      await addClassChild(page, course, 'unit', 'Introductions');
      const unit = classRow(page, (await read()).doc.units[0].id);
      await unit.locator('[data-class-focus-key]').click();
      const kind = name === 'media' ? 'lesson' : 'assignment';
      step('Add a new ' + kind + ' and confirm its saved title');
      await addClassChild(page, unit, kind, 'Greeting signs');
      const saved = (await read()).doc.units[0].items[0];
      assert.equal(saved.title, 'Greeting signs');
      const item = contentRow(page, saved.id);
      await item.waitFor();
      if (name === 'media') await upload(page, item, read, step);
      else {
        step('Publish the class, unit and assignment and check server state');
        await page.locator('[data-organizer-focus="all"]').click();
        for (const row of [course, unit, item]) {
          await row.locator('[data-publication-state="draft"]').click();
          await row.getByTestId('publish-node').click();
          await row.locator('[data-publication-state="published"]').waitFor();
          await page.getByText('All changes saved', {exact:true}).waitFor();
        }
        const {doc} = await read();
        for (const node of [doc, doc.units[0], doc.units[0].items[0]]) assert.equal(node.publication_state, 'published');
      }
    });
  } else if (name === 'offline') {
    step('Disconnect and reload Classes from the offline cache');
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await page.context().setOffline(true);
    try {
      await page.reload();
      await page.locator('#classes-header-controls h1').waitFor();
      assert.equal(await page.evaluate(() => navigator.onLine), false);
    } finally {
      await page.context().setOffline(false);
    }
    step('Reconnect and verify that Classes sync resumes');
    const [sync] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/teacher/classes/revisions') || r.url().includes('/teacher/classes/revisions?')),page.reload()]);
    assert.ok(sync.ok());
  } else if (name === 'accessibility') {
    step('Check keyboard access and scan Classes for critical accessibility issues');
    const button = page.locator('#add-class');
    await button.focus();
    await page.keyboard.press('Enter');
    await page.locator('dialog.classes-node-editor[open] [data-name]').waitFor();
    const {default:AxeBuilder} = await import('@axe-core/playwright');
    const result = await new AxeBuilder({page}).analyze();
    assert.deepEqual(result.violations.filter(v => v.impact === 'critical').map(v => v.id), []);
  }
}
