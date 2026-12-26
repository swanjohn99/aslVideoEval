import test from 'node:test';
import assert from 'node:assert/strict';
import {createZipWriter, createZipDownloadSink, openZipArchive} from '../../web/library-zip.js';
import {
  exportLibraryZip,
  previewLibraryZip,
  importLibraryZip,
  defaultUploadVideoToR2,
  LIBRARY_ZIP_FORMAT,
  LIBRARY_ZIP_VERSION
} from '../../web/teaching-library-transfer.js';
import {mountClassLibrary} from '../../web/class-library-ui.js';
import {createTeachingLibrary} from '../../web/teaching-library.js';

function memorySink() {
  const chunks = [];
  let closed = false;
  let aborted = false;
  return {
    sink: {
      async write(data) {
        if (data instanceof Blob) chunks.push(new Uint8Array(await data.arrayBuffer()));
        else if (data instanceof Uint8Array) chunks.push(data);
        else chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      },
      async close() { closed = true; },
      async abort() { aborted = true; }
    },
    blob: () => new Blob(chunks, {type: 'application/zip'}),
    bytes: async () => new Uint8Array(await new Blob(chunks).arrayBuffer()),
    get closed() { return closed; },
    get aborted() { return aborted; }
  };
}

async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function buildDeflatedZip(name, content) {
  const enc = new TextEncoder();
  const nameBytes = enc.encode(name);
  const raw = enc.encode(content);
  const comp = await deflateRaw(raw);
  const crc = crc32(raw);

  const lh = new Uint8Array(30 + nameBytes.length);
  const lv = new DataView(lh.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint16(6, 0x0800, true);
  lv.setUint16(8, 8, true); // Deflate
  lv.setUint32(14, crc, true);
  lv.setUint32(18, comp.length, true);
  lv.setUint32(22, raw.length, true);
  lv.setUint16(26, nameBytes.length, true);
  lh.set(nameBytes, 30);

  const cdOffset = lh.length + comp.length;
  const cd = new Uint8Array(46 + nameBytes.length);
  const cv = new DataView(cd.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint16(8, 0x0800, true);
  cv.setUint16(10, 8, true);
  cv.setUint32(16, crc, true);
  cv.setUint32(20, comp.length, true);
  cv.setUint32(24, raw.length, true);
  cv.setUint16(28, nameBytes.length, true);
  cv.setUint32(42, 0, true);
  cd.set(nameBytes, 46);

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, cd.length, true);
  ev.setUint32(16, cdOffset, true);

  return new Blob([lh, comp, cd, eocd], {type: 'application/zip'});
}

test('library-zip writer and reader handle Store, Deflate, download sinks, and validation errors', async () => {
  const out = memorySink();
  const writer = createZipWriter(out.sink);
  await writer.addEntry('hello.txt', 'Hello UTF-8 ✓');
  await writer.addEntry('bytes.bin', new Uint8Array([1, 2, 3, 4]));
  await writer.addEntry('empty.bin', new Uint8Array(0));
  await writer.addEntry('blob.txt', new Blob(['from-blob'], {type: 'text/plain'}));
  await writer.finish();
  await writer.finish(); // idempotent
  await assert.rejects(writer.addEntry('late.txt', 'x'), /closed/);
  assert.equal(out.closed, true);

  const archive = await openZipArchive(out.blob());
  assert.equal(archive.has('hello.txt'), true);
  assert.equal(archive.has('missing.txt'), false);
  assert.equal(archive.getMeta('missing.txt'), null);
  assert.equal(await archive.readText('hello.txt'), 'Hello UTF-8 ✓');
  assert.deepEqual(new Uint8Array(await (await archive.readBlob('bytes.bin')).arrayBuffer()), new Uint8Array([1, 2, 3, 4]));
  assert.equal(await archive.readText('blob.txt'), 'from-blob');
  await assert.rejects(archive.readBlob('missing.txt'), /Missing ZIP entry/);
  await assert.rejects(archive.readBlob('blob.txt', {maxBytes: 2}), /maximum allowed size/);

  // Deflate-compressed ZIP reading and bounded inflation.
  const deflated = await buildDeflatedZip('library.json', '{"hello":"deflate"}');
  const defArchive = await openZipArchive(deflated);
  assert.equal(await defArchive.readText('library.json'), '{"hello":"deflate"}');
  await assert.rejects(defArchive.readText('library.json', {maxBytes: 5}), /maximum allowed size/);

  // ZIP64 round-trip (forces ZIP64 local/central headers, extra field, and EOCD64).
  const z64Out = memorySink();
  const z64Writer = createZipWriter(z64Out.sink, {zip64Threshold: 1});
  await z64Writer.addEntry('first.txt', 'alpha');
  await z64Writer.addEntry('second.txt', 'beta-64');
  await z64Writer.finish();
  const z64Archive = await openZipArchive(z64Out.blob());
  assert.equal(await z64Archive.readText('first.txt'), 'alpha');
  assert.equal(await z64Archive.readText('second.txt'), 'beta-64');

  // Unsupported compression method rejected.
  const badMethod = new Uint8Array(await deflated.arrayBuffer());
  badMethod[badMethod.length - 22 - 46 - 'library.json'.length + 10] = 99;
  const badMethodArchive = await openZipArchive(new Blob([badMethod]));
  await assert.rejects(badMethodArchive.readText('library.json'), /Unsupported ZIP compression/);

  // Corrupt payload inside deflated ZIP triggers CRC mismatch.
  const defBytes = new Uint8Array(await deflated.arrayBuffer());
  const badDef = new Uint8Array(defBytes);
  badDef[14] ^= 0x01; // flip CRC byte in CD/LH: flip CD CRC
  badDef[defBytes.length - 22 - 46 - 'library.json'.length + 16] ^= 0xff;
  const badDefArchive = await openZipArchive(new Blob([badDef]));
  await assert.rejects(badDefArchive.readText('library.json'), /CRC mismatch/);

  // Unsafe entry names and abort.
  const abortOut = memorySink();
  const abortWriter = createZipWriter(abortOut.sink);
  await assert.rejects(abortWriter.addEntry('', 'x'), /Invalid ZIP entry name/);
  await assert.rejects(abortWriter.addEntry('/abs.txt', 'x'), /Unsafe ZIP entry path/);
  await assert.rejects(abortWriter.addEntry('a/../b.txt', 'x'), /Unsafe ZIP entry path/);
  await assert.rejects(abortWriter.addEntry('a\\b.txt', 'x'), /Unsafe ZIP entry path/);
  await abortWriter.abort();
  await abortWriter.abort();
  assert.equal(abortOut.aborted, true);

  // Invalid / truncated archives.
  await assert.rejects(openZipArchive(null), /valid \.zip/);
  await assert.rejects(openZipArchive(new Blob([new Uint8Array(10)])), /valid \.zip/);
  await assert.rejects(openZipArchive(new Blob([new Uint8Array(30)])), /missing end of central directory/);

  // Corrupt stored ZIP local header & payload CRC.
  const storedBytes = await out.bytes();
  const badLocalSig = new Uint8Array(storedBytes);
  badLocalSig[0] = 0;
  const badLocalArchive = await openZipArchive(new Blob([badLocalSig]));
  await assert.rejects(badLocalArchive.readText('hello.txt'), /Corrupt ZIP local header/);

  const badPayload = new Uint8Array(storedBytes);
  badPayload[30 + 'hello.txt'.length] ^= 0xff;
  const badPayloadArchive = await openZipArchive(new Blob([badPayload]));
  await assert.rejects(badPayloadArchive.readText('hello.txt'), /CRC mismatch/);

  // createZipDownloadSink: both showSaveFilePicker and <a download> fallback.
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevCreateUrl = URL.createObjectURL;
  const prevRevokeUrl = URL.revokeObjectURL;
  try {
    let pickerUsed = false;
    globalThis.window = {
      showSaveFilePicker: async () => {
        pickerUsed = true;
        return {createWritable: async () => memorySink().sink};
      }
    };
    const pickerSink = await createZipDownloadSink('test.zip');
    await pickerSink.write('x');
    await pickerSink.close();
    assert.equal(pickerUsed, true);

    let clicked = false;
    let downloadName = '';
    globalThis.window = {};
    globalThis.document = {
      createElement: () => ({
        style: {},
        click() { clicked = true; },
        remove() {},
        set download(v) { downloadName = v; }
      }),
      body: {append() {}}
    };
    URL.createObjectURL = () => 'blob:mock';
    URL.revokeObjectURL = () => {};
    const fallbackSink = await createZipDownloadSink('fallback.zip');
    await fallbackSink.write(new Blob(['abc']));
    await fallbackSink.write(new Uint8Array([1, 2]));
    await fallbackSink.close();
    assert.equal(clicked, true);
    assert.equal(downloadName, 'fallback.zip');
    await fallbackSink.abort();
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    URL.createObjectURL = prevCreateUrl;
    URL.revokeObjectURL = prevRevokeUrl;
  }
});

test('teaching-library-transfer handles videos, attachments, inline images, pending local_id, and error cases', async () => {
  const inlineImg = {type: 'img', src: 'data:image/png;base64,AA=='};
  const att = {type: 'attachment', id: 'attachment:a1', name: 'doc.pdf', size: 4, created_at: 1};
  const out = memorySink();
  const progress = [];
  const res = await exportLibraryZip(
    [
      {id: 'e1', title: 'Quicktime', local_id: 'local:1', job_id: 'j1', asset_id: null, description: [inlineImg, att]},
      {id: 'e2', title: 'Webm', asset_id: 'vid-2', description: [att]},
      {id: 'e3', title: 'Foreign', asset_id: null, description: []}
    ],
    {
      libraryType: 'lesson',
      sink: out.sink,
      readVideo: async id => new Blob(['VID'], {type: id === 'local:1' ? 'video/quicktime' : 'video/webm'}),
      readAttachment: async () => new Blob(['DATA'], {type: 'application/pdf'}),
      onProgress: (i, total) => progress.push([i, total])
    }
  );
  assert.deepEqual(res, {entries: 3, videos: 2, attachments: 1});
  assert.deepEqual(progress, [[1, 3], [2, 3], [3, 3]]);

  const zipFile = new File([out.blob()], 'lessons.zip', {type: 'application/zip'});
  const preview = await previewLibraryZip(zipFile, {libraryType: 'lesson'});
  assert.equal(preview.entries.length, 3);
  assert.equal(preview.videos, 2);
  assert.equal(preview.attachments, 1);
  assert.equal(preview.warnings.length, 0);

  // Import with defaultUploadVideoToR2 and object-returning uploader.
  const mockStorage = {
    saveVideo: async () => ({id: 'local:v', job_id: 'job-v'}),
    saveAttachment: async file => ({type: 'attachment', id: 'attachment:new', name: file.name, size: file.size, created_at: 2}),
    mediaSession: {awaitSynced: async () => ({asset_id: 'r2-synced-1'})}
  };
  assert.equal(await defaultUploadVideoToR2(mockStorage, new File(['x'], 'v.mp4')), 'r2-synced-1');
  await assert.rejects(
    defaultUploadVideoToR2({saveVideo: async () => ({}), mediaSession: {}}, new File(['x'], 'v.mp4')),
    /asset ID/
  );

  const importedDefault = await importLibraryZip(zipFile, {libraryType: 'lesson', storage: mockStorage});
  assert.equal(importedDefault.entries[0].asset_id, 'r2-synced-1');
  assert.equal(importedDefault.entries[0].description[0].src, inlineImg.src);
  assert.equal(importedDefault.entries[0].description[1].id, 'attachment:new');

  const importedPending = await importLibraryZip(zipFile, {
    libraryType: 'lesson',
    uploadVideo: async () => ({asset_id: null, local_id: 'local:pending', job_id: 'job-p'}),
    uploadAttachment: async file => ({type: 'attachment', id: 'attachment:new2', name: file.name, size: file.size, created_at: 3})
  });
  assert.equal(importedPending.entries[0].local_id, 'local:pending');
  assert.equal(importedPending.entries[0].job_id, 'job-p');
  assert.equal(importedPending.entries[0].asset_id, null);

  // Error paths.
  await assert.rejects(exportLibraryZip('bad', {sink: memorySink().sink}), /must be an array/);
  await assert.rejects(exportLibraryZip(Array(1001).fill({}), {sink: memorySink().sink}), /1,000/);
  await assert.rejects(
    exportLibraryZip([{asset_id: 'v1'}], {sink: memorySink().sink, readVideo: async () => new Blob([])}),
    /video is unavailable/
  );
  await assert.rejects(
    exportLibraryZip([{description: [att]}], {sink: memorySink().sink, readAttachment: async () => new Blob([])}),
    /attachment is unavailable/
  );

  // Missing library.json, bad format, foreign asset_id, missing attachment in archive.
  const noCatalogOut = memorySink();
  const w1 = createZipWriter(noCatalogOut.sink);
  await w1.addEntry('other.txt', 'hi');
  await w1.finish();
  await assert.rejects(previewLibraryZip(noCatalogOut.blob()), /library\.json/);

  const badFmtOut = memorySink();
  const w2 = createZipWriter(badFmtOut.sink);
  await w2.addEntry('library.json', JSON.stringify({format: 'wrong', version: 1, libraryType: 'lesson', entries: []}));
  await w2.finish();
  await assert.rejects(previewLibraryZip(badFmtOut.blob()), /Unsupported/);

  const foreignOut = memorySink();
  const w3 = createZipWriter(foreignOut.sink);
  await w3.addEntry('library.json', JSON.stringify({
    format: LIBRARY_ZIP_FORMAT,
    version: LIBRARY_ZIP_VERSION,
    libraryType: 'lesson',
    entries: [{title: 'X', asset_id: 'foreign-r2-id', description: [{type: 'attachment', id: 'attachments/missing.pdf', name: 'missing.pdf'}]}]
  }));
  await w3.finish();
  const foreignPreview = await previewLibraryZip(foreignOut.blob(), {libraryType: 'lesson'});
  assert.equal(foreignPreview.warnings.length, 1);
  await assert.rejects(importLibraryZip(foreignOut.blob(), {libraryType: 'lesson', storage: mockStorage}), /Missing library attachment/);
});

// Lightweight DOM stub so Node coverage exercises mountClassLibrary & createTeachingLibrary ZIP wiring.
function makeDomEnv() {
  const byId = new Map();
  class El {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.dataset = {};
      this.attrs = new Map();
      this.listeners = new Map();
      this.classList = {
        set: new Set(),
        toggle(k, force) { if (force === undefined ? !this.set.has(k) : force) this.set.add(k); else this.set.delete(k); },
        add(k) { this.set.add(k); },
        remove(k) { this.set.delete(k); },
        contains(k) { return this.set.has(k); }
      };
      this.style = {};
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.textContent = '';
      this.open = false;
      this.parentElement = null;
      this.isConnected = true;
      this.ownerDocument = doc;
    }
    set id(v) { this._id = v; if (v) byId.set(v, this); }
    get id() { return this._id || ''; }
    get childElementCount() { return this.children.length; }
    get lastElementChild() { return this.children[this.children.length - 1] || null; }
    append(...nodes) { for (const n of nodes) { if (n && typeof n === 'object') { n.parentElement = this; this.children.push(n); } } }
    prepend(...nodes) { for (const n of nodes.reverse()) { if (n && typeof n === 'object') { n.parentElement = this; this.children.unshift(n); } } }
    after(...nodes) { if (this.parentElement) this.parentElement.append(...nodes); }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    insertBefore(node) { this.append(node); }
    remove() {}
    setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'id') this.id = v; }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    removeAttribute(k) { this.attrs.delete(k); }
    toggleAttribute(k, f) { if (f) this.attrs.set(k, ''); else this.attrs.delete(k); }
    addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
    dispatchEvent(ev) {
      ev.currentTarget = this;
      ev.target = ev.target || this;
      for (const fn of this.listeners.get(ev.type) || []) fn(ev);
      if (this['on' + ev.type]) this['on' + ev.type](ev);
    }
    click() { this.dispatchEvent({type: 'click', preventDefault() {}}); }
    closest() { return this; }
    focus() {}
    select() {}
    pause() {}
    load() {}
    matches() { return false; }
    cloneNode() { return this; }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    querySelectorAll(sel) {
      const out = [];
      const match = el => {
        if (sel.startsWith('#')) return el.id === sel.slice(1);
        if (sel.startsWith('[data-')) {
          const attr = sel.slice(1, -1);
          return el.attrs.has(attr);
        }
        if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
        if (sel.startsWith(':scope > [data-library-entry-id]')) return Boolean(el.dataset.libraryEntryId);
        return el.tagName.toLowerCase() === sel.toLowerCase();
      };
      const walk = node => {
        for (const c of node.children) {
          if (match(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }
  const makeEl = (tag, attrs = {}, cls = '') => {
    const e = new El(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (cls) for (const c of cls.split(' ')) e.classList.add(c);
    return e;
  };
  const doc = {
    getElementById: id => byId.get(id) || null,
    createElement: tag => new El(tag),
    querySelector: sel => {
      if (sel.startsWith('#')) return byId.get(sel.slice(1)) || null;
      return null;
    },
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    body: null
  };
  doc.body = new El('body');
  const classTpl = makeEl('template', {id: 'class-library-browser-template'});
  const section = makeEl('section');
  const toolbar = makeEl('header', {}, 'teaching-library-toolbar');
  toolbar.append(makeEl('h1'), makeEl('button', {'data-close': ''}));
  section.append(
    toolbar,
    makeEl('input', {'data-search': ''}),
    makeEl('button', {'data-refresh': ''}),
    makeEl('button', {'data-library-export': ''}),
    makeEl('button', {'data-library-import': ''}),
    makeEl('input', {'data-library-import-file': ''}),
    makeEl('p', {'data-status': ''}),
    makeEl('div', {'data-entries': ''}),
    makeEl('p', {'data-picker-note': ''}),
    makeEl('p', {'data-manager-note': ''})
  );
  classTpl.content = {firstElementChild: section};
  const entryTpl = makeEl('template', {id: 'class-library-entry-template'});
  const card = makeEl('article');
  card.append(
    makeEl('details'),
    makeEl('span', {'data-title': ''}),
    makeEl('ul', {'data-outline': ''}),
    makeEl('button', {'data-copy': ''}),
    makeEl('button', {'data-link': ''}),
    makeEl('button', {'data-rename': ''}),
    makeEl('button', {'data-delete': ''})
  );
  entryTpl.content = {firstElementChild: card};
  return {El, doc, byId, section};
}

test('mountClassLibrary wires ZIP export/import, linked-child flattening, and read-only guard', async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevConfirm = globalThis.confirm;
  try {
    const {El, doc, section} = makeDomEnv();
    globalThis.document = doc;
    let exportedBlob = null;
    globalThis.window = {
      showSaveFilePicker: async () => ({
        createWritable: async () => {
          const chunks = [];
          return {
            write: async d => chunks.push(d instanceof Blob ? d : new Blob([d])),
            close: async () => { exportedBlob = new Blob(chunks, {type: 'application/zip'}); },
            abort: async () => {}
          };
        }
      })
    };
    let confirmResult = true;
    globalThis.confirm = () => confirmResult;

    const linkedLesson = {id: 'lib-l1', library_type: 'lesson', title: 'Linked Lesson', tags: [], favorite: false, revision: 1, asset_id: 'v1', comments: []};
    const linkedUnit = {
      id: 'lib-u1', library_type: 'unit', title: 'Linked Unit', tags: [], favorite: false, revision: 1,
      items: [{id: 'i1', slot_id: 'si1', type: 'lesson', title: 'Linked Lesson', library_id: 'lib-l1', reuse_mode: 'link'}]
    };
    const classEntry = {
      id: 'c1', library_type: 'class', title: 'My Class', tags: ['ASL'], favorite: true, revision: 1,
      units: [{id: 'u1', slot_id: 'su1', title: 'Linked Unit', library_id: 'lib-u1', reuse_mode: 'link'}]
    };
    let list = [classEntry];
    const saved = [];
    let readOnly = false;
    const workspace = {
      isReadOnly: () => readOnly,
      list: async () => structuredClone(list),
      records: async () => [],
      refresh: async () => {},
      save: async e => { saved.push(e); list = [...list, e]; }
    };
    const catalog = {
      dependencies: async () => new Map([['lib-u1', linkedUnit], ['lib-l1', linkedLesson]])
    };
    const storage = {
      videoBlob: async () => new Blob(['VID'], {type: 'video/mp4'}),
      attachmentBlob: async () => new Blob(['ATT']),
      saveVideo: async () => ({id: 'local:v', job_id: 'j1'}),
      saveAttachment: async f => ({type: 'attachment', id: 'attachment:1', name: f.name, size: f.size, created_at: 1}),
      mediaSession: {awaitSynced: async () => ({asset_id: 'r2-new-1'})}
    };

    const host = new El('div');
    mountClassLibrary(host, {type: 'class', workspace, catalog, storage});
    await new Promise(r => setTimeout(r, 20));

    // Export with linked unit + linked lesson flattened into owned copies.
    const exportBtn = section.querySelector('[data-library-export]');
    const importBtn = section.querySelector('[data-library-import]');
    const importInput = section.querySelector('[data-library-import-file]');
    const status = section.querySelector('[data-status]');
    assert.equal(exportBtn.hidden, false);
    assert.equal(importBtn.hidden, false);
    exportBtn.click();
    await new Promise(r => setTimeout(r, 30));
    assert.ok(exportedBlob && exportedBlob.size > 0);
    assert.match(status.textContent, /Exported 1 entries, 1 videos/);

    // Import into writable manager.
    const zipFile = new File([exportedBlob], 'class.zip', {type: 'application/zip'});
    importBtn.click();
    importInput.dispatchEvent({type: 'change', target: {files: [zipFile], value: 'x'}});
    await new Promise(r => setTimeout(r, 40));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].units[0].items[0].asset_id, 'local:v');

    // Re-importing the exact same entry into a catalog that already has it skips identical entries.
    list = [structuredClone(saved[0])];
    importInput.dispatchEvent({type: 'change', target: {files: [zipFile], value: 'x'}});
    await new Promise(r => setTimeout(r, 40));
    assert.match(status.textContent, /Skipped 1 identical/);

    // Cancel import confirmation.
    confirmResult = false;
    importInput.dispatchEvent({type: 'change', target: {files: [zipFile], value: 'x'}});
    await new Promise(r => setTimeout(r, 30));
    assert.equal(status.textContent, 'Import canceled.');

    // Read-only mode: export stays available, import is hidden/disabled and rejected.
    readOnly = true;
    confirmResult = true;
    section.querySelector('[data-refresh]').click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(exportBtn.hidden, false);
    assert.equal(importBtn.hidden, true);
    assert.equal(importBtn.disabled, true);
    importInput.dispatchEvent({type: 'change', target: {files: [zipFile], value: 'x'}});
    await new Promise(r => setTimeout(r, 20));
    assert.match(status.textContent, /read-only/i);

    // Empty catalog export message.
    list = [];
    readOnly = false;
    section.querySelector('[data-refresh]').click();
    await new Promise(r => setTimeout(r, 20));
    exportBtn.click();
    await new Promise(r => setTimeout(r, 20));
    assert.match(status.textContent, /no saved entries/i);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.confirm = prevConfirm;
  }
});

test('createTeachingLibrary wires ZIP export/import and read-only guard in Node', async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevLS = globalThis.localStorage;
  const prevMO = globalThis.MutationObserver;
  try {
    const {El, doc, byId} = makeDomEnv();
    const ids = [
      'teaching-library-page', 'teaching-library-host', 'teaching-library-heading',
      'teaching-library-search', 'teaching-library-new-entry', 'teaching-library-import',
      'teaching-library-export', 'teaching-library-close', 'teaching-library-tag-filters',
      'teaching-library-favorites', 'teaching-library-count', 'teaching-library-clear-filters',
      'teaching-library-transfer-status', 'teaching-library-import-files', 'teaching-library-help',
      'teaching-library-select-hint', 'teaching-library-list', 'teaching-library-rows',
      'teaching-library-editor-home', 'teaching-library-preview-panel', 'teaching-library-collapse',
      'teaching-library-entry-type', 'teaching-library-title', 'teaching-library-rename',
      'teaching-library-header-tags', 'teaching-library-header-media', 'teaching-library-use',
      'teaching-library-record', 'teaching-library-upload', 'teaching-library-edit',
      'teaching-library-editor-favorite', 'teaching-library-editor-extra', 'teaching-library-duplicate',
      'teaching-library-delete', 'teaching-library-title-help', 'teaching-library-title-warning',
      'teaching-library-open-existing', 'teaching-library-editor-body', 'teaching-library-description',
      'teaching-library-insert-image', 'teaching-library-image-file', 'teaching-library-preview',
      'teaching-library-empty-preview', 'teaching-library-remove-video', 'teaching-library-validation-error',
      'teaching-library-sync-status', 'teaching-library-clear', 'teaching-library-save', 'teaching-library-file',
      'teaching-library-tag-popover', 'teaching-library-existing-tags', 'teaching-library-new-tag-input',
      'teaching-library-add-tag', 'teaching-library-tag-note', 'teaching-library-tag-count',
      'teaching-library-save-tags', 'teaching-library-cancel-tags'
    ];
    for (const id of ids) {
      const el = new El('div');
      el.id = id;
      byId.set(id, el);
    }
    const page = byId.get('teaching-library-page');
    const assessHost = new El('div'); assessHost.classList.add('teaching-library-assessment-host');
    const callout = new El('section'); callout.classList.add('classes-studio-callout');
    const calloutBtn = new El('button'); calloutBtn.classList.add('classes-edit-in-studio');
    callout.append(calloutBtn);
    const pendingSec = new El('section');
    pendingSec.classList.add('teaching-library-pending');
    pendingSec.append(new El('div'));
    page.append(assessHost, callout, pendingSec);
    const impactTpl = new El('template');
    impactTpl.id = 'library-impact-dialog-template';
    const dlg = new El('dialog');
    dlg.append(new El('ul'));
    impactTpl.content = {firstElementChild: dlg};
    byId.set('library-impact-dialog-template', impactTpl);
    const choiceTpl = new El('template');
    choiceTpl.id = 'library-choice-dialog-template';
    const choiceDlg = new El('dialog');
    const cancelBtn = new El('button');
    cancelBtn.setAttribute('data-choice-cancel', '');
    choiceDlg.append(new El('h3'), new El('p'), cancelBtn, new El('form'));
    choiceTpl.content = {firstElementChild: choiceDlg};
    byId.set('library-choice-dialog-template', choiceTpl);

    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    globalThis.document = doc;
    globalThis.localStorage = {getItem: () => null, setItem() {}, removeItem() {}};
    let exportedBlob = null;
    let confirmVal = true;
    globalThis.window = {
      confirm: () => confirmVal,
      showSaveFilePicker: async () => ({
        createWritable: async () => {
          const chunks = [];
          return {
            write: async d => chunks.push(d instanceof Blob ? d : new Blob([d])),
            close: async () => { exportedBlob = new Blob(chunks, {type: 'application/zip'}); },
            abort: async () => {}
          };
        }
      }),
      addEventListener() {},
      removeEventListener() {}
    };

    let ro = false;
    let failNextPost = false;
    const rows = [{id: 'r1', library_type: 'response', title: 'Nice sign', tags: [], favorite: false, asset_id: null, description: [{type: 'p', children: [{type: 'text', text: 'Great'}]}]}];
    const posted = [];
    const notices = [];
    const origCreate = doc.createElement;
    doc.createElement = tag => {
      const el = origCreate(tag);
      if (tag === 'video') {
        el.duration = 2; el.videoWidth = 320; el.videoHeight = 240;
        Object.defineProperty(el, 'src', {set() { queueMicrotask(() => el.onloadedmetadata?.()); }});
      }
      return el;
    };
    const prevCreateObj = URL.createObjectURL;
    const prevRevokeObj = URL.revokeObjectURL;
    URL.createObjectURL = () => 'blob:probe';
    URL.revokeObjectURL = () => {};
    const lib = createTeachingLibrary({
      pendingNamespace: 'response',
      readOnly: () => ro,
      notify: (m, err) => notices.push({m, err}),
      storage: {
        user: {id: 't1'},
        videoBlob: async () => new Blob(['V'], {type: 'video/webm'}),
        attachmentBlob: async () => new Blob(['A']),
        saveVideo: async () => ({id: 'local:vid-1', job_id: 'job-1'}),
        saveAttachment: async f => ({type: 'attachment', id: 'attachment:1', name: f.name, size: f.size, created_at: 1}),
        mediaSession: {awaitSynced: () => new Promise(() => {})}
      },
      request: async (path, opts = {}) => {
        if (!opts.method) return {entries: structuredClone(rows)};
        if (failNextPost) { failNextPost = false; throw new Error('Save failed'); }
        const body = JSON.parse(opts.body);
        posted.push(body);
        return {id: body.id};
      }
    });
    try {
      lib.setUser();
      lib.open('response');
      await new Promise(r => setTimeout(r, 20));

      byId.get('teaching-library-export').click();
      await new Promise(r => setTimeout(r, 30));
      assert.ok(exportedBlob && exportedBlob.size > 0);
      assert.match(byId.get('teaching-library-transfer-status').textContent, /Exported 1 entries/);

      // Import into empty list.
      rows.length = 0;
      const zipFile = new File([exportedBlob], 'resp.zip', {type: 'application/zip'});
      byId.get('teaching-library-import-files').dispatchEvent({type: 'change', target: {files: [zipFile], value: 'x'}});
      await new Promise(r => setTimeout(r, 30));
      assert.equal(posted.length, 1);

      // Import failure records per-entry failure.
      failNextPost = true;
      byId.get('teaching-library-import-files').dispatchEvent({type: 'change', target: {files: [zipFile], value: 'x'}});
      await new Promise(r => setTimeout(r, 30));
      assert.match(byId.get('teaching-library-transfer-status').textContent, /1 failed/);

      // Importing a response entry with an invalid video rejects via probeVideo.
      const vidOut = memorySink();
      await exportLibraryZip(
        [{id: 'rv1', library_type: 'response', title: 'Video Clip', tags: [], favorite: false, asset_id: 'v-1', description: []}],
        {libraryType: 'response', sink: vidOut.sink, readVideo: async () => new Blob(['VID'], {type: 'video/mp4'})}
      );
      const vidZip = new File([vidOut.blob()], 'resp-vid.zip', {type: 'application/zip'});
      byId.get('teaching-library-import-files').dispatchEvent({type: 'change', target: {files: [vidZip], value: 'x'}});
      await new Promise(r => setTimeout(r, 40));
      assert.match(byId.get('teaching-library-transfer-status').textContent, /Import failed:/);

      // Importing again skips duplicate title.
      rows.push({id: 'r-dup', library_type: 'response', title: 'Nice sign', tags: [], favorite: false, asset_id: null, description: []});
      byId.get('teaching-library-import-files').dispatchEvent({type: 'change', target: {files: [zipFile], value: 'x'}});
      await new Promise(r => setTimeout(r, 30));
      assert.match(byId.get('teaching-library-transfer-status').textContent, /1 skipped/);

      // Same title with different content still respects Teacher Response Library unique-title restriction.
      const diffOut = memorySink();
      await exportLibraryZip(
        [{id: 'r-diff', library_type: 'response', title: 'Nice sign', tags: ['Updated'], favorite: false, asset_id: null, description: []}],
        {libraryType: 'response', sink: diffOut.sink}
      );
      const diffZip = new File([diffOut.blob()], 'resp-diff.zip', {type: 'application/zip'});
      byId.get('teaching-library-import-files').dispatchEvent({type: 'change', target: {files: [diffZip], value: 'x'}});
      await new Promise(r => setTimeout(r, 30));
      assert.match(byId.get('teaching-library-transfer-status').textContent, /1 skipped/);

      // Importing an empty archive reports nothing to import.
      const emptyOut = memorySink();
      await exportLibraryZip([], {libraryType: 'response', sink: emptyOut.sink});
      const emptyZip = new File([emptyOut.blob()], 'empty.zip', {type: 'application/zip'});
      byId.get('teaching-library-import-files').dispatchEvent({type: 'change', target: {files: [emptyZip], value: 'x'}});
      await new Promise(r => setTimeout(r, 20));
      assert.match(byId.get('teaching-library-transfer-status').textContent, /Nothing to import/);

      // Cancel import confirmation.
      confirmVal = false;
      byId.get('teaching-library-import-files').dispatchEvent({type: 'change', target: {files: [zipFile], value: 'x'}});
      await new Promise(r => setTimeout(r, 20));
      assert.equal(byId.get('teaching-library-transfer-status').textContent, 'Import canceled.');

      // Read-only mode hides/disables import and rejects direct file change.
      ro = true;
      confirmVal = true;
      await lib.refresh();
      assert.equal(byId.get('teaching-library-import').hidden, true);
      assert.equal(byId.get('teaching-library-import').disabled, true);
      byId.get('teaching-library-import').click();
      byId.get('teaching-library-import-files').dispatchEvent({type: 'change', target: {files: [zipFile], value: 'x'}});
      await new Promise(r => setTimeout(r, 20));
      assert.ok(notices.some(n => n.err && /read-only/i.test(n.m)));
    } finally {
      URL.createObjectURL = prevCreateObj;
      URL.revokeObjectURL = prevRevokeObj;
    }
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.localStorage = prevLS;
    globalThis.MutationObserver = prevMO;
  }
});
