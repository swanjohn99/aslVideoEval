const assert = require('node:assert/strict');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {findPython, loadPlaywright, browserOptions} = require('./dev-runtime.cjs');
const root = path.resolve(__dirname, '..');
const python = findPython(root);
const setup = `
import signal, sys
sys.path.insert(0, 'tests')
from test_in_place_import import InPlaceImportTests
from asl_review.store import identifier
from asl_review.server import Server
case = InPlaceImportTests()
case.setUp()
server = None
try:
    case.fixture('.mov')
    case.fixture('.mp4')
    workspace = case.store.read()
    assignment = identifier()
    workspace['state']['assignments'] = [{'id': assignment, 'title': 'Direct source playback'}]
    workspace['state']['session']['assignment_id'] = assignment
    case.store.save(workspace['state'], workspace['revision'])
    configured = case.store.configure_source_folder(str(case.source), case.store.read()['revision'])
    imported = case.store.import_source_folder(assignment, configured['revision'])
    assert imported['imported'] == 2, imported['errors']
    state = imported['state']
    state['session']['submission_id'] = state['submissions'][0]['id']
    case.store.save(state, imported['revision'])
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
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  const workspace = await (await fetch(url + '/api/state')).json();
  for (const submission of workspace.state.submissions) {
    const asset = workspace.assets.find(asset => asset.id === submission.asset_id);
    assert.equal(asset.direct_source, true);
    assert.equal(asset.has_audio, false);
    await page.waitForFunction(assetId => {
      const video = document.getElementById('student-video');
      return video.currentSrc.endsWith('/media/' + assetId) && video.readyState >= 2 && video.videoWidth === 160;
    }, asset.id);
    await page.locator('#play').click();
    await page.waitForFunction(() => document.getElementById('student-video').currentTime > 0.05);
    await page.locator('#play').click();
    await page.locator('#next-student').click();
  }
  assert.deepEqual(errors, []);
  console.log('Direct MP4 and MOV source playback passed in Chrome; audio removed in place.');
})().catch(error => {console.error(error); console.error(output); process.exitCode = 1;}).finally(async () => {
  if (browser) await browser.close();
  server.kill('SIGTERM');
});
