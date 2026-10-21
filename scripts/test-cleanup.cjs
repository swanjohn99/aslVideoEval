const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {findPython, loadPlaywright, browserOptions} = require('./dev-runtime.cjs');
const root = path.resolve(__dirname, '..');
const python = findPython(root);
const setup = `
import signal, sys
sys.path.insert(0, 'tests')
from test_cleanup import CleanupTests
from asl_review.server import Server
case = CleanupTests()
case.setUp()
server = None
try:
    case.export()
    workspace = case.store.read()
    review = workspace['state']['submissions'][0]
    workspace['state']['session'].update(assignment_id=review['assignment_id'], submission_id=review['id'], feedback_id=review['feedback'][0]['id'], source_folder=str(case.root))
    case.store.save(workspace['state'], workspace['revision'])
    server = Server(('127.0.0.1', 0), case.store)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    print('READY http://127.0.0.1:' + str(server.server_address[1]), flush=True)
    server.serve_forever()
finally:
    if server: server.server_close()
    case.tearDown()
`;
let output = '', url, browser;
const server = spawn(python.command, [...python.args, '-u', '-c', setup], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
server.stdout.on('data', chunk => {output += chunk; url = output.match(/READY (http:\/\/127\.0\.0\.1:\d+)/)?.[1];});
server.stderr.on('data', chunk => {output += chunk;});
(async () => {
  for (let count = 0; !url && count < 100; count++) {
    if (server.exitCode !== null) throw new Error(output);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(url, output);
  browser = await loadPlaywright().chromium.launch(browserOptions());
  const page = await browser.newPage({viewport: {width: 1440, height: 1000}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.locator('#save-state').filter({hasText: 'Saved locally'}).waitFor();
  await page.keyboard.press('f');
  await page.locator('#library-cleanup').click();
  await page.locator('#cleanup-dialog[open]').waitFor();
  const check = page.locator('#cleanup-reviews input:not([disabled])');
  assert.equal(await check.count(), 1);
  assert.equal(await page.locator('#cleanup-confirm').isDisabled(), true);
  await check.check();
  await page.locator('#cleanup-dialog button').filter({hasText: 'Cancel'}).click();
  let workspace = await (await fetch(url + '/api/state')).json();
  assert.equal(workspace.state.submissions[0].cleaned_at, undefined, 'Cancel does not remove media');
  await page.locator('#library-cleanup').click();
  await page.locator('#cleanup-dialog[open]').waitFor();
  await check.check();
  const cleaned = page.waitForResponse(response => response.url().endsWith('/api/cleanup') && response.request().method() === 'POST');
  await page.locator('#cleanup-confirm').click();
  await cleaned;
  await page.waitForFunction(() => document.getElementById('busy').hidden);
  assert.ok((await page.locator('#student-status').textContent()).includes('Cleaned up'), await page.locator('#toast').textContent());
  await page.locator('#library-dialog [data-close]').click();
  assert.equal(await page.locator('#export').isDisabled(), true);
  assert.equal(await page.locator('#play').isDisabled(), true);
  assert.equal(await page.locator('#track-motion').isDisabled(), true);
  await page.locator('#timeline-markers button').nth(1).click();
  assert.equal(await page.locator('#feedback-note').inputValue(), 'Written subtitle.');
  assert.equal(await page.locator('#feedback-note').isEditable(), false);
  assert.ok((await page.locator('#attached-clips').textContent()).includes('Keep your palm forward.'));
  assert.equal((await fetch(url + new URL(await page.locator('#cleaned-video').getAttribute('href'), url).pathname)).status, 200);
  await page.reload();
  await page.waitForFunction(() => document.getElementById('student-status').textContent.includes('Cleaned up'));
  workspace = await (await fetch(url + '/api/state')).json();
  assert.equal(workspace.state.library.length, 1);
  assert.equal(workspace.state.submissions[0].feedback.length, 2);
  assert.ok(workspace.state.submissions[0].cleaned_at);
  assert.deepEqual(errors, []);
  fs.mkdirSync(path.join(root, 'test-results'), {recursive: true});
  await page.screenshot({path: path.join(root, 'test-results', 'cleanup-review.png'), fullPage: true});
  console.log('Cleanup browser flow passed: selection, cancel, cleanup, read-only text, evaluated video, library retention, reload.');
})().catch(error => {console.error(error); console.error(output); process.exitCode = 1;}).finally(async () => {
  if (browser) await browser.close();
  server.kill('SIGTERM');
});
