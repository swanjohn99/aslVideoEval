import test from 'node:test';
import assert from 'node:assert/strict';
import {
  exportLibraryZip,
  preflightLibraryZip,
  previewLibraryZip,
  importLibraryZip,
  LIBRARY_ZIP_FORMAT,
  LIBRARY_ZIP_VERSION
} from '../../web/teaching-library-transfer.js';
import {createZipWriter} from '../../web/library-zip.js';

const ALL_TYPES = ['class', 'unit', 'lesson', 'assignment', 'response'];

function memorySink() {
  const chunks = [];
  return {
    sink: {
      async write(data) {
        chunks.push(data instanceof Blob ? data : new Blob([data]));
      },
      async close() {},
      async abort() { chunks.length = 0; }
    },
    blob() {
      return new Blob(chunks, {type: 'application/zip'});
    }
  };
}

function sampleEntry(type) {
  if (type === 'class') {
    return {
      id: 'c-1',
      library_type: 'class',
      title: 'ASL 101',
      units: [{id: 'u-1', slot_id: 'su-1', title: 'Unit 1', items: [{id: 'l-1', slot_id: 'sl-1', type: 'lesson', title: 'L1', asset_id: 'vid-1', description: [], comments: []}]}]
    };
  }
  if (type === 'unit') {
    return {
      id: 'u-1',
      library_type: 'unit',
      title: 'Unit 1',
      items: [{id: 'l-1', slot_id: 'sl-1', type: 'lesson', title: 'L1', asset_id: 'vid-1', description: [], comments: []}]
    };
  }
  if (type === 'assignment') {
    return {
      id: 'a-1',
      library_type: 'assignment',
      title: 'Assignment 1',
      asset_id: 'vid-1',
      expected_response_format: 'video',
      description: [],
      comments: []
    };
  }
  if (type === 'response') {
    return {
      id: 't-1',
      library_type: 'response',
      title: 'Handshape Correction',
      asset_id: 'vid-1',
      description: [{type: 'p', children: [{type: 'text', text: 'Keep thumb tucked'}]}]
    };
  }
  return {
    id: 'l-1',
    library_type: 'lesson',
    title: 'Lesson 1',
    asset_id: 'vid-1',
    description: [],
    comments: []
  };
}

function spyStorage() {
  let saveVideoCalls = 0;
  let saveAttachmentCalls = 0;
  return {
    user: {id: 'teacher-1'},
    counts: () => ({saveVideoCalls, saveAttachmentCalls}),
    async videoBlob(id) {
      return new Blob(['VIDEO:' + id], {type: 'video/mp4'});
    },
    async attachmentBlob(node) {
      return new Blob(['ATT:' + node.name], {type: 'text/plain'});
    },
    async saveVideo() {
      saveVideoCalls++;
      return {id: 'local:v-' + saveVideoCalls, job_id: 'job-' + saveVideoCalls, local: true};
    },
    async saveAttachment(file) {
      saveAttachmentCalls++;
      return {type: 'attachment', id: 'attachment:s-' + saveAttachmentCalls, name: file.name, size: file.size, created_at: 1700000000000};
    }
  };
}

async function buildExportedZip(type, storage) {
  const out = memorySink();
  await exportLibraryZip([sampleEntry(type)], {
    libraryType: type,
    storage,
    sink: out.sink
  });
  return out.blob();
}

async function buildCustomZip(entries) {
  const out = memorySink();
  const writer = createZipWriter(out.sink);
  for (const entry of entries) await writer.addEntry(entry.name, entry.data);
  await writer.finish();
  return out.blob();
}

test('same-type ZIP rejection matrix: every destination rejects all four foreign library types without staging media (#621)', async () => {
  const exportStore = spyStorage();
  const zips = new Map();
  for (const sourceType of ALL_TYPES) {
    zips.set(sourceType, await buildExportedZip(sourceType, exportStore));
  }

  for (const destType of ALL_TYPES) {
    for (const sourceType of ALL_TYPES) {
      const importStore = spyStorage();
      let resolveCalls = 0;
      const zip = zips.get(sourceType);
      if (sourceType === destType) {
        const token = await preflightLibraryZip(zip, {libraryType: destType});
        const preview = await previewLibraryZip(zip, {
          libraryType: destType,
          preflight: token,
          existingEntries: [],
          storage: importStore,
          resolveExistingEntry: async entry => { resolveCalls++; return entry; }
        });
        assert.equal(preview.libraryType, destType);
        assert.equal(preview.entries.length, 1);
        assert.deepEqual(importStore.counts(), {saveVideoCalls: 0, saveAttachmentCalls: 0});
      } else {
        await assert.rejects(
          preflightLibraryZip(zip, {libraryType: destType}),
          /belongs to|Choose|library/i,
          `${destType} must reject ${sourceType} ZIP at preflight`
        );
        await assert.rejects(
          previewLibraryZip(zip, {
            libraryType: destType,
            existingEntries: [sampleEntry(destType)],
            storage: importStore,
            resolveExistingEntry: async entry => { resolveCalls++; return entry; }
          }),
          /belongs to|Choose|library/i,
          `${destType} must reject ${sourceType} ZIP before duplicate comparison`
        );
        await assert.rejects(
          importLibraryZip(zip, {
            libraryType: destType,
            storage: importStore,
            uploadVideo: async () => { throw new Error('uploadVideo must not run on rejected ZIP'); }
          }),
          /belongs to|Choose|library/i,
          `${destType} must reject ${sourceType} ZIP on direct import`
        );
        assert.equal(resolveCalls, 0, `${destType} must not inspect existing entries when rejecting ${sourceType}`);
        assert.deepEqual(importStore.counts(), {saveVideoCalls: 0, saveAttachmentCalls: 0});
      }
    }
  }
});

test('preflight token is bound to its exact Blob and destination library type (#621)', async () => {
  const store = spyStorage();
  const lessonZip = await buildExportedZip('lesson', store);
  const unitZip = await buildExportedZip('unit', store);
  const lessonToken = await preflightLibraryZip(lessonZip, {libraryType: 'lesson'});

  await assert.rejects(
    importLibraryZip(lessonZip, {libraryType: 'unit', preflight: lessonToken, storage: store}),
    /belongs to|Choose|library/i
  );
  await assert.rejects(
    importLibraryZip(unitZip, {libraryType: 'lesson', preflight: lessonToken, storage: store}),
    /belongs to|Choose|library/i
  );
  assert.deepEqual(store.counts(), {saveVideoCalls: 0, saveAttachmentCalls: 0});
});

test('malformed, non-ZIP, missing-catalog, invalid-JSON, wrong-version, and unknown-destination archives fail closed (#621)', async () => {
  const cases = [
    ['plain text file', new Blob(['not a zip archive'], {type: 'text/plain'}), /zip/i],
    ['empty blob', new Blob([]), /zip/i],
    ['missing library.json', await buildCustomZip([{name: 'readme.txt', data: new TextEncoder().encode('hello')}]), /library\.json/i],
    ['corrupt JSON', await buildCustomZip([{name: 'library.json', data: new TextEncoder().encode('{broken')}]), /Invalid JSON/i],
    ['unsupported format version', await buildCustomZip([{name: 'library.json', data: new TextEncoder().encode(JSON.stringify({format: LIBRARY_ZIP_FORMAT, version: 99, libraryType: 'unit', entries: []}))}]), /format or version/i],
    ['non-array entries', await buildCustomZip([{name: 'library.json', data: new TextEncoder().encode(JSON.stringify({format: LIBRARY_ZIP_FORMAT, version: LIBRARY_ZIP_VERSION, libraryType: 'unit', entries: 'bad'}))}]), /Invalid library\.json/i],
    ['entry conflicting with catalog type', await buildCustomZip([{name: 'library.json', data: new TextEncoder().encode(JSON.stringify({format: LIBRARY_ZIP_FORMAT, version: LIBRARY_ZIP_VERSION, libraryType: 'unit', entries: [{id: 'l-1', library_type: 'lesson', title: 'Wrong type'}]}))}]), /conflicts with the library type/i]
  ];

  for (const [label, blob, pattern] of cases) {
    await assert.rejects(
      preflightLibraryZip(blob, {libraryType: 'unit'}),
      pattern,
      `Expected preflight rejection for ${label}`
    );
  }

  const validUnitZip = await buildExportedZip('unit', spyStorage());
  await assert.rejects(
    preflightLibraryZip(validUnitZip, {libraryType: 'unknown-type'}),
    /supported destination/i
  );
});

test('missing media warns at preview while missing selected attachment blocks import cleanly and allows immediate retry (#621)', async () => {
  const badAttachmentZip = await buildCustomZip([{
    name: 'library.json',
    data: new TextEncoder().encode(JSON.stringify({
      format: LIBRARY_ZIP_FORMAT,
      version: LIBRARY_ZIP_VERSION,
      libraryType: 'lesson',
      entries: [{
        id: 'l-missing',
        library_type: 'lesson',
        title: 'Broken Attachment Lesson',
        asset_id: 'media/missing.mp4',
        description: [{type: 'attachment', id: 'attachments/missing.txt', name: 'missing.txt', size: 12, created_at: 1700000000000}],
        comments: []
      }]
    }))
  }]);

  const store = spyStorage();
  const token = await preflightLibraryZip(badAttachmentZip, {libraryType: 'lesson'});
  const preview = await previewLibraryZip(badAttachmentZip, {libraryType: 'lesson', preflight: token});
  assert.ok(preview.warnings.length >= 1, 'Preview should surface missing media/attachment warnings');
  await assert.rejects(
    importLibraryZip(badAttachmentZip, {libraryType: 'lesson', preflight: token, storage: store}),
    /Missing library attachment/i
  );
  assert.deepEqual(store.counts(), {saveVideoCalls: 0, saveAttachmentCalls: 0});

  const validLessonZip = await buildExportedZip('lesson', spyStorage());
  const retryToken = await preflightLibraryZip(validLessonZip, {libraryType: 'lesson'});
  const imported = await importLibraryZip(validLessonZip, {
    libraryType: 'lesson',
    preflight: retryToken,
    storage: store,
    uploadVideo: async file => ({asset_id: 'local:retry-' + file.name, local_id: 'local:retry-' + file.name})
  });
  assert.equal(imported.entries.length, 1);
  assert.equal(imported.entries[0].title, 'Lesson 1');
});
