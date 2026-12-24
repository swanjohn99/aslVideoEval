#!/usr/bin/env node
/**
 * Manual, human-initiated local physical-camera walkthrough (#573).
 *
 * Kept outside *.test.js discovery so it never runs in automated PR acceptance,
 * preflight, prototype validation, or deployment. Requires a local interactive
 * terminal and a visible browser (HEADED=1). Never falls back to fake devices.
 *
 * Usage:
 *   HEADED=1 node tests/media-functional/manual/physical-camera-walkthrough.mjs
 */
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {isHeadless, launchBrowser} from '../../../scripts/browser-launch.cjs';
import {assertMediaModeAllowed} from '../../../scripts/browser-media-mode.mjs';
import {startLocalDevServer} from '../../../scripts/dev-local.mjs';
import {createPublishedAssignment, studioPath} from '../../classroom-functional/support.mjs';
import {jsonResponse} from '../../helpers/classroom-browser.mjs';
import {player, tile} from '../../helpers/studio-video.mjs';
import {verifyAcceptedMediaPlayback} from '../../helpers/media-acquisition.mjs';

const captureMs = Number(process.env.CAPTURE_MS || '2500');
const promptTimeoutMs = Number(process.env.PROMPT_TIMEOUT_MS || '60000');

// Enforce local interactive headed execution; reject CI, headless, cloud, and non-TTY.
assertMediaModeAllowed({
  mode: 'camera',
  target: process.env.CLIPRESPONSE_BROWSER_TARGET || 'local',
  headless: isHeadless(process.env),
  env: process.env,
});

console.log('=== ClipResponse Physical Camera Walkthrough (#573) ===');
console.log('WARNING: Actual camera (and microphone) access will be requested in an isolated local Chromium window.');
console.log('  - Use a non-sensitive test scene; synthetic local accounts only (no staging/production uploads).');
console.log('  - No screenshots or persistent personal-media artifacts will be saved.');
console.log('  - Temporary state directory is deleted automatically on exit.');
console.log('  - When prompted by Chromium/OS, click Allow (or Block to verify permission-denial handling).');

const stateDir = await mkdtemp(join(tmpdir(), 'clipresponse-camera-walkthrough-'));
let app, browser;
const contexts = new Set();

try {
  app = await startLocalDevServer({port: 0, stateDir, autoLogin: false, timezone: 'UTC'});
  // Deliberately NO --use-fake-device-for-media-stream and NO --use-fake-ui-for-media-stream.
  browser = await launchBrowser(chromium, {});

  async function session(account, storageState) {
    // Deliberately NO auto-granted camera/microphone permissions.
    const context = await browser.newContext({
      baseURL: app.url,
      storageState,
      viewport: {width: 1440, height: 1000},
    });
    contexts.add(context);
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    if (!storageState) await context.request.get('/__dev/login?as=' + account + '&next=/classes');
    return {context, page};
  }

  const teacher = await session('teacher');
  const student = await session('student');

  await student.context.addInitScript(() => {
    window.__cameraWalkthrough = {streams: [], errors: []};
    const origGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      try {
        const stream = await origGUM(constraints);
        window.__cameraWalkthrough.streams.push(stream);
        return stream;
      } catch (error) {
        window.__cameraWalkthrough.errors.push({name: error.name, message: error.message});
        throw error;
      }
    };
  });

  const ids = await createPublishedAssignment(teacher);
  const invite = await jsonResponse(teacher.context, '/api/classes-data/teacher/classes/' + ids.classId + '/invitation');
  const code = new URL(invite.url).searchParams.get('code');
  await jsonResponse(student.context, '/api/class-invitations/' + encodeURIComponent(code), {
    method: 'POST',
    data: {coupon: '123'},
  });

  await student.page.goto(studioPath(ids, 'participating'));
  await student.page.bringToFront();
  const studio = student.page.locator('#unit-discussion');
  await studio.locator('[data-open-composer]').click();
  await studio.locator('[contenteditable="true"]').fill('Manual physical-camera walkthrough submission.');
  await studio.locator('[data-record-feedback]').click();

  const dialog = student.page.locator('dialog.unified-record-dialog');
  await dialog.waitFor({state: 'visible'});

  const outcome = await student.page.waitForFunction(() => {
    const dlg = document.querySelector('dialog.unified-record-dialog');
    if (!dlg) return {state: 'closed'};
    const status = dlg.querySelector('[role="status"]')?.textContent ?? '';
    if (status.startsWith('Camera unavailable:')) return {state: 'denied', status};
    const controls = dlg.querySelector(':scope > div:last-of-type');
    const startBtn = controls?.querySelector('button:nth-of-type(1)');
    if (startBtn && !startBtn.disabled && !startBtn.hidden) return {state: 'granted', status};
    return false;
  }, undefined, {timeout: promptTimeoutMs}).then(handle => handle.jsonValue());

  if (outcome.state !== 'granted') {
    const diagnostics = await student.page.evaluate(() => ({
      errors: window.__cameraWalkthrough.errors,
      tracks: window.__cameraWalkthrough.streams.flatMap(s => s.getTracks().map(t => ({kind: t.kind, readyState: t.readyState}))),
    }));
    console.log(JSON.stringify({outcome: outcome.state, status: outcome.status, diagnostics}, null, 2));
    process.exitCode = outcome.state === 'denied' ? 0 : 1;
  } else {
    const controls = dialog.locator(':scope > div:last-of-type');
    const startStopBtn = controls.locator('button').nth(0);
    const saveBtn = controls.locator('button').nth(4);

    await startStopBtn.click();
    await controls.locator('button').nth(1).waitFor({state: 'visible', timeout: 15000});
    await student.page.waitForTimeout(captureMs);
    await startStopBtn.click();
    await saveBtn.waitFor({state: 'visible', timeout: 20000});

    const tracksAfterStop = await student.page.evaluate(() =>
      window.__cameraWalkthrough.streams.flatMap(s => s.getTracks().map(t => ({kind: t.kind, readyState: t.readyState})))
    );

    const accepted = student.page.waitForResponse(
      r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/classes-data/lessons/' + ids.assignmentId + '/student-comments',
      {timeout: 120000}
    );
    await saveBtn.click();
    const resp = await accepted;
    if (resp.status() !== 200) throw new Error('Submission POST failed: ' + resp.status());
    await studio.locator(tile).waitFor({timeout: 60000});

    const discussionPath = '/api/classes-data/lessons/' + ids.assignmentId + '/comments?class_id=' + ids.classId + '&private=1';
    const submitted = await jsonResponse(student.context, discussionPath);
    const studentId = (await jsonResponse(student.context, '/api/auth/status')).user.id;
    const assetId = submitted.student_threads.find(row => row.student_id === studentId).comments[0].asset_id;

    const studentState = {cookies: (await student.context.storageState()).cookies, origins: []};
    await student.context.close();
    contexts.delete(student.context);

    const reopened = await session('student', studentState);
    await reopened.page.goto(studioPath(ids, 'participating'));
    await reopened.page.locator(tile).click();
    const playback = await verifyAcceptedMediaPlayback(reopened.page, player, {
      assetId,
      seekSeconds: 1.0,
      minDurationSeconds: 1.5,
      mode: 'camera',
    });

    console.log(JSON.stringify({
      outcome: 'granted',
      tracksAfterStop,
      playback,
    }, null, 2));
  }
} finally {
  for (const ctx of contexts) await ctx.close().catch(() => {});
  await browser?.close().catch(() => {});
  await app?.close().catch(() => {});
  await rm(stateDir, {recursive: true, force: true}).catch(() => {});
  console.log('[cleanup] Contexts, browser, local server, and temporary directory released.');
}
