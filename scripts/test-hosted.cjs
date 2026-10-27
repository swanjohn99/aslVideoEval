const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {spawnSync} = require('node:child_process');
const {loadPlaywright, browserOptions} = require('./dev-runtime.cjs');

const root = path.resolve(__dirname, '..');
const fixture = path.join(root, 'test-results', 'hosted-blue.mp4');
fs.mkdirSync(path.dirname(fixture), {recursive: true});
const ffmpeg = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=160x120:r=30:d=2', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', fixture], {encoding: 'utf8'});
if (ffmpeg.status !== 0) throw new Error(ffmpeg.stderr || 'FFmpeg fixture generation failed.');
const source = fs.readFileSync(fixture).toString('base64');
let catalog = {schema_version: 1, revision: 0, library: [], assets: []};
const remoteMedia = new Map();
const requests = [];
const mime = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.mjs': 'text/javascript'};
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/hosted/media/') && req.method === 'GET') {
    const id = url.pathname.split('/').at(-1), media = remoteMedia.get(id);
    if (!media) {res.statusCode = 404; res.end(); return;}
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    const first = range ? Number(range[1]) : 0, last = range ? (range[2] ? Math.min(Number(range[2]), media.length - 1) : media.length - 1) : media.length - 1;
    res.setHeader('Content-Type', 'video/webm'); res.setHeader('Accept-Ranges', 'bytes');
    if (range) {res.statusCode = 206; res.setHeader('Content-Range', `bytes ${first}-${last}/${media.length}`);}
    res.end(media.subarray(first, last + 1)); return;
  }
  if (url.pathname.startsWith('/api/hosted/')) {
    const chunks = []; req.on('data', chunk => chunks.push(chunk)); req.on('end', () => {
      const body = Buffer.concat(chunks); requests.push({path: url.pathname, method: req.method, body: body.toString('utf8'), headers: req.headers});
      if (url.pathname === '/api/hosted/library' && req.method === 'GET') {res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(catalog)); return;}
      if (url.pathname === '/api/hosted/library' && req.method === 'POST') {
        const change = JSON.parse(body);
        if (change.revision !== catalog.revision) {res.statusCode = 409; res.end(JSON.stringify({error: 'Conflict'})); return;}
        catalog = {...catalog, revision: catalog.revision + 1, entries: change.entries}; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(catalog)); return;
      }
      if (url.pathname === '/api/hosted/media' && req.method === 'POST') {
        const id = req.headers['x-asset-id'];
        remoteMedia.set(id, body);
        const metadata = JSON.parse(decodeURIComponent(req.headers['x-metadata'] || '{}'));
        const asset = {id, filename: id + '.webm', ...metadata};
        catalog.assets.push(asset); catalog.revision++;
        res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({asset, revision: catalog.revision})); return;
      }
      res.statusCode = 404; res.end(JSON.stringify({error: 'Unknown endpoint'}));
    }); return;
  }
  const file = path.resolve(root, 'web', url.pathname === '/' ? 'hosted.html' : '.' + url.pathname);
  if (!file.startsWith(path.join(root, 'web') + path.sep) || !fs.existsSync(file)) {res.statusCode = 404; res.end(); return;}
  res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await loadPlaywright().chromium.launch(browserOptions());
  try {
    const page = await browser.newPage({viewport: {width: 1400, height: 900}});
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const settings = new Map();
      const response = value => {const request = {}; queueMicrotask(() => {request.result = value; request.onsuccess?.();}); return request;};
      indexedDB.open = () => response({
        transaction: () => ({objectStore: () => ({get: key => response(settings.get(key)), put: (value, key) => {settings.set(key, value); return response(key);}})}),
        close: () => {},
      });
      class MemFile {
        constructor(name, bytes) {this.kind = 'file'; this.name = name; this.bytes = bytes;}
        async getFile() {return new File([this.bytes], this.name, {type: this.name.endsWith('.mp4') ? 'video/mp4' : 'application/json'});}
        async createWritable() {
          let contents = null;
          return {write: async value => {contents = value instanceof Blob ? new Uint8Array(await value.arrayBuffer()) : new TextEncoder().encode(value);},
            close: async () => {if (window.__failWrites && this.name === 'still-reviews.json') throw new Error('Simulated interrupted write'); this.bytes = contents;}, abort: async () => {}};
        }
      }
      class MemDir {
        constructor(name) {this.kind = 'directory'; this.name = name; this.children = new Map();}
        async *values() {yield* this.children.values();}
        async getDirectoryHandle(name, {create = false} = {}) {
          if (!this.children.has(name) && create) this.children.set(name, new MemDir(name));
          const child = this.children.get(name); if (child?.kind !== 'directory') throw new DOMException('Missing', 'NotFoundError'); return child;
        }
        async getFileHandle(name, {create = false} = {}) {
          if (!this.children.has(name) && create) this.children.set(name, new MemFile(name, new Uint8Array()));
          const child = this.children.get(name); if (child?.kind !== 'file') throw new DOMException('Missing', 'NotFoundError'); return child;
        }
        async queryPermission() {return this.__permission || 'granted';}
        async requestPermission() {this.__permission = 'granted'; return 'granted';}
      }
      window.__MemDir = MemDir; window.__MemFile = MemFile;
      window.__root = new MemDir('Classes'); window.__root.children.set('Week 1', new MemDir('Week 1')); window.__root.children.set('Week 2', new MemDir('Week 2'));
      window.__root.children.set('data', new MemDir('data')); window.__root.children.set('deleted files', new MemDir('deleted files'));
      window.__library = new MemDir('Reusable library');
      window.showDirectoryPicker = async options => options?.id === 'still-library' ? window.__library : window.__root;
      window.__encoder = window.VideoEncoder; window.VideoEncoder = undefined;
      window.__workers = 0; const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(...args) {super(...args); window.__workers++;}
        postMessage(...args) {
          if (window.__holdNextWorker) {window.__holdNextWorker = false; setTimeout(() => {try {super.postMessage(...args);} catch {}}, 1200);}
          else super.postMessage(...args);
        }
      };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate(base64 => {
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      window.__root.children.get('Week 1').children.set('Student.mp4', new window.__MemFile('Student.mp4', bytes));
      window.__root.children.get('Week 2').children.set('Other.mp4', new window.__MemFile('Other.mp4', bytes));
      window.__root.children.set('Root.mp4', new window.__MemFile('Root.mp4', bytes));
    }, source);
    await page.locator('#browse').click();
    await page.getByRole('heading', {name: 'Student'}).waitFor();
    assert.equal((await page.locator('#breadcrumbs').innerText()).replace(/\s/g, ''), 'Classes/Week1');
    await page.locator('#add-point').click();
    await page.locator('#note').fill('Hold your handshape.');
    await page.locator('#close-feedback').click();
    await page.waitForFunction(() => document.querySelector('#save-state').textContent === 'Saved in folder');
    const saved = await page.evaluate(async () => JSON.parse(await (await window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json').getFile()).text()));
    assert.equal(saved.reviews[0].feedback[0].note, 'Hold your handshape.');
    assert.equal(saved.reviews[0].filename, 'Student.mp4');
    await page.locator('#library-setup').click();
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Reusable library folder is set to Reusable library.'));
    const initializedLibrary = await page.evaluate(async () => JSON.parse(await (await window.__library.children.get('catalog.json').getFile()).text()));
    assert.deepEqual(initializedLibrary.library, []);
    assert.equal(await page.evaluate(() => window.__library.children.get('media').kind), 'directory');
    await page.locator('#feedback-list button').first().click();
    await page.locator('#record-section').click();
    await page.waitForFunction(() => !!document.querySelector('#camera').srcObject);
    await page.locator('#record-start').click();
    await page.waitForTimeout(1400);
    await page.locator('#record-stop').click();
    await page.locator('#use-recording').waitFor({state: 'visible'});
    await page.locator('#trim-start').fill('0.20');
    await page.locator('#use-recording').click();
    await page.locator('#recorder-dialog').waitFor({state: 'hidden'});
    await page.waitForFunction(() => document.querySelector('#save-state').textContent === 'Saved in folder');
    const privateAsset = await page.evaluate(async () => {
      const data = JSON.parse(await (await window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json').getFile()).text());
      return {clip: data.reviews[0].feedback[0].clips[0], asset: data.assets.find(item => item.kind === 'private')};
    });
    assert.ok(privateAsset.clip.asset_id === privateAsset.asset.id);
    assert.equal(privateAsset.asset.trim_start, .2);
    assert.equal(await page.evaluate(filename => window.__root.children.get('Week 1').children.get('data').children.get('media').children.has(filename), privateAsset.asset.filename), true);
    await page.locator('#close-feedback').click();
    await page.locator('#preview').check();
    assert.equal(await page.locator('#preview-seek').isVisible(), true);
    await page.locator('#preview-play').click();
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => window.__workers), 0);
    assert.equal(await page.locator('#teacher').isVisible(), true);
    assert.equal(await page.evaluate(() => window.VideoEncoder), undefined);
    await page.locator('#preview-play').click();
    await page.evaluate(() => {window.VideoEncoder = window.__encoder;});
    await page.locator('#export').click();
    await page.waitForFunction(() => document.querySelector('#save-state').textContent === 'Saved in folder' && document.querySelector('#review-status').textContent === 'Exported', {timeout: 120000});
    const mp4 = await page.evaluate(async () => {
      const file = await window.__root.children.get('Week 1').children.get('evaluated').children.get('Student.mp4').getFile();
      const bytes = new Uint8Array(await file.arrayBuffer()); return {size: bytes.length, signature: String.fromCharCode(...bytes.slice(4, 8))};
    });
    assert.equal(mp4.signature, 'ftyp'); assert.ok(mp4.size > 100);
    assert.ok(await page.evaluate(() => window.__workers) > 0);
    assert.equal(remoteMedia.size, 0);
    await page.locator('#feedback-list button').first().click();
    await page.locator('#save-private-library').click();
    await page.locator('#library-title').fill('Reusable handshape');
    await page.locator('#library-subtitle').fill('Pinned reusable caption');
    await page.locator('#library-save').click();
    await page.locator('#library-edit-dialog').waitFor({state: 'hidden'});
    assert.equal(remoteMedia.size, 0);
    const localCatalog = await page.evaluate(async () => JSON.parse(await (await window.__library.children.get('catalog.json').getFile()).text()));
    assert.equal(localCatalog.library[0].title, 'Reusable handshape');
    assert.ok(await page.evaluate(filename => window.__library.children.get('media').children.has(filename), localCatalog.assets[0].filename));
    await page.locator('#attach-section').click();
    await page.getByRole('button', {name: 'Attach to feedback'}).click();
    await page.locator('#close-feedback').click();
    await page.waitForFunction(() => document.querySelector('#save-state').textContent === 'Saved in folder');
    const pinned = await page.evaluate(async () => JSON.parse(await (await window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json').getFile()).text()).reviews[0].feedback[0].clips[0]);
    assert.equal(pinned.subtitle, 'Pinned reusable caption');
    assert.equal(pinned.asset_id, localCatalog.library[0].asset_id);
    await page.locator('#export').click();
    await page.locator('#export-progress').waitFor({state: 'visible'});
    await page.waitForFunction(() => document.querySelector('#save-state').textContent === 'Saved in folder' && document.querySelector('#export-progress').hidden);
    assert.equal(await page.evaluate(() => window.__root.children.get('Week 1').children.get('evaluated').children.has('Student (1).mp4')), true);
    const completedBytes = await page.evaluate(async () => Array.from(new Uint8Array(await (await window.__root.children.get('Week 1').children.get('evaluated').children.get('Student.mp4').getFile()).arrayBuffer())));
    await page.evaluate(() => {window.__holdNextWorker = true;});
    await page.locator('#export').click();
    await page.locator('#cancel-export').waitFor({state: 'visible'});
    await page.locator('#cancel-export').click();
    await page.locator('#cancel-export').waitFor({state: 'hidden'});
    assert.equal(await page.evaluate(() => window.__root.children.get('Week 1').children.get('evaluated').children.has('Student (2).mp4')), false);
    assert.deepEqual(await page.evaluate(async () => Array.from(new Uint8Array(await (await window.__root.children.get('Week 1').children.get('evaluated').children.get('Student.mp4').getFile()).arrayBuffer()))), completedBytes);
    await page.locator('#evaluated').click();
    await page.waitForFunction(() => document.querySelector('#breadcrumbs').textContent.includes('evaluated'));
    assert.equal(await page.locator('#add-point').isDisabled(), true);
    assert.equal(await page.locator('#export').isDisabled(), true);
    assert.equal(await page.locator('#videos .video-row').count(), 2);
    await page.locator('#back-review').click();
    await page.waitForFunction(() => !document.querySelector('#breadcrumbs').textContent.includes('evaluated'));
    await page.locator('#breadcrumbs button').first().click();
    await page.getByRole('heading', {name: 'Root'}).waitFor();
    assert.equal((await page.locator('#breadcrumbs').innerText()).replace(/\s/g, ''), 'Classes');
    await page.locator('#browse').click();
    await page.getByRole('heading', {name: 'Student'}).waitFor();
    await page.evaluate(() => {window.__root.__permission = 'denied';});
    await page.locator('#breadcrumbs button').first().click();
    await page.locator('#reconnect').waitFor({state: 'visible'});
    await page.locator('#reconnect').click();
    await page.getByRole('heading', {name: 'Student'}).waitFor();
    await page.evaluate(() => {const old = window.__root; window.__root = new window.__MemDir('Moved'); window.__root.children.set('Week 1', old.children.get('Week 1'));});
    await page.locator('#browse').click();
    await page.waitForFunction(() => document.querySelector('#breadcrumbs').textContent.includes('Moved'));
    assert.equal((await page.locator('#breadcrumbs').innerText()).replace(/\s/g, ''), 'Moved/Week1');
    await page.locator('#feedback-list button').first().click();
    await page.evaluate(() => {window.__failWrites = true;});
    await page.locator('#note').fill('Unsaved interrupted edit');
    await page.waitForFunction(() => document.querySelector('#save-state').textContent.includes('Unsaved edits'));
    assert.equal(await page.evaluate(async () => JSON.parse(await (await window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json').getFile()).text()).reviews[0].feedback[0].note), 'Hold your handshape.');
    await page.evaluate(() => {window.__failWrites = false;});
    await page.locator('#retry-save').click();
    await page.waitForFunction(() => document.querySelector('#save-state').textContent === 'Saved in folder');
    await page.evaluate(async () => {
      const handle = window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json');
      const data = JSON.parse(await (await handle.getFile()).text()); data.revision++;
      handle.bytes = new TextEncoder().encode(JSON.stringify(data));
    });
    await page.locator('#note').fill('Conflicting edit stays open');
    await page.waitForFunction(() => document.querySelector('#save-state').textContent.includes('Unsaved edits'));
    assert.equal(await page.locator('#note').inputValue(), 'Conflicting edit stays open');
    await page.locator('#close-feedback').click();
    await page.locator('#browse').click();
    assert.equal((await page.locator('#breadcrumbs').innerText()).replace(/\s/g, ''), 'Moved/Week1');
    await page.locator('#feedback-list button').first().click();
    assert.equal(await page.locator('#note').inputValue(), 'Conflicting edit stays open');
    assert.deepEqual(requests, [], 'the browser must not call the hosted API for the library or its media');
    assert.deepEqual(errors, []);
    console.log('Hosted browser: navigation, private trim, live preview, local library files, local and library renders, versioned/cancelled exports, recovery, conflicts, and API isolation passed.');
  } finally {await browser.close(); await new Promise(resolve => server.close(resolve));}
})().catch(error => {console.error(error); server.close(); process.exitCode = 1;});
