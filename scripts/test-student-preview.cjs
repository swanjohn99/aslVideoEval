// Render a physical MP4 in a real browser with server media tools disabled.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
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
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.waitForFunction(() => document.getElementById('student-video').readyState >= 2);
  const requests = [];
  page.on('request', request => {if (request.url().includes('/api/export')) requests.push(request.url());});
  const ready = () => page.waitForFunction(() => {
    const video = document.getElementById('rendered-video');
    return !video.hidden && video.readyState >= 2 && video.src.startsWith('blob:');
  }, null, {timeout: 120000});
  await page.locator('#student-preview').check();
  await ready();
  assert.equal(await page.locator('.teacher-overlay').count(), 0, 'Preview plays one physically rendered MP4');
  assert.equal(await page.locator('#student-video').evaluate(video => video.paused), true);
  const end = Number(await page.locator('#seek').getAttribute('max'));
  assert.equal(end, 21, 'Drafts, gaps, and trailing footage add no time');
  assert.equal(await page.locator('#rendered-video').evaluate(video => video.duration), end);
  assert.deepEqual(requests, [], 'Preview never calls a server render endpoint');
  const seek = async time => {
    await page.locator('#seek').evaluate((slider, value) => {slider.value = value; slider.dispatchEvent(new Event('input', {bubbles: true}));}, time);
    await page.waitForFunction(time => {const video = document.getElementById('rendered-video'); return !video.seeking && Math.abs(video.currentTime - time) < .05;}, time);
  };
  const pixels = () => page.locator('#rendered-video').evaluate(video => {
    const canvas = document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    const context = canvas.getContext('2d'); context.drawImage(video, 0, 0);
    const pixel = (x, y) => [...context.getImageData(Math.floor(x * canvas.width), Math.floor(y * canvas.height), 1, 1).data].slice(0, 3);
    const white = (y, height) => {const data = context.getImageData(0, y, canvas.width, height).data; let count = 0; for (let i = 0; i < data.length; i += 4) if (data[i] > 160 && data[i+1] > 160 && data[i+2] > 160) count++; return count;};
    return {left: pixel(.35, .5), right: pixel(.65, .5), stamp: white(0, Math.floor(canvas.height * .3)), caption: white(Math.floor(canvas.height * .7), Math.floor(canvas.height * .3))};
  });
  const blue = pixel => pixel[2] > 180 && pixel[0] < 60 && pixel[1] < 60;
  const red = pixel => pixel[0] > 180 && pixel[1] < 60 && pixel[2] < 60;
  await seek(1);
  let picture = await pixels();
  assert.ok(blue(picture.left) && blue(picture.right), 'Context shows the student full frame');
  assert.ok(picture.stamp > 10, 'Original timestamp is burned into the video');
  assert.equal(picture.caption, 0, 'Context contains no response caption');
  await seek(3.5); picture = await pixels();
  assert.ok(blue(picture.left) && red(picture.right), 'Student and teacher are physically composited side by side');
  assert.ok(picture.caption > 10, 'The response caption is burned into the MP4');
  await page.screenshot({path: path.join(root, 'test-results', 'browser-rendered-preview.png'), fullPage: true});
  await page.locator('#play').click();
  await page.waitForFunction(() => !document.getElementById('rendered-video').paused);
  await page.locator('#server').click();
  assert.equal(await page.locator('#rendered-video').evaluate(video => video.paused), true, 'Opening a dialog pauses the rendered preview');
  await page.locator('#server-dialog [data-close]').click();
  await seek(5.5); picture = await pixels();
  assert.ok(red(picture.right), 'The full response continues after the student range ends');
  await seek(6.5); picture = await pixels();
  assert.ok(blue(picture.left) && blue(picture.right), 'Nearby context repeats after the complete first response');
  await seek(10.5); picture = await pixels();
  assert.ok(picture.right[1] > 150 && picture.right[0] < 60, 'A short teacher response holds its final frame');
  await seek(19.2); picture = await pixels();
  assert.ok(blue(picture.left) && picture.caption > 10, 'Final student frame holds through the final note');
  await page.locator('#speed').selectOption('2');
  assert.equal(await page.locator('#rendered-video').evaluate(video => video.playbackRate), 2);
  await seek(20.8); await page.locator('#play').click();
  await page.waitForFunction(() => document.getElementById('rendered-video').ended);
  await page.locator('#play').click();
  await page.waitForFunction(() => document.getElementById('rendered-video').currentTime < 1);
  await page.locator('#play').click();
  await page.locator('#timeline-markers button').filter({hasText: '00:08'}).click();
  assert.ok(Math.abs(Number(await page.locator('#seek').inputValue()) - 3) < .02, 'Feedback buttons seek within the joined MP4');
  const firstUrl = await page.locator('#rendered-video').getAttribute('src');
  await page.locator('#feedback-note').fill('Edited response caption');
  assert.equal(await page.locator('#student-preview').isChecked(), false, 'Changing visible feedback invalidates the preview');
  await page.waitForSelector('#save-state:has-text("Saved locally")');
  await page.locator('#student-preview').check(); await ready();
  const renderedUrl = await page.locator('#rendered-video').getAttribute('src');
  assert.notEqual(renderedUrl, firstUrl, 'Edited feedback generates a fresh physical video');
  const previewBytes = Buffer.from(await page.evaluate(async url => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], renderedUrl));
  await page.locator('#export').click();
  await page.waitForFunction(() => /[.]mp4 exported[.]/.test(document.getElementById('toast').textContent || ''), null, {timeout: 120000});
  assert.ok(requests.some(url => url.includes('/api/export/rendered?')), 'Export uploads the already rendered MP4');
  assert.ok(requests.every(url => url.includes('/api/export/rendered?')), 'Export never requests native rendering');
  assert.equal(await page.locator('#rendered-video').getAttribute('src'), renderedUrl, 'Export reuses the exact preview file');
  const exported = await page.evaluate(async () => {const data = await (await fetch('/api/state')).json(); return data.state.submissions[0].last_export;});
  assert.deepEqual(fs.readFileSync(exported.path), previewBytes, 'The saved MP4 is byte-for-byte the previewed MP4');
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', exported.path], {windowsHide: true, encoding: 'utf8'});
  assert.equal(probe.status, 0, probe.stderr);
  const info = JSON.parse(probe.stdout);
  assert.deepEqual(info.streams.map(stream => stream.codec_name), ['h264'], 'Export is a silent H.264 video');
  assert.ok(Math.abs(Number(info.format.duration) - 21) < .05);
  await page.locator('#student-preview').uncheck();
  assert.equal(Number(await page.locator('#seek').getAttribute('max')), 60, 'Original review restores the source timeline');
  // The renderer also handles an untimed correction alone and as a tail.
  for (const append of [false, true]) {
    const bytes = await page.evaluate(async append => {
      const {renderVideo} = await import('/video-renderer.js');
      const {videoComposition} = await import('/video-composition.js');
      const data = await (await fetch('/api/state')).json(), item = data.state.submissions[0];
      const correction = item.feedback.find(row => row.clips.length).clips[0];
      const snapshot = {...item, feedback: append ? item.feedback : [], correction: {asset_id: correction.asset_id, note: 'Final caption'}};
      const result = await renderVideo(videoComposition(snapshot, new Map(data.assets.map(asset => [asset.id, asset])), data.state.library));
      return [...new Uint8Array(await result.blob.arrayBuffer())];
    }, append);
    const file = path.join(root, 'test-results', append ? 'browser-with-tail.mp4' : 'browser-correction-only.mp4');
    fs.writeFileSync(file, Buffer.from(bytes));
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], {windowsHide: true, encoding: 'utf8'});
    assert.equal(probe.status, 0, probe.stderr);
    const info = JSON.parse(probe.stdout);
    assert.ok(Math.abs(Number(info.format.duration) - (append ? 24 : 3)) < .05, 'Untimed correction duration is preserved');
    assert.deepEqual(info.streams.map(stream => stream.codec_name), ['h264']);
  }
  // Cancellation tears down the worker and returns to the original video.
  await page.locator('#feedback-note').fill('Render to cancel');
  await page.waitForSelector('#save-state:has-text("Saved locally")');
  await page.locator('#student-preview').check();
  await page.locator('#cancel-render').click();
  await page.waitForFunction(() => !document.getElementById('student-preview').checked && document.getElementById('render-status').hidden);
  assert.equal(await page.locator('#student-video').isVisible(), true);
  // Unsupported contexts give an actionable message with no silent fallback.
  await page.evaluate(() => {window.VideoEncoder = undefined;});
  await page.locator('#student-preview').click();
  await page.waitForFunction(() => !document.getElementById('student-preview').checked);
  assert.match(await page.locator('#toast').textContent(), /WebCodecs/);
  assert.deepEqual(errors, []);
  console.log('PASS: browser-only MP4 composition, captions, context, frame holds, transport, cache invalidation/reuse, byte-identical export, cancellation, unsupported-browser handling; no server media tools.');
})().catch(error => {console.error(error); console.error(output); process.exitCode = 1;}).finally(async () => {
  if (browser) await browser.close();
  server.kill('SIGTERM');
});
