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
const ATTACHMENT_ID = 'attachment:11111111-1111-4111-8111-111111111111';
const IMPORTED_ATTACHMENT_ID = 'attachment:22222222-2222-4222-8222-222222222222';
const ATTACHMENT = {type: 'attachment', id: ATTACHMENT_ID, name: 'notes.pdf', size: 8, created_at: 1700000000000};
const RICH_DESC = [
  {type: 'p', children: [{type: 'text', text: 'Watch closely'}]},
  ATTACHMENT
];

function makeInstructionComments(owner) {
  return [
    {
      id: 'c-inst-text',
      owner,
      authorId: 'teacher-1',
      authorRole: 'teacher',
      purpose: 'instruction',
      status: 'published',
      content: {richText: RICH_DESC, videos: []},
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: 1000,
      updatedAt: 1000
    },
    {
      id: 'c-inst-vid',
      owner,
      authorId: 'teacher-1',
      authorRole: 'teacher',
      purpose: 'instruction',
      status: 'published',
      content: {richText: [], videos: [{instanceId: 'vi-1', assetId: 'r2-vid-1'}]},
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: 1001,
      updatedAt: 1001
    }
  ];
}

function sampleEntryFor(type) {
  if (type === 'class') {
    const owner = {scope: 'library', entryId: 'class-1', libraryType: 'class', itemId: 'l1'};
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
            {id: 'l1', slot_id: 'sl1', type: 'lesson', title: 'Greetings', comments: makeInstructionComments(owner)}
          ]
        }
      ]
    };
  }
  if (type === 'unit') {
    const owner = {scope: 'library', entryId: 'unit-1', libraryType: 'unit', itemId: 'l1'};
    return {
      id: 'unit-1',
      library_type: 'unit',
      title: 'Unit Alphabet',
      tags: ['ASL'],
      favorite: true,
      revision: 1,
      items: [
        {id: 'l1', slot_id: 'sl1', type: 'lesson', title: 'Letters', comments: makeInstructionComments(owner)}
      ]
    };
  }
  if (type === 'assignment') {
    const owner = {scope: 'library', entryId: 'assign-1', libraryType: 'assignment', itemId: 'assign-1'};
    return {
      id: 'assign-1',
      library_type: 'assignment',
      title: 'Sign Quiz',
      tags: ['Quiz'],
      favorite: true,
      revision: 1,
      quiz_mode: true,
      comments: makeInstructionComments(owner),
      annotations: [{
        id: 'q1',
        owner,
        authorId: 'teacher-1',
        authorRole: 'teacher',
        purpose: 'quizQuestion',
        status: 'published',
        videoInstanceId: 'vi-1',
        timestampMs: 2000,
        content: {richText: [{type: 'p', children: [{type: 'text', text: 'Pick'}]}], videos: []},
        question: {format: 'multiple_choice', options: [{id: 'opt-a', text: 'A'}, {id: 'opt-b', text: 'B'}], correctOptionId: 'opt-a'},
        createdAt: 1002,
        updatedAt: 1002
      }]
    };
  }
  if (type === 'response') {
    return {
      id: 'resp-1',
      library_type: 'response',
      title: 'Great Handshape',
      tags: ['Feedback'],
      favorite: true,
      revision: 1,
      asset_id: 'r2-vid-1',
      description: RICH_DESC
    };
  }
  const owner = {scope: 'library', entryId: 'lesson-1', libraryType: 'lesson', itemId: 'lesson-1'};
  return {
    id: 'lesson-1',
    library_type: 'lesson',
    title: 'Alphabet Intro',
    tags: ['ASL'],
    favorite: true,
    revision: 1,
    comments: makeInstructionComments(owner)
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
      attachmentBlob: async () => new Blob(['%PDF-1.4'], {type: 'application/pdf'}),
      saveVideo: async () => ({id: 'local:new', job_id: 'job-1', local: true}),
      saveAttachment: async file => ({
        type: 'attachment',
        id: '${IMPORTED_ATTACHMENT_ID}',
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
  const assertCanonicalMedia = item => {
    const textComment = item.comments.find(c => c.content?.richText?.length);
    const videoComment = item.comments.find(c => c.content?.videos?.length);
    assert.equal(videoComment.content.videos[0].assetId, 'local:new');
    assert.equal(textComment.content.richText[1].id, IMPORTED_ATTACHMENT_ID);
    assert.equal(textComment.content.richText[0].children[0].text, 'Watch closely');
  };
  if (type === 'class') {
    const lesson = imported.units[0].items[0];
    assert.equal(imported.title, 'ASL 101');
    assertCanonicalMedia(lesson);
    assert.notEqual(imported.id, 'class-1');
  } else if (type === 'unit') {
    const lesson = imported.items[0];
    assert.equal(imported.title, 'Unit Alphabet');
    assertCanonicalMedia(lesson);
    assert.notEqual(imported.id, 'unit-1');
  } else if (type === 'assignment') {
    assert.equal(imported.title, 'Sign Quiz');
    assert.equal(imported.quiz_mode, true);
    assert.equal(imported.annotations.length, 1);
    assertCanonicalMedia(imported);
    assert.notEqual(imported.id, 'assign-1');
  } else if (type === 'response') {
    assert.equal(imported.title, 'Great Handshape');
    assert.equal(imported.asset_id, 'local:new');
    assert.equal(imported.description[1].id, IMPORTED_ATTACHMENT_ID);
    assert.equal(imported.description[0].children[0].text, 'Watch closely');
    assert.notEqual(imported.id, 'resp-1');
  } else {
    assert.equal(imported.title, 'Alphabet Intro');
    assertCanonicalMedia(imported);
    assert.notEqual(imported.id, 'lesson-1');
  }
}

test('Class/Lesson libraries support ZIP export and import, and read-only mode allows only export', {timeout: 120000}, async t => {
  const workspaceTypes = ['class', 'unit', 'lesson', 'assignment', 'response'];
  const routes = {};
  for (const type of workspaceTypes) {
    routes[`/${type}/editable`] = buildClassLibraryFixtureHtml({readOnly: false, type});
    routes[`/${type}/readonly`] = buildClassLibraryFixtureHtml({readOnly: true, type});
  }

  const baseUrl = await startFixtureServer(t, routes, {});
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
});
