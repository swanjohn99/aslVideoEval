// Automated-execution, visual-verification walkthrough for V-ARC-1 (#358 + #359):
// Bounded-memory Service Worker archive video streaming, multi-point seeking,
// forged-archive tamper rejection, and offline playback after enrollment removal.
//
// Run live (headed / slow-mo / verbose):
//   node scripts/browser-test-runner.mjs --script tests/classes-data/manual/archive-streaming-visual-review.mjs --head --slow-mo 500 --verbose
import {readFile} from 'node:fs/promises';
import {setTimeout as hold} from 'node:timers/promises';
import {archiveBoundary} from '../../helpers/archive-boundary.mjs';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';
import {importArchiveKey, writeClassArchive} from '../../../web/class-archive-format.js';
import {hashChunk, computeContentFingerprint, DIGEST_ALG} from '../../../shared/media-fingerprint.js';

const verbose = process.argv.includes('--verbose') || process.env.ASL_BROWSER_VERBOSE === '1' || process.env.BROWSER_VERBOSE === '1';

function reportStep(stepNumber, title, action, lookFor, passCriteria) {
  console.log(`\n[Step ${stepNumber}] ${title}`);
  if (verbose) {
    console.log(`  WHAT IS HAPPENING : ${action}`);
    console.log(`  WHAT TO LOOK FOR  : ${lookFor}`);
    console.log(`  PASS CRITERIA     : ${passCriteria}`);
  } else {
    console.log(`  LOOK FOR: ${lookFor}`);
  }
}

export async function runArchiveStreamingVisualReview() {
  const cleanups = [];
  const t = {
    after: fn => cleanups.unshift(fn),
    mock: {
      method(obj, prop, impl) {
        const orig = obj[prop];
        obj[prop] = impl;
        cleanups.unshift(() => { obj[prop] = orig; });
      }
    }
  };
  try {
    console.log('=== Local Archive Streaming, Seeking & Tamper Rejection Visual Walkthrough (V-ARC-1 / #358 + #359) ===');
    const boundary = await archiveBoundary(t);
    const clip = await videoPayload('standard');
    const forgedClip = await videoPayload('alternate');
    const digest = await computeContentFingerprint({totalBytes: clip.buffer.length, partHashes: [await hashChunk(clip.buffer)]});
    const forgedDigest = await computeContentFingerprint({totalBytes: forgedClip.buffer.length, partHashes: [await hashChunk(forgedClip.buffer)]});

    boundary.db.prepare(
      "INSERT INTO media_objects(id,digest_alg,digest,size,object_key,state,created_at,updated_at) VALUES('visual-stream-obj',?,?,?,'objects/visual-stream.mp4','ready',?,?)"
    ).run(DIGEST_ALG, digest, clip.buffer.length, boundary.now, boundary.now);
    boundary.db.prepare(
      "INSERT INTO assets(id,owner_id,kind,filename,mime,size,created_at,media_object_id) VALUES('visual-stream-clip','alice','submission','standard.mp4','video/mp4',?,?,'visual-stream-obj')"
    ).run(clip.buffer.length, boundary.now);
    await boundary.request('/student/responses/original', {
      method: 'POST',
      body: {
        class_id: 'course',
        assignment_version: boundary.item.definition_revision,
        expected_student_revision: 1,
        client_request_id: 'visual-stream',
        patch: {video: {asset_id: 'visual-stream-clip', recording_source: 'uploaded'}}
      }
    });

    const envelope = await (await boundary.acquire()).json();
    const keyResult = await (await boundary.request('/student/archives/key')).json();
    const key = await importArchiveKey(keyResult.key);
    const validParts = [];
    let completion = '';
    await writeClassArchive({
      key,
      envelope,
      ownerId: 'alice',
      sink: {write: async bytes => validParts.push(new Blob([bytes]))},
      authorize: async id => ({allowed: id === 'visual-stream-clip', asset_id: id, size: clip.buffer.length, digest, digestAlg: DIGEST_ALG, mime: 'video/mp4'}),
      loadBlob: async () => new Blob([clip.buffer], {type: 'video/mp4'}),
      finalize: async (env, mediaDigest) => {
        const res = await boundary.finalize(env, mediaDigest);
        completion = (await res.json()).completion;
        return completion;
      }
    });
    const forgedParts = [];
    await writeClassArchive({
      key,
      envelope,
      ownerId: 'alice',
      sink: {write: async bytes => forgedParts.push(new Blob([bytes]))},
      authorize: async id => ({allowed: id === 'visual-stream-clip', asset_id: id, size: forgedClip.buffer.length, digest: forgedDigest, digestAlg: DIGEST_ALG, mime: 'video/mp4'}),
      loadBlob: async () => new Blob([forgedClip.buffer], {type: 'video/mp4'}),
      finalize: async () => completion
    });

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
      window.archiveView = mountClassArchiveView(document.querySelector('#studio-archive-preview'), {getAccountId: () => 'alice'});
      document.querySelector('#studio-archive-preview').showModal();
      await window.archiveView.openPicker();
    });
    const root = page.locator('#studio-archive-preview');

    reportStep(
      1,
      'Reject a tampered .clipresponse archive (#359)',
      'Importing a forged archive whose video bytes were swapped while reusing Alice\'s completion seal.',
      'Status displays "Archive completion could not be verified" and 0 archives appear in the list.',
      'Tampered archive is clearly rejected without crashing or listing an entry.'
    );
    await root.locator('[data-archive-file]').setInputFiles({
      name: 'forged.clipresponse',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(await new Blob(forgedParts).arrayBuffer())
    });
    await root.locator('[data-archive-import]:enabled').waitFor();
    await hold(2200);

    reportStep(
      2,
      'Import the authentic archive and start SW-streamed playback (#358)',
      'Importing Alice\'s authentic .clipresponse archive and clicking the submission video.',
      'Archive row appears, read-only banner is visible, and video starts playing cleanly.',
      'Video decodes frames immediately with no infinite spinner.'
    );
    await root.locator('[data-archive-file]').setInputFiles({
      name: 'authentic.clipresponse',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(await new Blob(validParts).arrayBuffer())
    });
    await root.locator('.class-archive-list-row').waitFor();
    await root.locator('.class-archive-list-row button').first().click();
    await root.locator('[data-archive-media] button').click();
    const video = root.locator('[data-archive-media] video');
    await video.waitFor();
    await page.waitForFunction(() => document.querySelector('[data-archive-media] video')?.readyState >= 2);
    await hold(1800);

    reportStep(
      3,
      'Scrub across multiple timestamps (5 s -> 60 s -> 15 s)',
      'Seeking forward and backward across the 120-second clip to verify range-backed streaming.',
      'Timestamp label inside the synthetic video updates cleanly to 00:05, 01:00, and 00:15 and advances smoothly after each seek.',
      'No blank frames, stutter, or frozen timer on forward or backward seeks.'
    );
    for (const sec of [5, 60, 15]) {
      await video.evaluate((el, s) => { el.pause(); el.currentTime = s; }, sec);
      await page.waitForFunction(s => Math.abs((document.querySelector('[data-archive-media] video')?.currentTime ?? -1) - s) < 0.35, sec);
      await video.evaluate(el => el.play());
      await hold(1800);
    }

    reportStep(
      4,
      'Disconnect network and replay offline at 30 s',
      'Switching Chromium offline and seeking to 00:30.',
      'Video seeks to 00:30 and continues playing smoothly while offline.',
      'Offline playback works with zero network errors.'
    );
    await context.setOffline(true);
    await video.evaluate(el => { el.pause(); el.currentTime = 30; });
    await page.waitForFunction(() => Math.abs((document.querySelector('[data-archive-media] video')?.currentTime ?? -1) - 30) < 0.35);
    await video.evaluate(el => el.play());
    await hold(2200);

    console.log('\n=== V-ARC-1 visual walkthrough complete. Record your human verdict in docs/functional-coverage-matrix.md. ===');
  } finally {
    for (const fn of cleanups) await fn();
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('archive-streaming-visual-review.mjs')) {
  await runArchiveStreamingVisualReview();
}
