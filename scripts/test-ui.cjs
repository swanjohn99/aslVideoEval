const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {spawn, spawnSync} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {findPython, loadPlaywright, browserOptions} = require('./dev-runtime.cjs');
const root = path.resolve(__dirname, '..');
const outputs = path.join(root, 'test-results');
const run = path.join(outputs, 'ui-' + randomUUID());
fs.mkdirSync(run, {recursive: true});
let server;
let serverOutput = '';
let url;
let browser;
let serverError;

async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    if (serverError) throw serverError;
    if (server.exitCode !== null) throw new Error('Test server exited: ' + serverOutput);
    if (url) {
      try {const response = await fetch(url + '/api/health'); if (response.ok) return;}
      catch {}
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('Local test server did not become ready: ' + serverOutput);
}

(async () => {
  const playwright = loadPlaywright();
  const python = findPython(root);
  for (const command of ['ffmpeg', 'ffprobe']) {
    const result = spawnSync(command, ['-version'], {windowsHide: true});
    assert.equal(result.status, 0, `${command} must be installed and available on PATH for UI tests.`);
  }
  const manifestPath = path.join(root, 'student-assignments', 'manifest.json');
  const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : [];
  const demos = Array.isArray(manifest) ? manifest : manifest.videos;
  const demo = demos.find(item => fs.existsSync(path.join(root, 'student-assignments', item.filename)));
  let media = demo ? path.join(root, 'student-assignments', demo.filename) : path.join(run, 'test-fixture-not-asl.mp4');
  if (!demo) {
    const fixture = spawnSync('ffmpeg', ['-nostdin','-v','error','-y','-f','lavfi','-i','testsrc2=size=640x360:rate=30','-t','10','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',media], {windowsHide:true});
    assert.equal(fixture.status, 0, 'Create isolated test media: ' + fixture.stderr?.toString());
    console.log('Using explicitly labeled synthetic test media; this is not a downloaded ASL demo.');
  }
  const sourceFolder = path.join(run, 'video', 'Class videos');
  fs.mkdirSync(sourceFolder, {recursive: true});
  fs.copyFileSync(media, path.join(sourceFolder, path.basename(media)));
  server = spawn(python.command, [...python.args, path.join(root, 'app.py'), '--port', '0', '--data', path.join(run, 'data'), '--no-demos'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {...process.env, ASL_TEST_SOURCE_FOLDER: sourceFolder},
  });
  server.on('error', error => {serverError = error;});
  server.stdout.on('data', value => {
    serverOutput += value;
    const ready = serverOutput.match(/ASL Review is ready: (http:\/\/127\.0\.0\.1:\d+)\//);
    if (ready) url = ready[1];
  });
  server.stderr.on('data', value => {serverOutput += value;});
  await waitForServer();
  browser = await playwright.chromium.launch(browserOptions(path.join(run, 'downloads')));
  const context = await browser.newContext({viewport: {width: 1440, height: 1000}, permissions: ['camera'], acceptDownloads: true});
  // Simulated gamepad data tests the input state machine, not physical hardware.
  await context.addInitScript(() => {
    window.__testPad = null;
    Object.defineProperty(navigator, 'getGamepads', {value: () => [window.__testPad]});
  });
  const page = await context.newPage(); const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const failedApi = [];
  page.on('response', response => {if (response.url().includes('/api/') && response.status() >= 400) failedApi.push(response.status() + ' ' + response.url());});
  await page.goto(url); await page.waitForSelector('#save-state:has-text("Saved locally")');
  assert.equal(await page.locator('#submission-panel, #assignment-dialog, #menu, #menu-dialog').count(), 0, 'Assignment panel and review menu are removed');
  assert.equal(await page.locator('#server').textContent(), 'Server');
  assert.equal(await page.locator('#server').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(39, 133, 71)', 'Server button is green');
  await page.locator('#server').click();
  await page.waitForSelector('#server-status:has-text("Server is running.")');
  assert.equal(await page.locator('#server-address').textContent(), url);
  await page.locator('#server-dialog [data-close]').click();
  assert.equal(await page.locator('#mode').count(), 0, 'Sofa/desk view toggle is removed');
  assert.equal(await page.locator('.workspace').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length), 2, 'Video list stays beside the player');
  await page.screenshot({path: path.join(run, 'review-layout.png'), fullPage: true});
  await page.setViewportSize({width: 390, height: 844});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'Mobile layout has no horizontal overflow');
  assert.equal(await page.locator('#video-list-panel').evaluate(node => node.getBoundingClientRect().right <= document.querySelector('.review-stage').getBoundingClientRect().left), true, 'Video list stays left of the player on mobile');
  await page.locator('#server').click();
  await page.waitForSelector('#server-status:has-text("Server is running.")');
  await page.screenshot({path: path.join(run, 'mobile-server.png'), fullPage: true});
  await page.locator('#server-dialog [data-close]').click();
  await page.setViewportSize({width: 1440, height: 1000});
  await page.waitForSelector('#save-state:has-text("Saved locally")');
  await page.locator('#video-folders').click();
  await page.waitForFunction(() => document.getElementById('busy').hidden && document.getElementById('review-progress').textContent.includes('of 1 reviews'), null, {timeout: 90000});
  assert.match(await page.locator('#review-progress').textContent(), /of 1 reviews/, 'Browse for video loads folder videos');
  assert.equal(await page.locator('#video-list .video-list-card').count(), 1, 'Video details appear in the list');
  assert.equal(await page.locator('#video-list-panel').evaluate(node => getComputedStyle(node).overflowY), 'auto', 'Video list scrolls independently');
  await page.locator('#video-folders').click();
  await page.waitForFunction(() => document.getElementById('busy').hidden && document.getElementById('review-progress').textContent.includes('of 1 reviews'), null, {timeout: 90000});
  await page.waitForFunction(() => document.getElementById('student-video').readyState >= 2, null, {timeout: 90000});
  assert.equal(await page.locator('#student-title').textContent(), path.basename(media, path.extname(media)), 'The first folder submission is selected for review immediately');
  await page.reload();
  await page.waitForSelector('#save-state:has-text("Saved locally")');
  const workspace = await (await fetch(url + '/api/state')).json();
  const workingView = await page.evaluate(() => JSON.parse(sessionStorage.getItem('still-window-view')));
  assert.equal(workingView.session.source_folder.replace(/\\/g, '/').toLowerCase(), sourceFolder.replace(/\\/g, '/').toLowerCase(), 'The window source folder persists after reload');
  assert.equal(workspace.source_folder, '', 'Browsing does not change shared folder preferences');
  assert.match(await page.locator('#review-progress').textContent(), /of 1 reviews/, 'Folder submissions persist after reload');
  await page.waitForFunction(() => document.getElementById('student-video').readyState >= 2, null, {timeout: 90000});
  // External exports must show up without relying on this workspace's saved status.
  const evaluated = path.join(sourceFolder, 'evaluated');
  fs.mkdirSync(evaluated, {recursive: true});
  const evaluatedFile = path.join(evaluated, path.basename(media, path.extname(media)) + '_uploaded.mp4');
  const exportedBadge = page.locator('#video-list .video-list-status.exported');
  fs.copyFileSync(media, evaluatedFile);
  await page.reload();
  await page.waitForSelector('#save-state:has-text("Saved locally")');
  await exportedBadge.waitFor();
  assert.equal(await exportedBadge.textContent(), 'Uploaded', 'Reload detects existing uploaded exports for unreviewed videos');
  const plainExport = path.join(evaluated, path.basename(media, path.extname(media)) + '.mp4');
  fs.renameSync(evaluatedFile, plainExport);
  await page.waitForFunction(() => document.querySelector('#video-list .video-list-status')?.textContent === 'Exported', null, {timeout: 20000});
  fs.renameSync(plainExport, evaluatedFile);
  await page.waitForFunction(() => document.querySelector('#video-list .video-list-status')?.textContent === 'Uploaded', null, {timeout: 20000});
  fs.unlinkSync(evaluatedFile);
  await exportedBadge.waitFor({state: 'hidden', timeout: 20000});
  assert.equal(await page.locator('#video-list .video-list-status').textContent(), 'Unreviewed', 'Polling notices removed exports without changing review status');
  fs.copyFileSync(media, evaluatedFile);
  await page.locator('#video-folders').click();
  await exportedBadge.waitFor();
  fs.unlinkSync(evaluatedFile);
  await page.locator('#video-path .path-choice').last().dispatchEvent('change');
  await exportedBadge.waitFor({state: 'hidden'});
  assert.equal(await page.locator('#video-list .video-list-status').textContent(), 'Unreviewed', 'Reopening the current breadcrumb rescans export files');
  const addedSource = path.join(sourceFolder, 'Added while page closed.mp4');
  fs.copyFileSync(media, addedSource);
  await page.reload();
  await page.waitForSelector('#save-state:has-text("Saved locally")');
  assert.equal(await page.locator('#video-list .video-list-card').count(), 2, 'Reload immediately scans for new source videos');
  fs.unlinkSync(addedSource);
  await page.reload();
  await page.waitForSelector('#save-state:has-text("Saved locally")');
  assert.equal(await page.locator('#video-list .video-list-card').count(), 1);
  async function testEvaluatedFolder() {
    // Simulate choosing the evaluated subfolder with the native folder picker.
    await page.waitForSelector('#save-state:has-text("Saved locally")');
    await page.route('**/api/pick-source-folder', async route => {
      const request = route.request().postDataJSON();
      const imported = await (await fetch(url + '/api/folder-view', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({path: path.join(sourceFolder, 'evaluated'), assignment_id: request.assignment_id}),
      })).json();
      await route.fulfill({json: imported});
    });
    await page.locator('#video-folders').click();
    await page.waitForSelector('#evaluated-warning:not([hidden])');
    await page.waitForFunction(() => document.getElementById('busy').hidden && document.getElementById('student-video').readyState >= 2);
    assert.match(await page.locator('#evaluated-warning').textContent(), /Do not edit/);
    for (const id of ['add-feedback', 'export', 'track-motion', 'view-points', 'controller-status', 'feedback-note']) {
      assert.equal(await page.locator('#' + id).isDisabled(), true, id + ' is disabled for evaluated videos');
    }
    for (const id of ['play', 'back', 'forward', 'loop', 'fullscreen', 'seek', 'speed', 'previous-student', 'next-student', 'video-folders']) {
      assert.equal(await page.locator('#' + id).isEnabled(), true, id + ' stays available for playback or changing folders');
    }
    await page.locator('#server').click();
    await page.waitForSelector('#server-status:has-text("Server is running.")');
    await page.locator('#server-dialog [data-close]').click();
    await page.locator('#play').click();
    await page.waitForFunction(() => !document.getElementById('student-video').paused);
    await page.locator('#play').click();
    await page.locator('#seek').evaluate(node => {node.value = 1; node.dispatchEvent(new Event('input', {bubbles: true}));});
    await page.locator('#speed').selectOption('0.5');
    assert.equal(await page.locator('#student-video').evaluate(video => video.playbackRate), .5);
    await page.locator('#play').focus();
    for (const key of ['i', 'o', 'm', 'r', 'f', 'e', 'Control+z', 'Meta+z']) await page.keyboard.press(key);
    await page.evaluate(() => {window.__testPad = {index: 0, id: 'Test standard controller', mapping: 'standard', axes: [0,0], buttons: Array.from({length: 16}, () => ({pressed: false, value: 0}))};});
    await page.waitForTimeout(150);
    for (const index of [2, 3, 4, 5, 9]) {
      await page.evaluate(index => {window.__testPad.buttons[index] = {pressed: true, value: 1};}, index);
      await page.waitForTimeout(100);
      await page.evaluate(index => {window.__testPad.buttons[index] = {pressed: false, value: 0};}, index);
      await page.waitForTimeout(100);
    }
    await page.evaluate(() => {window.__testPad = null;});
    assert.equal(await page.locator('dialog[open]').count(), 0, 'Editing shortcuts and controller buttons cannot open dialogs');
    const {state: readOnlyState} = await (await fetch(url + '/api/state')).json();
    assert.ok(readOnlyState.submissions.filter(item => item.asset_id !== workspace.state.submissions[0].asset_id).every(item => item.feedback.length === 0), 'Evaluated videos gain no feedback from blocked controls');
    await page.screenshot({path: path.join(run, 'evaluated-read-only.png'), fullPage: true});
    await page.reload();
    await page.waitForSelector('#evaluated-warning:not([hidden])');
    assert.equal(await page.locator('#add-feedback').isDisabled(), true, 'Read-only protection persists after reload');
    if (process.argv.includes('--evaluated-only')) {
      const editor = await context.newPage();
      editor.on('pageerror', error => errors.push(error.message));
      editor.on('response', response => {if (response.url().includes('/api/') && response.status() >= 400) failedApi.push(response.status() + ' ' + response.url());});
      await editor.addInitScript(view => sessionStorage.setItem('still-window-view', JSON.stringify(view)), workingView);
      await editor.goto(url);
      await editor.waitForFunction(() => document.getElementById('student-video').readyState >= 2);
      await editor.locator('#add-feedback').click();
      await editor.locator('#feedback-note').fill('Saved while another window watches evaluated videos.');
      await editor.waitForSelector('#save-state:has-text("Saved locally")');
      const saved = await (await fetch(url + '/api/state')).json();
      const initialCount = Number((await page.locator('#review-progress').textContent()).match(/of (\d+) reviews/)[1]);
      const selectedTitle = await page.locator('#student-title').textContent();
      await page.bringToFront();
      fs.copyFileSync(media, path.join(sourceFolder, 'evaluated', 'Newly evaluated.mp4'));
      await page.waitForFunction(count => document.getElementById('review-progress').textContent.includes(`of ${count + 1} reviews`), initialCount);
      assert.equal(await page.locator('#student-title').textContent(), selectedTitle, 'New arrivals preserve the selected video');
      assert.equal((await (await fetch(url + '/api/state')).json()).revision, saved.revision, 'Watching and refreshing never changes the shared revision');
      await page.locator('#next-student').click();
      await page.waitForFunction(() => document.getElementById('student-video').readyState >= 2);
      await page.reload();
      await page.waitForSelector('#student-title:has-text("Newly evaluated")');
      await editor.bringToFront();
      await editor.locator('#feedback-note').fill('A second edit still saves without a viewer conflict.');
      await editor.waitForSelector('#save-state:has-text("Saved locally")');
      assert.equal(await editor.locator('#evaluated-warning').isHidden(), true, 'The editing window retains its working folder');
      assert.equal(await page.locator('#add-feedback').isDisabled(), true, 'The evaluated window remains read-only');
      assert.ok((await (await fetch(url + '/api/state')).json()).state.submissions[0].feedback[0].note.includes('second edit'));
      await editor.close();
      await page.bringToFront();
    }
    await page.unroute('**/api/pick-source-folder');
    await page.locator('#video-folders').click();
    await page.waitForFunction(() => document.getElementById('busy').hidden && document.getElementById('evaluated-warning').hidden);
    assert.equal(await page.locator('#add-feedback').isEnabled(), true, 'Editing returns after browsing back to the original folder');
  }
  if (process.argv.includes('--evaluated-only')) {
    fs.mkdirSync(path.join(sourceFolder, 'evaluated'), {recursive: true});
    fs.copyFileSync(media, path.join(sourceFolder, 'evaluated', path.basename(media)));
    await testEvaluatedFolder();
    assert.deepEqual(errors, [], 'No browser script errors');
    assert.deepEqual(failedApi, [], 'No failed app API requests');
    console.log('PASS: evaluated-folder warning, disabled editing controls and shortcuts, playback, reload, and switching back to the original folder.');
    console.log('Screenshots and isolated test data: ' + run);
    return;
  }
  assert.equal(await page.locator('#export').isDisabled(), true, 'Export stays off until a note, clip, or untimed correction exists');
  const reviewTime = () => page.locator('#student-video').evaluate(video => video.currentTime);
  await page.waitForFunction(() => document.getElementById('student-video').readyState >= 2);
  await page.locator('#student-video').evaluate(video => {video.pause();video.currentTime=2;});
  await page.waitForFunction(() => !document.getElementById('student-video').seeking && Math.abs(document.getElementById('student-video').currentTime - 2) < .015);
  await page.locator('#forward').click();
  assert.ok(Math.abs(await reviewTime()-2.1)<.015, 'Forward button steps the paused video');
  await page.locator('#back').click();
  assert.ok(Math.abs(await reviewTime()-2)<.015, 'Back button steps the paused video');
  await page.locator('#seek').focus();
  await page.keyboard.press('ArrowRight');
  assert.ok(Math.abs(await reviewTime()-2.1)<.015, 'Right arrow works with the timeline focused');
  await page.keyboard.press('Shift+ArrowLeft');
  assert.ok(Math.abs(await reviewTime()-1.1)<.015, 'Shift plus arrow steps one second');
  await page.locator('#student-video').evaluate(video => {video.currentTime=0;});
  await page.keyboard.press('ArrowRight');
  assert.ok(Math.abs(await reviewTime()-.1)<.015, 'Seeking from zero uses the displayed frame rather than a stale saved position');
  await page.locator('#student-video').evaluate(video => video.play());
  await page.locator('#play').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('#student-video').evaluate(video=>video.paused), true, 'Fine seeking pauses playback so the step remains visible');
  await page.keyboard.press('r');
  assert.equal(await page.locator('#recorder-dialog[open]').count(), 0, 'A response requires a marked range');
  await page.keyboard.press('f');
  await page.waitForSelector('#library-dialog[open]');
  assert.equal(await page.locator('#library-dialog[open]').count(), 1, 'Find a saved clip opens without a marked range');
  await page.locator('#library-dialog [data-close]').click();
  await page.waitForFunction(() => !document.getElementById('library-dialog').open);
  await page.locator('#student-video').evaluate(video => {video.pause(); video.currentTime = 2;});
  assert.equal(await page.locator('#mark-in, #mark-out').count(), 0, 'Mark range buttons are temporarily disabled');
  await page.keyboard.press('i');
  await page.keyboard.press('o');
  await page.keyboard.press('r');
  assert.equal(await page.locator('#recorder-dialog[open]').count(), 0, 'Disabled mark shortcuts cannot create a range');
  await page.locator('#add-feedback').click();
  await page.locator('#feedback-end').fill('4');
  await page.locator('#feedback-end').dispatchEvent('change');
  await page.locator('#feedback-note').fill('Practice this phrase with the attached signed example.');
  const noteTime = await reviewTime();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await reviewTime(), noteTime, 'Text editing arrows do not seek the video');
  await page.locator('.private-details summary').click();
  await page.locator('#private-note').fill('PRIVATE-TEST-NOTE');
  assert.ok(Number(await page.locator('#feedback-start').inputValue()) >= 1.9);
  assert.ok(Number(await page.locator('#feedback-end').inputValue()) >= 3.9);

  await page.locator('#editor-record').click();
  await page.waitForFunction(() => !document.getElementById('record-start').disabled);
  await page.locator('#record-start').click();
  await page.waitForSelector('#recording-badge:not([hidden])', {timeout: 15000});
  await page.waitForTimeout(2600);
  await page.locator('#record-stop').click();
  await page.waitForSelector('#recorded-video:not([hidden])');
  await page.waitForFunction(() => !document.getElementById('record-use').disabled);
  assert.match(await page.locator('#recorder-message').textContent(), /Your correction is ready/, 'The take previews automatically and explains how to attach it');
  await page.locator('#trim-start').evaluate(node => {node.value = document.getElementById('trim-end').value; node.dispatchEvent(new Event('input', {bubbles: true}));});
  assert.equal(await page.locator('#record-use').isDisabled(), true, 'An empty trim cannot be attached');
  await page.locator('#trim-start').evaluate(node => {node.value = '.2'; node.dispatchEvent(new Event('input', {bubbles: true}));});
  await page.locator('#record-tags').fill('question, face, practice, QUESTION, ,');
  await page.screenshot({path: path.join(run, 'recording-tags.png'), fullPage: true});
  await page.locator('#record-use').click();
  await page.waitForFunction(() => !document.getElementById('recorder-dialog').open, null, {timeout: 90000});
  assert.equal(await page.locator('#record-accepted-dialog').count(), 0, 'Use this clip returns to review without another dialog');
  assert.equal(await page.locator('#attached-clips .attached-clip').count(), 1);
  const {state: recordedState} = await (await fetch(url + '/api/state')).json();
  assert.equal(recordedState.library.length, 1, 'Tagged recordings are saved automatically');
  assert.deepEqual(recordedState.library[0].tags, ['QUESTION', 'face', 'practice']);
  assert.equal(recordedState.library[0].inbox, false);
  assert.equal(recordedState.submissions[0].feedback[0].clips[0].library_id, recordedState.library[0].id);
  await page.locator('#attached-clips .attached-clip button').filter({hasText: 'Edit title and tags'}).click();
  assert.equal(await page.locator('#library-tags').inputValue(), '');
  assert.deepEqual(await page.locator('#library-tag-checks input:checked').evaluateAll(nodes => nodes.map(node => node.value).sort()), ['QUESTION', 'face', 'practice']);
  assert.equal(await page.locator('#library-title').inputValue(), 'QUESTION, face, practice');
  await page.locator('#library-title').fill('Question facial marker demonstration');
  await page.locator('#library-tags').fill('question, face, practice');
  await page.locator('#library-description').fill('A fake-camera test recording, not instructional ASL.');
  await page.locator('#library-aliases').fill('question face');
  await page.locator('#library-form button[type=submit]:visible').click();
  await page.locator('#editor-library').click();
  await page.locator('#library-search').fill('question face');
  await page.waitForSelector('.library-card');
  assert.equal(await page.locator('.library-card').count(), 1);
  await page.locator('[data-library-view="large"]').click();
  assert.equal(await page.locator('#library-results').getAttribute('data-view'), 'large');
  assert.equal(await page.locator('.library-card img').count(), 1, 'Large view shows thumbnails');
  await page.locator('[data-library-view="small"]').click();
  assert.equal(await page.locator('#library-results').getAttribute('data-view'), 'small');
  await page.locator('[data-library-view="list"]').click();
  assert.equal(await page.locator('.library-card img').count(), 0, 'List view has no thumbnails');
  await page.locator('.library-card button').filter({hasText: "Replace this section's clip"}).click();
  assert.equal(await page.locator('#library-dialog[open]').count(), 0, 'Replacing a saved clip returns to the correction section');
  assert.equal(await page.locator('#attached-clips .attached-clip').count(), 1, 'A section keeps one clip');
  await page.waitForFunction(() => document.getElementById('save-state').textContent === 'Saved locally');
  await page.locator('#student-preview').check();
  await page.waitForFunction(() => {const video = document.getElementById('rendered-video'); return !video.hidden && video.readyState >= 2;}, null, {timeout: 120000});
  assert.equal(await page.locator('.teacher-overlay').count(), 0, 'Preview uses a physically composited video');
  const mainVideo = page.locator('#rendered-video');
  const seekPreview = async time => {
    await page.locator('#seek').evaluate((slider, value) => {slider.value = String(value); slider.dispatchEvent(new Event('input', {bubbles: true}));}, time);
    await page.waitForFunction(value => Math.abs(document.getElementById('rendered-video').currentTime - value) < .015 && !document.getElementById('rendered-video').seeking, time);
  };
  await seekPreview(2);
  await mainVideo.focus(); await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => Math.abs(document.getElementById('rendered-video').currentTime - 2.1) < .015);
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => Math.abs(document.getElementById('rendered-video').currentTime - 2) < .015);
  await page.locator('#export').focus(); await page.keyboard.press('Shift+ArrowRight');
  await page.waitForFunction(() => Math.abs(document.getElementById('rendered-video').currentTime - 3) < .015);
  await page.locator('#speed').selectOption('0.5');
  await page.locator('#play').click();
  await page.waitForFunction(() => document.getElementById('rendered-video').currentTime > 3.1);
  assert.equal(await mainVideo.evaluate(video => video.playbackRate), .5);
  await page.locator('#play').click();
  assert.equal(await mainVideo.evaluate(video => video.paused), true);
  await page.screenshot({path: path.join(run, 'rendered-preview.png'), fullPage: true});
  const renderedUrl = await mainVideo.getAttribute('src');
  await page.locator('#student-preview').uncheck();
  assert.equal(await page.locator('#student-video').isVisible(), true);
  await page.locator('#student-preview').check();
  await page.waitForFunction(() => !document.getElementById('rendered-video').hidden);
  assert.equal(await mainVideo.getAttribute('src'), renderedUrl, 'Reopening reuses the rendered MP4');
  // The legacy interactive ZIP still preserves its existing overlay metadata.
  const savedWorkspace = await (await fetch(url + '/api/state')).json();
  const savedLayout = savedWorkspace.state.submissions[0].feedback[0].clips[0].overlay || {x: .65, y: .04, size: .32};
  const downloads = [];
  page.on('download', download => downloads.push(download.suggestedFilename()));
  await page.locator('#export').click();
  await page.waitForFunction(() => {
    const text = document.getElementById('toast').textContent || '';
    return text.includes('Export started') || /\.mp4 exported\./.test(text);
  });
  if ((await page.locator('#toast').textContent()).includes('Export started')) {
    assert.equal(await page.locator('#busy').isHidden(), true, 'Export does not block the review');
    assert.equal(await page.locator('#play').isDisabled(), false, 'Review stays available while export renders');
  }
  await page.waitForFunction(() => /\.mp4 exported\./.test(document.getElementById('toast').textContent || ''), null, {timeout:180000});
  const exportToast = await page.locator('#toast').textContent();
  const exportedName = exportToast.match(/(\S+\.mp4) exported/)[1];
  const exportToastPath = exportToast.toLowerCase().replace(/\\/g, '/');
  const sourcePath = sourceFolder.replace(/\\/g, '/').toLowerCase();
  assert.ok(exportToastPath.includes(sourcePath + '/evaluated'), 'Export confirmation shows the evaluated folder');
  const exportedPath = path.join(sourceFolder, 'evaluated', exportedName);
  assert.ok(fs.statSync(exportedPath).size > 1000, 'The rendered video is saved in the evaluated folder');
  assert.equal(path.basename(exportedPath), path.basename(media), 'Exported video keeps the original file name');
  assert.deepEqual(downloads, [], 'Export does not open a download dialog');
  fs.copyFileSync(exportedPath, path.join(run, 'feedback.mp4'));
  const videoProbe = spawnSync('ffprobe', ['-v','error','-show_format','-of','json',path.join(run,'feedback.mp4')], {windowsHide:true});
  assert.equal(videoProbe.status, 0, 'Combined export is a readable video');
  assert.ok(Number(JSON.parse(videoProbe.stdout).format.duration) > 1);
  const packageSubmissionId = (await (await fetch(url+'/api/state')).json()).state.submissions[0].id;
  // The ZIP API client changes the workspace revision independently of the UI.
  // Stop page polling during that external export, then reopen the saved review.
  await page.goto('about:blank');
  const packageResponse = await page.request.post(url + '/api/export', {data:{submission_id: packageSubmissionId, format:'zip'}});
  const packageExport = await packageResponse.json();
  const packageDownload = await page.request.get(url + packageExport.url);
  fs.writeFileSync(path.join(run,'feedback.zip'), await packageDownload.body());
  await page.goto(url);
  await page.waitForSelector('#student-status:has-text("Exported")');
  assert.ok(fs.statSync(path.join(run, 'feedback.zip')).size > 1000);
  const offline = path.join(run, 'offline');
  const unpack = spawnSync(python.command, [...python.args, '-m', 'zipfile', '-e', path.join(run, 'feedback.zip'), offline], {windowsHide:true});
  assert.equal(unpack.status, 0);
  const offlinePage = await context.newPage();
  await offlinePage.goto(require('node:url').pathToFileURL(path.join(offline, 'index.html')).href);
  await offlinePage.locator('.teacher-overlay video').first().evaluate(video => video.readyState >= 1 || new Promise(resolve => video.addEventListener('loadedmetadata', resolve, {once:true})));
  await offlinePage.locator('#original').evaluate(video => {video.currentTime=3;});
  await offlinePage.waitForTimeout(300);
  assert.equal(await offlinePage.locator('.teacher-overlay:not([hidden])').count(), 1, 'Export works offline');
  const exportedLayout = await offlinePage.locator('.teacher-overlay').first().evaluate(node => ({x:parseFloat(node.style.left)/100,y:parseFloat(node.style.top)/100,size:parseFloat(node.style.width)/100}));
  assert.deepEqual(exportedLayout, savedLayout, 'Export keeps the teacher position and size');
  assert.ok(Math.abs(await offlinePage.locator('.teacher-overlay video').first().evaluate(video=>video.currentTime)-1)<.12);
  await offlinePage.evaluate(() => {data.feedback[0].end=12; original.currentTime=2+overlays.reduce((sum,entry)=>sum+entry.video.duration,0)+.5;});
  await offlinePage.waitForTimeout(300);
  assert.equal(await offlinePage.locator('.teacher-overlay').last().isVisible(), true, 'Short response stays visible until selected end');
  assert.ok(await offlinePage.locator('.teacher-overlay video').last().evaluate(video=>Math.abs(video.currentTime-video.duration)<.05), 'Short response holds its last frame');
  await offlinePage.evaluate(()=>{const item={...data.feedback[0],start:3,end:3.1,clips:[data.feedback[0].clips[0]]};data.feedback.push(item);makeOverlay(item,item.clips[0],2);original.currentTime=3;});
  await offlinePage.locator('.teacher-overlay video').last().evaluate(video=>video.readyState>=1||new Promise(resolve=>video.addEventListener('loadedmetadata',resolve,{once:true})));
  await offlinePage.waitForTimeout(200);
  assert.equal(await offlinePage.locator('.teacher-overlay:not([hidden])').count(), 1, 'Only newest response is visible');
  assert.equal(await offlinePage.locator('.teacher-overlay').last().isVisible(), true, 'Newer response takes priority at its exact start');
  assert.ok(await offlinePage.locator('.teacher-overlay video').last().evaluate(video=>video.currentTime<.1));
  await offlinePage.evaluate(()=>{original.currentTime=4;});
  await offlinePage.waitForTimeout(200);
  assert.equal(await offlinePage.locator('.teacher-overlay').last().isVisible(), true, 'New response also runs past its short marked range');
  await offlinePage.evaluate(()=>{original.currentTime=3+overlays.at(-1).video.duration+.1;});
  await offlinePage.waitForTimeout(200);
  assert.equal(await offlinePage.locator('.teacher-overlay:not([hidden])').count(),0,'Interrupted older response does not reappear');
  await offlinePage.evaluate(()=>{original.currentTime=2.5;});
  await offlinePage.waitForTimeout(200);
  assert.equal(await offlinePage.locator('.teacher-overlay').first().isVisible(),true,'Seeking back restores the correct earlier response');
  await offlinePage.locator('#fullscreen').click();
  await offlinePage.waitForFunction(()=>document.fullscreenElement?.id==='player');
  await offlinePage.evaluate(()=>document.exitFullscreen());
  await offlinePage.setViewportSize({width:390,height:844});
  assert.ok(await offlinePage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2), 'Overlay player fits phone width');
  await offlinePage.screenshot({path:path.join(run,'offline-overlay-mobile.png'),fullPage:true});
  await offlinePage.close();
  await page.waitForSelector('#student-status:has-text("Exported")');
  await page.reload(); await page.waitForSelector('#student-status:has-text("Exported")');
  await page.keyboard.press('f');
  assert.equal(await page.locator('#library-results').getAttribute('data-view'), 'list', 'Saved clip display survives a page reload');
  assert.equal(await page.locator('[data-library-view="list"]').getAttribute('aria-pressed'), 'true');
  await page.locator('#library-search').fill('face practice');
  assert.equal(await page.locator('.library-card').count(), 1, 'Tags remain searchable after reload without duplicate shelf entries');
  await page.locator('#library-dialog [data-close]').click();
  await page.locator('#timeline-markers button').first().click();
  assert.equal(await page.locator('#attached-clips .attached-clip').count(), 1, 'A section still has one clip after reload');
  assert.equal(await page.locator('#feedback-note').inputValue(), 'A fake-camera test recording, not instructional ASL.', 'Replacing the section clip preserves its saved subtitle after reload');

  // Create a section and set its range through the feedback time fields.
  await page.locator('#student-video').evaluate(video => {video.currentTime = 5;});
  await page.locator('#add-feedback').click();
  await page.locator('#feedback-end').fill('6');
  await page.locator('#feedback-end').dispatchEvent('change');
  await page.locator('#editor-record').click();
  assert.equal(await page.locator('#record-tags').inputValue(), '', 'A new recording starts with fresh tags');
  assert.ok(Number(await page.locator('#feedback-start').inputValue()) >= 4.9);
  await page.waitForFunction(() => !document.getElementById('record-start').disabled);
  await page.locator('#record-cancel').click();
  page.once('dialog', dialog => dialog.accept()); await page.locator('#remove-feedback').click();

  // The button and M shortcut both pause at a point and leave Subtitle ready for typing.
  await page.locator('#student-video').evaluate(async video => {video.currentTime = 7; await video.play();});
  await page.locator('#add-feedback').click();
  assert.equal(await page.locator('#student-video').evaluate(video => video.paused), true);
  assert.equal(await page.locator('#play').getAttribute('aria-label'), 'Play video');
  assert.equal(await page.locator('.teacher-overlay video').evaluateAll(videos => videos.every(video => video.paused)), true);
  assert.equal(await page.locator('#feedback-start').inputValue(), await page.locator('#feedback-end').inputValue());
  assert.ok(Math.abs(Number(await page.locator('#feedback-start').inputValue()) - await reviewTime()) < .02);
  assert.equal(await page.locator('#feedback-note').evaluate(node => document.activeElement === node), true);
  await page.keyboard.type('A point subtitle');
  assert.equal(await page.locator('#feedback-note').inputValue(), 'A point subtitle');
  page.once('dialog', dialog => dialog.accept()); await page.locator('#remove-feedback').click();

  await page.locator('#student-video').evaluate(async video => {video.currentTime = 8; await video.play();});
  await page.keyboard.press('m');
  assert.equal(await page.locator('#student-video').evaluate(video => video.paused), true);
  assert.equal(await page.locator('#play').getAttribute('aria-label'), 'Play video');
  assert.equal(await page.locator('.teacher-overlay video').evaluateAll(videos => videos.every(video => video.paused)), true);
  assert.equal(await page.locator('#feedback-start').inputValue(), await page.locator('#feedback-end').inputValue());
  assert.ok(Math.abs(Number(await page.locator('#feedback-start').inputValue()) - await reviewTime()) < .02);
  assert.equal(await page.locator('#feedback-note').evaluate(node => document.activeElement === node), true);
  page.once('dialog', dialog => dialog.accept()); await page.locator('#remove-feedback').click();

  // Connect held: no accidental action. Neutral then a new press opens the shelf once.
  await page.evaluate(() => {window.__testPad = {index: 0, id: 'Test standard controller', mapping: 'standard', axes: [0,0], buttons: Array.from({length: 16}, (_, i) => ({pressed: i === 3, value: i === 3 ? 1 : 0}))};});
  await page.waitForTimeout(250); assert.equal(await page.locator('#library-dialog[open]').count(), 0);
  await page.evaluate(() => {window.__testPad.buttons.forEach(button => {button.pressed = false; button.value = 0;});});
  await page.waitForTimeout(150);
  await page.evaluate(() => {window.__testPad.buttons[3] = {pressed:true,value:1};});
  await page.waitForSelector('#library-dialog[open]');
  await page.waitForTimeout(250); assert.equal(await page.locator('#library-dialog[open]').count(), 1);
  await page.evaluate(() => {window.__testPad.buttons[3] = {pressed:false,value:0};});
  await page.waitForTimeout(100);
  await page.evaluate(() => {window.__testPad.buttons[1] = {pressed:true,value:1};});
  await page.waitForFunction(() => !document.getElementById('library-dialog').open);
  await page.evaluate(() => {window.__testPad = null;});
  await page.locator('#close-feedback').click();
  await page.screenshot({path: path.join(run, 'review.png'), fullPage: true});
  await page.setViewportSize({width: 390,height: 844});
  await page.screenshot({path: path.join(run, 'mobile-review.png'), fullPage: true});
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), 'No horizontal overflow at phone width');
  await page.setViewportSize({width: 1440, height: 1000});
  await page.keyboard.press('f');
  await page.locator('#reference-import').setInputFiles(media);
  await page.waitForSelector('#library-edit-dialog[open]', {timeout: 90000});
  await page.locator('#library-title').fill('Imported reusable correction');
  await page.locator('#library-description').fill('Imported clip subtitle');
  assert.equal(await page.locator('#library-save-add').isVisible(), true, 'Imported clips have an explicit save and use action');
  await page.locator('#library-save-add').click();
  await page.waitForFunction(() => !document.getElementById('library-dialog').open && !document.getElementById('library-edit-dialog').open);
  await page.waitForSelector('#save-state:has-text("Saved locally")');
  const {state: importedState} = await (await fetch(url + '/api/state')).json();
  const importedClip = importedState.library.find(entry => entry.title === 'Imported reusable correction');
  assert.ok(importedClip, 'The imported correction is reusable');
  assert.equal(importedState.submissions[0].feedback[0].clips[0].library_id, importedClip.id, 'Save and add attaches the saved clip to this section');
  assert.equal(importedState.submissions[0].feedback[0].note, 'Imported clip subtitle', 'The saved clip subtitle is stored on the section');
  assert.equal(await page.locator('#feedback-note').inputValue(), 'Imported clip subtitle', 'The saved clip subtitle is shown in the section feedback');
  await page.locator('#add-feedback').click();
  assert.equal(await page.locator('#export').isEnabled(), true, 'An empty draft does not disable export');
  await page.locator('#export').click();
  await page.waitForFunction(() => (document.getElementById('toast').textContent || '').includes('Empty drafts remain saved'), null, {timeout:180000});
  const {state: draftExportState} = await (await fetch(url + '/api/state')).json();
  assert.equal(draftExportState.submissions[0].feedback.length, 2, 'Export retains the empty draft in the workspace');
  assert.equal(draftExportState.submissions[0].status, 'In progress', 'Draft review remains in progress after export');

  await testEvaluatedFolder();
  assert.deepEqual(errors, [], 'No browser script errors');
  assert.deepEqual(failedApi, [], 'No failed app API requests');
  assert.deepEqual(downloads, [], 'Export does not open a download dialog');
  console.log('PASS: ' + (demo ? 'downloaded ASL demo' : 'synthetic test fixture') + ' folder browsing/import/persistence, source-folder video output, playback, manual range, fake-camera recording/trim, clip search/reuse and upload, student preview, export, controller edge behavior, and responsive layout.');
  console.log('Screenshots and isolated test data: ' + run);
})().catch(error => {console.error(error);console.error(serverOutput.slice(-12000));process.exitCode=1;}).finally(async () => {try {if(browser)await browser.close();} finally {if(server)server.kill();}});
