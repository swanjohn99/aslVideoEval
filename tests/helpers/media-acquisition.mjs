import assert from 'node:assert/strict';
import {mediaBrowserLaunchConfig} from '../../scripts/browser-media-mode.mjs';
import {videoPayload} from '../media-functional/mp4-helper.mjs';
import {seek} from './studio-video.mjs';

const UNIFIED_DIALOG = 'dialog.unified-record-dialog';

export function activeMediaConfig(env = process.env) {
  return mediaBrowserLaunchConfig(env);
}

/**
 * Drive the real unified camera recorder dialog through camera-ready, countdown,
 * capture, preview, and Save using structural controls scoped to the dialog.
 */
export async function recordInUnifiedDialog(page, {captureMs = 2500, promptTimeoutMs} = {}) {
  const config = activeMediaConfig();
  const waitTimeout = promptTimeoutMs ?? config.promptTimeoutMs;
  const dialog = page.locator(UNIFIED_DIALOG);
  await dialog.waitFor({state: 'visible'});

  const outcome = await page.waitForFunction(selector => {
    const dlg = document.querySelector(selector);
    if (!dlg) return {state: 'closed'};
    const status = dlg.querySelector('[role="status"]')?.textContent ?? '';
    if (status.startsWith('Camera unavailable:')) return {state: 'denied', status};
    const controls = dlg.querySelector(':scope > div:last-of-type');
    const startBtn = controls?.querySelector('button:nth-of-type(1)');
    if (startBtn && !startBtn.disabled && !startBtn.hidden) return {state: 'granted', status};
    return false;
  }, UNIFIED_DIALOG, {timeout: waitTimeout}).then(handle => handle.jsonValue());

  if (outcome.state !== 'granted') {
    throw new Error('Camera unavailable during recording (' + outcome.state + '): ' + (outcome.status || 'unknown'));
  }

  const controls = dialog.locator(':scope > div:last-of-type');
  const startStopBtn = controls.locator('button').nth(0);
  const saveBtn = controls.locator('button').nth(4);

  await startStopBtn.click();
  // Wait for the built-in countdown to finish and recording to start (Pause button becomes visible).
  await controls.locator('button').nth(1).waitFor({state: 'visible', timeout: 15000});
  await page.waitForTimeout(captureMs);
  await startStopBtn.click();

  // Wait for inspectVideoBlob() processing to complete and Save to appear.
  await saveBtn.waitFor({state: 'visible', timeout: 20000});
  const previewStatus = await dialog.locator('[role="status"]').textContent();
  await saveBtn.click();
  return {previewStatus: previewStatus ?? ''};
}

/**
 * Acquire a student video submission in Studio via upload (default) or real
 * recording (--media=record / --media=camera).
 */
export async function acquireStudentSubmission(page, {
  assignmentId,
  body,
  fixture = 'short',
  captureMs = 2500,
} = {}) {
  const {mode} = activeMediaConfig();
  const studio = page.locator('#unit-discussion');
  await studio.locator('[data-open-composer]').click();
  if (body) await studio.locator('[contenteditable="true"]').fill(body);

  const accepted = page.waitForResponse(
    response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/classes-data/lessons/' + assignmentId + '/student-comments',
    {timeout: 120000}
  );

  if (mode === 'upload') {
    await studio.locator('[data-comment-file]').setInputFiles(await videoPayload(fixture));
    await page.locator('dialog.student-record-dialog button.primary').click();
  } else {
    await studio.locator('[data-record-feedback]').click();
    await recordInUnifiedDialog(page, {captureMs});
  }

  const response = await accepted;
  assert.equal(response.status(), 200, 'Student submission POST failed: ' + await response.text());
  await studio.locator('.unit-video-tile').waitFor({timeout: 60000});
  return {mode};
}

/**
 * Acquire a teacher instruction video in embedded Authoring via upload (default)
 * or real recording (--media=record / --media=camera).
 */
export async function acquireTeacherInstruction(page, {fixture = 'short', captureMs = 2500} = {}) {
  const {mode} = activeMediaConfig();
  await page.locator('.classes-edit-in-studio:visible').click();
  const root = page.locator('[data-authoring]');
  await root.locator('[data-add-instruction]:visible').click();

  if (mode === 'upload') {
    await root.locator('[data-authoring-file]').setInputFiles(await videoPayload(fixture));
    await page.locator('dialog.student-record-dialog button.primary').click();
  } else {
    await root.locator('[data-authoring-record]').click();
    await recordInUnifiedDialog(page, {captureMs});
  }

  await root.locator('[data-instruction-action="replace-video"]').waitFor({timeout: 60000});
  await page.locator('[data-authoring-back]').click();
  await page.getByText('All changes saved', {exact: true}).waitFor({state: 'attached'});
  return {mode};
}

/**
 * Verify native media playback, seeking, and duration across both MP4 uploads
 * (finite HTMLMediaElement.duration) and Chromium MediaRecorder WebM recordings
 * (where HTMLMediaElement.duration is Infinity while mediabunny computes exact duration).
 */
export async function verifyAcceptedMediaPlayback(page, selector, {
  assetId,
  seekSeconds = 1.0,
  minDurationSeconds = 1.5,
  mode = activeMediaConfig().mode,
} = {}) {
  const [duration, seekedTime] = await seek(page, selector, seekSeconds);
  assert.ok(Math.abs(seekedTime - seekSeconds) <= 0.35, 'Expected seek near ' + seekSeconds + 's, got ' + seekedTime);

  const metrics = await page.locator(selector).evaluate(async el => {
    el.muted = true;
    await el.play();
    const before = el.currentTime;
    await new Promise(resolve => setTimeout(resolve, 350));
    const after = el.currentTime;
    el.pause();
    return {
      width: el.videoWidth,
      height: el.videoHeight,
      readyState: el.readyState,
      before,
      after,
    };
  });

  assert.ok(metrics.width > 0 && metrics.height > 0, 'Expected decoded video dimensions, got ' + metrics.width + 'x' + metrics.height);
  assert.ok(metrics.after > metrics.before, 'Expected playback currentTime to advance (' + metrics.before + ' -> ' + metrics.after + ')');

  let measuredDuration = duration;
  if (mode === 'upload') {
    assert.ok(Number.isFinite(duration) && duration >= minDurationSeconds,
      'Expected finite uploaded video duration >= ' + minDurationSeconds + 's, got ' + duration);
  } else if (!Number.isFinite(duration) && assetId) {
    measuredDuration = await page.evaluate(async id => {
      const response = await fetch('/media/' + id);
      if (!response.ok) throw new Error('Media fetch failed: ' + response.status);
      const blob = await response.blob();
      const {inspectVideoBlob} = await import('/media-inspection.js');
      return inspectVideoBlob(blob, async ({input, track}) => {
        if (!track) throw new Error('Recorded media has no primary video track');
        return input.computeDuration();
      });
    }, assetId);
    assert.ok(Number.isFinite(measuredDuration) && measuredDuration >= minDurationSeconds,
      'Expected recorded container duration >= ' + minDurationSeconds + 's, got ' + measuredDuration);
  }

  return {duration: measuredDuration, seekedTime, ...metrics};
}
