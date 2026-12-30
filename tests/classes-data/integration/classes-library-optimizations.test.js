import test from 'node:test';
import assert from 'node:assert/strict';

import {saveLibraryAuthoringPatch} from '../../../web/classes-data/library-authoring-source.js';
import {defaultAssessment} from '../../../shared/classes-data/instructional-content.js';
import {createClassStore, createMemoryClassStorage} from '../../../web/classes-data/workspace-store.js';
import {validateInstructionRecords, indexVideoPlacements} from '../../../shared/classes-data/studio-records.js';
import {scheduleTimestamp, shiftCalendarDays, rebaseCalendarTimezone} from '../../../shared/classes-data/schedule-dates.js';
import {analyzeLibraryZipDuplicates} from '../../../web/library-import-duplicates.js';
import {renderClass} from '../../../web/classes-data/render-model.js';
import {classMatchSignature} from '../../../web/classes-render-reconcile.js';
import {loadTeacherLibraryRevisions, saveTeacherLibraryEntry} from '../../../cloudflare/library-blobs.js';
import {gzipJson} from '../../../cloudflare/gzip-json.js';

test('saveLibraryAuthoringPatch preserves canonical assessment patches instead of dropping them', async () => {
  const stored = new Map();
  const baseEntry = {
    id: 'assign-1',
    library_type: 'assignment',
    title: 'Quiz 1',
    tags: [],
    favorite: false,
    revision: 1,
    comments: []
  };
  stored.set('assign-1', structuredClone(baseEntry));

  let isBlockedCalls = 0;
  let recordsCalls = 0;
  const workspace = {
    isReadOnly: () => false,
    isBlocked: async () => { isBlockedCalls++; return false; },
    records: async () => { recordsCalls++; return []; },
    get: async id => structuredClone(stored.get(id) || null),
    save: async next => {
      stored.set(next.id, structuredClone({...next, revision: next.revision + 1}));
      return {status: 'saved'};
    }
  };

  const assessment = {
    ...defaultAssessment('submission'),
    max_attempts: 2
  };

  const res = await saveLibraryAuthoringPatch({
    accountId: 'teacher-1',
    workspace,
    entryId: 'assign-1',
    nodeId: 'assign-1',
    patch: {assessment}
  });

  assert.equal(isBlockedCalls, 1);
  assert.equal(recordsCalls, 0);
  assert.deepEqual(res.item.assessment, assessment);
  assert.deepEqual(stored.get('assign-1').assessment, assessment);
});

test('workspace-store readMeta reads metadata without scanning all classes', async () => {
  const base = createMemoryClassStorage();
  let readAllCalls = 0;
  let readMetaCalls = 0;
  const storage = {
    ...base,
    readAll: async (...args) => { readAllCalls++; return base.readAll(...args); },
    readMeta: async () => { readMetaCalls++; return base.readMeta(); }
  };
  const store = createClassStore(
    {environment: 'test', origin: 'http://localhost', accountId: 't1', fixture: 'basic', schema: 5},
    {storage}
  );
  await store.setSyncMeta({library_revision: 7});
  const meta = await store.readMeta();
  assert.equal(meta.library_revision, 7);
  assert.equal(readMetaCalls, 1);
  assert.equal(readAllCalls, 0);
});

test('validateInstructionRecords validates indexed video placements and rejects unknown targets', () => {
  const owner = {scope: 'class', classId: 'c1', itemId: 'i1'};
  const comment = {
    id: 'cm-1',
    owner,
    authorId: 't1',
    authorRole: 'teacher',
    purpose: 'instruction',
    content: {
      richText: [],
      videos: [{instanceId: 'vid-1', assetId: 'asset-1', durationMs: 5000}]
    },
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: 1000,
    updatedAt: 1000
  };
  const annotation = {
    id: 'an-1',
    owner,
    authorId: 't1',
    authorRole: 'teacher',
    purpose: 'timedInstruction',
    videoInstanceId: 'vid-1',
    timestampMs: 2500,
    content: {richText: [{type: 'p', children: [{type: 'text', text: 'Note'}]}], videos: []},
    status: 'published',
    createdAt: 1000,
    updatedAt: 1000
  };
  const idx = indexVideoPlacements([comment]);
  assert.equal(idx.get('vid-1')?.comment.id, 'cm-1');
  assert.doesNotThrow(() => validateInstructionRecords({comments: [comment], annotations: [annotation]}, owner));
  assert.throws(
    () => validateInstructionRecords({comments: [comment], annotations: [{...annotation, videoInstanceId: 'missing'}]}, owner),
    /unknown videoInstanceId/
  );
});

test('schedule-dates fast-path handles UTC, normal dates, and DST transitions accurately', () => {
  assert.equal(scheduleTimestamp('2026-06-15', 'UTC', false, '00:00'), Date.UTC(2026, 5, 15, 0, 0));
  const springForward = scheduleTimestamp('2026-03-08', 'America/New_York', true, '02:30');
  // 02:30 does not exist on 2026-03-08 in America/New_York; moves forward to 03:30 EDT (07:30Z).
  assert.equal(springForward, Date.UTC(2026, 2, 8, 7, 30));
  const shifted = shiftCalendarDays(Date.UTC(2026, 5, 15, 14, 0), 3, 'America/New_York');
  assert.equal(shifted, Date.UTC(2026, 5, 18, 14, 0));
  const rebased = rebaseCalendarTimezone(Date.UTC(2026, 5, 15, 14, 0), 'America/New_York', 'UTC');
  assert.equal(rebased, Date.UTC(2026, 5, 15, 10, 0));
});

test('analyzeLibraryZipDuplicates skips resolving existing entries without matching archive titles', async () => {
  const resolvedIds = [];
  const res = await analyzeLibraryZipDuplicates({
    archiveEntries: [{id: 'a1', title: 'Unit Alpha', library_type: 'unit', items: []}],
    existingEntries: [
      {id: 'e1', title: 'Unit Alpha', library_type: 'unit', items: []},
      {id: 'e2', title: 'Unit Beta', library_type: 'unit', items: []},
      {id: 'e3', title: 'Unit Gamma', library_type: 'unit', items: []}
    ],
    libraryType: 'unit',
    resolveExistingEntry: async entry => {
      resolvedIds.push(entry.id);
      return entry;
    }
  });
  assert.deepEqual(resolvedIds, ['e1']);
  assert.equal(res.counts.identical, 1);
});

test('renderClass preserves units/items without losing fields and classMatchSignature invalidates on edits', () => {
  const course = {
    id: 'c1',
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: null,
    ends_at: null,
    timezone: 'UTC',
    deadline_time: '23:59',
    revision: 1,
    tags: ['fall'],
    favorite: false,
    units: [{
      id: 'u1',
      title: 'Week 1',
      publication_state: 'published',
      starts_at: null,
      ends_at: null,
      items: [{id: 'i1', type: 'lesson', title: 'Greetings', publication_state: 'published', starts_at: null, ends_at: null}]
    }]
  };
  const rendered = renderClass(course, 0, Date.now());
  assert.equal(rendered.units[0].items[0].title, 'Greetings');
  assert.equal(rendered.units[0].content_items[0].title, 'Greetings');

  const match1 = {course: rendered, title: false, units: new Map()};
  const match2 = {course: {...rendered, title: 'ASL 102'}, title: false, units: new Map()};
  const sig1 = classMatchSignature(match1, {searching: false, expanded: false, unitExpanded: () => false, context: []});
  const sig2 = classMatchSignature(match2, {searching: false, expanded: false, unitExpanded: () => false, context: []});
  assert.notEqual(sig1, sig2);
});

test('loadTeacherLibraryRevisions batches rollout, revision, and entries into a single db.batch call', async () => {
  let batchCalls = 0;
  const mockDb = {
    prepare(sql) {
      return {
        sql,
        bind(...args) { return {sql, args}; }
      };
    },
    async batch(stmts) {
      batchCalls++;
      assert.equal(stmts.length, 3);
      return [
        {results: []},
        {results: [{library_revision: 4}]},
        {results: [{entry_id: 'e1', library_type: 'lesson', revision: 2, updated_at: 100, last_save_id: 's1'}]}
      ];
    }
  };
  const res = await loadTeacherLibraryRevisions(mockDb, 'teacher-1', {libraryType: 'lesson'});
  assert.equal(batchCalls, 1);
  assert.equal(res.library_revision, 4);
  assert.equal(res.entries.length, 1);
});

test('saveTeacherLibraryEntry short-circuits idempotent replay on base_revision > 0 without decompressing', async () => {
  const mockDb = {
    prepare() {
      return {
        bind() {
          return {
            async first() {
              return {owner_id: 't1', library_type: 'lesson', revision: 2, last_save_id: 'save-2', updated_at: 555};
            }
          };
        }
      };
    }
  };
  // Pass intentionally non-gzip bytes: replay short-circuit must return before gunzip.
  const receipt = await saveTeacherLibraryEntry(mockDb, 't1', 'e1', {
    library_type: 'lesson',
    base_revision: 1,
    save_id: 'save-2',
    data: new Uint8Array([1, 2, 3])
  }, 999);
  assert.deepEqual(receipt, {entry_id: 'e1', library_type: 'lesson', revision: 2, save_id: 'save-2', updated_at: 555});

  // Also verify gzipJson roundtrip helper produces non-empty bytes.
  const gz = await gzipJson({ok: true}, {maxJsonBytes: 1024, maxBlobBytes: 1024, onTooLarge: () => new Error('big')});
  assert.ok(gz instanceof Uint8Array && gz.byteLength > 0);
});
