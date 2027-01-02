import test from 'node:test';
import assert from 'node:assert/strict';
import {CloudflareStorage} from '../../web/cloudflare-storage.js';
import {createCommentController} from '../../web/classes-data/comment-controller.js';
import {createMediaSession, bindMediaPlayer} from '../../web/media-session.js';
import {
  resolveDiscussionCommentController,
  composerDraftTargetId,
  buildComposerDraftPayload,
  restoreComposerDraftPayload
} from '../../web/unit-discussion.js';
import {
  saveComposerDraft,
  loadComposerDraft,
  clearComposerDraft,
  hasUnsavedComposerDraft
} from '../../web/studio-draft-state.js';
import {
  MEDIA_SYNC_EVENTS,
  isLocalMediaId,
  toLocalMediaRef,
  parseLocalMediaId,
  collectLocalMediaRefs,
  rewriteLocalVideoIds,
  extractConfirmedAssetId,
  createPendingMediaResolver,
  subscribePendingMediaSync
} from '../../web/local-media.js';
import {createLibraryMediaResolver} from '../../web/classes-data/library-pending-media.js';
import {createStudentResponseStore} from '../../web/classes-data/student-response-store.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';

function createMemoryWebStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    keys: () => [...map.keys()]
  };
}

function createMockEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      const wrapped = opts?.once
        ? event => { this.removeEventListener(type, wrapped); fn(event); }
        : fn;
      wrapped._orig = fn;
      listeners.get(type).add(wrapped);
    },
    removeEventListener(type, fn) {
      const set = listeners.get(type);
      if (!set) return;
      for (const item of set) {
        if (item === fn || item._orig === fn) set.delete(item);
      }
    },
    dispatchEvent(event) {
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
      return true;
    }
  };
}

function createControlledMediaStore() {
  const media = new Map();
  const jobs = new Map();
  const aliases = new Map();
  const blobs = new Map();
  const key = (owner, id) => `${owner}:${id}`;
  return {
    putMedia(owner, rec, blob = null) {
      media.set(key(owner, rec.id), rec);
      if (blob) blobs.set(key(owner, rec.id), blob);
    },
    putJob(owner, job) {
      jobs.set(key(owner, job.id), {...job, owner: String(owner)});
    },
    putAlias(owner, alias) {
      aliases.set(key(owner, alias.assetId), {...alias, owner: String(owner)});
    },
    async getMedia(id, owner) { return media.get(key(owner, id)) || null; },
    async readBlob(id, owner) { return blobs.get(key(owner, id)) || null; },
    async listJobs(owner) { return [...jobs.values()].filter(j => j.owner === String(owner)); },
    async listAssetAliases(owner) { return [...aliases.values()].filter(a => a.owner === String(owner)); }
  };
}

test('1. Discussion controller wiring preserves teacher/student role, request fn, revision cache, and account isolation', async () => {
  assert.throws(() => createCommentController({accountId: 't1', isTeacher: true}), /request function/);

  const calls = [];
  let serverState = {
    lesson_id: 'lesson-1',
    class_id: 'class-1',
    comments_private: false,
    teacher_revision: 1,
    teacher_comments: [{id: 'tc-1', body: 'Welcome'}],
    student_threads: [
      {student_id: 'stu-1', student_revision: 1, teacher_revision: 0, comments: [{id: 'sc-1'}], replies: []}
    ]
  };
  const request = async (path, options = {}) => {
    calls.push({path, method: options.method || 'GET'});
    if (options.method === 'POST' && path.endsWith('/teacher-comments')) {
      const body = JSON.parse(options.body);
      serverState.teacher_comments = body.comments;
      serverState.teacher_revision += 1;
      return {revision: serverState.teacher_revision, comments_private: false, comments: body.comments};
    }
    if (options.method === 'POST' && path.endsWith('/student-comments')) {
      const body = JSON.parse(options.body);
      serverState.student_threads[0].comments = body.comments;
      serverState.student_threads[0].student_revision += 1;
      return {student_revision: serverState.student_threads[0].student_revision, comments: body.comments};
    }
    if (options.method === 'POST' && path.includes('/replies')) {
      const body = JSON.parse(options.body);
      serverState.student_threads[0].replies = body.replies;
      serverState.student_threads[0].teacher_revision += 1;
      return {teacher_revision: serverState.student_threads[0].teacher_revision, replies: body.replies};
    }
    if (path.includes('/revisions?')) {
      return {
        lesson_id: 'lesson-1',
        class_id: 'class-1',
        comments_private: serverState.comments_private,
        teacher_revision: serverState.teacher_revision,
        student_revisions: serverState.student_threads.map(t => ({
          student_id: t.student_id,
          student_revision: t.student_revision,
          teacher_revision: t.teacher_revision,
          reviewed_at: t.reviewed_at ?? null
        }))
      };
    }
    return structuredClone(serverState);
  };

  const storage = new CloudflareStorage();
  storage.user = {id: 'user-1'};

  const teacherResolved = resolveDiscussionCommentController({storage, userId: 'user-1', isTeacher: true, request});
  const studentResolved = resolveDiscussionCommentController({storage, userId: 'user-1', isTeacher: false, request});
  assert.equal(teacherResolved.owned, false);
  assert.equal(studentResolved.owned, false);
  assert.notEqual(teacherResolved.controller, studentResolved.controller);

  const path = '/api/classes-data/lessons/lesson-1/comments?class_id=class-1';
  const loadedTeacher = await teacherResolved.controller.load(path);
  assert.equal(loadedTeacher.teacher_revision, 1);

  // Teacher post & reply execute through production wiring and update local cache.
  await teacherResolved.controller.request('/api/classes-data/lessons/lesson-1/teacher-comments', {
    method: 'POST',
    body: JSON.stringify({class_id: 'class-1', expected_revision: 1, comments: [{id: 'tc-1'}, {id: 'tc-2'}]})
  });
  assert.equal((await teacherResolved.controller.load(path, {local: true})).teacher_comments.length, 2);

  await teacherResolved.controller.request('/api/classes-data/lessons/lesson-1/student-comments/stu-1/replies', {
    method: 'POST',
    body: JSON.stringify({class_id: 'class-1', expected_teacher_revision: 0, replies: [{id: 'tr-1'}]})
  });
  assert.equal((await teacherResolved.controller.load(path, {local: true})).student_threads[0].replies[0].id, 'tr-1');

  // Student load & post execute independently through student controller.
  await studentResolved.controller.load(path);
  await studentResolved.controller.request('/api/classes-data/lessons/lesson-1/student-comments', {
    method: 'POST',
    body: JSON.stringify({class_id: 'class-1', expected_student_revision: 1, comments: [{id: 'sc-1'}, {id: 'sc-2'}]})
  });
  assert.equal(serverState.student_threads[0].student_revision, 2);

  // Account mismatch falls back to isolated owned controller instead of reusing user-1's controller.
  const otherAccount = resolveDiscussionCommentController({storage, userId: 'user-2', isTeacher: true, request});
  assert.equal(otherAccount.owned, true);
  assert.notEqual(otherAccount.controller, teacherResolved.controller);
  otherAccount.controller.close();

  // Switching storage user closes and clears cached controllers.
  storage.setUser(null);
  assert.equal(storage.commentControllers.size, 0);
  assert.ok(calls.some(c => c.method === 'POST' && c.path.includes('/replies')));
});

test('2. Written composer drafts: save, reload, restore, clear, attachment-only, account/student isolation, and video independence', () => {
  const webStorage = createMemoryWebStorage();
  const assignment = {id: 'assign-1', class_id: 'class-1', is_assignment: true, definition_revision: 'rev-1'};

  // Attachment-only draft persists and triggers unsaved-work detection.
  const attachmentNodes = [{type: 'attachment', id: 'attachment:att-1', name: 'rubric.pdf', size: 2048}];
  const studentIntent = {purpose: 'submission', parentId: null, studentId: null, videoInstanceId: null};
  const studentTarget = composerDraftTargetId(assignment, studentIntent, {isTeacher: false});
  const builtAttachment = buildComposerDraftPayload({
    read: {body: '', rich_text: attachmentNodes},
    selected: assignment,
    intent: studentIntent
  });
  assert.equal(hasUnsavedComposerDraft(builtAttachment.draft), true);
  saveComposerDraft(webStorage, 'stu-1', studentTarget, builtAttachment.draft, builtAttachment.replyTarget);

  const reloaded = loadComposerDraft(webStorage, 'stu-1', studentTarget);
  assert.deepEqual(reloaded.rich_text, attachmentNodes);
  assert.equal(reloaded.assignmentVersion, 'rev-1');

  // Version mismatch detection preserves draft content on restore.
  const restoredMismatch = restoreComposerDraftPayload(reloaded, {
    selected: {...assignment, definition_revision: 'rev-2'},
    intent: studentIntent
  });
  assert.equal(restoredMismatch.versionMismatch, true);
  assert.deepEqual(restoredMismatch.rich_text, attachmentNodes);

  // Video-only submission target is null so video acceptance cannot overwrite or clear written drafts.
  const videoIntent = {purpose: 'videoSubmission', parentId: null};
  assert.equal(composerDraftTargetId(assignment, videoIntent, {isTeacher: false}), null);
  assert.ok(loadComposerDraft(webStorage, 'stu-1', studentTarget));

  // Teacher reply draft for student A never leaks into student B's context.
  const feedbackA = {purpose: 'discussion', studentId: 'stu-a', parentId: 'sub-a', targetLabel: 'Alice'};
  const feedbackB = {purpose: 'discussion', studentId: 'stu-b', parentId: 'sub-b', targetLabel: 'Bob'};
  const targetA = composerDraftTargetId(assignment, feedbackA, {isTeacher: true});
  const targetB = composerDraftTargetId(assignment, feedbackB, {isTeacher: true});
  assert.notEqual(targetA, targetB);

  const payloadA = buildComposerDraftPayload({
    read: {body: 'Great clarity, Alice', rich_text: [{type: 'paragraph', children: [{text: 'Great clarity, Alice'}]}]},
    selected: assignment,
    intent: feedbackA
  });
  saveComposerDraft(webStorage, 'teacher-1', targetA, payloadA.draft, payloadA.replyTarget);
  assert.equal(loadComposerDraft(webStorage, 'teacher-1', targetB), null);
  assert.equal(loadComposerDraft(webStorage, 'teacher-2', targetA), null);
  assert.equal(loadComposerDraft(webStorage, 'teacher-1', targetA)?.replyTarget?.student_id, 'stu-a');

  // Timestamp units convert ms -> seconds on save and seconds -> ms on restore.
  const timedIntent = {purpose: 'discussion', videoInstanceId: 'vid-inst-1', parentId: null};
  const timedTarget = composerDraftTargetId({id: 'lesson-1', class_id: 'class-1'}, timedIntent, {isTeacher: false});
  const timedPayload = buildComposerDraftPayload({
    read: {body: 'Check handshape', rich_text: [{type: 'paragraph', children: [{text: 'Check handshape'}]}]},
    capturedMs: 12500,
    selected: {id: 'lesson-1', class_id: 'class-1'},
    intent: timedIntent
  });
  assert.equal(timedPayload.draft.timestamp, 12.5);
  assert.equal(timedPayload.draft.captured, true);
  saveComposerDraft(webStorage, 'stu-1', timedTarget, timedPayload.draft, timedPayload.replyTarget);
  const restoredTimed = restoreComposerDraftPayload(loadComposerDraft(webStorage, 'stu-1', timedTarget), {intent: timedIntent});
  assert.equal(restoredTimed.capturedMs, 12500);

  clearComposerDraft(webStorage, 'stu-1', studentTarget);
  assert.equal(loadComposerDraft(webStorage, 'stu-1', studentTarget), null);
});

test('3. Shared local-media: immediate local:<mediaId> playback while upload is indefinitely stalled, non-blocking readiness, and missed-notification recovery', async () => {
  const mediaStore = createControlledMediaStore();
  const events = createMockEventTarget();
  const blob = new Blob(['video-bytes'], {type: 'video/webm'});
  mediaStore.putMedia('user-1', {id: 'm-1', status: 'local', kind: 'submission'}, blob);
  mediaStore.putJob('user-1', {id: 'job-1', mediaId: 'm-1', status: 'uploading'});
  mediaStore.putMedia('user-1', {id: 'attachment:att-1', kind: 'attachment-upload', status: 'local', metadata: {attachment: {id: 'attachment:att-1'}}});

  // Unresolved network promises simulate indefinitely stalled upload and remote auth.
  const stalledUpload = new Promise(() => {});
  const stalledAuth = new Promise(() => {});

  const session = createMediaSession({
    userId: 'user-1',
    store: mediaStore,
    uploadManager: {
      enqueue: async () => ({id: 'job-1', mediaId: 'm-1', status: 'uploading'}),
      awaitSynced: () => stalledUpload,
      stop() {}
    },
    playbackManager: {
      acquireUrl: () => stalledAuth,
      destroy() {}
    }
  });

  // Local playback through local:<mediaId> resolves immediately without waiting for network.
  const localRef = toLocalMediaRef('m-1');
  assert.equal(isLocalMediaId(localRef), true);
  assert.equal(parseLocalMediaId(localRef), 'm-1');
  const lease = await session.acquireUrl(localRef);
  assert.equal(lease.local, true);
  assert.equal(typeof lease.url, 'string');

  const fakeVideo = {
    dataset: {},
    src: '',
    attrs: new Map(),
    setAttribute(k, v) { this.attrs.set(k, v); },
    removeAttribute(k) { this.attrs.delete(k); },
    classList: {add() {}, remove() {}},
    load() {}
  };
  await bindMediaPlayer(fakeVideo, localRef, {session, deferDownload: true});
  assert.equal(fakeVideo.dataset.mediaAssetId, localRef);
  assert.ok(fakeVideo.src.startsWith('blob:'));
  lease.release();

  // Canonical Studio record with both local video (assetId) and pending rich-text attachment.
  const doc = {
    comments: [{
      id: 'c-1',
      content: {
        richText: [{type: 'attachment', id: 'attachment:att-1', name: 'notes.pdf', size: 100}],
        videos: [{instanceId: 'vi-1', assetId: localRef}]
      }
    }]
  };
  const refs = collectLocalMediaRefs(doc);
  assert.deepEqual([...refs.localVideos], [localRef]);
  assert.deepEqual([...refs.attachments], ['attachment:att-1']);

  // Foreground readiness check (wait: false) returns immediately while upload is indefinitely stalled.
  const resolver = createPendingMediaResolver({session, owner: 'user-1', eventTarget: events});
  const before = await resolver(doc, {wait: false});
  assert.equal(before.ready, false);
  assert.deepEqual(before.pendingVideos, [localRef]);
  assert.deepEqual(before.pendingAttachments, ['attachment:att-1']);

  // Simulate background completion WITHOUT firing any live notification (missed notification / reload).
  mediaStore.putJob('user-1', {
    id: 'job-1',
    mediaId: 'm-1',
    status: 'synced',
    stage: 'media_committed',
    outcome: {committed_receipt: {asset_id: 'asset-srv-1', workflow_id: 'wf-1', workflow_generation: 1, status: 'committed'}}
  });
  mediaStore.putMedia('user-1', {id: 'attachment:att-1', kind: 'download', status: 'synced', metadata: {attachment: {id: 'attachment:att-1'}}});

  assert.equal(extractConfirmedAssetId(await mediaStore.listJobs('user-1').then(rows => rows[0])), 'asset-srv-1');

  const receivedEvents = [];
  const syncSub = subscribePendingMediaSync({
    session,
    owner: 'user-1',
    eventTarget: events,
    onEvent: detail => receivedEvents.push(detail)
  });
  events.dispatchEvent(new CustomEvent(MEDIA_SYNC_EVENTS.VIDEO_SYNCED, {
    detail: {accountId: 'user-1', localId: localRef, assetId: 'asset-srv-1'}
  }));
  assert.equal(receivedEvents.length, 1);
  assert.equal(receivedEvents[0].type, MEDIA_SYNC_EVENTS.VIDEO_SYNCED);
  const recovered = await syncSub.reconcile(doc);
  assert.equal(recovered.ready, true);
  assert.equal(recovered.changed, true);
  assert.equal(recovered.entry.comments[0].content.videos[0].assetId, 'asset-srv-1');
  syncSub.unsubscribe();

  // Existing Library media resolver (asset_id) remains intact.
  const libraryResolver = createLibraryMediaResolver({storage: {mediaSession: session, user: {id: 'user-1'}}});
  const libEntry = {id: 'lib-1', asset_id: localRef, description: {rich_text: [{type: 'attachment', id: 'attachment:att-1'}]}};
  const libResolved = await libraryResolver(libEntry, {wait: false});
  assert.equal(libResolved.ready, true);
  assert.equal(libResolved.changed, true);
  assert.equal(libResolved.entry.asset_id, 'asset-srv-1');

  // rewriteLocalVideoIds handles both asset_id and assetId.
  const rewritten = rewriteLocalVideoIds({asset_id: localRef, nested: {assetId: localRef}}, new Map([[localRef, 'asset-srv-1']]));
  assert.equal(rewritten.asset_id, 'asset-srv-1');
  assert.equal(rewritten.nested.assetId, 'asset-srv-1');

  session.dispose();
});

test('4. Existing #673 conflict protections in student-response-store remain intact', async () => {
  const mem = createMemoryClassStorage();
  const requests = [];
  let offline = true;
  const store = createStudentResponseStore({
    accountId: 'stu-1',
    storage: mem,
    channelFactory: null,
    transport: {
      async readRevisions() { return []; },
      async readResponse() {
        return {
          assignment_id: 'assign-1',
          class_id: 'class-1',
          student_revision: 1,
          last_student_request_id: 'other-device-req',
          submitted_data: {schemaVersion: 2, comments: []}
        };
      },
      async markStarted() { return null; },
      async saveResponse(assignmentId, payload) {
        if (offline) throw new TypeError('Failed to fetch');
        requests.push({assignmentId, payload});
        throw Object.assign(new Error('Revision conflict'), {status: 409, code: 'REVISION_CONFLICT'});
      }
    }
  });

  const comment = {
    id: 'c-written-1',
    owner: {scope: 'assignment', classId: 'class-1', itemId: 'assign-1', studentId: 'stu-1'},
    authorId: 'stu-1',
    authorRole: 'student',
    purpose: 'writtenSubmission',
    content: {richText: [{type: 'paragraph', children: [{text: 'Offline answer'}]}], videos: []},
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: 1000,
    updatedAt: 1000
  };

  const queued = await store.appendSubmissionComment({
    assignment_id: 'assign-1',
    class_id: 'class-1',
    assignment_version: 'v1',
    comment,
    expected_student_revision: 0,
    client_request_id: 'req-673-1'
  });
  assert.equal(queued.queued, true);

  offline = false;
  await store.sync();

  const all = await mem.readAll();
  const saved = all.classes['assign-1'];
  assert.equal(requests[0].payload.expected_student_revision, 0);
  assert.equal(saved.review.length, 1);
  assert.equal(saved.review[0].client_request_id, 'req-673-1');
  assert.equal(saved.review[0].error.status, 409);
  store.close();
});
