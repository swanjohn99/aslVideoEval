import {launchBrowser} from '../../scripts/browser-launch.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve, extname} from 'node:path';
import {chromium} from 'playwright';

async function launchChromium() {
  try { return await launchBrowser(chromium); }
  catch (error) {
    const installed = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    if (process.platform === 'win32' && existsSync(installed))
      return launchBrowser(chromium, {executablePath: installed});
    throw error;
  }
}

const root = resolve(import.meta.dirname, '../../web');

function buildFixtureHtml({readOnly = false, type = 'lesson'} = {}) {
  return `<!doctype html><html><body>
  <div id="host"></div>
  <script type="module">
    import {mountClassLibrary} from '/class-library-ui.js';
    const initial = [
      {
        id: 'lesson-1',
        library_type: '${type}',
        title: 'Alphabet Intro',
        tags: ['ASL'],
        favorite: true,
        revision: 1,
        asset_id: 'r2-vid-1',
        description: [
          {type: 'p', children: [{type: 'text', text: 'Watch closely'}, {type: 'img', src: 'data:image/png;base64,iVBORw0KGgo='}]},
          {type: 'attachment', id: 'attachment:att-1', name: 'notes.txt', size: 5, created_at: 1700000000000}
        ],
        comments: []
      }
    ];
    let items = structuredClone(initial);
    window.savedEntries = [];
    window.exportedZipBytes = null;
    window.showSaveFilePicker = async () => ({
      createWritable: async () => {
        const parts = [];
        return {
          write: async data => {
            if (data instanceof Blob) parts.push(new Uint8Array(await data.arrayBuffer()));
            else parts.push(new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength ?? data.length));
          },
          close: async () => {
            const total = parts.reduce((n, p) => n + p.length, 0);
            const merged = new Uint8Array(total);
            let offset = 0;
            for (const p of parts) { merged.set(p, offset); offset += p.length; }
            window.exportedZipBytes = Array.from(merged);
          },
          abort: async () => {}
        };
      }
    });
    const workspace = {
      isReadOnly: () => ${readOnly},
      list: async () => structuredClone(items),
      records: async () => [],
      refresh: async () => {},
      save: async entry => {
        window.savedEntries.push(structuredClone(entry));
        items = [...items.filter(x => x.id !== entry.id), structuredClone(entry)];
        return {status: 'saved', entry};
      },
      remove: async () => {},
      discard: async () => {},
      watchCopies: () => () => {}
    };
    const storage = {
      user: {id: 'teacher-1'},
      videoBlob: async () => new Blob(['SYNTH-VIDEO'], {type: 'video/mp4'}),
      attachmentBlob: async () => new Blob(['HELLO'], {type: 'text/plain'}),
      saveVideo: async file => ({id: 'local:new', job_id: 'job-1', local: true}),
      saveAttachment: async file => ({
        type: 'attachment',
        id: 'attachment:imported-1',
        name: file.name,
        size: file.size,
        created_at: 1700000000001
      }),
      mediaSession: {
        ready: Promise.resolve(),
        awaitSynced: async () => ({asset_id: 'r2-imported-vid-1'})
      }
    };
    window.confirm = () => true;
    mountClassLibrary(document.getElementById('host'), {
      type: '${type}',
      workspace,
      storage,
      onClose: () => {}
    });
    window.ready = true;
  </script>
  </body></html>`;
}

async function startFixtureServer(t, htmlByPath) {
  const templates = await readFile(resolve(root, 'templates/class-library-browser.html'), 'utf8');
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (htmlByPath[path]) {
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(htmlByPath[path].replace('<body>', '<body>' + templates));
        return;
      }
      const base = path.startsWith('/shared/') ? resolve(root, '..') : root;
      const filename = resolve(base, '.' + path);
      if (!filename.startsWith(base + '/') && !filename.startsWith(base + '\\')) {
        res.writeHead(404).end();
        return;
      }
      res.setHeader(
        'content-type',
        ['.js', '.mjs'].includes(extname(filename))
          ? 'text/javascript; charset=utf-8'
          : extname(filename) === '.css'
            ? 'text/css; charset=utf-8'
            : 'application/octet-stream'
      );
      res.end(await readFile(filename));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  t.after(() => new Promise(resolveClose => server.close(resolveClose)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('Class/Lesson libraries support ZIP export and import, and read-only mode allows only export', {timeout: 90000}, async t => {
  const baseUrl = await startFixtureServer(t, {
    '/manager': buildFixtureHtml({readOnly: false, type: 'lesson'}),
    '/reader': buildFixtureHtml({readOnly: true, type: 'lesson'})
  });
  const browser = await launchChromium();
  t.after(() => browser.close());

  // 1. Manager mode: both export and import are visible and functional.
  const page = await browser.newPage({viewport: {width: 1280, height: 900}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(baseUrl + '/manager');
  await page.waitForFunction(() => window.ready);

  const exportBtn = page.locator('[data-library-export]');
  const importBtn = page.locator('[data-library-import]');
  assert.equal(await exportBtn.count(), 1, 'RED-GREEN: Class/Lesson libraries expose ZIP export and import controls');
  assert.equal(await importBtn.count(), 1);
  assert.equal(await exportBtn.isVisible(), true);
  assert.equal(await importBtn.isVisible(), true);

  await exportBtn.click();
  await page.waitForFunction(() => Array.isArray(window.exportedZipBytes) && window.exportedZipBytes.length > 0);
  const zipBytes = Buffer.from(await page.evaluate(() => window.exportedZipBytes));
  assert.equal(zipBytes[0], 0x50);
  assert.equal(zipBytes[1], 0x4b);

  // Import into a fresh empty manager instance (re-using the exported ZIP bytes).
  await page.locator('[data-library-import-file]').setInputFiles({
    name: 'lesson-export.zip',
    mimeType: 'application/zip',
    buffer: zipBytes
  });
  await page.waitForFunction(() => window.savedEntries.length === 1);
  const imported = await page.evaluate(() => window.savedEntries[0]);
  assert.equal(imported.title, 'Alphabet Intro');
  assert.equal(imported.asset_id, 'r2-imported-vid-1');
  assert.equal(imported.description[1].id, 'attachment:imported-1');
  assert.equal(imported.description[0].children[1].src, 'data:image/png;base64,iVBORw0KGgo=');
  assert.notEqual(imported.id, 'lesson-1', 'imported entry allocates a fresh ID');
  assert.deepEqual(errors, []);

  // 2. Read-only mode: export is available and works, import is hidden/unavailable.
  const readerPage = await browser.newPage({viewport: {width: 1280, height: 900}});
  const readerErrors = [];
  readerPage.on('pageerror', error => readerErrors.push(error.message));
  await readerPage.goto(baseUrl + '/reader');
  await readerPage.waitForFunction(() => window.ready);
  assert.equal(await readerPage.locator('[data-library-export]').isVisible(), true);
  assert.equal(await readerPage.locator('[data-library-import]').isVisible(), false);
  await readerPage.locator('[data-library-export]').click();
  await readerPage.waitForFunction(() => Array.isArray(window.exportedZipBytes) && window.exportedZipBytes.length > 0);
  assert.deepEqual(readerErrors, []);
});
