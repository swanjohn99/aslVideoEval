// Verify instant preview editing and independent final MP4 rendering.
const assert = require('node:assert/strict');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');
const {findPython, loadPlaywright, browserOptions} = require('./dev-runtime.cjs');
const root = path.resolve(__dirname, '..');
const python = findPython(root);
const setup = `
import signal, sys
sys.path.insert(0, 'tests')
from test_video_export import VideoExportTests
from asl_review.store import identifier
from asl_review.server import Server
case = VideoExportTests()
case.setUp()
server = None
try:
    review = case.state['submissions'][0]
    review['asset_id'] = case.fixture('blue', 60)
    response = case.fixture('red', 3)
    def section(start, end, note='', asset=None):
        return {'id': identifier(), 'start': start, 'end': end,
                'purpose': 'Correction', 'category': 'General feedback', 'note': note,
                'clips': [{'id': identifier(), 'asset_id': asset, 'title': note}] if asset else []}
    review['feedback'] = [section(30, 30, 'Later note'), section(8, 10, 'First response', response),
                          section(9, 11, 'Nearby response', case.green), section(60, 60, 'Final note'),
                          section(20, 20)]
    case.state['session'].update(assignment_id=review['assignment_id'], submission_id=review['id'])
    case.store.save(case.state, case.store.read()['revision'])
    print('DATA ' + str(case.store.directory), flush=True)
    case.store.ffmpeg = case.store.ffprobe = None
    server = Server(('127.0.0.1', 0), case.store)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    print('READY http://127.0.0.1:' + str(server.server_address[1]), flush=True)
    server.serve_forever()
finally:
    if server: server.server_close()
    case.tearDown()
`;
let output = '', url, browser, serverError;
const server = spawn(python.command, [...python.args, '-u', '-c', setup], {
  cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
server.on('error', error => {serverError = error;});
server.stdout.on('data', chunk => {output += chunk; url = output.match(/READY (http:\/\/127\.0\.0\.1:\d+)/)?.[1];});
server.stderr.on('data', chunk => {output += chunk;});
(async () => {
  for (let count = 0; !url && count < 600; count++) {
    if (serverError) throw serverError;
    if (server.exitCode !== null) throw new Error(output);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(url, output);
  browser = await loadPlaywright().chromium.launch(browserOptions());
  const page = await browser.newPage({viewport: {width: 1440, height: 1000}});
  const errors = [];
  await page.addInitScript(() => {
    window.__encoder = window.VideoEncoder; window.VideoEncoder = undefined;
    window.__renderWorkers = []; const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {constructor(url, options) {super(url, options); window.__renderWorkers.push(String(url));}};
  });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.waitForFunction(() => document.getElementById('student-video').readyState >= 2);
  const requests = [];
  page.on('request', request => {if (request.url().includes('/api/export')) requests.push(request.url());});
  await page.locator('#student-preview').check();
  await page.waitForFunction(() => [...document.querySelectorAll('.teacher-overlay video')].every(video => video.readyState >= 2));
  assert.equal(Number(await page.locator('#seek').getAttribute('min')), 0);
  const end = Number(await page.locator('#seek').getAttribute('max'));
  assert.equal(end, 21, 'Empty drafts, gaps, and trailing footage add no preview time');
  const seek = async time => {
    await page.locator('#seek').evaluate((slider, value) => {
      slider.value = value; slider.dispatchEvent(new Event('input', {bubbles: true}));
    }, time);
    await page.waitForFunction(() => !document.getElementById('student-video').seeking);
  };
  const sourceTime = time => page.waitForFunction(value => Math.abs(document.getElementById('student-video').currentTime - value) < .06, time);
  const caption = page.locator('#feedback-subtitle');
  const timestamp = page.locator('#feedback-timestamp');
  await sourceTime(5);
  assert.equal(await caption.isHidden(), true, 'Context has no feedback caption');
  assert.equal(await timestamp.textContent(), '0:08 – 0:10', 'The original feedback range is visible throughout the context');
  const corner = await timestamp.evaluate(node => {
    const bounds = node.getBoundingClientRect(), player = node.parentElement.getBoundingClientRect();
    return {top: bounds.top - player.top, left: bounds.left - player.left};
  });
  assert.ok(corner.top >= 12 && corner.top < 15 && corner.left >= 12 && corner.left < 15, 'Timestamp stays in the top-left corner');
  await seek(3.5); await sourceTime(8.5);
  assert.equal(await caption.textContent(), 'First response');
  await seek(5.5); await sourceTime(10);
  assert.equal(await caption.textContent(), 'First response', 'An overlapping section cannot interrupt the full first response');
  assert.equal(await page.locator('#student-video').evaluate(video => video.paused), true);
  await page.locator('#speed').selectOption('2');
  await page.locator('#play').click();
  await page.waitForFunction(() => {
    const slider = Number(document.getElementById('seek').value);
    const source = document.getElementById('student-video').currentTime;
    return slider > 6.05 && slider < 8 && source >= 6 && source < 8;
  });
  await page.locator('#play').click();
  assert.equal(await caption.isHidden(), true, 'Nearby context is replayed without the earlier response');
  assert.equal(await timestamp.textContent(), '0:09 – 0:11', 'The timestamp switches at the start of the next context');
  await seek(10.5); await sourceTime(10.5);
  assert.equal(await caption.textContent(), 'Nearby response');
  assert.ok(await page.locator('.teacher-overlay:not([hidden]) video').evaluate(video => video.duration - video.currentTime < .06), 'Short teacher response holds its last frame');
  await seek(10.8);
  await page.locator('#play').click();
  await page.waitForFunction(() => document.getElementById('student-video').currentTime > 27.05);
  await page.locator('#play').click();
  assert.ok(await page.locator('#student-video').evaluate(video => video.currentTime < 30), 'Playback jumps over the gap to three seconds before the note');
  await seek(11); await sourceTime(27);
  assert.equal(await caption.isHidden(), true);
  assert.equal(await timestamp.textContent(), '0:30', 'Point feedback shows its original timestamp');
  await seek(14); await sourceTime(30);
  assert.equal(await caption.textContent(), 'Later note');
  await page.locator('#timeline-markers button').filter({hasText: '00:08'}).click();
  await sourceTime(8);
  assert.ok(Math.abs(Number(await page.locator('#seek').inputValue()) - 3) < .02, 'Feedback buttons seek on the export clock');
  await page.locator('#feedback-note').fill('Edited response caption');
  assert.equal(await page.locator('#student-preview').isChecked(), true, 'Typing keeps quick preview enabled');
  await seek(3.2); await sourceTime(8.2);
  assert.equal(await caption.textContent(), 'Edited response caption', 'Caption edits appear immediately');
  await page.locator('#feedback-end').fill('12');
  await page.locator('#feedback-end').dispatchEvent('change');
  assert.equal(Number(await page.locator('#seek').getAttribute('max')), 22, 'Timing edits immediately update preview');
  assert.equal(await timestamp.textContent(), '0:08 – 0:12');
  await page.locator('#feedback-end').fill('10');
  await page.locator('#feedback-end').dispatchEvent('change');
  assert.equal(Number(await page.locator('#seek').getAttribute('max')), 21);
  await seek(19.2); await sourceTime(60);
  assert.equal(await caption.textContent(), 'Final note');
  await page.locator('#play').click();
  await page.waitForFunction(() => Number(document.getElementById('seek').value) === 21 && document.getElementById('play').getAttribute('aria-label') === 'Play video');
  assert.equal(await page.locator('#play').getAttribute('aria-label'), 'Play video', 'Preview stops at the last feedback end');
  await page.locator('#play').click();
  await page.waitForFunction(() => document.getElementById('student-video').currentTime < 6);
  await page.locator('#play').click();
  await page.locator('#student-preview').uncheck();
  assert.equal(await timestamp.isHidden(), true, 'Original timestamps hide outside student preview');
  assert.equal(Number(await page.locator('#seek').getAttribute('max')), 60, 'Normal review restores the full source timeline');
  assert.deepEqual(await page.evaluate(() => window.__renderWorkers), [], 'Opening, editing, and playing preview never starts a render worker');
  assert.deepEqual(requests, [], 'Quick preview never requests an export');
  assert.equal(await page.locator('#render-status').isHidden(), true);
  // Export alone renders the latest saved form, independently of quick preview.
  await page.waitForSelector('#save-state:has-text("Saved locally")');
  await page.evaluate(() => {window.VideoEncoder = window.__encoder;});
  await page.locator('#export').click();
  await page.waitForFunction(() => window.__renderWorkers.length === 1);
  await page.locator('#student-preview').check();
  await page.locator('#student-preview').uncheck();
  await page.waitForFunction(() => /[.]mp4 exported[.]/.test(document.getElementById('toast').textContent || ''), null, {timeout: 120000});
  assert.ok(requests.every(url => url.includes('/api/export/rendered?')), 'Final export is rendered by JavaScript');
  const exported = await page.evaluate(async () => {const data = await (await fetch('/api/state')).json(); return data.state.submissions[0].last_export;});
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', exported.path], {windowsHide: true, encoding: 'utf8'});
  assert.equal(probe.status, 0, probe.stderr);
  const info = JSON.parse(probe.stdout);
  assert.deepEqual(info.streams.map(stream => stream.codec_name), ['h264']);
  assert.ok(Math.abs(Number(info.format.duration) - 21) < .05);
  const picture = await page.evaluate(async url => {
    const video = document.createElement('video'); video.muted = true; video.src = url;
    await new Promise((resolve, reject) => {video.onloadeddata = resolve; video.onerror = reject;});
    video.currentTime = 3.5; await new Promise(resolve => {video.onseeked = resolve;});
    const canvas = document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    const context = canvas.getContext('2d'); context.drawImage(video, 0, 0);
    const pixel = x => [...context.getImageData(Math.floor(x * canvas.width), Math.floor(canvas.height / 2), 1, 1).data].slice(0, 3);
    const data = context.getImageData(0, Math.floor(canvas.height * .7), canvas.width, Math.floor(canvas.height * .3)).data;
    let white = 0; for (let i = 0; i < data.length; i += 4) if (data[i] > 160 && data[i+1] > 160 && data[i+2] > 160) white++;
    video.removeAttribute('src'); video.load();
    return {left: pixel(.35), right: pixel(.65), white};
  }, url + '/exports/' + encodeURIComponent(exported.filename));
  assert.ok(picture.left[2] > 180 && picture.right[0] > 180, 'Only the final MP4 has the side-by-side composite');
  assert.ok(picture.white > 10, 'Final export has burned-in captions');
  await page.locator('#export').click();
  await page.locator('#cancel-render').click();
  await page.waitForFunction(() => document.getElementById('render-status').hidden && !document.getElementById('export').disabled);
  assert.equal(await page.locator('#student-preview').isChecked(), false, 'Cancelling export does not toggle preview');
  await page.evaluate(() => {window.VideoEncoder = undefined;});
  await page.locator('#student-preview').check();
  await seek(3.2); await sourceTime(8.2);
  assert.equal(await caption.textContent(), 'Edited response caption', 'Preview still works without an encoder');
  await page.locator('#export').click();
  await page.waitForFunction(() => /WebCodecs/.test(document.getElementById('toast').textContent || ''));
  assert.equal(await page.locator('#student-preview').isChecked(), true, 'An unsupported export cannot disable preview');
  await page.locator('#student-preview').uncheck();
  // Whole-review corrections use ordinary video playback too.
  for (const standalone of [false, true]) {
    await page.evaluate(async standalone => {
      const data = await (await fetch('/api/state')).json(); const item = data.state.submissions[0];
      const response = item.correction?.asset_id || item.feedback.find(row => row.clips.length).clips[0].asset_id;
      item.correction = {asset_id: response, note: 'Final correction caption'};
      if (standalone) item.feedback = [];
      await fetch('/api/state', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({state: data.state, revision: data.revision})});
    }, standalone);
    await page.reload(); await page.waitForFunction(() => document.getElementById('student-video').readyState >= 2);
    await page.locator('#student-preview').check();
    await page.waitForFunction(() => document.querySelector('.preview-tail video')?.readyState >= 2);
    assert.equal(Number(await page.locator('#seek').getAttribute('max')), standalone ? 3 : 24);
    await seek(standalone ? 1 : 22);
    assert.equal(await page.locator('.preview-tail').isVisible(), true);
    assert.equal(await caption.textContent(), 'Final correction caption');
    assert.equal(await timestamp.isHidden(), true);
    await page.locator('#student-preview').uncheck();
  }
  assert.deepEqual(errors, []);
  console.log('PASS: instant editable preview without WebCodecs or rendering; context, timestamps, holds, tail corrections, final-only MP4 export, cancellation, and unsupported-encoder isolation.');
})().catch(error => {console.error(error); console.error(output); process.exitCode = 1;}).finally(async () => {
  if (browser) await browser.close();
  server.kill('SIGTERM');
});
