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
const INLINE_IMG = {type: 'img', src: 'data:image/png;base64,iVBORw0KGgo='};
const ATTACHMENT = {type: 'attachment', id: 'attachment:att-1', name: 'notes.txt', size: 5, created_at: 1700000000000};
const RICH_DESC = [
  {type: 'p', children: [{type: 'text', text: 'Watch closely'}, INLINE_IMG]},
  ATTACHMENT
];

function sampleEntryFor(type) {
  if (type === 'class') {
    return {
      id: 'class-1',
      library_type: 'class',
      title: 'ASL 101',
      tags: ['Intro'],
      favorite: true,
      revision: 1,
      units: [
        {
          id: 'u1',
          slot_id: 'su1',
          title: 'Unit 1',
          items: [
            {id: 'l1', slot_id: 'sl1', type: 'lesson', title: 'Greetings', asset_id: 'r2-vid-1', description: RICH_DESC, comments: []}
          ]
        }
      ]
    };
  }
  if (type === 'unit') {
    return {
      id: 'unit-1',
      library_type: 'unit',
      title: 'Unit Alphabet',
      tags: ['ASL'],
      favorite: true,
      revision: 1,
      items: [
        {id: 'l1', slot_id: 'sl1', type: 'lesson', title: 'Letters', asset_id: 'r2-vid-1', description: RICH_DESC, comments: []}
      ]
    };
  }
  if (type === 'assignment') {
    return {
      id: 'assign-1',
      library_type: 'assignment',
      title: 'Sign Quiz',
      tags: ['Quiz'],
      favorite: true,
      revision: 1,
      asset_id: 'r2-vid-1',
      expected_response_format: 'video',
      quiz: {
        written_response_enabled: true,
        questions: [{id: 'q1', timestamp_ms: 2000, type: 'multiple_choice', question: 'Pick', choices: ['A', 'B'], correct_choice: 0}]
      },
      description: RICH_DESC,
      comments: []
    };
  }
  return {
    id: 'lesson-1',
    library_type: 'lesson',
    title: 'Alphabet Intro',
    tags: ['ASL'],
    favorite: true,
    revision: 1,
    asset_id: 'r2-vid-1',
    description: RICH_DESC,
    comments: []
  };
}

function buildClassLibraryFixtureHtml({readOnly = false, type = 'lesson'} = {}) {
  const initialJson = JSON.stringify([sampleEntryFor(type)]);
  return `<!doctype html><html><body>
  <div id="host"></div>
  <script type="module">
    import {mountClassLibrary} from '/class-library-ui.js';
    const initial = ${initialJson};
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
      saveVideo: async () => ({id: 'local:new', job_id: 'job-1', local: true}),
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

function buildResponseLibraryBootScript({readOnly = false, empty = false} = {}) {
  const initialEntries = empty ? [] : [
    {
      id: 'resp-1',
      library_type: 'response',
      title: 'Great Handshape',
      tags: ['Feedback'],
      favorite: true,
      asset_id: null,
      description: RICH_DESC,
      readiness: 'ready'
    }
  ];
  return `<script type="module">
    import {createTeachingLibrary} from '/teaching-library.js';
    const rows = ${JSON.stringify(initialEntries)};
    window.savedEntries = [];
    window.exportedZipBytes = null;
    window.notices = [];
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
    const request = async (path, options = {}) => {
      if (!options.method) return {entries: structuredClone(rows)};
      const body = options.body ? JSON.parse(options.body) : null;
      if (options.method === 'POST') {
        rows.push(structuredClone(body));
        window.savedEntries.push(structuredClone(body));
      }
      return {ok: true, id: body?.id};
    };
    const storage = {
      user: {id: 'teacher-1'},
      videoBlob: async () => new Blob(['SYNTH-VIDEO'], {type: 'video/webm'}),
      attachmentBlob: async () => new Blob(['HELLO'], {type: 'text/plain'}),
      saveAttachment: async file => ({
        type: 'attachment',
        id: 'attachment:imported-resp-1',
        name: file.name,
        size: file.size,
        created_at: 1700000000001
      }),
      cachedPlaybackUrl: async () => '',
      mediaSession: {ready: Promise.resolve(), awaitSynced: async () => ({asset_id: 'r2-imported-resp'})}
    };
    window.confirm = () => true;
    const lib = createTeachingLibrary({
      request,
      storage,
      pendingNamespace: 'response',
      readOnly: () => ${readOnly},
      notify: (message, error) => window.notices.push({message, error}),
      onOpen: () => {},
      onClose: () => {}
    });
    lib.setUser();
    lib.open('response');
    window.ready = true;
  </script>`;
}

async function startFixtureServer(t, htmlByPath, responseScripts = {}) {
  const classTemplates = await readFile(resolve(root, 'templates/class-library-browser.html'), 'utf8');
  const libraryHtml = (await readFile(resolve(root, 'library.html'), 'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (responseScripts[path]) {
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(libraryHtml.replace('</body>', responseScripts[path] + '</body>'));
        return;
      }
      if (htmlByPath[path]) {
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(htmlByPath[path].replace('<body>', '<body>' + classTemplates));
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

function assertImportedEntry(type, imported) {
  if (type === 'class') {
    const lesson = imported.units[0].items[0];
    assert.equal(imported.title, 'ASL 101');
    assert.equal(lesson.asset_id, 'local:new');
    assert.equal(lesson.description[1].id, 'attachment:imported-1');
    assert.equal(lesson.description[0].children[1].src, INLINE_IMG.src);
    assert.notEqual(imported.id, 'class-1');
  } else if (type === 'unit') {
    const lesson = imported.items[0];
    assert.equal(imported.title, 'Unit Alphabet');
    assert.equal(lesson.asset_id, 'local:new');
    assert.equal(lesson.description[1].id, 'attachment:imported-1');
    assert.equal(lesson.description[0].children[1].src, INLINE_IMG.src);
    assert.notEqual(imported.id, 'unit-1');
  } else if (type === 'assignment') {
    assert.equal(imported.title, 'Sign Quiz');
    assert.equal(imported.asset_id, 'local:new');
    assert.equal(imported.expected_response_format, 'video');
    assert.equal(imported.quiz.questions.length, 1);
    assert.equal(imported.description[1].id, 'attachment:imported-1');
    assert.equal(imported.description[0].children[1].src, INLINE_IMG.src);
    assert.notEqual(imported.id, 'assign-1');
  } else {
    assert.equal(imported.title, 'Alphabet Intro');
    assert.equal(imported.asset_id, 'local:new');
    assert.equal(imported.description[1].id, 'attachment:imported-1');
    assert.equal(imported.description[0].children[1].src, INLINE_IMG.src);
    assert.notEqual(imported.id, 'lesson-1');
  }
}

test('Class/Lesson libraries support ZIP export and import, and read-only mode allows only export', {timeout: 120000}, async t => {
  const workspaceTypes = ['class', 'unit', 'lesson', 'assignment'];
  const routes = {};
  for (const type of workspaceTypes) {
    routes[`/${type}/editable`] = buildClassLibraryFixtureHtml({readOnly: false, type});
    routes[`/${type}/readonly`] = buildClassLibraryFixtureHtml({readOnly: true, type});
  }
  const responseScripts = {
    '/response/editable': buildResponseLibraryBootScript({readOnly: false, empty: false}),
    '/response/editable-empty': buildResponseLibraryBootScript({readOnly: false, empty: true}),
    '/response/readonly': buildResponseLibraryBootScript({readOnly: true, empty: false})
  };

  const baseUrl = await startFixtureServer(t, routes, responseScripts);
  const browser = await launchChromium();
  t.after(() => browser.close());

  // 1. Cover all four classes-data libraries (class, unit, lesson, assignment) in editable and read-only modes.
  for (const type of workspaceTypes) {
    const editablePage = await browser.newPage({viewport: {width: 1280, height: 900}});
    const editableErrors = [];
    editablePage.on('pageerror', error => editableErrors.push(error.message));
    await editablePage.goto(`${baseUrl}/${type}/editable`);
    await editablePage.waitForFunction(() => window.ready);

    await editablePage.locator('.class-library-more-menu > summary').click();
    const exportBtn = editablePage.locator('[data-library-export]');
    const importBtn = editablePage.locator('[data-library-import]');
    assert.equal(await exportBtn.count(), 1, 'RED-GREEN: Class/Lesson libraries expose ZIP export and import controls');
    assert.equal(await importBtn.count(), 1);
    assert.equal(await exportBtn.isVisible(), true, `${type} editable export visible`);
    assert.equal(await importBtn.isVisible(), true, `${type} editable import visible`);

    await exportBtn.click();
    await editablePage.waitForFunction(() => Array.isArray(window.exportedZipBytes) && window.exportedZipBytes.length > 0 && document.querySelector('[data-status]').textContent.startsWith('Exported') && !document.querySelector('[data-library-export]').disabled);
    const zipBytes = Buffer.from(await editablePage.evaluate(() => window.exportedZipBytes));
    assert.equal(zipBytes[0], 0x50);
    assert.equal(zipBytes[1], 0x4b);

    // First re-import with default "Skip identical entries (recommended)" checked -> skips identical copy.
    await editablePage.locator('[data-library-import-file]').setInputFiles({
      name: `${type}-export.zip`,
      mimeType: 'application/zip',
      buffer: zipBytes
    });
    const previewDialog = editablePage.getByTestId('library-import-preview-dialog');
    await previewDialog.waitFor();
    assert.equal(await editablePage.getByTestId('import-skip-identical').isChecked(), true, `${type} skip identical checked by default`);
    assert.match(await editablePage.getByTestId('library-import-preview-summary').textContent(), /1 identical/);
    await editablePage.getByTestId('confirm-library-import').click();
    await editablePage.waitForFunction(() => document.querySelector('[data-status]').textContent.includes('Skipped 1 identical'));
    assert.equal(await editablePage.evaluate(() => window.savedEntries.length), 0, `${type} default re-import skips identical entry`);

    // Second re-import with "Skip identical entries" unchecked -> imports as independent copy.
    await editablePage.locator('[data-library-import-file]').setInputFiles({
      name: `${type}-export.zip`,
      mimeType: 'application/zip',
      buffer: zipBytes
    });
    await previewDialog.waitFor();
    await editablePage.getByTestId('import-skip-identical').uncheck();
    await editablePage.getByTestId('confirm-library-import').click();
    await editablePage.waitForFunction(() => window.savedEntries.length === 1);
    assertImportedEntry(type, await editablePage.evaluate(() => window.savedEntries[0]));
    assert.deepEqual(editableErrors, []);
    await editablePage.close();

    // Read-only page: export works, import is disabled/hidden and cannot mutate.
    const readerPage = await browser.newPage({viewport: {width: 1280, height: 900}});
    const readerErrors = [];
    readerPage.on('pageerror', error => readerErrors.push(error.message));
    await readerPage.goto(`${baseUrl}/${type}/readonly`);
    await readerPage.waitForFunction(() => window.ready);
    await readerPage.locator('.class-library-more-menu > summary').click();

    assert.equal(await readerPage.locator('[data-library-export]').isVisible(), true, `${type} read-only export visible`);
    assert.equal(await readerPage.locator('[data-library-export]').isDisabled(), false, `${type} read-only export enabled`);
    assert.equal(await readerPage.locator('[data-library-import]').isVisible(), false, `${type} read-only import hidden`);
    assert.equal(await readerPage.locator('[data-library-import]').isDisabled(), true, `${type} read-only import disabled`);

    await readerPage.locator('[data-library-export]').click();
    await readerPage.waitForFunction(() => Array.isArray(window.exportedZipBytes) && window.exportedZipBytes.length > 0 && document.querySelector('[data-status]').textContent.startsWith('Exported') && !document.querySelector('[data-library-export]').disabled);
    await readerPage.locator('[data-library-import-file]').setInputFiles({
      name: `${type}-readonly-attempt.zip`,
      mimeType: 'application/zip',
      buffer: zipBytes
    });
    await readerPage.waitForFunction(() => document.querySelector('[data-status]').textContent.includes('read-only'));
    assert.equal(await readerPage.evaluate(() => window.savedEntries.length), 0, `${type} read-only import must not save`);
    assert.deepEqual(readerErrors, []);
    await readerPage.close();
  }

  // 2. Cover Teacher Response Library in editable (export + import) and read-only (export only, import hidden/disabled) modes.
  const respEditable = await browser.newPage({viewport: {width: 1280, height: 900}});
  const respErrors = [];
  respEditable.on('pageerror', error => respErrors.push(error.message));
  await respEditable.goto(`${baseUrl}/response/editable`);
  await respEditable.waitForFunction(() => window.ready && document.querySelectorAll('.teaching-library-item').length === 1);
  await respEditable.locator('.teaching-library-header .library-extra-menu summary').click();
  assert.equal(await respEditable.locator('#teaching-library-export').isVisible(), true);
  assert.equal(await respEditable.locator('#teaching-library-import').isVisible(), true);
  await respEditable.locator('#teaching-library-export').click();
  await respEditable.waitForFunction(() => Array.isArray(window.exportedZipBytes) && window.exportedZipBytes.length > 0);
  const respZip = Buffer.from(await respEditable.evaluate(() => window.exportedZipBytes));
  assert.equal(respZip[0], 0x50);
  assert.equal(respZip[1], 0x4b);
  assert.deepEqual(respErrors, []);
  await respEditable.close();

  const respImportPage = await browser.newPage({viewport: {width: 1280, height: 900}});
  const respImportErrors = [];
  respImportPage.on('pageerror', error => respImportErrors.push(error.message));
  await respImportPage.goto(`${baseUrl}/response/editable-empty`);
  await respImportPage.waitForFunction(() => window.ready);
  await respImportPage.locator('#teaching-library-import-files').setInputFiles({
    name: 'response-export.zip',
    mimeType: 'application/zip',
    buffer: respZip
  });
  await respImportPage.getByTestId('library-import-preview-dialog').waitFor();
  await respImportPage.getByTestId('confirm-library-import').click();
  await respImportPage.waitForFunction(() => window.savedEntries.length === 1);
  const importedResp = await respImportPage.evaluate(() => window.savedEntries[0]);
  assert.equal(importedResp.title, 'Great Handshape');
  assert.equal(importedResp.description[1].id, 'attachment:imported-resp-1');
  assert.equal(importedResp.description[0].children[1].src, INLINE_IMG.src);
  assert.deepEqual(respImportErrors, []);
  await respImportPage.close();

  const respReadOnly = await browser.newPage({viewport: {width: 1280, height: 900}});
  const respReadOnlyErrors = [];
  respReadOnly.on('pageerror', error => respReadOnlyErrors.push(error.message));
  await respReadOnly.goto(`${baseUrl}/response/readonly`);
  await respReadOnly.waitForFunction(() => window.ready && document.querySelectorAll('.teaching-library-item').length === 1);
  await respReadOnly.locator('.teaching-library-header .library-extra-menu summary').click();
  assert.equal(await respReadOnly.locator('#teaching-library-export').isVisible(), true, 'response read-only export visible');
  assert.equal(await respReadOnly.locator('#teaching-library-export').isDisabled(), false, 'response read-only export enabled');
  assert.equal(await respReadOnly.locator('#teaching-library-import').isVisible(), false, 'response read-only import hidden');
  assert.equal(await respReadOnly.locator('#teaching-library-import').isDisabled(), true, 'response read-only import disabled');
  await respReadOnly.locator('#teaching-library-export').click();
  await respReadOnly.waitForFunction(() => Array.isArray(window.exportedZipBytes) && window.exportedZipBytes.length > 0);
  await respReadOnly.locator('#teaching-library-import-files').setInputFiles({
    name: 'response-readonly-attempt.zip',
    mimeType: 'application/zip',
    buffer: respZip
  });
  await respReadOnly.waitForFunction(() => window.notices.some(n => n.error && n.message.includes('read-only')));
  assert.equal(await respReadOnly.evaluate(() => window.savedEntries.length), 0, 'response read-only import must not save');
  assert.deepEqual(respReadOnlyErrors, []);
  await respReadOnly.close();
});
