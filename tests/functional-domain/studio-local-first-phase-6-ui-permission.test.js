import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {createBrowserMediaStore} from '../../web/browser-media-store.js';
import {collectLocalMediaRefs, dispatchMediaSyncEvent, MEDIA_SYNC_EVENTS} from '../../web/local-media.js';
import {acceptInstructionVideo} from '../../web/classes-data/instructional-media-sync.js';
import {buildAddInstructionPatch} from '../../web/studio-authoring-mutations.js';
import {createClassStore, createIndexedClassStorage, teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {
  isPendingStagedSplitReplacement,
  launchClassesAuthoringSource,
  resolveClassesNodePermissions,
  studioDisabledReason,
  supportsEmbeddedClassesAuthoring
} from '../../web/classes-data/classes-authoring-source.js';
import {createRichTextParagraph, validateComment} from '../../shared/classes-data/studio-records.js';

function createDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return {promise, resolve, reject};
}

function makeFakeEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
      return true;
    }
  };
}

async function waitFor(predicate, label = 'condition', maxTurns = 500) {
  for (let i = 0; i < maxTurns; i++) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const jsonEncode = entry => new TextEncoder().encode(JSON.stringify(entry));
const jsonDecode = bytes => JSON.parse(new TextDecoder().decode(bytes));

const jsonPrepareSave = async record => ({
  class_id: record.class_id,
  base_revision: record.revision,
  save_id: crypto.randomUUID(),
  action: 'save',
  active: record.active === 0 ? 0 : 1,
  teacher_bytes: jsonEncode(record.working),
  student_bytes: null,
  student_asset_ids: [],
  student_asset_signature: null
});

function makeGate() {
  let active = true;
  return {
    acquire: async () => active,
    snapshot: () => ({active, state: active ? 'active' : 'lost'}),
    release() { active = false; },
    lose() { active = false; }
  };
}

function makeMediaHarness({accountId = 'teacher-1', idb = new IDBFactory(), eventTarget = makeFakeEventTarget()} = {}) {
  const store = createBrowserMediaStore({indexedDB: idb, accountId, dbName: 'media-ui-' + accountId});
  const session = {
    userId: accountId,
    ready: Promise.resolve(),
    store,
    submissionJournal: store,
    async saveLocal({blob, kind = 'upload', context = {}}) {
      return store.saveLocal({blob, owner: accountId, kind, metadata: context});
    },
    async acceptMedia({mediaId, destination, target, mutation}) {
      return store.acceptMedia({mediaId, destination, target, mutation, owner: accountId});
    },
    async awaitSynced(jobId) {
      const job = await store.getJob(jobId, accountId);
      if (job?.status === 'synced') return job;
      return createDeferred().promise;
    },
    async retry(jobId) {
      await store.updateJob(jobId, {status: 'queued', stage: 'queued', lastError: null}, accountId);
      return {jobId};
    },
    subscribe() { return () => {}; }
  };
  return {
    store,
    session,
    eventTarget,
    storage: {user: {id: accountId}, mediaSession: session, records: new Map()},
    async completeUpload(jobId, mediaId, assetId) {
      await store.completeJob(jobId, {asset_id: assetId, asset: {id: assetId}}, accountId);
      dispatchMediaSyncEvent(MEDIA_SYNC_EVENTS.VIDEO_SYNCED, {accountId, jobId, mediaId, assetId}, eventTarget);
    }
  };
}

function makeCourse(classId = 'c1') {
  return {
    id: classId,
    title: 'ASL 301',
    revision: 1,
    units: [{
      id: 'unit-1',
      title: 'Unit 1',
      items: [
        {id: 'lesson-1', type: 'lesson', title: 'Lesson 1', publication_state: 'draft', comments: [], annotations: []},
        {id: 'assign-1', type: 'assignment', title: 'Assignment 1', publication_state: 'published', comments: [], annotations: []}
      ]
    }]
  };
}

test('Classes Edit in Studio button permits reopening and editing staged replacement after reload while preserving all other restrictions', async () => {
  const media = makeMediaHarness({idb: new IDBFactory()});
  const classIdb = new IDBFactory();
  const ns = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost/ui-perm'});
  const readGate = createDeferred();
  const participationCalls = [];
  const server = new Map([['c1', {course: makeCourse('c1'), revision: 1, active: 1, student_revision: 0}]]);
  const commits = [];
  const transport = {
    server,
    commits,
    async readRevisions() {
      return [...server.entries()].map(([class_id, row]) => ({
        class_id, revision: row.revision, active: row.active, student_revision: row.student_revision, member_count: 0, updated_at: null
      }));
    },
    async readClass(classId) {
      const row = server.get(classId);
      return row ? {class_id: classId, revision: row.revision, active: row.active, student_revision: row.student_revision, course: structuredClone(row.course)} : null;
    },
    async readParticipation(classId, ids) {
      participationCalls.push({classId, ids: [...ids]});
      await readGate.promise;
      return ids.map(id => ({id, retained: true, authorized: ['s1', 's2'], started: ['s1'], submitted: []}));
    },
    async commitClass(req) {
      commits.push(req);
      const nextRev = req.base_revision + 1;
      const decoded = jsonDecode(req.teacher_bytes);
      server.set(req.class_id, {course: decoded, revision: nextRev, active: req.active ?? 1, student_revision: 0});
      return {save_id: req.save_id, revision: nextRev, active: req.active ?? 1, student_revision: 0};
    }
  };

  // Stage a confirmed split replacement while media and participation verification are pending
  const adapter1 = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createIndexedClassStorage(ns, classIdb)}),
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: media.storage,
    eventTarget: media.eventTarget,
    backgroundAutosave: true
  });
  await adapter1.load();

  const src = {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'assign-1'};
  const vid = await acceptInstructionVideo({
    storage: media.storage,
    file: new Blob(['ui-perm-clip'], {type: 'video/webm'}),
    source: src,
    item: {id: 'assign-1', title: 'Assignment 1'},
    commentId: 'cm-ui-1',
    videoInstanceId: 'vi-ui-1'
  });
  const firstPatch = buildAddInstructionPatch(
    {id: 'assign-1', comments: [], annotations: []},
    {id: vid.commentId, assetId: vid.localRef, videoInstanceId: vid.videoInstanceId},
    {owner: {scope: 'class', classId: 'c1', itemId: 'assign-1'}, authorId: 'teacher-1'}
  ).patch;

  const splitRes = await adapter1.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: 'assign-1', kind: 'assignment'},
    firstPatch,
    {splitConfirmed: true}
  );
  const repId = splitRes.item.id;
  assert.equal(splitRes.replaced, true);
  assert.equal(splitRes.pendingMedia, true);
  adapter1.close();

  // Reload into a fresh adapter while upload and participation verification are still stalled
  const reloadedStore = createClassStore(ns, {storage: createIndexedClassStorage(ns, classIdb)});
  const adapter2 = createClassesAdapter({
    namespace: ns,
    store: reloadedStore,
    transport,
    prepareSave: jsonPrepareSave,
    gate: makeGate(),
    mediaStorage: media.storage,
    eventTarget: media.eventTarget,
    backgroundAutosave: true
  });
  try {
    await adapter2.load();
    const snap = adapter2.snapshot();
    const course = snap.dashboard.classes_teaching.find(c => c.id === 'c1');
    const unit = course.units.find(u => u.id === 'unit-1');
    const repItem = unit.content_items.find(i => i.id === repId);
    const origItem = unit.content_items.find(i => i.id === 'assign-1');
    const lessonItem = unit.content_items.find(i => i.id === 'lesson-1');
    const cs = snap.classStates.c1;

    assert.ok(repItem, 'Staged replacement must appear in working projection after reload');
    assert.deepEqual(cs.stagedSplitReplacementIds, [repId]);
    assert.equal(isPendingStagedSplitReplacement(cs, repId), true);
    assert.equal(isPendingStagedSplitReplacement(cs, 'assign-1'), false);

    // 1. Staged replacement: Edit in Studio is ENABLED while unrelated mutations stay DISABLED
    const repPerms = resolveClassesNodePermissions('assignment', repItem, {
      course, unit, classState: cs, workspaceReadOnly: false, workspaceEditable: true
    });
    assert.equal(repPerms.studio.visible, true);
    assert.equal(repPerms.studio.mode, 'edit');
    assert.equal(repPerms.studio.enabled, true);
    assert.equal(repPerms.studio.reason, '');
    assert.equal(repPerms.actions.canEditContent, true);
    assert.equal(repPerms.actions.canRename, false);
    assert.equal(repPerms.actions.canDelete, false);
    assert.equal(repPerms.actions.canEditSchedule, false);
    assert.equal(repPerms.actions.canEditPublication, false);
    assert.equal(repPerms.actions.canAddToLibrary, false);
    assert.equal(studioDisabledReason({editable: true, course, state: cs, item: repItem}), '');

    // 2. Original assignment and sibling lesson stay disabled
    const origPerms = resolveClassesNodePermissions('assignment', origItem, {
      course, unit, classState: cs, workspaceReadOnly: false, workspaceEditable: true
    });
    assert.equal(origPerms.studio.enabled, false);
    assert.equal(origPerms.actions.canEditContent, false);
    assert.notEqual(studioDisabledReason({editable: true, course, state: cs, item: origItem}), '');

    const lessonPerms = resolveClassesNodePermissions('lesson', lessonItem, {
      course, unit, classState: cs, workspaceReadOnly: false, workspaceEditable: true
    });
    assert.equal(lessonPerms.studio.enabled, false);
    assert.equal(lessonPerms.actions.canEditContent, false);

    // 3. Conflict, rejected, sending, linked content, archived/read-only class, and read-only tab stay restricted
    for (const restrictedState of [
      {...cs, conflict: {code: 'SPLIT_CONFLICT', message: 'Conflict'}},
      {...cs, rejected: {code: 'INVALID', message: 'Rejected'}},
      {...cs, sending: true}
    ]) {
      const p = resolveClassesNodePermissions('assignment', repItem, {
        course, unit, classState: restrictedState, workspaceReadOnly: false, workspaceEditable: true
      });
      assert.equal(p.studio.enabled, false);
      assert.equal(isPendingStagedSplitReplacement(restrictedState, repId), false);
    }

    const linkedRep = {...repItem, library_id: 'lib-1', reuse_mode: 'link'};
    const linkedPerms = resolveClassesNodePermissions('assignment', linkedRep, {
      course, unit, classState: cs, workspaceReadOnly: false, workspaceEditable: true
    });
    assert.equal(linkedPerms.studio.mode, 'view');
    assert.equal(linkedPerms.actions.canEditContent, false);

    const archivedCourse = {...course, archived_at: 12345};
    const archivedPerms = resolveClassesNodePermissions('assignment', repItem, {
      course: archivedCourse, unit, classState: cs, workspaceReadOnly: false, workspaceEditable: true
    });
    assert.equal(archivedPerms.studio.mode, 'view');
    assert.equal(archivedPerms.studio.readOnly, true);
    assert.equal(archivedPerms.actions.canEditContent, false);
    assert.equal(studioDisabledReason({editable: true, course: archivedCourse, state: cs, item: repItem}), 'Archived or ended classes are read-only.');

    const readOnlyTabPerms = resolveClassesNodePermissions('assignment', repItem, {
      course, unit, classState: cs, workspaceReadOnly: true, workspaceEditable: false
    });
    assert.equal(readOnlyTabPerms.studio.mode, 'view');
    assert.equal(readOnlyTabPerms.studio.readOnly, true);
    assert.equal(readOnlyTabPerms.actions.canEditContent, false);
    assert.equal(studioDisabledReason({editable: false, course, state: cs, item: repItem}), 'This Classes tab is read-only. Use the active Classes editor tab to edit in Studio.');

    // 4. Reopening the replacement makes ZERO foreground transport.readParticipation calls for its ID
    const callsBeforeReopen = participationCalls.filter(c => c.ids.includes(repId)).length;
    assert.equal(callsBeforeReopen, 0);
    const repParticipation = await adapter2.readParticipation('c1', repId);
    assert.deepEqual(repParticipation, {id: repId, retained: false, authorized: [], started: [], submitted: []});
    assert.equal(participationCalls.filter(c => c.ids.includes(repId)).length, 0, 'Must never call transport.readParticipation for staged replacement ID');

    let mountedResolved = null;
    await launchClassesAuthoringSource(
      {accountId: 'teacher-1', kind: 'assignment', classId: 'c1', unitId: 'unit-1', itemId: repId, requireEdit: true},
      {
        current: () => ({accountId: 'teacher-1', editable: true, readOnly: false, dashboard: snap.dashboard, classStates: snap.classStates}),
        online: () => true,
        save: null,
        launch: null,
        mount: resolved => { mountedResolved = resolved; return resolved; },
        shouldMount: supportsEmbeddedClassesAuthoring
      }
    );
    assert.equal(mountedResolved.readOnly, false);
    assert.equal(mountedResolved.item.id, repId);
    assert.equal(mountedResolved.item.comments[0].content.videos[0].assetId, vid.localRef);

    // 5. Follow-up local edit inside the reopened replacement succeeds immediately and merges into one atomic direct_split
    const note = validateComment({
      id: 'cm-ui-2',
      owner: {scope: 'class', classId: 'c1', itemId: repId},
      authorId: 'teacher-1',
      authorRole: 'teacher',
      purpose: 'instruction',
      content: {richText: createRichTextParagraph('Added after reopening from Classes'), videos: []},
      status: 'published',
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: 2,
      updatedAt: 2
    }, {allowedPurposes: ['instruction']});
    const followUp = await adapter2.patchInstructionalContent(
      {accountId: 'teacher-1', classId: 'c1', unitId: 'unit-1', itemId: repId, kind: 'assignment'},
      {comments: [...mountedResolved.item.comments, note]}
    );
    assert.equal(followUp.pending, true);
    assert.equal(followUp.item.comments.length, 2);
    assert.equal(commits.length, 0);

    await media.completeUpload(vid.jobId, vid.mediaId, 'srv-ui-perm');
    readGate.resolve();
    await waitFor(() => commits.length === 1, 'merged atomic direct_split dispatched');
    const payload = jsonDecode(commits[0].teacher_bytes);
    assert.equal(collectLocalMediaRefs(payload).localVideos.size, 0);
    const serverRep = payload.units[0].items.find(i => i.id === repId);
    assert.equal(serverRep.comments.length, 2);
    assert.equal(serverRep.comments[0].content.videos[0].assetId, 'srv-ui-perm');
    assert.equal(serverRep.comments[1].id, 'cm-ui-2');
    assert.equal(payload.units[0].items.find(i => i.id === 'assign-1').comments.length, 0);
  } finally {
    readGate.resolve();
    adapter2.close();
  }
});
