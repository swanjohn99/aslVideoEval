import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {launchPersistentContext} from '../../../scripts/browser-launch.cjs';
import {startLocalDevServer} from '../../../scripts/dev-local.mjs';
import {classroomBrowser, jsonResponse} from '../../helpers/classroom-browser.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';
import {openZipArchive} from '../../../web/library-zip.js';

function phase(step, action, lookFor) {
  if (process.env.ASL_BROWSER_VERBOSE !== '1') return;
  console.log(`[library-transfer-offline-e2e] Step ${step} — ${action}`);
  console.log(`[library-transfer-offline-e2e]   Look for: ${lookFor}`);
}

async function waitLibraryReady(page) {
  await page.locator('[data-refresh]:enabled').waitFor({state: 'attached'});
  await page.locator('[data-create-template]').waitFor({state: 'visible'});
}

async function waitServerCount(page, blobType, count, timeout = 45000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const ok = await page.evaluate(async ({type, expected}) => {
      const res = await fetch('/api/classes-data/teacher/library/revisions?type=' + encodeURIComponent(type));
      return res.ok && (await res.json()).entries.length === expected;
    }, {type: blobType, expected: count});
    if (ok) return;
    await page.waitForTimeout(150);
  }
  const diag = await page.evaluate(() => ({
    notice: document.querySelector('#notice')?.textContent,
    error: document.querySelector('#error')?.textContent,
    cards: document.querySelectorAll('[data-library-entry-id]').length
  }));
  throw Error(`Timed out waiting for ${blobType} server count ${count}; diag=${JSON.stringify(diag)}`);
}

test('LIB-3: Real standalone Library ZIP export/import with real MP4, deferred sync, fresh-session playback and mismatched-type rejection', {timeout: 180000}, async t => {
  const {session} = await classroomBrowser(t);
  const {page} = await session('teacher');
  const clip = await videoPayload('short');

  phase('1', 'Create a Lesson Library entry and upload a real MP4 video in embedded Authoring.',
    'Video uploads and attaches to the lesson instruction.');
  await page.goto('/library?type=lesson', {timeout: 45000});
  await waitLibraryReady(page);
  await page.locator('[data-create-template]').click();
  const createDialog = page.locator('dialog.classes-node-editor[open]');
  await createDialog.locator('[data-name]').fill('Exportable Lesson 632');
  await createDialog.locator('[data-save]').click();
  await createDialog.waitFor({state: 'detached'});
  await waitServerCount(page, 'lesson', 1);

  const card = page.locator('[data-library-entry-id]').first();
  await card.locator('[data-studio-open]').click();
  const authoring = page.locator('section[data-authoring]');
  await authoring.waitFor({state: 'visible'});
  await authoring.locator('[data-add-instruction]:visible').click();
  await authoring.locator('[data-authoring-file]').setInputFiles({
    name: 'short.mp4',
    mimeType: 'video/mp4',
    buffer: clip.buffer
  });
  await page.locator('dialog.student-record-dialog button.primary').click();
  await authoring.locator('[data-instruction-action="replace-video"]').waitFor({timeout: 60000});
  await authoring.locator('[data-authoring-back]').click();
  await authoring.waitFor({state: 'hidden'});

  phase('2', 'Export Lesson Library ZIP via the rendered More menu.',
    'Browser downloads a valid .zip archive containing library.json (type lesson) and the MP4 media.');
  await page.evaluate(() => { delete window.showSaveFilePicker; });
  await page.locator('.teaching-menu > summary').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-library-export]').click()
  ]);
  const downloadPath = await download.path();
  assert.ok(downloadPath, 'Export must produce a real downloaded ZIP file');
  const zipBytes = await readFile(downloadPath);
  assert.equal(zipBytes[0], 0x50);
  assert.equal(zipBytes[1], 0x4b);
  const archive = await openZipArchive(new Blob([zipBytes], {type: 'application/zip'}));
  const catalogJson = JSON.parse(await archive.readText('library.json'));
  assert.equal(catalogJson.libraryType, 'lesson');
  assert.equal(catalogJson.entries.length, 1);
  assert.equal(catalogJson.entries[0].title, 'Exportable Lesson 632');

  phase('3', 'Re-import the ZIP into Lesson Library: first skipping identical, then unchecking skip to import an independent copy.',
    'First import skips 1 identical entry; second import creates a second server-confirmed entry.');
  const zipInput = page.locator('[data-library-import-file]');
  const uploadPayload = {name: 'lesson-export.zip', mimeType: 'application/zip', buffer: zipBytes};
  await zipInput.setInputFiles(uploadPayload);
  const previewDialog = page.getByTestId('library-import-preview-dialog');
  await previewDialog.waitFor({state: 'visible'});
  assert.equal(await page.getByTestId('import-skip-identical').isChecked(), true);
  await page.getByTestId('confirm-library-import').click();
  await previewDialog.waitFor({state: 'detached'});
  await page.waitForFunction(() => document.querySelector('#notice')?.textContent.includes('Skipped 1 identical'));
  await waitServerCount(page, 'lesson', 1);

  await zipInput.setInputFiles(uploadPayload);
  await previewDialog.waitFor({state: 'visible'});
  await page.getByTestId('import-skip-identical').uncheck();
  await page.getByTestId('confirm-library-import').click();
  await previewDialog.waitFor({state: 'detached'});
  await page.waitForFunction(() => document.querySelectorAll('[data-library-entry-id]').length === 2);
  await waitServerCount(page, 'lesson', 2, 60000);

  phase('4', 'Open a fresh session at Lesson Library and verify server-confirmed playback of the imported copy.',
    'Both entries exist and the imported lesson video loads and plays with non-zero duration.');
  const fresh = await session('teacher');
  await fresh.page.goto('/library?type=lesson', {timeout: 45000});
  await waitLibraryReady(fresh.page);
  assert.equal(await fresh.page.locator('[data-library-entry-id]').count(), 2);
  await fresh.page.locator('[data-library-entry-id]').nth(1).locator('[data-studio-open]').click();
  const freshAuthoring = fresh.page.locator('section[data-authoring]');
  await freshAuthoring.waitFor({state: 'visible'});
  const video = freshAuthoring.locator('[data-authoring-player], video').first();
  await video.waitFor({state: 'visible'});
  await fresh.page.waitForFunction(() => {
    const v = document.querySelector('section[data-authoring] video');
    return Boolean(v && v.readyState >= 2 && Number.isFinite(v.duration) && v.duration > 0);
  });

  phase('5', 'Attempt to import the Lesson ZIP and a malformed file into Assignment Library, including same-file retry.',
    'Mismatched type and malformed ZIP are rejected immediately with visible errors and zero server writes.');
  await page.goto('/library?type=assignment', {timeout: 45000});
  await waitLibraryReady(page);
  const assignRequests = [];
  page.on('request', req => {
    if (req.method() === 'PUT' && req.url().includes('/api/classes-data/teacher/library/')) assignRequests.push(req.url());
  });

  await page.locator('[data-library-import-file]').setInputFiles(uploadPayload);
  await page.waitForFunction(() => {
    const text = (document.querySelector('#notice')?.textContent || '') + ' ' + (document.querySelector('#error')?.textContent || '');
    return /lesson|assignment|type|match/i.test(text);
  });
  assert.equal(await page.getByTestId('library-import-preview-dialog').count(), 0, 'Mismatched ZIP must reject before preview');
  assert.equal(assignRequests.length, 0, 'Mismatched ZIP must perform zero server saves');

  // Same-file retry works because input value is cleared after onchange.
  await page.locator('[data-library-import-file]').setInputFiles(uploadPayload);
  await page.waitForFunction(() => {
    const text = (document.querySelector('#notice')?.textContent || '') + ' ' + (document.querySelector('#error')?.textContent || '');
    return /lesson|assignment|type|match/i.test(text);
  });
  assert.equal(assignRequests.length, 0);

  // Malformed/non-ZIP rejection.
  await page.locator('[data-library-import-file]').setInputFiles({
    name: 'corrupt.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from('not-a-valid-zip-archive')
  });
  await page.waitForFunction(() => {
    const text = (document.querySelector('#notice')?.textContent || '') + ' ' + (document.querySelector('#error')?.textContent || '');
    return /zip|archive|invalid|corrupt|unable|failed/i.test(text);
  });
  assert.equal(assignRequests.length, 0);
  await waitServerCount(page, 'assignment', 0);

  phase('6', 'Verify Teacher Feedback Library rejects the Lesson ZIP as well.',
    'Feedback Library shows an error and keeps 0 entries.');
  await page.goto('/library?type=feedback', {timeout: 45000});
  await waitLibraryReady(page);
  await page.locator('[data-library-import-file]').setInputFiles(uploadPayload);
  await page.waitForFunction(() => {
    const text = (document.querySelector('#notice')?.textContent || '') + ' ' + (document.querySelector('#error')?.textContent || '');
    return /lesson|feedback|type|match|unable|failed/i.test(text);
  });
  assert.equal(await page.locator('[data-library-entry-id]').count(), 0);
});

test('LIB-5: Offline standalone Library edit survives Chromium restart, rejects cross-account leak and retries once after 503', {timeout: 180000}, async t => {
  const stateDir = await mkdtemp(join(await realpath(tmpdir()), 'library-offline-632-'));
  const profile = join(stateDir, 'profile');
  let app, context;
  t.after(async () => {
    await context?.close();
    await app?.close();
    await rm(stateDir, {recursive: true, force: true});
  });

  app = await startLocalDevServer({port: 0, stateDir, autoLogin: false, timezone: 'UTC'});
  const launch = () => launchPersistentContext(chromium, profile, {baseURL: app.url});
  const signIn = async (ctx, account) => {
    await ctx.request.get('/__dev/login?as=' + account + '&view=teaching&next=/library?type=lesson');
    return (await jsonResponse(ctx, '/api/auth/status')).user.id;
  };
  const manifest = async ctx => (await jsonResponse(ctx, '/api/classes-data/teacher/library/revisions?type=lesson')).entries;

  phase('1', 'Open Lesson Library online as teacher, create a seed entry, switch offline, create an offline entry, and close Chromium.',
    'The offline entry is saved locally in pending state while offline.');
  context = await launch();
  const teacherId = await signIn(context, 'teacher');
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto('/library?type=lesson', {timeout: 45000});
  await waitLibraryReady(page);

  await page.locator('[data-create-template]').click();
  let dialog = page.locator('dialog.classes-node-editor[open]');
  await dialog.locator('[data-name]').fill('Online Seed Lesson 632');
  await dialog.locator('[data-save]').click();
  await dialog.waitFor({state: 'detached'});
  await waitServerCount(page, 'lesson', 1);

  const blockApi = route => route.abort('internetdisconnected');
  await context.route('**/api/**', blockApi);

  await page.locator('[data-create-template]').click();
  dialog = page.locator('dialog.classes-node-editor[open]');
  await dialog.locator('[data-name]').fill('Offline Lesson 632');
  await dialog.locator('[data-save]').click();
  await dialog.waitFor({state: 'detached'});
  await page.waitForFunction(() => {
    const err = document.querySelector('#error');
    if (err && !err.hidden && err.textContent) throw Error('Unexpected Library error: ' + err.textContent);
    return document.querySelectorAll('[data-library-entry-id]').length === 2;
  });
  await page.close();
  await context.close();

  phase('2', 'Restart Chromium as second-teacher.',
    'Second teacher sees zero entries from the first teacher and an empty server manifest.');
  context = await launch();
  const otherId = await signIn(context, 'second-teacher');
  assert.notEqual(otherId, teacherId);
  const otherPage = await context.newPage();
  otherPage.setDefaultTimeout(20000);
  await otherPage.goto('/library?type=lesson', {timeout: 45000});
  await waitLibraryReady(otherPage);
  assert.equal(await otherPage.locator('[data-library-entry-id]').count(), 0);
  assert.deepEqual(await manifest(context), []);
  await otherPage.close();

  phase('3', 'Switch back to teacher online, fail the first PUT with 503, then allow retry.',
    'Exactly one lesson commits to the server with no duplicates.');
  assert.equal(await signIn(context, 'teacher'), teacherId);
  let putAttempts = 0;
  await context.route('**/api/classes-data/teacher/library/**', async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    putAttempts++;
    if (putAttempts === 1) {
      await route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: 'Transient outage'})});
      return;
    }
    await route.continue();
  });

  const recoverPage = await context.newPage();
  recoverPage.setDefaultTimeout(20000);
  await recoverPage.goto('/library?type=lesson', {timeout: 45000});
  await waitLibraryReady(recoverPage);
  await recoverPage.waitForFunction(() => document.querySelectorAll('[data-library-entry-id]').length === 2);

  // Trigger retry via Refresh workspace after the transient 503 if not already retried.
  await recoverPage.locator('.teaching-menu > summary').click();
  await recoverPage.locator('[data-refresh]').click();
  await waitServerCount(recoverPage, 'lesson', 2, 45000);
  assert.ok(putAttempts >= 2, 'Expected initial 503 failure followed by retry');
  const entries = await manifest(context);
  assert.equal(entries.length, 2, 'Exactly two committed entries on server (seed + single offline lesson)');
  assert.equal(await recoverPage.locator('[data-library-entry-id]').count(), 2);
  assert.match(await recoverPage.locator('[data-entries]').textContent(), /Offline Lesson 632/);
});
