import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAddInstructionPatch,
  buildDeleteInstructionPatch,
  buildEditInstructionPatch,
  buildReplaceVideoPatch,
  canDeleteInstruction,
  canEditInstruction,
  canReplaceInstructionVideo,
  finalizeAuthoringVideoJob,
  formatAuthoringTimestamp,
  isAuthoringVideoFile
} from '../../web/studio-authoring-mutations.js';
import {createAuthoringMediaClient} from '../../web/studio-authoring-media.js';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {createClassStore, createMemoryClassStorage, teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {supportsEmbeddedClassesAuthoring} from '../../web/classes-data/classes-authoring-source.js';
import {authoringItemInstructions} from '../../web/studio-authoring-instructions.js';
import {mountAuthoring} from '../../web/studio-authoring.js';

test('Instruction mutation builders support add, edit, delete, video replacement, timestamps and idempotent retry', () => {
  assert.equal(formatAuthoringTimestamp(0), '00:00');
  assert.equal(formatAuthoringTimestamp(125.8), '02:05');
  assert.equal(formatAuthoringTimestamp(-1), '');
  assert.equal(formatAuthoringTimestamp(null), '');
  assert.equal(isAuthoringVideoFile({type: 'video/webm', name: 'a.bin'}), true);
  assert.equal(isAuthoringVideoFile({type: '', name: 'clip.mp4'}), true);
  assert.equal(isAuthoringVideoFile({type: 'image/png', name: 'pic.png'}), false);
  assert.equal(isAuthoringVideoFile(null), false);

  assert.equal(supportsEmbeddedClassesAuthoring({kind: 'lesson'}), true);
  assert.equal(supportsEmbeddedClassesAuthoring({kind: 'assignment'}), true);
  assert.equal(supportsEmbeddedClassesAuthoring({kind: 'unit'}), false);

  const item = {
    id: 'lesson-1',
    type: 'lesson',
    asset_id: 'prompt-vid-1',
    description: 'Intro',
    comments: []
  };

  // Add text instruction with timestamp and rich text.
  const added = buildAddInstructionPatch(item, {
    id: 'inst-1',
    body: 'Watch the handshape.',
    rich_text: [{type: 'p', children: [{type: 'text', text: 'Watch the handshape.'}]}],
    timestamp: 42,
    parent_comment_id: 'vid-parent'
  }, {now: 1000});
  assert.equal(added.unchanged, false);
  assert.equal(added.comment.timestamp, 42);
  assert.equal(added.comment.parent_comment_id, 'vid-parent');
  assert.equal(added.comment.comment_kind, 'text');
  item.comments = added.patch.comments;

  // Idempotent retry with the same ID returns unchanged without duplicating.
  const retryAdd = buildAddInstructionPatch(item, {id: 'inst-1', body: 'Watch the handshape.'});
  assert.equal(retryAdd.unchanged, true);
  assert.equal(retryAdd.patch, null);

  // Reject missing ID or blank content.
  assert.throws(() => buildAddInstructionPatch(item, {id: '', body: 'Hi'}), /ID is required/);
  assert.throws(() => buildAddInstructionPatch(item, {id: 'inst-2', body: '   '}), /Enter instruction text/);

  // Edit preserves timestamp, parent_comment_id, created_at, and identity.
  const edited = buildEditInstructionPatch(item, 'inst-1', {
    body: 'Watch the handshape closely.',
    rich_text: [{type: 'p', children: [{type: 'text', text: 'Watch the handshape closely.'}]}]
  });
  assert.equal(edited.unchanged, false);
  assert.equal(edited.comment.timestamp, 42);
  assert.equal(edited.comment.parent_comment_id, 'vid-parent');
  assert.equal(edited.comment.created_at, 1000);
  item.comments = edited.patch.comments;

  // Unchanged edit returns unchanged: true.
  const noopEdit = buildEditInstructionPatch(item, 'inst-1', {
    body: 'Watch the handshape closely.',
    rich_text: [{type: 'p', children: [{type: 'text', text: 'Watch the handshape closely.'}]}]
  });
  assert.equal(noopEdit.unchanged, true);

  // Prompt and quiz checkpoints cannot be edited or deleted as regular instructions.
  assert.equal(canEditInstruction({id: '__prompt__', is_prompt: true}), false);
  assert.equal(canEditInstruction({id: 'q1', comment_kind: 'question'}), false);
  assert.equal(canEditInstruction({id: 'inst-1', is_prompt: false}), true);
  assert.equal(canDeleteInstruction({id: 'inst-1', is_prompt: false}, {canDelete: false}), false);
  assert.equal(canReplaceInstructionVideo({id: '__prompt__', is_prompt: true, asset_id: 'prompt-vid-1'}), true);
  assert.equal(canReplaceInstructionVideo({id: 'inst-1', asset_id: null}), false);

  assert.throws(() => buildEditInstructionPatch(item, '__prompt__', {body: 'x'}), /Opening prompt/);
  assert.throws(() => buildEditInstructionPatch(item, 'missing', {body: 'x'}), /not found/);
  assert.throws(() => buildDeleteInstructionPatch(item, 'inst-1', {canDelete: false}), /permission/i);
  assert.throws(() => buildDeleteInstructionPatch(item, '__prompt__'), /Opening prompts/);

  // Add video instruction and replace video preserving video_replaced_at and timestamp.
  const addedVideo = buildAddInstructionPatch(item, {id: 'vid-1', asset_id: 'asset-a', timestamp: 15}, {now: 2000});
  item.comments = addedVideo.patch.comments;
  const projected = authoringItemInstructions(item);
  assert.equal(projected.find(c => c.id === 'vid-1').timestamp, 15);

  const replaced = buildReplaceVideoPatch(item, 'vid-1', {assetId: 'asset-b', now: 3000});
  assert.equal(replaced.unchanged, false);
  assert.equal(replaced.comment.asset_id, 'asset-b');
  assert.equal(replaced.comment.video_replaced_at, 3000);
  assert.equal(replaced.comment.timestamp, 15);
  item.comments = replaced.patch.comments;

  assert.equal(buildReplaceVideoPatch(item, 'vid-1', {assetId: 'asset-b'}).unchanged, true);
  const promptReplaced = buildReplaceVideoPatch(item, '__prompt__', {assetId: 'prompt-vid-2', now: 4000});
  assert.deepEqual(promptReplaced.patch, {asset_id: 'prompt-vid-2'});
  assert.equal(buildReplaceVideoPatch(item, '__prompt__', {assetId: 'prompt-vid-1'}).unchanged, true);
  assert.throws(() => buildReplaceVideoPatch(item, 'vid-1', {assetId: ''}), /asset ID is required/);
  assert.throws(() => buildReplaceVideoPatch(item, 'missing', {assetId: 'asset-c'}), /not found/);

  // Quiz comment guard.
  item.comments.push({id: 'q-1', comment_kind: 'question', body: 'Quiz?', asset_id: 'asset-q'});
  assert.throws(() => buildEditInstructionPatch(item, 'q-1', {body: 'Edited'}), /Quiz checkpoints/);
  assert.throws(() => buildReplaceVideoPatch(item, 'q-1', {assetId: 'asset-q2'}), /Quiz checkpoints/);
  assert.throws(() => buildDeleteInstructionPatch(item, 'q-1'), /Quiz checkpoints/);

  // Delete permitted study comment.
  const deleted = buildDeleteInstructionPatch(item, 'inst-1', {canDelete: true});
  assert.equal(deleted.patch.comments.some(c => c.id === 'inst-1'), false);
  assert.equal(deleted.patch.comments.some(c => c.id === 'vid-1'), true);
});

test('Durable offline media references, failed uploads, idempotent retry, and zero Evaluation services at storage boundary', async () => {
  const blobs = new Map();
  const jobs = new Map();
  let failNextSync = true;
  let released = 0;
  let invalidated = [];
  let savedAttachments = 0;
  let attachmentsStopped = 0;
  let playerBound = [];
  let playerCleared = 0;

  const fakeSession = {
    ready: Promise.resolve(),
    queueAvailable: true,
    store: {
      async getMedia(id) { return blobs.has(id) ? {id, kind: 'attachment-upload', status: 'queued'} : null; },
      async readBlob(id) { return blobs.get(id) || null; }
    },
    async enqueue(blob, details) {
      const mediaId = 'media-' + (jobs.size + 1);
      const jobId = 'job-' + (jobs.size + 1);
      blobs.set(mediaId, blob);
      jobs.set(jobId, {id: jobId, mediaId, status: 'queued', details});
      return {pending: true, job_id: jobId, job: {id: jobId, mediaId}};
    },
    async awaitSynced(jobId) {
      const job = jobs.get(jobId);
      if (!job) throw new Error('Job discarded');
      if (failNextSync) {
        job.status = 'failed';
        throw new Error('Offline: upload waiting for network');
      }
      job.status = 'synced';
      return {asset_id: 'server-asset-' + job.mediaId};
    },
    async retry(jobId) {
      failNextSync = false;
      const job = jobs.get(jobId);
      job.status = 'retrying';
      return job;
    },
    async discard(jobId) {
      jobs.delete(jobId);
    },
    invalidateAsset(id) { invalidated.push(id); },
    describeAsset(id) { return {assetId: id, version: id}; },
    release() { released++; }
  };

  const client = createAuthoringMediaClient({
    accountId: 'teacher-1',
    mediaSession: fakeSession,
    attachmentUploads: {
      start() {},
      stop() { attachmentsStopped++; },
      async save(file) {
        savedAttachments++;
        const id = 'attachment:11111111-1111-1111-1111-111111111111';
        blobs.set(id, file);
        return {type: 'attachment', id, name: file.name, size: file.size, created_at: 1};
      }
    },
    fetchImpl: async url => {
      if (url.includes('forbidden')) return {ok: false, status: 403, async json() { return {}; }};
      if (url.includes('offline')) return {ok: false, status: 503, async json() { return {}; }};
      return {ok: true, status: 200, async json() { return {allowed: true}; }};
    },
    bindPlayerImpl: async (el, id, opts) => {
      const lease = opts.fallback ? await opts.fallback(id) : null;
      playerBound.push({el, id, url: lease?.url || null});
      lease?.release?.();
      return {clear() { playerCleared++; }};
    },
    clearPlayerImpl: () => { playerCleared++; }
  });

  // No Evaluation or student submission stores exist on the authoring media client.
  assert.equal('studentClassStore' in client, false);
  assert.equal('studentResponseStore' in client, false);
  assert.equal('teacherClassStore' in client, false);
  assert.equal('lifecycle' in client, false);

  // Set up real Classes adapter to verify parent save boundary & offline durability.
  let isOnline = true;
  const course = {
    id: 'class-1',
    title: 'ASL 1',
    publication_state: 'published',
    units: [{id: 'unit-1', title: 'Unit 1', publication_state: 'published', items: [{id: 'lesson-1', type: 'lesson', title: 'Lesson 1', publication_state: 'draft', comments: []}]}]
  };
  const namespace = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const store = createClassStore(namespace, {storage: createMemoryClassStorage()});
  let serverSaves = 0;
  const adapter = createClassesAdapter({
    namespace,
    store,
    gate: {async acquire() { return true; }, release() {}, snapshot() { return {active: true}; }},
    online: () => isOnline,
    autosave: true,
    prepareSave: record => ({class_id: record.class_id, base_revision: record.revision, save_id: crypto.randomUUID(), action: 'save', active: 1, teacher_bytes: new Uint8Array([1]), student_bytes: null}),
    transport: {
      readRevisions: async () => [{class_id: 'class-1', revision: 1, active: 1, student_revision: 0}],
      readClass: async () => ({class_id: 'class-1', revision: 1, active: 1, student_revision: 0, course: structuredClone(course)}),
      commitClass: async req => { serverSaves++; return {revision: (req.base_revision ?? 1) + 1, active: 1, student_revision: 0, accepted_at: Date.now()}; }
    }
  });
  await adapter.load();
  isOnline = false;

  const target = {accountId: 'teacher-1', kind: 'lesson', classId: 'class-1', unitId: 'unit-1', itemId: 'lesson-1'};
  const getItem = () => adapter.librarySource('class-1').units[0].items[0];
  const savePatch = async (patch, {active}) => (await adapter.patchInstructionalContent(target, patch, {isActive: active})).item;

  // Stage durable local video reference while offline.
  const videoBlob = new Blob(['video-bytes'], {type: 'video/webm'});
  videoBlob.name = 'signs.webm';
  const staged = await client.saveVideo(videoBlob, {kind: 'reference', filename: 'signs.webm'});
  assert.match(staged.id, /^local:media-/);
  assert.ok(staged.job_id);

  // Local asset playback binds cleanly via localPlaybackLease and revokes URL.
  await client.bindPlayer({tagName: 'VIDEO'}, staged.id);
  assert.equal(playerBound.length, 1);
  assert.equal(playerBound[0].id, staged.id);
  assert.match(playerBound[0].url, /^blob:/);

  // First finalize fails because upload is offline/failed; durable job remains.
  const job = {jobId: staged.job_id, localAssetId: staged.id, commentId: 'video-inst-1', mode: 'add', timestamp: 9, parentCommentId: null, body: ''};
  await assert.rejects(() => finalizeAuthoringVideoJob(job, {media: client, getItem, savePatch}), /Offline/);
  assert.equal(getItem().comments.length, 0);

  // Retry succeeds and commits through Classes adapter; second retry is idempotent (no duplicate).
  await client.retryVideo(job.jobId);
  const first = await finalizeAuthoringVideoJob(job, {media: client, getItem, savePatch, now: () => 5000});
  assert.equal(first.aborted, false);
  assert.equal(first.unchanged, false);
  assert.equal(first.assetId, 'server-asset-media-1');
  assert.equal(getItem().comments.length, 1);
  assert.equal(getItem().comments[0].id, 'video-inst-1');
  assert.equal(getItem().comments[0].timestamp, 9);
  assert.equal(serverSaves, 0, 'Offline commit persists durably in IndexedDB without network save');

  const second = await finalizeAuthoringVideoJob(job, {media: client, getItem, savePatch});
  assert.equal(second.unchanged, true);
  assert.equal(getItem().comments.length, 1, 'Idempotent retry must not duplicate instruction');

  // Stale callback after exit is ignored.
  const aborted = await finalizeAuthoringVideoJob(job, {media: client, getItem, savePatch, active: () => false});
  assert.equal(aborted.aborted, true);

  // Attachment upload, local blob read, and media authorization checks.
  const attFile = new Blob(['pdf-bytes'], {type: 'application/pdf'});
  attFile.name = 'notes.pdf';
  const attNode = await client.saveAttachment(attFile);
  assert.equal(savedAttachments, 1);
  const loadedBlob = await client.attachmentBlob(attNode);
  assert.equal(loadedBlob.size, attFile.size);

  assert.deepEqual(await client.authorizeMedia('asset-ok'), {allowed: true});
  await assert.rejects(() => client.authorizeMedia('asset-forbidden'), /no longer available/);
  assert.deepEqual(invalidated, ['asset-forbidden']);
  await assert.rejects(() => client.authorizeMedia('attachment:offline'), /Retry when connected/);

  // Discard and dispose preserve clean teardown.
  await client.discardVideo(staged.job_id);
  assert.equal(jobs.has(staged.job_id), false);
  client.clearPlayer({});
  assert.ok(playerCleared >= 1);
  client.dispose();
  assert.equal(released, 1);
  assert.equal(attachmentsStopped, 1);
  await assert.rejects(() => client.saveVideo(videoBlob), /Account changed/);
  adapter.close();
});

function makeFakeEditorDom() {
  const controls = new Map();
  const makeNode = () => {
    const node = Object.assign(new EventTarget(), {
      hidden: false,
      disabled: false,
      textContent: '',
      value: '',
      files: [],
      currentTime: 0,
      dataset: {},
      children: [],
      attrs: {},
      focus() {},
      click() { this.dispatchEvent(new Event('click')); },
      pause() {},
      load() {},
      setAttribute(k, v) { this.attrs[k] = v; },
      removeAttribute(k) { delete this.attrs[k]; },
      replaceChildren(...items) { this.children = items; },
      append(...items) { this.children.push(...items); },
      closest() { return {classList: {toggle() {}}}; },
      classList: {toggle() {}, add() {}, remove() {}}
    });
    return node;
  };
  const list = Object.assign(makeNode(), {
    rows: [],
    replaceChildren() { this.rows = []; },
    append(row) { this.rows.push(row); },
    querySelectorAll() { return this.rows.map(r => r.button); }
  });
  const pendingList = Object.assign(makeNode(), {
    rows: [],
    replaceChildren() { this.rows = []; },
    append(row) { this.rows.push(row); }
  });
  const rowTemplate = {
    content: {
      cloneNode() {
        const button = makeNode(), body = makeNode();
        return {button, body, querySelector(sel) { return sel.includes('-select') ? button : body; }};
      }
    }
  };
  const pendingTemplate = {
    content: {
      cloneNode() {
        const label = makeNode(), status = makeNode(), retry = makeNode(), cancel = makeNode();
        return {
          label, status, retry, cancel,
          querySelector(sel) {
            if (sel.includes('-label')) return label;
            if (sel.includes('-status')) return status;
            if (sel.includes('-retry')) return retry;
            return cancel;
          }
        };
      }
    }
  };
  const root = {
    hidden: true,
    inert: true,
    querySelector(sel) {
      if (sel === '[data-authoring-list]') return list;
      if (sel === '[data-authoring-row]') return rowTemplate;
      if (sel === '[data-authoring-pending-list]') return pendingList;
      if (sel === '[data-authoring-pending-row]') return pendingTemplate;
      if (!controls.has(sel)) controls.set(sel, makeNode());
      return controls.get(sel);
    }
  };
  return {root, list, pendingList, field: name => root.querySelector('[data-authoring-' + name + ']')};
}

test('mountAuthoring with editor exercises selection, CRUD, timestamps, recording, uploads, Back guards and disposal', async () => {
  const {root, list, pendingList, field} = makeFakeEditorDom();
  let item = {
    id: 'lesson-1',
    type: 'lesson',
    title: 'Lesson 1',
    asset_id: 'prompt-asset',
    description: 'Prompt text',
    comments: [
      {id: 'vid-1', asset_id: 'asset-v1', body: 'Intro clip', timestamp: 12, comment_kind: 'video'}
    ]
  };
  let failSave = false;
  let failUpload = true;
  let discarded = [];
  let retried = [];
  let boundPlayers = [];
  let clearedPlayers = 0;
  let recordCalls = 0;
  let closeRecorder = null;
  let lastPreview = null;

  const media = {
    user: {id: 'teacher-1'},
    mediaSession: null,
    async saveVideo(file) { return {id: 'local:m1', job_id: 'job-1', local: true, file}; },
    async awaitVideoSynced() {
      if (failUpload) throw new Error('Upload failed offline');
      return {asset_id: 'asset-uploaded'};
    },
    async retryVideo(jobId) { retried.push(jobId); failUpload = false; },
    async discardVideo(jobId) { discarded.push(jobId); },
    async bindPlayer(el, assetId) { boundPlayers.push(assetId); el.src = 'blob:' + assetId; },
    clearPlayer() { clearedPlayers++; }
  };

  let editorState = {body: '', rich_text: []};
  let editorValid = true;
  let editorOnChange = null;
  const createEditor = ({onChange}) => {
    editorOnChange = onChange;
    return {
      element: {tagName: 'DIV'},
      editor: {focus() {}},
      read() { return structuredClone(editorState); },
      isValid() { return editorValid; },
      hasPending() { return false; },
      set(v) { editorState = {body: v?.body || '', rich_text: v?.rich_text || []}; },
      setDisabled() {}
    };
  };

  let exited = 0;
  const session = await mountAuthoring(root, {
    source: {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'lesson-1'},
    canEdit: () => true,
    locks: {request: (name, opts, grant) => grant({name})},
    backLabel: '← Back to Classes',
    breadcrumb: 'Class / Unit / Lesson 1',
    item,
    actions: {back: () => { exited++; session.dispose(); }},
    editor: {
      getItem: () => item,
      savePatch: async patch => {
        if (failSave) throw new Error('Save conflict');
        if (patch.comments) item = {...item, comments: structuredClone(patch.comments)};
        if (patch.asset_id !== undefined) item = {...item, asset_id: patch.asset_id};
        return item;
      },
      media,
      canDelete: () => true,
      createEditor,
      renderRichText: (container, entry) => { container.textContent = entry.body || ''; },
      recordVideo: opts => {
        recordCalls++;
        closeRecorder = opts.onClose;
        return Promise.resolve();
      },
      openVideoPreview: opts => {
        lastPreview = Object.assign(new EventTarget(), {
          open: true,
          opts,
          close() { this.open = false; this.dispatchEvent(new Event('close')); }
        });
        return lastPreview;
      }
    }
  });

  // 1. Select video instruction -> binds player; set currentTime and open Add instructions with timestamp.
  list.rows[1].button.click();
  assert.deepEqual(boundPlayers, ['asset-v1']);
  field('player').currentTime = 25;
  field('text').click();
  assert.match(field('editor-timestamp').textContent, /00:25/);
  field('clear-timestamp').click();
  assert.equal(field('editor-timestamp').hidden, true);

  // 2. Dirty draft blocks Back; invalid editor shows error; save failure shows Retry; retry succeeds.
  editorState = {body: 'New guidance', rich_text: [{type: 'p', children: [{type: 'text', text: 'New guidance'}]}]};
  editorOnChange();
  field('back').click();
  assert.equal(exited, 0);
  assert.match(field('status').textContent, /Save or discard/);

  editorValid = false;
  field('save').click();
  await Promise.resolve();
  assert.match(field('error').textContent, /Finish inserting/);
  editorValid = true;

  failSave = true;
  field('save').click();
  await new Promise(r => setTimeout(r, 5));
  assert.equal(field('retry').hidden, false);
  failSave = false;
  field('retry').click();
  await new Promise(r => setTimeout(r, 5));
  assert.equal(item.comments.length, 2);

  // 3. Edit + Cancel, then Edit + Save, then Delete.
  field('edit').click();
  editorState = {body: 'Edited text', rich_text: [{type: 'p', children: [{type: 'text', text: 'Edited text'}]}]};
  field('cancel').click();
  assert.equal(item.comments[1].body, 'New guidance');

  field('edit').click();
  editorState = {body: 'Edited text', rich_text: [{type: 'p', children: [{type: 'text', text: 'Edited text'}]}]};
  field('save').click();
  await new Promise(r => setTimeout(r, 5));
  assert.equal(item.comments[1].body, 'Edited text');

  field('delete').click();
  await new Promise(r => setTimeout(r, 5));
  assert.equal(item.comments.length, 1);

  // 4. Recording blocks Back until closed.
  field('record').click();
  assert.equal(recordCalls, 1);
  field('back').click();
  assert.equal(exited, 0);
  assert.match(field('status').textContent, /recording/);
  closeRecorder();

  // 5. Upload non-video shows error; valid video opens preview, Use stages job -> fails -> Retry succeeds!
  const fileInput = field('file');
  fileInput.files = [{name: 'doc.pdf', type: 'application/pdf'}];
  fileInput.dispatchEvent(new Event('change'));
  assert.match(field('error').textContent, /Choose a video/);

  field('upload').click();
  fileInput.files = [{name: 'clip.webm', type: 'video/webm'}];
  fileInput.dispatchEvent(new Event('change'));
  assert.ok(lastPreview?.open);
  await lastPreview.opts.onUse();
  lastPreview.close();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(pendingList.rows.length, 1);
  assert.equal(pendingList.rows[0].retry.hidden, false);

  pendingList.rows[0].retry.click();
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(retried, ['job-1']);
  assert.equal(item.comments.length, 2);
  assert.equal(pendingList.rows.length, 0);

  // 6. Replace video + Cancel pending upload.
  failUpload = true;
  field('replace-video').click();
  fileInput.files = [{name: 'replacement.webm', type: 'video/webm'}];
  fileInput.dispatchEvent(new Event('change'));
  await lastPreview.opts.onUse();
  lastPreview.close();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(pendingList.rows.length, 1);
  pendingList.rows[0].cancel.click();
  await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(discarded, ['job-1']);

  // 7. Orderly Back now succeeds and releases player.
  field('back').click();
  assert.equal(exited, 1);
  assert.ok(clearedPlayers >= 1);
});

test('createAuthoringMediaClient guards missing account, unavailable queue, invalid attachment, and fallback playback', async () => {
  assert.throws(() => createAuthoringMediaClient({accountId: ''}), /authenticated account/);
  const remoteBound = [];
  const resolvedRemote = new Blob(['remote-pdf'], {type: 'application/pdf'});
  const client = createAuthoringMediaClient({
    accountId: 'u1',
    createSession: opts => {
      assert.equal(opts.userId, 'u1');
      assert.equal(opts.protocolVersion, 2);
      return {
        ready: Promise.resolve(),
        queueAvailable: false,
        store: {async getMedia() { return null; }, async readBlob() { return null; }},
        playbackManager: {async resolveBlob() { return resolvedRemote; }},
        describeAsset: id => ({assetId: id, version: id}),
        snapshot: () => ({error: 'Queue offline'}),
        release() {}
      };
    },
    createAttachments: () => ({start() {}, stop() {}}),
    bindPlayerImpl: async (el, id) => { remoteBound.push(id); return {clear() {}}; },
    inspectVideo: async (blob, fn) => {
      if (blob.size === 0) return fn({input: {}, track: null});
      return fn({input: {computeDuration: async () => 5}, track: {getDisplayWidth: async () => 640, getDisplayHeight: async () => 480}});
    }
  });
  assert.deepEqual(await client.inspectUploadMetadata(new Blob(['vid'])), {duration: 5, width: 640, height: 480});
  await assert.rejects(() => client.inspectUploadMetadata(new Blob([])), /video track/);
  await assert.rejects(() => client.saveVideo(new Blob(['x'])), /Queue offline/);
  await assert.rejects(() => client.attachmentBlob({bad: true}), /Invalid attachment/);
  const remoteBlob = await client.attachmentBlob({type: 'attachment', id: 'attachment:22222222-2222-2222-2222-222222222222', name: 'guide.pdf', size: 10, created_at: 1});
  assert.equal(remoteBlob, resolvedRemote);
  await assert.rejects(() => client.localPlaybackLease('local:missing'), /Local video is no longer available/);
  await client.bindPlayer({tagName: 'VIDEO'}, 'remote-asset-1');
  assert.deepEqual(remoteBound, ['remote-asset-1']);
  client.mediaSession.store = null;
  await assert.rejects(() => client.attachmentBlob({type: 'attachment', id: 'attachment:22222222-2222-2222-2222-222222222222', name: 'guide.pdf', size: 10, created_at: 1}), /Sign in to download/);
  await assert.rejects(() => client.localPlaybackLease('local:missing'), /Local video storage is unavailable/);
  client.dispose();
  client.dispose();
  await assert.rejects(() => client.authorizeMedia('a1'), /Account changed/);
  await assert.rejects(() => client.awaitVideoSynced('j1'), /Account changed/);
  await assert.rejects(() => client.retryVideo('j1'), /Account changed/);
  await assert.rejects(() => client.discardVideo('j1'), /Account changed/);
  await assert.rejects(() => client.saveAttachment(new Blob(['a'])), /Account changed/);
  assert.equal(await client.bindPlayer({}, 'remote-asset-1'), null);
});
