import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {commentDisplayText, createRichTextParagraph} from '../../shared/classes-data/studio-records.js';
import {
  libraryAuthoringBreadcrumb,
  libraryStudioDisabledReason,
  loadLibraryAuthoringTarget,
  saveLibraryAuthoringPatch
} from '../../web/classes-data/library-authoring-source.js';

function instruction(owner, id, text, videos = []) {
  return {
    id, owner, authorId: 'teacher-1', authorRole: 'teacher', purpose: 'instruction', status: 'published',
    content: {richText: text === null ? [] : createRichTextParagraph(text), videos}, parentId: null, videoInstanceId: null,
    timestampMs: null, createdAt: 1000, updatedAt: 1000
  };
}

function lessonInstruction(entryId, id, text) {
  return instruction({scope: 'library', libraryType: 'lesson', entryId, itemId: entryId}, id, text);
}

function createFixtureWorkspace({accountId = 'teacher-1', type, online = () => true, commitImpl, readImpl, manifestImpl, canWrite = () => true, onSaved} = {}) {
  const storage = createMemoryClassStorage();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let rev = 1;
  const serverDocs = new Map();
  const commits = [];
  const transport = {
    manifest: manifestImpl || (async t => ({
      library_revision: rev,
      entries: [...serverDocs.values()].filter(d => d.entry.library_type === t).map(d => ({
        entry_id: d.entry.id,
        library_type: t,
        revision: d.revision
      }))
    })),
    read: readImpl || (async id => {
      const item = serverDocs.get(id);
      if (!item) throw Object.assign(Error('Not found'), {status: 404});
      return {revision: item.revision, type: item.entry.library_type, bytes: encoder.encode(JSON.stringify(item.entry))};
    }),
    commit: async box => {
      commits.push({...box, bytes: undefined});
      if (commitImpl) return commitImpl(box, serverDocs, () => ++rev);
      const entry = JSON.parse(decoder.decode(box.bytes));
      const nextRev = box.revision + 1;
      const libRev = ++rev;
      serverDocs.set(box.id, {entry: {...entry, revision: nextRev}, revision: nextRev});
      return {entry_id: box.id, library_type: box.type, save_id: box.save_id, revision: nextRev, library_revision: libRev};
    }
  };
  let nextSaveId = 1;
  const workspace = createLibraryWorkspace({
    accountId,
    type,
    storage,
    transport,
    online,
    canWrite,
    onSaved,
    saveId: () => `save-${nextSaveId++}`,
    encode: async entry => encoder.encode(JSON.stringify(entry)),
    decode: async bytes => JSON.parse(decoder.decode(bytes))
  });
  return {workspace, storage, serverDocs, commits, encoder};
}

test('loadLibraryAuthoringTarget and saveLibraryAuthoringPatch support all four Library roots, nested items, copies, and preserve siblings/metadata', async () => {
  const roots = [
    {
      type: 'lesson',
      entry: {id: 'l-1', library_type: 'lesson', title: 'Direct Lesson', revision: 0, tags: ['core'], favorite: true, comments: []},
      nodeId: 'l-1',
      breadcrumb: 'Direct Lesson'
    },
    {
      type: 'assignment',
      entry: {id: 'a-1', library_type: 'assignment', title: 'Direct Assignment', revision: 0, tags: ['quiz'], favorite: false, comments: [], expected_response_format: 'choice'},
      nodeId: 'a-1',
      breadcrumb: 'Direct Assignment'
    },
    {
      type: 'unit',
      entry: {
        id: 'u-1', library_type: 'unit', title: 'Unit Root', revision: 0, tags: ['u'], favorite: true,
        items: [
          {id: 'u-l1', type: 'lesson', title: 'Owned Lesson', comments: []},
          {id: 'u-copy', type: 'lesson', title: 'Copied Lesson', library_id: 'src-l', reuse_mode: 'copy', comments: []},
          {id: 'u-link', type: 'lesson', title: 'Linked Lesson', library_id: 'src-l2', reuse_mode: 'link'}
        ]
      },
      nodeId: 'u-copy',
      breadcrumb: 'Unit Root / Copied Lesson'
    },
    {
      type: 'class',
      entry: {
        id: 'c-1', library_type: 'class', title: 'Class Root', revision: 0, tags: ['c'], favorite: false,
        units: [
          {
            id: 'cu-1', title: 'Owned Unit',
            items: [
              {id: 'ca-1', type: 'assignment', title: 'Nested Assignment', comments: [], expected_response_format: 'both'},
              {id: 'cl-1', type: 'lesson', title: 'Sibling Lesson', comments: [instruction(
                {scope: 'library', libraryType: 'class', entryId: 'c-1', itemId: 'cl-1'}, 'sib-1', 'Keep me'
              )]}
            ]
          },
          {
            id: 'cu-link', title: 'Linked Unit', library_id: 'src-u', reuse_mode: 'link',
            items: [{id: 'child-of-link', type: 'lesson', title: 'Child of link', comments: []}]
          }
        ]
      },
      nodeId: 'ca-1',
      breadcrumb: 'Class Root / Owned Unit / Nested Assignment'
    }
  ];

  const savedMessages = [];
  for (const fixture of roots) {
    const {workspace, commits} = createFixtureWorkspace({
      type: fixture.type,
      onSaved: msg => savedMessages.push(msg)
    });
    await workspace.save(fixture.entry);
    const loaded = await loadLibraryAuthoringTarget({
      accountId: 'teacher-1',
      workspace,
      entryId: fixture.entry.id,
      nodeId: fixture.nodeId,
      canEdit: () => true
    });
    assert.deepEqual(loaded.source, {
      accountId: 'teacher-1',
      workspace: fixture.type,
      documentId: fixture.entry.id,
      nodeId: fixture.nodeId
    });
    assert.equal(loaded.breadcrumb, fixture.breadcrumb);

    const owner = {scope: 'library', libraryType: fixture.type, entryId: fixture.entry.id, itemId: fixture.nodeId};
    const expectsProtected = fixture.type === 'assignment' || fixture.nodeId === 'ca-1';
    const patch = expectsProtected
      ? {
          comments: [
            instruction(owner, 'c-1', 'Quiz prompt'),
            instruction(owner, 'c-video', null, [{instanceId: 'video-1', assetId: 'vid-new', durationMs: 5000}])
          ],
          quiz_mode: true,
          annotations: [{
            id: 'q-1', owner, authorId: 'teacher-1', authorRole: 'teacher', purpose: 'quizQuestion', status: 'published',
            videoInstanceId: 'video-1', timestampMs: 1000, createdAt: 1000, updatedAt: 1000,
            content: {richText: createRichTextParagraph('Sign?'), videos: []},
            question: {format: 'multiple_choice', options: [{id: 'a', text: 'A'}, {id: 'b', text: 'B'}], correctOptionId: 'a'}
          }]
        }
      : {comments: [instruction(owner, 'c-1', 'Updated instruction')]};

    const result = await saveLibraryAuthoringPatch({
      accountId: 'teacher-1',
      workspace,
      entryId: fixture.entry.id,
      nodeId: fixture.nodeId,
      patch,
      isActive: () => true,
      now: 9000
    });
    assert.equal(result.status, 'saved');
    assert.deepEqual(result.item.comments, patch.comments);
    assert.deepEqual(result.entry.tags, fixture.entry.tags);
    assert.equal(result.entry.favorite, fixture.entry.favorite);
    assert.equal(commits.at(-1).protectedContentChanged, expectsProtected);
    if (expectsProtected) {
      assert.equal(result.item.quiz_mode, true);
      assert.deepEqual(result.item.annotations, patch.annotations);
    }
    if (fixture.type === 'class') {
      assert.equal(commentDisplayText(result.entry.units[0].items[1].comments[0]), 'Keep me');
    }
    if (fixture.type === 'unit') {
      assert.equal(result.entry.items[2].id, 'u-link');
      await assert.rejects(
        () => loadLibraryAuthoringTarget({accountId: 'teacher-1', workspace, entryId: 'u-1', nodeId: 'u-link', canEdit: () => true}),
        /Owned Library item is unavailable/
      );
    }
    if (fixture.type === 'class') {
      await assert.rejects(
        () => loadLibraryAuthoringTarget({accountId: 'teacher-1', workspace, entryId: 'c-1', nodeId: 'child-of-link', canEdit: () => true}),
        /Owned Library item is unavailable/
      );
    }
    workspace.close();
  }
  assert.equal(savedMessages.length, 8);
});

test('offline saves, lost acknowledgments, conflicts, and rejections preserve local drafts and retry the frozen save_id', async () => {
  let isOnline = true;
  let mode = 'ok';
  const entry = {id: 'l-off', library_type: 'lesson', title: 'Offline Lesson', revision: 0, tags: [], favorite: false, comments: []};
  const {workspace, commits, serverDocs, encoder} = createFixtureWorkspace({
    type: 'lesson',
    online: () => isOnline,
    commitImpl: async (box, docs, nextLibRev) => {
      if (mode === 'lost-ack') {
        docs.set(box.id, {entry: {...entry, revision: box.revision + 1, comments: [lessonInstruction('l-off', 'c-lost', 'Saved server-side')]}, revision: box.revision + 1});
        throw Error('Network timeout after commit');
      }
      if (mode === 'conflict') {
        throw Object.assign(Error('Version conflict'), {status: 409, code: 'WORKSPACE_CHANGED'});
      }
      if (mode === 'reject') {
        throw Object.assign(Error('Forbidden'), {status: 403});
      }
      const parsed = JSON.parse(new TextDecoder().decode(box.bytes));
      const rev = box.revision + 1;
      docs.set(box.id, {entry: {...parsed, revision: rev}, revision: rev});
      return {entry_id: box.id, library_type: box.type, save_id: box.save_id, revision: rev, library_revision: nextLibRev()};
    }
  });

  // Initial online seed
  await workspace.save(entry);

  // Offline save stays pending and durable
  isOnline = false;
  const offlineRes = await saveLibraryAuthoringPatch({
    accountId: 'teacher-1',
    workspace,
    entryId: 'l-off',
    nodeId: 'l-off',
    patch: {comments: [lessonInstruction('l-off', 'c-off', 'Draft offline')]},
    isActive: () => true
  });
  assert.equal(offlineRes.status, 'pending');
  assert.equal(commentDisplayText(offlineRes.item.comments[0]), 'Draft offline');

  // Reconnect with lost ack -> attempted becomes true, save_id frozen, next patch blocked
  isOnline = true;
  mode = 'lost-ack';
  await workspace.refresh({flush: true});
  const firstSaveId = commits.at(-1).save_id;
  await assert.rejects(
    () => saveLibraryAuthoringPatch({
      accountId: 'teacher-1',
      workspace,
      entryId: 'l-off',
      nodeId: 'l-off',
      patch: {comments: [lessonInstruction('l-off', 'c-2', 'Should block')]},
      isActive: () => true
    }),
    /pending Library change/
  );

  // Retry succeeds using identical frozen save_id
  mode = 'ok';
  await workspace.refresh({flush: true});
  assert.equal(commits.at(-1).save_id, firstSaveId);
  assert.equal((await workspace.get('l-off')).revision, 2);

  // 409 conflict throws from saveLibraryAuthoringPatch and preserves local draft in outbox
  mode = 'conflict';
  await assert.rejects(
    () => saveLibraryAuthoringPatch({
      accountId: 'teacher-1',
      workspace,
      entryId: 'l-off',
      nodeId: 'l-off',
      patch: {comments: [lessonInstruction('l-off', 'c-conflict', 'Conflicting edit')]},
      isActive: () => true
    }),
    /Version conflict/
  );
  const conflictDoc = await workspace.get('l-off');
  assert.equal(commentDisplayText(conflictDoc.comments[0]), 'Conflicting edit');
  assert.equal((await workspace.records())[0].status, 'conflict');

  // Discard conflict reloads server snapshot cleanly
  serverDocs.set('l-off', {entry: {...entry, revision: 3, comments: [lessonInstruction('l-off', 'c-server', 'Server latest')]}, revision: 3});
  await workspace.discard('l-off');
  assert.equal(commentDisplayText((await workspace.get('l-off')).comments[0]), 'Server latest');

  // 403 rejection throws and preserves draft
  mode = 'reject';
  await assert.rejects(
    () => saveLibraryAuthoringPatch({
      accountId: 'teacher-1',
      workspace,
      entryId: 'l-off',
      nodeId: 'l-off',
      patch: {comments: [lessonInstruction('l-off', 'c-reject', 'Denied edit')]},
      isActive: () => true
    }),
    /Forbidden/
  );
  assert.equal((await workspace.records())[0].status, 'rejected');
  assert.equal(commentDisplayText((await workspace.get('l-off')).comments[0]), 'Denied edit');
  assert.ok(encoder);
  workspace.close();
});

test('ownership loss, read-only tabs, missing entries, and disabled reasons are enforced strictly', async () => {
  assert.match(libraryStudioDisabledReason({readOnly: true}), /read-only/i);
  assert.match(libraryStudioDisabledReason({readOnly: false, blocked: true}), /pending/i);
  assert.equal(libraryStudioDisabledReason({readOnly: false, blocked: false}), '');
  assert.equal(libraryAuthoringBreadcrumb({id: 'u', title: 'Unit', items: [{id: 'l', title: 'Lesson'}]}, {id: 'missing', title: 'Ghost'}), 'Unit / Ghost');
  assert.equal(libraryAuthoringBreadcrumb({id: 'l', title: 'Solo'}, {id: 'l', title: 'Solo'}), 'Solo');

  let active = true;
  const entry = {id: 'l-own', library_type: 'lesson', title: 'Owned', revision: 0, tags: [], favorite: false, comments: []};
  const {workspace, commits} = createFixtureWorkspace({
    type: 'lesson',
    canWrite: () => active
  });
  await workspace.save(entry);
  const countAfterSeed = commits.length;

  await assert.rejects(
    () => loadLibraryAuthoringTarget({accountId: 'teacher-1', workspace, entryId: '', canEdit: () => true}),
    /no longer exists/
  );
  await assert.rejects(
    () => loadLibraryAuthoringTarget({accountId: 'teacher-1', workspace, entryId: 'missing', canEdit: () => true}),
    /no longer exists/
  );

  // Account mismatch
  await assert.rejects(
    () => loadLibraryAuthoringTarget({accountId: '', workspace, entryId: 'l-own', canEdit: () => true}),
    /Missing instructional source/
  );

  // Ownership lost during async save precheck
  const wrappedWorkspace = {
    isReadOnly: () => !active,
    records: async () => [],
    get: async id => {
      const doc = await workspace.get(id);
      active = false;
      return doc;
    },
    save: (...args) => workspace.save(...args)
  };
  await assert.rejects(
    () => saveLibraryAuthoringPatch({
      accountId: 'teacher-1',
      workspace: wrappedWorkspace,
      entryId: 'l-own',
      nodeId: 'l-own',
      patch: {comments: [lessonInstruction('l-own', 'x', 'Blocked')]},
      isActive: () => active
    }),
    /read-only/i
  );
  assert.equal(commits.length, countAfterSeed);

  // Distinct account workspace stays isolated
  const other = createFixtureWorkspace({accountId: 'teacher-2', type: 'lesson'});
  assert.equal(await other.workspace.get('l-own'), null);
  other.workspace.close();
  workspace.close();
});
