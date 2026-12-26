import test from 'node:test';
import assert from 'node:assert/strict';
import {
  exportLibraryZip,
  previewLibraryZip,
  importLibraryZip,
  stageLibraryVideoLocally
} from '../../web/teaching-library-transfer.js';
import {fingerprintBlob} from '../../web/library-import-duplicates.js';
import {exportBranchToLibrary} from '../../shared/classes-data/library-model.js';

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

function createBlobStorage({videos = new Map(), attachments = new Map(), ownerId = 'teacher-1', useStore = false} = {}) {
  let stageVideoCalls = 0;
  let stageAttachmentCalls = 0;
  const mediaRecords = new Map();

  const store = useStore ? {
    async getMedia(id, owner) {
      if (String(owner) !== String(ownerId)) return null;
      return mediaRecords.get(id) || null;
    },
    async listAssetAliases() { return []; },
    async fingerprintMedia(id, owner) {
      const rec = await this.getMedia(id, owner);
      if (!rec?.blob) throw new Error('missing blob');
      const fp = await fingerprintBlob(rec.blob);
      const [, digestAlg, digest, size] = fp.split(':');
      return {digestAlg, digest, size: Number(size)};
    }
  } : null;

  return {
    user: {id: ownerId},
    records: new Map(),
    mediaSession: useStore ? {ready: Promise.resolve(), store} : null,
    stageVideoCalls: () => stageVideoCalls,
    stageAttachmentCalls: () => stageAttachmentCalls,
    seedLocalMedia(id, blob) {
      mediaRecords.set(id, {id, owner: ownerId, blob, size: blob.size});
    },
    async videoBlob(id) {
      return videos.get(id) || new Blob(['DEFAULT-VID:' + id], {type: 'video/mp4'});
    },
    async attachmentBlob(node) {
      return attachments.get(node.id) || new Blob(['DEFAULT-ATT:' + node.name], {type: 'text/plain'});
    },
    async saveVideo(file) {
      stageVideoCalls++;
      return {id: 'local:staged-v-' + stageVideoCalls, job_id: 'job-' + stageVideoCalls, local: true};
    },
    async saveAttachment(file) {
      stageAttachmentCalls++;
      return {type: 'attachment', id: 'attachment:staged-' + stageAttachmentCalls, name: file.name, size: file.size, created_at: Date.now()};
    }
  };
}

function makeUnit({id = 'u-1', title = 'Unit 1', lessonText = 'Watch carefully', videoId = 'vid-1', attId = 'attachment:a1', quizChoice = 'A'} = {}) {
  return {
    id,
    library_type: 'unit',
    title,
    tags: ['ASL'],
    favorite: false,
    revision: 1,
    items: [
      {
        id: id + '-l1',
        slot_id: id + '-sl1',
        type: 'lesson',
        title: 'Lesson 1',
        asset_id: videoId,
        description: [
          {type: 'p', children: [{type: 'text', text: lessonText}]},
          {type: 'attachment', id: attId, name: 'guide.txt', size: 8, created_at: 1700000000000}
        ],
        comments: []
      },
      {
        id: id + '-a1',
        slot_id: id + '-sa1',
        type: 'assignment',
        title: 'Quiz 1',
        asset_id: null,
        expected_response_format: 'choice',
        quiz: {
          written_response_enabled: false,
          questions: [{id: id + '-q1', timestamp_ms: 1000, type: 'multiple_choice', question: 'Pick one', choices: [quizChoice, 'B'], correct_choice: 0}]
        },
        description: [],
        comments: []
      }
    ]
  };
}

test('duplicate detection: identical reimport skips without staging media; unchecking imports independent copies', async () => {
  const vidBlob = new Blob(['VIDEO-BYTES-ALPHA'], {type: 'video/mp4'});
  const attBlob = new Blob(['GUIDE-BYTES-1'], {type: 'text/plain'});
  const sourceStorage = createBlobStorage({
    videos: new Map([['vid-1', vidBlob]]),
    attachments: new Map([['attachment:a1', attBlob]])
  });

  const existingUnit = makeUnit({id: 'existing-u1', title: 'Unit 1', videoId: 'vid-1', attId: 'attachment:a1'});
  const out = memorySink();
  await exportLibraryZip([structuredClone(existingUnit)], {libraryType: 'unit', storage: sourceStorage, sink: out.sink});
  const zipFile = new File([out.blob()], 'unit.zip', {type: 'application/zip'});

  const targetStorage = createBlobStorage({
    videos: new Map([['vid-1', vidBlob]]),
    attachments: new Map([['attachment:a1', attBlob]])
  });

  const preview = await previewLibraryZip(zipFile, {
    libraryType: 'unit',
    existingEntries: [existingUnit],
    storage: targetStorage
  });

  assert.deepEqual(preview.duplicates.counts, {
    total: 1,
    newEntries: 0,
    identical: 1,
    sameTitleDifferentContent: 0
  });

  // Default skipIdentical=true -> 0 selected, 0 videos/attachments staged!
  const defaultIndices = preview.duplicates.selectedIndices({skipIdentical: true});
  assert.deepEqual(defaultIndices, []);
  const skippedImport = await importLibraryZip(zipFile, {
    libraryType: 'unit',
    storage: targetStorage,
    selectedIndices: defaultIndices,
    uploadVideo: f => stageLibraryVideoLocally(targetStorage, f)
  });
  assert.equal(skippedImport.entries.length, 0);
  assert.equal(targetStorage.stageVideoCalls(), 0, 'skipped entries must not stage videos');
  assert.equal(targetStorage.stageAttachmentCalls(), 0, 'skipped entries must not stage attachments');

  // Unchecking skipIdentical -> imports as an independent copy with fresh IDs!
  const allIndices = preview.duplicates.selectedIndices({skipIdentical: false});
  assert.deepEqual(allIndices, [0]);
  const forcedImport = await importLibraryZip(zipFile, {
    libraryType: 'unit',
    storage: targetStorage,
    selectedIndices: allIndices,
    uploadVideo: f => stageLibraryVideoLocally(targetStorage, f)
  });
  assert.equal(forcedImport.entries.length, 1);
  assert.equal(targetStorage.stageVideoCalls(), 1);
  assert.equal(targetStorage.stageAttachmentCalls(), 1);
  const copy = exportBranchToLibrary(forcedImport.entries[0], 'unit', {tags: forcedImport.entries[0].tags});
  assert.notEqual(copy.id, existingUnit.id);
});

test('duplicate detection: same-title different-content, renamed identical content, intra-archive duplicates, and nested media/quiz differences', async () => {
  const vidA = new Blob(['VIDEO-BYTES-A'], {type: 'video/mp4'});
  const vidB = new Blob(['VIDEO-BYTES-B-DIFFERENT'], {type: 'video/mp4'});
  const attA = new Blob(['ATT-BYTES-A'], {type: 'text/plain'});

  const existing = makeUnit({id: 'ex-1', title: 'Unit Alpha', lessonText: 'Original text', videoId: 'vid-a', attId: 'attachment:a1', quizChoice: 'A'});

  const archiveUnits = [
    // 0: identical to existing (different generated IDs only)
    makeUnit({id: 'imp-0', title: 'Unit Alpha', lessonText: 'Original text', videoId: 'vid-a', attId: 'attachment:a1', quizChoice: 'A'}),
    // 1: same title, different nested text
    makeUnit({id: 'imp-1', title: 'Unit Alpha', lessonText: 'Updated text', videoId: 'vid-a', attId: 'attachment:a1', quizChoice: 'A'}),
    // 2: same title, different nested video bytes
    makeUnit({id: 'imp-2', title: 'Unit Alpha', lessonText: 'Original text', videoId: 'vid-b', attId: 'attachment:a1', quizChoice: 'A'}),
    // 3: same title, different nested quiz choice
    makeUnit({id: 'imp-3', title: 'Unit Alpha', lessonText: 'Original text', videoId: 'vid-a', attId: 'attachment:a1', quizChoice: 'Z'}),
    // 4: different title, identical instructional content -> new
    makeUnit({id: 'imp-4', title: 'Unit Beta (Renamed)', lessonText: 'Original text', videoId: 'vid-a', attId: 'attachment:a1', quizChoice: 'A'}),
    // 5: intra-archive duplicate of #4 -> identical
    makeUnit({id: 'imp-5', title: 'Unit Beta (Renamed)', lessonText: 'Original text', videoId: 'vid-a', attId: 'attachment:a1', quizChoice: 'A'})
  ];

  const storage = createBlobStorage({
    videos: new Map([['vid-a', vidA], ['vid-b', vidB]]),
    attachments: new Map([['attachment:a1', attA]])
  });
  const out = memorySink();
  await exportLibraryZip(archiveUnits, {libraryType: 'unit', storage, sink: out.sink});
  const zipFile = new File([out.blob()], 'mixed.zip', {type: 'application/zip'});

  const preview = await previewLibraryZip(zipFile, {
    libraryType: 'unit',
    existingEntries: [existing],
    storage
  });

  assert.deepEqual(preview.duplicates.counts, {
    total: 6,
    newEntries: 1,
    identical: 2,
    sameTitleDifferentContent: 3
  });
  assert.deepEqual(
    preview.duplicates.items.map(i => i.status),
    ['identical', 'same_title_different_content', 'same_title_different_content', 'same_title_different_content', 'new', 'identical']
  );
  assert.deepEqual(preview.duplicates.selectedIndices({skipIdentical: true}), [1, 2, 3, 4]);
  assert.deepEqual(preview.duplicates.selectedIndices({skipIdentical: false}), [0, 1, 2, 3, 4, 5]);
});

test('duplicate detection: matches pending offline entries with local: video IDs and preserves linked entries', async () => {
  const vidBlob = new Blob(['OFFLINE-VIDEO-BYTES'], {type: 'video/mp4'});
  const attBlob = new Blob(['OFFLINE-ATT-BYTES'], {type: 'text/plain'});

  // Exported archive comes from server-side asset IDs
  const exportStorage = createBlobStorage({
    videos: new Map([['r2-vid-9', vidBlob]]),
    attachments: new Map([['attachment:orig-9', attBlob]])
  });
  const unit = makeUnit({id: 'orig-u', title: 'Offline Unit', videoId: 'r2-vid-9', attId: 'attachment:orig-9'});
  const out = memorySink();
  await exportLibraryZip([unit], {libraryType: 'unit', storage: exportStorage, sink: out.sink});
  const zipFile = new File([out.blob()], 'offline-unit.zip', {type: 'application/zip'});

  // Target has a pending offline copy with local:<mediaId> and local staged attachment
  const offlineStorage = createBlobStorage({ownerId: 'teacher-offline', useStore: true});
  offlineStorage.seedLocalMedia('offline-med-1', vidBlob);
  offlineStorage.seedLocalMedia('attachment:local-att-1', attBlob);

  const pendingOfflineUnit = makeUnit({
    id: 'pending-u',
    title: 'Offline Unit',
    videoId: 'local:offline-med-1',
    attId: 'attachment:local-att-1'
  });
  pendingOfflineUnit.revision = 0;

  const preview = await previewLibraryZip(zipFile, {
    libraryType: 'unit',
    existingEntries: [pendingOfflineUnit],
    storage: offlineStorage
  });
  assert.equal(preview.duplicates.counts.identical, 1, 'pending offline entry with local: media must match identical archive entry');
  assert.deepEqual(preview.duplicates.selectedIndices({skipIdentical: true}), []);

  // Existing linked entry is compared via resolveExistingEntry without mutating or relinking it
  const linkedSourceLesson = unit.items[0];
  const existingLinkedUnit = {
    id: 'linked-u',
    library_type: 'unit',
    title: 'Offline Unit',
    tags: ['ASL'],
    favorite: false,
    revision: 1,
    items: [
      {id: 'link-slot-1', slot_id: 's1', type: 'lesson', title: 'Lesson 1', reuse_mode: 'link', library_id: 'lesson-src-1'},
      unit.items[1]
    ]
  };
  const linkedPreview = await previewLibraryZip(zipFile, {
    libraryType: 'unit',
    existingEntries: [existingLinkedUnit],
    storage: exportStorage,
    resolveExistingEntry: async entry => ({
      ...entry,
      items: entry.items.map(it => it.library_id === 'lesson-src-1' ? {...linkedSourceLesson, type: 'lesson'} : it)
    })
  });
  assert.equal(linkedPreview.duplicates.counts.identical, 1);
  assert.equal(existingLinkedUnit.items[0].reuse_mode, 'link', 'existing linked entry must never be mutated or relinked');
  assert.equal(existingLinkedUnit.items[0].library_id, 'lesson-src-1');
});
