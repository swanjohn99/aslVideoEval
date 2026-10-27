const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {spawnSync} = require('node:child_process');
const {loadPlaywright, browserOptions} = require('./dev-runtime.cjs');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'test-results', 'visual-parity');
fs.mkdirSync(output, {recursive: true});
const fixture = path.join(output, 'blue.mp4');
const ffmpeg = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=160x120:r=30:d=2', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', fixture], {encoding: 'utf8'});
assert.equal(ffmpeg.status, 0, ffmpeg.stderr);
const media = fs.readFileSync(fixture);
const review = {schema_version: 1, revision: 1, folder_id: 'folder-one', reviews: [{id: 'review-one', filename: 'Student.mp4', asset_id: 'student-one', status: 'In progress', feedback: [{id: 'feedback-one', start: .2, end: .2, note: 'Review this handshape', clips: []}], exports: []}], assets: [{id: 'student-one', kind: 'student', filename: 'Student.mp4', duration: 2, width: 160, height: 120}]};
const catalog = {schema_version: 1, revision: 1, library: [{id: 'entry-one', asset_id: 'library-one', title: 'Saved response', description: 'Practice the handshape', tags: ['practice'], version: 1}], assets: [{id: 'library-one', kind: 'correction', filename: 'library-one.mp4', duration: 2, width: 160, height: 120}]};
let localLoaded = false;
const folder = '/video/Classes/Week%201';
const session = () => ({scale: 1, countdown: 3, gamepad: {}, shortcuts: {}, source_folder: localLoaded ? folder : '', assignment_id: localLoaded ? 'folder-one' : null, submission_id: localLoaded ? 'review-one' : null, feedback_id: localLoaded ? 'feedback-one' : null});
function localWorkspace() {
  const submissions = localLoaded ? [{...review.reviews[0], assignment_id: 'folder-one', name: 'Student', position: 0}] : [];
  const assets = localLoaded ? [{...review.assets[0], kind: 'submission', name: 'Student.mp4', source_path: folder + '/Student.mp4', source_folder: folder}, {...catalog.assets[0], kind: 'reference', name: 'library-one.mp4'}] : [];
  return {revision: 1, state: {assignments: localLoaded ? [{id: 'folder-one', title: 'My ASL class', instructions: '', target: ''}] : [], submissions, library: localLoaded ? catalog.library : [], session: session()}, assets, capabilities: {ffmpeg: false, ffprobe: false, tracking: false}, categories: [], purposes: [], source_folder: localLoaded ? folder : '', output_folder: localLoaded ? folder : '', not_submitted: []};
}
const mime = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.mjs': 'text/javascript'};
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname === '/favicon.ico') {res.writeHead(204).end(); return;}
  if (pathname === '/api/state') {res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(localWorkspace())); return;}
  if (pathname.startsWith('/api/tracking/')) {res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({status: 'idle', ready: false, points_ready: false})); return;}
  if (pathname === '/api/folders') {res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({folders: []})); return;}
  if (pathname === '/api/folder-view') {res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(localWorkspace())); return;}
  if (pathname.startsWith('/media/')) {res.setHeader('Content-Type', 'video/mp4'); res.end(media); return;}
  const prefix = pathname.startsWith('/local/') ? '/local/' : pathname.startsWith('/aslvideoeval/') ? '/aslvideoeval/' : null;
  if (!prefix) {res.writeHead(404).end(); return;}
  const name = pathname.slice(prefix.length) || 'index.html';
  if (name === 'runtime-config.js') {res.setHeader('Content-Type', 'text/javascript'); res.end(`export const mode = '${prefix === '/local/' ? 'server' : 'browser'}';\n`); return;}
  const file = path.resolve(root, 'web', name);
  if (!file.startsWith(path.join(root, 'web') + path.sep) || !fs.existsSync(file)) {res.writeHead(404).end(); return;}
  res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});

const selectors = ['.workspace', '#video-list-panel', '.review-stage', '#video-shell', '#feedback-panel', '#student-title', '#student-preview', '#add-feedback', '#export', '#library-dialog', '#library-search', '#library-import', '#library-cleanup', '#recorder-dialog'];
async function geometry(page) {
  return page.evaluate(selectors => Object.fromEntries(selectors.map(selector => {
    const element = document.querySelector(selector), rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    return [selector, {x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height), display: style.display, font: style.font, color: style.color, background: style.backgroundColor}];
  })), selectors);
}
async function compare(browserPage, localPage, stage, width, height) {
  await Promise.all([browserPage.setViewportSize({width, height}), localPage.setViewportSize({width, height})]);
  await Promise.all([browserPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))), localPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))]);
  const [a, b] = await Promise.all([geometry(browserPage), geometry(localPage)]);
  const mask = page => ['#server', '#video-path', '#save-state', '#student-video', '#camera-video', '#video-list img', '#library-results img'].map(selector => page.locator(selector));
  await Promise.all([
    browserPage.screenshot({path: path.join(output, `${stage}-${width}-pages.png`), animations: 'disabled', mask: mask(browserPage)}),
    localPage.screenshot({path: path.join(output, `${stage}-${width}-local.png`), animations: 'disabled', mask: mask(localPage)}),
  ]);
  for (const selector of selectors) {
    const left = {...a[selector]}, right = {...b[selector]};
    if (stage === 'library' && selector === '#library-dialog') {delete left.y; delete left.height; delete right.y; delete right.height;}
    if (stage === 'library' && ['#library-search', '#library-import', '#library-cleanup'].includes(selector)) {
      left.y -= a['#library-dialog'].y;
      right.y -= b['#library-dialog'].y;
    }
    assert.deepEqual(left, right, `${stage} ${width}x${height}: ${selector}`);
  }
}

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await loadPlaywright().chromium.launch(browserOptions());
  try {
    const context = await browser.newContext({viewport: {width: 1400, height: 900}, permissions: ['camera']});
    const pages = await Promise.all([context.newPage(), context.newPage()]);
    const [browserPage, localPage] = pages;
    await browserPage.addInitScript(({base64, review, catalog}) => {
      const settings = new Map();
      const response = value => {const request = {}; queueMicrotask(() => {request.result = value; request.onsuccess?.();}); return request;};
      indexedDB.open = () => response({transaction: () => ({objectStore: () => ({get: key => response(settings.get(key)), put: (value, key) => {settings.set(key, value); return response(key);}})}), close: () => {}});
      class MemFile {
        constructor(name, bytes) {this.kind = 'file'; this.name = name; this.bytes = bytes;}
        async getFile() {return new File([this.bytes], this.name, {type: this.name.endsWith('.mp4') ? 'video/mp4' : 'application/json'});}
        async createWritable() {let next; return {write: async value => {next = value instanceof Blob ? new Uint8Array(await value.arrayBuffer()) : new TextEncoder().encode(value);}, close: async () => {this.bytes = next;}, abort: async () => {}};}
      }
      class MemDir {
        constructor(name) {this.kind = 'directory'; this.name = name; this.children = new Map();}
        async *values() {yield* this.children.values();}
        async getDirectoryHandle(name, {create = false} = {}) {if (!this.children.has(name) && create) this.children.set(name, new MemDir(name)); const child = this.children.get(name); if (child?.kind !== 'directory') throw new DOMException('Missing', 'NotFoundError'); return child;}
        async getFileHandle(name, {create = false} = {}) {if (!this.children.has(name) && create) this.children.set(name, new MemFile(name, new Uint8Array())); const child = this.children.get(name); if (child?.kind !== 'file') throw new DOMException('Missing', 'NotFoundError'); return child;}
        async queryPermission() {return 'granted';}
        async requestPermission() {return 'granted';}
      }
      const raw = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      const json = value => new TextEncoder().encode(JSON.stringify(value));
      const root = new MemDir('Classes'), week = new MemDir('Week 1'), data = new MemDir('data'), rootData = new MemDir('data'), library = new MemDir('library'), shelf = new MemDir('media');
      week.children.set('Student.mp4', new MemFile('Student.mp4', raw));
      data.children.set('still-reviews.json', new MemFile('still-reviews.json', json(review)));
      week.children.set('data', data); root.children.set('Week 1', week);
      library.children.set('catalog.json', new MemFile('catalog.json', json(catalog)));
      shelf.children.set('library-one.mp4', new MemFile('library-one.mp4', raw));
      library.children.set('media', shelf); rootData.children.set('library', library); root.children.set('data', rootData);
      window.showDirectoryPicker = async () => root;
    }, {base64: media.toString('base64'), review, catalog});
    const origin = `http://127.0.0.1:${server.address().port}`;
    await Promise.all([browserPage.goto(origin + '/aslvideoeval/'), localPage.goto(origin + '/local/')]);
    for (const [width, height] of [[1400, 900], [1920, 1080]]) await compare(browserPage, localPage, 'empty', width, height);
    localLoaded = true;
    await localPage.evaluate(() => sessionStorage.clear());
    await Promise.all([browserPage.locator('#video-folders').click(), localPage.reload()]);
    await Promise.all([browserPage.getByRole('heading', {name: 'Student'}).waitFor(), localPage.getByRole('heading', {name: 'Student'}).waitFor()]);
    for (const [width, height] of [[1400, 900], [1920, 1080]]) await compare(browserPage, localPage, 'loaded', width, height);
    await Promise.all([browserPage.locator('#timeline-markers button').first().click(), localPage.locator('#timeline-markers button').first().click()]);
    for (const [width, height] of [[1400, 900], [1920, 1080]]) await compare(browserPage, localPage, 'feedback', width, height);
    await Promise.all([browserPage.locator('#editor-library').click(), localPage.locator('#editor-library').click()]);
    for (const [width, height] of [[1400, 900], [1920, 1080]]) await compare(browserPage, localPage, 'library', width, height);
    await Promise.all([browserPage.locator('#library-dialog [data-close]').click(), localPage.locator('#library-dialog [data-close]').click()]);
    await Promise.all([browserPage.locator('#editor-record').click(), localPage.locator('#editor-record').click()]);
    await Promise.all([browserPage.waitForFunction(() => !!document.querySelector('#camera-video').srcObject), localPage.waitForFunction(() => !!document.querySelector('#camera-video').srcObject)]);
    for (const [width, height] of [[1400, 900], [1920, 1080]]) await compare(browserPage, localPage, 'recorder', width, height);
    console.log('Studio visual parity passed for empty, loaded, feedback, library, and recorder views at 1400x900 and 1920x1080.');
  } finally {await browser.close(); server.closeAllConnections(); server.close();}
})().catch(error => {console.error(error); server.closeAllConnections(); server.close(); process.exitCode = 1;});
