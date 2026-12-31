import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {archiveBoundary} from '../../helpers/archive-boundary.mjs';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';
import {importArchiveKey, writeClassArchive} from '../../../web/class-archive-format.js';
import {hashChunk, computeContentFingerprint, DIGEST_ALG} from '../../../shared/media-fingerprint.js';

test('archive video playback streams via real archive-media-sw, seeks across timestamps, and works offline (#358)', {timeout: 120000, skip: 'ARCHIVE_DEFERRED: student class archive export is deferred on prototype'}, async t => {
  const boundary = await archiveBoundary(t);
  const verbose = process.env.ASL_BROWSER_VERBOSE === '1';
  const note = msg => { if (verbose) console.log('[archive-streaming visual check] ' + msg); };
  const clip = await videoPayload('standard');
  const digest = await computeContentFingerprint({
    totalBytes: clip.buffer.length,
    partHashes: [await hashChunk(clip.buffer)]
  });
  boundary.db.prepare(
    "INSERT INTO media_objects(id,digest_alg,digest,size,object_key,state,created_at,updated_at) VALUES('stream-obj',?,?,?,'objects/stream-fixture.mp4','ready',?,?)"
  ).run(DIGEST_ALG, digest, clip.buffer.length, boundary.now, boundary.now);
  boundary.db.prepare(
    "INSERT INTO assets(id,owner_id,kind,filename,mime,size,created_at,media_object_id) VALUES('stream-clip','alice','submission','standard.mp4','video/mp4',?,?,'stream-obj')"
  ).run(clip.buffer.length, boundary.now);

  const sent = await boundary.request('/student/responses/original', {
    method: 'POST',
    body: {
      class_id: 'course',
      assignment_version: boundary.item.definition_revision,
      expected_student_revision: 1,
      client_request_id: 'stream-video',
      patch: {video: {asset_id: 'stream-clip', recording_source: 'uploaded'}}
    }
  });
  assert.equal(sent.status, 200);

  const envelope = await (await boundary.acquire()).json();
  const keyResult = await (await boundary.request('/student/archives/key')).json();
  const key = await importArchiveKey(keyResult.key);
  const parts = [];
  await writeClassArchive({
    key,
    envelope,
    ownerId: 'alice',
    sink: {write: async bytes => parts.push(new Blob([bytes]))},
    authorize: async id => ({allowed: id === 'stream-clip', asset_id: id, size: clip.buffer.length, digest, digestAlg: DIGEST_ALG, mime: 'video/mp4'}),
    loadBlob: async () => new Blob([clip.buffer], {type: 'video/mp4'}),
    finalize: async (env, mediaDigest) => {
      const response = await boundary.finalize(env, mediaDigest);
      assert.equal(response.status, 200);
      return (await response.json()).completion;
    }
  });
  const archiveFile = {
    name: 'streaming.clipresponse',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await new Blob(parts).arrayBuffer())
  };

  const {session} = await classroomBrowser(t);
  const {page, context} = await session('student');
  await context.route('**/api/classes-data/student/archives/**', async route => {
    const r = route.request();
    const path = new URL(r.url()).pathname.replace('/api/classes-data', '');
    const res = await boundary.request(path, {
      user: 'alice',
      method: r.method(),
      body: r.postData() ?? undefined,
      headers: {
        'X-Archive-Signature': r.headers()['x-archive-signature'] || '',
        'X-Archive-Completion': r.headers()['x-archive-completion'] || '',
        'X-Archive-Media-Digest': r.headers()['x-archive-media-digest'] || ''
      }
    });
    await route.fulfill({status: res.status, contentType: 'application/json', body: await res.text()});
  });

  const html = await readFile(new URL('../../../web/index.html', import.meta.url), 'utf8');
  const dialog = html.match(/<dialog id="studio-archive-preview"[\s\S]*?<\/dialog>/)[0];
  await page.goto('/index.html');
  await page.setContent('<link rel="stylesheet" href="/style.css">' + dialog);
  await page.evaluate(async () => {
    const {mountClassArchiveView} = await import('/class-archive-view.js');
    window.archiveView = mountClassArchiveView(document.querySelector('#studio-archive-preview'), {
      getAccountId: () => 'alice'
    });
    const el = document.querySelector('#studio-archive-preview');
    el.showModal();
    await window.archiveView.openPicker();
  });

  const root = page.locator('#studio-archive-preview');
  note('STEP 1/3 — Import signed archive and open video player.');
  note('  LOOK FOR: Archive appears in Alice\'s list and video begins playing cleanly.');
  await root.locator('[data-archive-file]').setInputFiles(archiveFile);
  await root.locator('.class-archive-list-row').waitFor();
  await root.locator('.class-archive-list-row button').first().click();
  await root.locator('[data-archive-media] button').click();

  const video = root.locator('[data-archive-media] video');
  await video.waitFor();
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-archive-media] video');
    return el && el.readyState >= 2 && el.videoWidth > 0;
  });
  const mediaSrc = await video.evaluate(el => el.currentSrc || el.src);
  assert.ok(mediaSrc.includes('/__archive-media/'), 'Video must stream through archive-media-sw: ' + mediaSrc);
  assert.equal(await video.evaluate(el => el.duration), 120);

  note('STEP 2/3 — Multi-point seek (5 s -> 60 s -> 15 s) while decoding frames.');
  note('  LOOK FOR: Video jumps cleanly to 5 s, 60 s, and back to 15 s without stalling or blanking.');
  for (const targetSec of [5, 60, 15]) {
    await video.evaluate((el, sec) => { el.pause(); el.currentTime = sec; }, targetSec);
    await page.waitForFunction(sec => {
      const el = document.querySelector('[data-archive-media] video');
      return el && Math.abs(el.currentTime - sec) < 0.35 && el.readyState >= 2;
    }, targetSec);
    await video.evaluate(el => el.play());
    await page.waitForFunction(sec => {
      const el = document.querySelector('[data-archive-media] video');
      return el && el.currentTime > sec + 0.2;
    }, targetSec);
  }

  note('STEP 3/3 — Switch offline, reopen the video, and verify seek/playback still succeed.');
  note('  LOOK FOR: Video continues seeking and playing at 30 s with the browser offline.');
  await context.setOffline(true);
  await video.evaluate(el => { el.pause(); el.currentTime = 30; });
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-archive-media] video');
    return el && Math.abs(el.currentTime - 30) < 0.35 && el.readyState >= 2;
  });
  await video.evaluate(el => el.play());
  await page.waitForFunction(() => document.querySelector('[data-archive-media] video').currentTime > 30.2);

  // Clean close releases media resources without page errors.
  await page.evaluate(() => new Promise(resolve => {
    const dialog = document.querySelector('#studio-archive-preview');
    dialog.addEventListener('close', resolve, {once: true});
    dialog.close();
  }));
  assert.equal(await root.locator('[data-archive-media] video').count(), 0);
});
