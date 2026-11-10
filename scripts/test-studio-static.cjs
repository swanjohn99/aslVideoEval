const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {spawnSync} = require('node:child_process');
const {loadPlaywright, browserOptions} = require('./dev-runtime.cjs');

const root = path.resolve(__dirname, '..');
const fixture = path.join(root, 'test-results', 'static-studio.mp4');
fs.mkdirSync(path.dirname(fixture), {recursive: true});
const encoded = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=160x120:r=30:d=2', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', fixture], {encoding: 'utf8'});
assert.equal(encoded.status, 0, encoded.stderr || 'FFmpeg fixture generation failed.');
const base64 = fs.readFileSync(fixture).toString('base64');
const failures = [];
const mime = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.mjs': 'text/javascript'};
const server = http.createServer((req, res) => {
  if (req.url === '/favicon.ico') {res.writeHead(204).end(); return;}
  if (!req.url.startsWith('/aslvideoeval/')) {failures.push(req.url); res.writeHead(404).end(); return;}
  const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname.slice('/aslvideoeval/'.length)) || 'index.html';
  if (name === 'runtime-config.js') {res.setHeader('Content-Type', mime['.js']); res.end("export const mode = 'browser';\n"); return;}
  const file = path.resolve(root, 'web', name);
  if (!file.startsWith(path.join(root, 'web') + path.sep) || !fs.existsSync(file)) {failures.push(req.url); res.writeHead(404).end(); return;}
  res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await loadPlaywright().chromium.launch(browserOptions());
  try {
    const context = await browser.newContext({viewport: {width: 1400, height: 900}, permissions: ['camera']});
    const page = await context.newPage();
    const readCatalog = () => page.evaluate(async () => JSON.parse(await (await window.__root.children.get('data').children.get('library').children.get('catalog.json').getFile()).text()));
    const waitCatalog = async predicate => {
      for (let attempt = 0; attempt < 150; attempt++) {
        const catalog = await readCatalog();
        if (predicate(catalog)) return catalog;
        await page.waitForTimeout(100);
      }
      throw new Error('Catalog change did not finish.');
    };
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(({base64}) => {
      const settings = new Map();
      const response = value => {const request = {}; queueMicrotask(() => {request.result = value; request.onsuccess?.();}); return request;};
      indexedDB.open = () => response({transaction: () => ({objectStore: () => ({get: key => response(settings.get(key)), put: (value, key) => {settings.set(key, value); return response(key);}})}), close: () => {}});
      class MemFile {
        constructor(name, bytes) {this.kind = 'file'; this.name = name; this.bytes = bytes;}
        async getFile() {if (window.__root?.permission === 'denied') throw new DOMException('Access denied', 'NotAllowedError'); return new File([this.bytes], this.name, {type: this.name.endsWith('.mp4') ? 'video/mp4' : 'application/json'});}
        async createWritable() {
          let contents;
          return {write: async value => {contents = value instanceof Blob ? new Uint8Array(await value.arrayBuffer()) : new TextEncoder().encode(value);}, close: async () => {this.bytes = contents;}, abort: async () => {}};
        }
      }
      class MemDir {
        constructor(name) {this.kind = 'directory'; this.name = name; this.children = new Map();}
        allowed() {return (this.permission || 'granted') === 'granted' && (window.__root?.permission || 'granted') === 'granted';}
        requireAccess() {if (!this.allowed()) throw new DOMException('Access denied', 'NotAllowedError');}
        async *values() {this.requireAccess(); yield* this.children.values();}
        async getDirectoryHandle(name, {create = false} = {}) {
          this.requireAccess();
          if (!this.children.has(name) && create) this.children.set(name, new MemDir(name));
          const child = this.children.get(name); if (child?.kind !== 'directory') throw new DOMException('Missing', 'NotFoundError'); return child;
        }
        async getFileHandle(name, {create = false} = {}) {
          this.requireAccess();
          if (!this.children.has(name) && create) this.children.set(name, new MemFile(name, new Uint8Array()));
          const child = this.children.get(name); if (child?.kind !== 'file') throw new DOMException('Missing', 'NotFoundError'); return child;
        }
        async queryPermission() {return this.permission || 'granted';}
        async requestPermission() {
          window.__permissionRequests = (window.__permissionRequests || 0) + 1;
          window.__storedPathAtRequest = settings.get('path');
          if (window.__denyPermissionRequest) return 'denied';
          if (this.permission === 'prompt') this.permission = 'granted';
          return this.permission || 'granted';
        }
      }
      const media = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      const json = value => new TextEncoder().encode(JSON.stringify(value));
      window.__root = new MemDir('Classes');
      const week = new MemDir('Week 1'), data = new MemDir('data'), library = new MemDir('library'), mediaDir = new MemDir('media');
      week.children.set('Student.mp4', new MemFile('Student.mp4', media));
      const review = JSON.parse(sessionStorage.getItem('__testSavedReview') || 'null') || {schema_version: 1, revision: 4, folder_id: 'folder-one', reviews: [{id: 'review-one', filename: 'Student.mp4', asset_id: 'student-one', status: 'In progress', private_legacy_field: 'keep me', feedback: [{id: 'feedback-one', start: .2, end: .2, note: 'Original note', private_note: 'Only teacher sees this', clips: [{id: 'clip-one', asset_id: 'library-one', library_id: 'entry-one', subtitle: 'Pinned caption'}]}], exports: []}], assets: [{id: 'student-one', kind: 'student', filename: 'Student.mp4', duration: 2, width: 160, height: 120}]};
      data.children.set('still-reviews.json', new MemFile('still-reviews.json', json(review)));
      library.children.set('catalog.json', new MemFile('catalog.json', json({schema_version: 1, revision: 2, library: [{id: 'entry-one', asset_id: 'library-one', title: 'Saved response', description: 'Current caption', tags: ['practice'], version: 1}], assets: [{id: 'library-one', kind: 'correction', filename: 'library-one.mp4', duration: 2, width: 160, height: 120}]})));
      mediaDir.children.set('library-one.mp4', new MemFile('library-one.mp4', media));
      library.children.set('media', mediaDir);
      window.__library = library;
      week.children.set('data', data); window.__root.children.set('Week 1', week);
      const rootData = new MemDir('data'); rootData.children.set('library', library); window.__root.children.set('data', rootData);
      window.__root.children.set('Week 2', new MemDir('Week 2'));
      const restoreState = JSON.parse(sessionStorage.getItem('__testRestoreState') || 'null');
      if (restoreState) {
        window.__root.permission = restoreState.rootPermission;
        settings.set('root', window.__root);
        settings.set('path', ['Week 1']);
        if (restoreState.libraryPermission) {
          library.permission = restoreState.libraryPermission;
          settings.set('libraryOverride', true);
          settings.set('library', library);
        }
      }
      window.showDirectoryPicker = async options => {
        if (window.__cancelPicker) throw new DOMException('Picker cancelled', 'AbortError');
        return options?.id === 'still-library' ? window.__library : window.__root;
      };
      window.__MemFile = MemFile;
    }, {base64});
    await page.goto(`http://127.0.0.1:${server.address().port}/aslvideoeval/`);
    await page.evaluate(() => {window.__cancelPicker = true;});
    await page.locator('#empty-import').click();
    await page.waitForFunction(() => document.querySelector('#busy').hidden);
    assert.equal(await page.locator('#toast').isVisible(), false);
    await page.evaluate(() => {window.__cancelPicker = false;});
    await page.locator('#empty-import').click();
    await page.getByRole('heading', {name: 'Student'}).waitFor();
    assert.equal(await page.title(), 'Still — ASL review studio');
    assert.equal(await page.locator('#server').innerText(), 'Storage');
    assert.equal(await page.locator('#video-list .video-list-card').count(), 1);
    assert.equal(await page.locator('#library-cleanup').isDisabled(), true);
    assert.equal(await page.locator('#track-motion').count(), 0);
    await page.locator('#add-feedback').click();
    await page.locator('#feedback-note').fill('New shared-studio note');
    await page.waitForFunction(() => document.querySelector('#save-state').textContent === 'Saved locally');
    const saved = await page.evaluate(async () => JSON.parse(await (await window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json').getFile()).text()));
    assert.equal(saved.reviews[0].id, 'review-one');
    assert.equal(saved.reviews[0].private_legacy_field, 'keep me');
    assert.equal(saved.reviews[0].feedback[0].private_note, 'Only teacher sees this');
    assert.equal(saved.reviews[0].feedback[0].clips[0].subtitle, 'Pinned caption');
    assert.ok(saved.reviews.some(row => row.feedback.some(item => item.note === 'New shared-studio note')));
    await page.evaluate(document => sessionStorage.setItem('__testSavedReview', JSON.stringify(document)), saved);
    await page.evaluate(() => sessionStorage.setItem('__testRestoreState', JSON.stringify({rootPermission: 'denied'})));
    await page.reload();
    await page.waitForFunction(() => !document.querySelector('#reconnect-folder').hidden);
    assert.equal(await page.locator('#save-state').innerText(), 'Saved locally');
    await page.evaluate(() => {window.__root.permission = 'prompt'; window.__denyPermissionRequest = true;});
    await page.locator('#reconnect-folder').click();
    await page.waitForFunction(() => window.__permissionRequests === 1 && document.querySelector('#toast').textContent.includes('Folder access was denied'));
    assert.equal(await page.locator('#reconnect-folder').isVisible(), true);
    await page.evaluate(() => {window.__denyPermissionRequest = false;});
    await page.locator('#reconnect-folder').click();
    await page.waitForFunction(() => window.__permissionRequests === 2);
    assert.deepEqual(await page.evaluate(() => window.__storedPathAtRequest), ['Week 1']);
    await page.getByRole('heading', {name: 'Student'}).waitFor();
    assert.ok((await page.evaluate(async () => JSON.parse(await (await window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json').getFile()).text()))).reviews[0].feedback.some(item => item.note === 'New shared-studio note'));
    await page.evaluate(() => sessionStorage.setItem('__testRestoreState', JSON.stringify({rootPermission: 'prompt'})));
    await page.reload();
    await page.waitForFunction(() => !document.querySelector('#reconnect-folder').hidden);
    assert.equal(await page.evaluate(() => window.__permissionRequests || 0), 0);
    await page.locator('#reconnect-folder').click();
    await page.getByRole('heading', {name: 'Student'}).waitFor();
    await page.evaluate(() => sessionStorage.setItem('__testRestoreState', JSON.stringify({rootPermission: 'granted', libraryPermission: 'denied'})));
    await page.reload();
    await page.getByRole('heading', {name: 'Student'}).waitFor();
    assert.equal(await page.locator('#library-results .library-card').count(), 0);
    await page.evaluate(() => {window.__library.permission = 'prompt';});
    await page.locator('#library-setup').evaluate(button => button.click());
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Reusable library folder connected.'));
    await page.locator('#editor-library').evaluate(button => button.click());
    assert.equal(await page.locator('#library-results .library-card').count(), 1);
    await page.locator('#library-dialog [data-close]').click();
    await page.evaluate(() => sessionStorage.removeItem('__testRestoreState'));
    await page.evaluate(() => {window.__root.permission = 'denied';});
    await page.locator('#video-path').getByRole('button', {name: 'Classes'}).click();
    await page.waitForFunction(() => !document.querySelector('#reconnect-folder').hidden);
    await page.evaluate(() => {window.__root.permission = 'granted';});
    await page.locator('#reconnect-folder').click();
    await page.getByRole('heading', {name: 'Student'}).waitFor();
    await page.locator('#student-preview').check();
    assert.equal(await page.locator('.teacher-overlay').count(), 1);
    await page.locator('#student-preview').uncheck();
    await page.locator('#export').click();
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('exported.') || document.querySelector('#toast').classList.contains('error'), undefined, {timeout: 45000});
    const result = await page.locator('#toast').innerText();
    assert.match(result, /exported\./);
    const exportFile = await page.evaluate(async () => {
      const file = await window.__root.children.get('Week 1').children.get('evaluated').children.get('Student.mp4').getFile();
      const bytes = new Uint8Array(await file.arrayBuffer());
      return {size: bytes.length, signature: String.fromCharCode(...bytes.slice(4, 8))};
    });
    assert.equal(exportFile.signature, 'ftyp');
    assert.ok(exportFile.size > 100);
    await page.locator('#export').click();
    await page.waitForFunction(() => document.querySelector('#video-path').textContent.includes('View evaluated videos') &&
      !!window.__root.children.get('Week 1').children.get('evaluated')?.children.get('Student (1).mp4'), undefined, {timeout: 120000});
    await page.getByRole('button', {name: 'View evaluated videos'}).click();
    await page.waitForFunction(() => document.querySelector('#evaluated-warning').hidden === false);
    assert.equal(await page.locator('#export').isDisabled(), true);
    await page.getByRole('button', {name: 'Back to reviews'}).click();
    await page.waitForFunction(() => document.querySelector('#evaluated-warning').hidden === true);
    const reviewRevision = await page.evaluate(async () => JSON.parse(await (await window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json').getFile()).text()).revision);
    await page.locator('#timeline-markers button').first().click();
    await page.locator('#editor-library').click();
    await page.locator('#library-results .library-card').first().getByRole('button', {name: 'Edit'}).click();
    await page.locator('#library-title').fill('Renamed response');
    await page.locator('#library-form button[type=submit]').first().click();
    await page.waitForFunction(() => document.querySelector('#save-state').textContent === 'Saved locally');
    const catalog = await page.evaluate(async () => JSON.parse(await (await window.__root.children.get('data').children.get('library').children.get('catalog.json').getFile()).text()));
    assert.equal(catalog.library[0].title, 'Renamed response');
    assert.equal(await page.evaluate(async () => JSON.parse(await (await window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json').getFile()).text()).revision), reviewRevision);
    await page.evaluate(async () => {
      const handle = window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json');
      const document = JSON.parse(await (await handle.getFile()).text());
      document.revision++;
      handle.bytes = new TextEncoder().encode(JSON.stringify(document));
    });
    await page.locator('#library-results .library-card').first().getByRole('button', {name: 'Edit'}).click();
    await page.locator('#archive-library').click();
    await page.waitForFunction(() => document.querySelector('#save-state').textContent === 'Saved locally');
    const archived = await page.evaluate(async () => JSON.parse(await (await window.__root.children.get('data').children.get('library').children.get('catalog.json').getFile()).text()));
    assert.equal(archived.library[0].archived, true);
    assert.equal(await page.evaluate(async () => JSON.parse(await (await window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json').getFile()).text()).revision), reviewRevision + 1);
    await page.locator('#reference-import').setInputFiles({name: 'Reusable.mp4', mimeType: 'video/mp4', buffer: fs.readFileSync(fixture)});
    await page.locator('#library-edit-dialog').waitFor({state: 'visible'});
    await page.locator('#library-title').fill('New reusable clip');
    await page.locator('#library-form button[type=submit]').first().click();
    const imported = await waitCatalog(catalog => catalog.library.some(entry => entry.title === 'New reusable clip'));
    const created = imported.library.find(entry => entry.title === 'New reusable clip');
    assert.ok(created);
    const previousAsset = created.asset_id;
    await page.locator('#library-results .library-card').filter({hasText: 'New reusable clip'}).getByRole('button', {name: 'Edit'}).click();
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#replace-library-video').click();
    await (await chooser).setFiles({name: 'Replacement.mp4', mimeType: 'video/mp4', buffer: fs.readFileSync(fixture)});
    const replaced = await waitCatalog(catalog => catalog.library.find(entry => entry.id === created.id)?.version === 2);
    assert.equal(replaced.library.find(entry => entry.id === created.id).version, 2);
    assert.notEqual(replaced.library.find(entry => entry.id === created.id).asset_id, previousAsset);
    assert.ok(replaced.assets.some(asset => asset.id === previousAsset));
    await page.locator('#library-edit-dialog [data-close]').first().click();
    await page.locator('#library-dialog [data-close]').click();
    await page.locator('#video-path').getByRole('button', {name: 'Classes'}).click();
    await page.locator('#video-path select[aria-label="Open subfolder"]').selectOption({label: 'Week 1'});
    await page.getByRole('heading', {name: 'Student'}).waitFor();
    await page.locator('#editor-record').click();
    await page.waitForFunction(() => !!document.querySelector('#camera-video').srcObject);
    await page.locator('#record-start').click();
    await page.getByRole('button', {name: 'Stop', exact: true}).waitFor({state: 'visible'});
    await page.waitForTimeout(1200);
    await page.getByRole('button', {name: 'Stop', exact: true}).click();
    await page.locator('#record-use').waitFor({state: 'visible'});
    await page.locator('#recorded-video').evaluate(video => video.play().catch(() => {}));
    await page.waitForFunction(() => !document.querySelector('#record-use').disabled);
    await page.locator('#trim-start').fill('0.1');
    await page.locator('#record-use').click();
    await page.locator('#recorder-dialog').waitFor({state: 'hidden'});
    await page.waitForFunction(() => document.querySelector('#save-state').textContent === 'Saved locally');
    const withRecording = await page.evaluate(async () => JSON.parse(await (await window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json').getFile()).text()));
    assert.ok(withRecording.assets.some(asset => asset.kind === 'private' && asset.trim_start === .1));
    await page.locator('#video-path').getByRole('button', {name: 'Classes'}).click();
    await page.waitForFunction(() => document.querySelector('#video-list').textContent.includes('No videos in this folder'));
    await page.locator('#video-path select[aria-label="Open subfolder"]').selectOption({label: 'Week 2'});
    await page.waitForFunction(() => document.querySelector('#video-path').textContent.includes('Week 2'));
    await page.locator('#video-path').getByRole('button', {name: 'Classes'}).click();
    await page.locator('#video-path select[aria-label="Open subfolder"]').selectOption({label: 'Week 1'});
    await page.getByRole('heading', {name: 'Student'}).waitFor();
    await page.evaluate(async () => {
      const handle = window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json');
      const document = JSON.parse(await (await handle.getFile()).text());
      document.revision++;
      handle.bytes = new TextEncoder().encode(JSON.stringify(document));
    });
    await page.locator('#add-feedback').click();
    await page.locator('#feedback-note').fill('Conflicting edit must remain a draft');
    await page.waitForFunction(() => document.querySelector('#save-state').textContent.includes('Save failed'));
    assert.equal(await page.locator('#download-draft').isVisible(), true);
    const conflicted = await page.evaluate(async () => JSON.parse(await (await window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json').getFile()).text()));
    assert.equal(conflicted.reviews.some(row => row.feedback.some(item => item.note === 'Conflicting edit must remain a draft')), false);
    await page.locator('#feedback-note').fill('Retry must still report a conflict');
    await page.waitForFunction(() => document.querySelector('#save-state').textContent.includes('Save failed'));
    assert.equal((await page.evaluate(async () => JSON.parse(await (await window.__root.children.get('Week 1').children.get('data').children.get('still-reviews.json').getFile()).text()))).reviews.some(row => row.feedback.some(item => item.note === 'Retry must still report a conflict')), false);
    const adapterChecks = await page.evaluate(async () => {
      const {BrowserStorage} = await import('./browser-storage.js');
      const adapter = new BrowserStorage();
      await adapter.folders.activate(window.__root);
      await adapter.open(['Week 1']);
      let wrongFolderRejected = false;
      try {await adapter.saveExport({submissionId: 'review-one', sourceFolder: '/video/Classes/Week%202', revision: adapter.revision()}, new Blob(['bad']));}
      catch (error) {wrongFolderRejected = /source folder changed/i.test(error.message);}
      window.__root.children.get('Week 1').children.delete('Student.mp4');
      const missing = await adapter.open(['Week 1']);
      const missingSourceReported = missing.assets.some(asset => asset.id === 'student-one' && asset.source_missing);
      adapter.dispose();
      return {wrongFolderRejected, missingSourceReported};
    });
    assert.deepEqual(adapterChecks, {wrongFolderRejected: true, missingSourceReported: true});
    assert.deepEqual(failures, []);
    assert.deepEqual(errors, []);
    console.log('Static Pages studio: existing review compatibility, edits, capabilities, and no API requests passed.');
  } finally {await browser.close(); server.closeAllConnections(); server.close();}
})().catch(error => {console.error(error); server.closeAllConnections(); server.close(); process.exitCode = 1;});
