import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeIndexedDB} from '../helpers/fake-indexeddb.js';
import {createBrowserMediaStore} from '../../web/browser-media-store.js';
import {studioMediaIntents} from '../../web/studio-media-intents.js';
import {
  time,
  updateStudioPlayback,
  updateStudioTimeline,
  bindStudioTransport,
  appendStudioMarkers
} from '../../web/studio-transport.js';
import {mountAuthoring, isAuthoringLocked} from '../../web/studio-authoring.js';
import {composerModeLabels} from '../../web/studio-composer-labels.js';
import {
  canDeleteInstruction,
  canEditInstruction,
  canReplaceInstructionVideo,
  canAuthorVideoCheckpoint,
  canEditQuizCheckpoint,
  canDeleteQuizCheckpoint,
  buildAddCheckpointPatch,
  buildEditCheckpointPatch,
  buildDeleteCheckpointPatch,
  buildAddInstructionPatch,
  buildEditInstructionPatch,
  buildReplaceVideoPatch,
  buildDeleteInstructionPatch,
  finalizeAuthoringVideoJob
} from '../../web/studio-authoring-mutations.js';
import {
  parseQuestionChoices,
  syncQuestionChoicesSelect,
  buildCheckpointQuestionPayload,
  bindQuestionCheckpointControls,
  buildQuizAssessmentPatch,
  bindAssessmentQuizPanel
} from '../../web/studio-question-controls.js';

class FakeElement extends EventTarget {
  constructor(tag = 'div') {
    super();
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.fields = new Map();
    this.attrs = new Map();
    this.dataset = {};
    this.style = {};
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.inert = false;
    this.onclick = null;
    this.ondblclick = null;
    this.oninput = null;
  }
  get options() { return this.children; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, val) { this.attrs.set(name, String(val)); }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  removeAttribute(name) { this.attrs.delete(name); }
  focus() { this.focused = true; }
  click() { this.onclick?.(); this.dispatchEvent(new Event('click')); }
  querySelector(sel) {
    if (!this.fields.has(sel)) this.fields.set(sel, new FakeElement(sel));
    return this.fields.get(sel);
  }
  querySelectorAll(sel) {
    if (sel === 'button') return this.children.flatMap(c => [...(c.tagName === 'BUTTON' ? [c] : []), ...c.querySelectorAll(sel)]);
    return [];
  }
}

test('studioMediaIntents persists studioIntent in acceptMedia, resolves, completes, and handles missing journal', async t => {
  const prevIndexedDB = globalThis.indexedDB;
  const fakeDb = new FakeIndexedDB();
  globalThis.indexedDB = fakeDb;
  t.after(() => {
    if (prevIndexedDB === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = prevIndexedDB;
  });

  const store = createBrowserMediaStore({indexedDB: fakeDb, accountId: 'teacher-1'});
  const plainLocal = await store.saveLocal({blob: new Blob(['plain'], {type: 'video/webm'}), owner: 'teacher-1'});
  const plainReceipt = await store.acceptMedia({
    mediaId: plainLocal.media.id,
    target: {accountId: 'teacher-1', kind: 'assignment', id: 'a-1'},
    destination: {kind: 'reference', filename: 'plain.webm'},
    mutation: {client_request_id: 'req-plain', attachment_token: 'tok-plain', filename: 'plain.webm'}
  });
  const plainDraft = await store.getDraft({accountId: 'teacher-1', kind: 'assignment', id: 'a-1'}, 'teacher-1');
  assert.equal(plainDraft.attachments['tok-plain'].studioIntent, undefined);
  assert.equal(plainReceipt.jobId, 'req-plain');

  let syncedResult = {asset_id: 'srv-asset-99'};
  const retried = [];
  const session = {
    userId: 'teacher-1',
    ready: Promise.resolve(),
    submissionJournal: store,
    async saveLocal({blob, context}) {
      return store.saveLocal({blob, owner: 'teacher-1', metadata: context});
    },
    acceptMedia: payload => store.acceptMedia({...payload, owner: 'teacher-1'}),
    retry: async jobId => { retried.push(jobId); },
    awaitSynced: async () => syncedResult
  };

  const intents = studioMediaIntents(session, ['feedback', 'k-1']);
  assert.deepEqual(await intents.state(), {});
  assert.deepEqual(await intents.pending(), []);

  const file = new File([new Uint8Array([1, 2, 3, 4])], 'clip.webm', {type: 'video/webm'});
  const queued = await intents.enqueue(file, {title: 'Student A', target: {id: 'f-1'}});
  assert.equal(queued.studioIntent.title, 'Student A');
  // Re-enqueueing same File object reuses the WeakMap candidate (idempotent).
  const queuedAgain = await intents.enqueue(file, {title: 'Ignored'});
  assert.equal(queuedAgain.mediaId, queued.mediaId);
  assert.equal(queuedAgain.jobId, queued.jobId);

  const pending = await intents.pending();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].jobId, queued.jobId);
  assert.equal(pending[0].studioIntent.title, 'Student A');

  // Failed job retries when requested.
  await store.updateJob(queued.jobId, {status: 'failed'}, 'teacher-1');
  syncedResult = {asset_id: 'local:still-local'};
  await assert.rejects(() => intents.resolve(pending[0], {retry: true}), /not synchronized/);
  assert.deepEqual(retried, [queued.jobId]);

  syncedResult = {receipt: {asset_id: 'srv-asset-42'}};
  assert.equal(await intents.resolve(pending[0], {retry: false}), 'srv-asset-42');

  await intents.complete(pending[0], {drafts: [{id: 'f-1'}]});
  assert.deepEqual(await intents.pending(), []);
  assert.deepEqual((await intents.state()).drafts, [{id: 'f-1'}]);
  const mediaRecord = await store.getMedia(queued.mediaId, 'teacher-1');
  assert.equal(mediaRecord.pins.some(p => p.startsWith('attachment:')), false);

  // Missing file name falls back to studio-video.webm and empty title falls back.
  const unnamed = new Blob(['xyz'], {type: 'video/webm'});
  const q2 = await intents.enqueue(unnamed, {});
  assert.equal((await intents.pending())[0].destination.filename, 'studio-video.webm');
  syncedResult = {asset: {id: 'srv-asset-77'}};
  assert.equal(await intents.resolve({jobId: q2.jobId}), 'srv-asset-77');
  await intents.complete((await intents.pending())[0]);

  // Unavailable journal throws clear error.
  const broken = studioMediaIntents({userId: 't', ready: Promise.resolve(), submissionJournal: null}, ['x']);
  await assert.rejects(() => broken.state(), /unavailable/);
});

test('studio-transport formats time, updates playback/timeline, binds transport with abort cleanup, and appends markers', t => {
  const prevDoc = globalThis.document;
  globalThis.document = {createElement: tag => new FakeElement(tag)};
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  });

  assert.equal(time(0), '00:00');
  assert.equal(time(-5), '00:00');
  assert.equal(time(125.9), '02:05');

  const els = new Map();
  const $ = sel => {
    if (!els.has(sel)) els.set(sel, new FakeElement(sel));
    return els.get(sel);
  };
  const player = new FakeElement('video');
  player.paused = true;
  player.currentTime = 12;
  const range = new FakeElement('input');

  updateStudioPlayback($, player);
  assert.equal($('[data-play]').textContent, '▶');
  assert.equal($('[data-play]').getAttribute('aria-label'), 'Play video');
  player.paused = false;
  updateStudioPlayback($, player);
  assert.equal($('[data-play]').textContent, '❚❚');
  assert.equal($('[data-play]').getAttribute('aria-label'), 'Pause video');

  updateStudioTimeline($, player, range, 0);
  assert.equal(range.max, 1);
  assert.equal(range.value, 12);
  updateStudioTimeline($, player, range, 90);
  assert.equal($('[data-current]').textContent, '00:12');
  assert.equal($('[data-duration]').textContent, '01:30');
  assert.equal(range.max, 90);

  const seeks = [];
  let fullscreenClicks = 0;
  $('[data-fullscreen]').click = () => { fullscreenClicks++; };
  const controller = new AbortController();
  const speed = bindStudioTransport($, player, range, v => seeks.push(v), {
    initialRate: 1.25,
    onChange: () => {},
    onFullscreenError: () => {},
    signal: controller.signal
  });
  assert.equal(speed.initialRate, 1.25);
  assert.equal(speed.fullscreenTarget, $('.unit-player'));
  $('[data-back]').onclick();
  $('[data-forward]').onclick();
  player.ondblclick();
  range.value = '33';
  range.oninput();
  assert.deepEqual(seeks, [11.9, 12.1, 33]);
  assert.equal(fullscreenClicks, 1);
  controller.abort();
  assert.equal($('[data-back]').onclick, null);
  assert.equal(range.oninput, null);

  const markers = new FakeElement('div');
  appendStudioMarkers(markers, [
    {timestamp: 15, author_name: 'Ms. Lee', body: 'Handshape'},
    {timestamp: 120, body: 'Hold'}
  ], 60, v => seeks.push(v));
  assert.equal(markers.children.length, 2);
  assert.equal(markers.children[0].style.left, '25%');
  assert.equal(markers.children[1].style.left, '100%');
  assert.match(markers.children[1].title, /Instruction: Hold/);
  markers.children[0].onclick();
  assert.equal(seeks.at(-1), 15);
});

test('studio-authoring covers prototype banner ResizeObserver, child modal popstate guard, pending work guard, parent suspension, and readOnly mode', async t => {
  const prevResizeObserver = globalThis.ResizeObserver;
  let disconnected = 0;
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb; }
    observe() {}
    disconnect() { disconnected++; }
  };
  t.after(() => {
    if (prevResizeObserver === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = prevResizeObserver;
  });

  assert.equal(composerModeLabels({isStudyMaterial: true, hasVideo: false}).heading, 'Add instructions');
  assert.equal(composerModeLabels({isStudyMaterial: true, hasVideo: true}).heading, 'Add timestamped instructions');
  assert.equal(composerModeLabels({isStudyMaterial: false, hasVideo: false}).heading, 'Add a comment');
  assert.equal(composerModeLabels({isStudyMaterial: false, hasVideo: true}).heading, 'Add a timestamped comment');

  const source = {accountId: 'a', workspace: 'class', documentId: 'doc', nodeId: 'node'};
  assert.equal(await isAuthoringLocked(source, {}), false);
  assert.equal(await isAuthoringLocked(source, {request: async (name, opts, cb) => cb(null)}), true);

  const root = new FakeElement('section');
  root.style = {top: '', removeProperty(k) { this[k] = ''; }};
  let scrolledTo = null;
  root.ownerDocument = {
    defaultView: {scrollX: 10, scrollY: 25, scrollTo: (x, y) => { scrolledTo = [x, y]; }},
    querySelector: sel => sel === 'body > aside[aria-label="Prototype environment"]'
      ? {getBoundingClientRect: () => ({height: 44})}
      : null
  };

  const parentRegion = {hidden: false, inert: false};
  const returnFocus = new FakeElement('button');
  const historyEvents = new EventTarget();
  let backCalls = 0;
  let pushed = 0;
  let replaced = 0;
  const historyWindow = {
    history: {
      state: {page: 'classes'},
      pushState(st) { this.state = st; pushed++; },
      replaceState(st) { this.state = st; replaced++; },
      back() { backCalls++; }
    },
    addEventListener: (...args) => historyEvents.addEventListener(...args)
  };

  let pending = {recording: false, saving: true, dirty: false};
  let exited = 0;
  const locks = {request: async (name, opts, cb) => cb({name})};

  const session = await mountAuthoring(root, {
    source,
    canEdit: () => true,
    locks,
    historyWindow,
    parentRegions: [parentRegion],
    returnFocus,
    pendingWork: () => pending,
    breadcrumb: 'Class / Unit / Lesson',
    backLabel: 'Back',
    actions: {
      back: () => { exited++; }
    }
  });
  assert.equal(root.style.top, '44px');
  assert.equal(parentRegion.hidden, true);
  assert.equal(parentRegion.inert, true);
  assert.equal(pushed, 1);

  // Blocked back while saving / dirty / recording.
  root.querySelector('[data-authoring-back]').click();
  assert.match(root.querySelector('[data-authoring-status]').textContent, /wait until saving/);
  pending = {dirty: true};
  root.querySelector('[data-authoring-back]').click();
  assert.match(root.querySelector('[data-authoring-status]').textContent, /Save or discard/);
  pending = {recording: true};
  root.querySelector('[data-authoring-back]').click();
  assert.match(root.querySelector('[data-authoring-status]').textContent, /Finish or cancel/);

  // Child modal popstate while history.state.authoring === true is ignored.
  historyEvents.dispatchEvent(new Event('popstate'));
  assert.equal(pushed, 1);
  assert.equal(exited, 0);

  // Real popstate leaving authoring while blocked re-pushes history state; unblocked exits.
  historyWindow.history.state = {page: 'classes'};
  historyEvents.dispatchEvent(new Event('popstate'));
  assert.equal(pushed, 2);
  assert.equal(exited, 0);
  pending = {};
  historyWindow.history.state = {page: 'classes'};
  historyEvents.dispatchEvent(new Event('popstate'));
  assert.equal(exited, 1);

  // Dispose disconnects ResizeObserver and restores parent region/focus/scroll.
  session.dispose();
  assert.equal(disconnected, 1);
  assert.equal(root.style.top, '');
  assert.equal(parentRegion.hidden, false);
  assert.equal(returnFocus.focused, true);
  assert.deepEqual(scrolledTo, [10, 25]);

  // readOnly mode mounts without acquiring an edit lock and neutralizes its history entry on dispose.
  const roRoot = new FakeElement('section');
  roRoot.style = {top: '', removeProperty(k) { this[k] = ''; }};
  const roHistory = {
    history: {
      state: {page: 'classes'},
      pushState(st) { this.state = st; pushed++; },
      replaceState(st) { this.state = st; replaced++; },
      back() { backCalls++; }
    },
    addEventListener: (...args) => historyEvents.addEventListener(...args)
  };
  const roSession = await mountAuthoring(roRoot, {
    source,
    readOnly: true,
    canEdit: () => false,
    historyWindow: roHistory,
    backLabel: 'Back',
    actions: {back: () => {}}
  });
  assert.equal(roSession.readOnly, true);
  assert.equal(roSession.active(), true);
  roSession.dispose();
  assert.equal(replaced, 1);
  assert.equal(backCalls, 1);
});

test('studio-authoring-mutations covers guard clauses, idempotent edits, video replace, and finalizeAuthoringVideoJob', async () => {
  assert.equal(canEditInstruction({id: 'c1', comment_kind: 'text'}), true);
  assert.equal(canEditInstruction({id: 'p', is_prompt: true}), false);
  assert.equal(canDeleteInstruction({id: 'c1'}, {canDelete: false}), false);
  assert.equal(canDeleteInstruction({id: 'c1'}, {canDelete: true}), true);
  assert.equal(canDeleteInstruction({id: 'q1', comment_kind: 'question'}), false);
  assert.equal(canReplaceInstructionVideo({id: 'c1', asset_id: 'a1'}), true);
  assert.equal(canAuthorVideoCheckpoint({type: 'assignment'}, {selected: {asset_id: 'a1'}, timestamp: 5}), true);
  assert.equal(canEditQuizCheckpoint({comment_kind: 'question'}), true);
  assert.equal(canDeleteQuizCheckpoint({comment_kind: 'question'}, {canDelete: false}), false);

  const assignment = {
    type: 'assignment',
    asset_id: 'vid-1',
    comments: [
      {id: 'c-1', comment_kind: 'text', body: 'Hello', rich_text: [{type: 'text', text: 'Hello'}]},
      {id: 'v-1', comment_kind: 'video', body: 'Watch', asset_id: 'vid-2', timestamp: 4},
      {id: 'q-1', comment_kind: 'question', body: 'What?', question: {prompt: 'What?', choices: ['A', 'B'], correct_choice: 0}}
    ]
  };
  assert.equal(buildAddCheckpointPatch(assignment, {id: 'q-1', timestamp: 2, prompt: 'What?', choices: ['A', 'B'], correct_choice: 0}).unchanged, true);
  assert.equal(buildEditCheckpointPatch(assignment, 'q-1', {prompt: 'What?', choices: ['A', 'B'], correct_choice: 0}).unchanged, true);
  assert.equal(buildEditCheckpointPatch(assignment, 'q-1', {prompt: 'Changed?', choices: ['A', 'B'], correct_choice: 1}).unchanged, false);
  assert.equal(buildDeleteCheckpointPatch(assignment, 'q-1').unchanged, false);
  assert.equal(buildAddInstructionPatch(assignment, {id: 'c-1', body: 'Hello'}).unchanged, true);
  assert.equal(buildEditInstructionPatch(assignment, 'c-1', {body: 'Hello', rich_text: [{type: 'text', text: 'Hello'}]}).unchanged, true);
  const editedNoRich = buildEditInstructionPatch(assignment, 'c-1', {body: 'Updated'});
  assert.equal(editedNoRich.unchanged, false);
  assert.equal('rich_text' in editedNoRich.comment, false);
  assert.equal(buildReplaceVideoPatch(assignment, '__prompt__', {assetId: 'vid-1'}).unchanged, true);
  assert.equal(buildReplaceVideoPatch(assignment, '__prompt__', {assetId: 'vid-9'}).patch.asset_id, 'vid-9');
  assert.equal(buildReplaceVideoPatch(assignment, 'v-1', {assetId: 'vid-2'}).unchanged, true);
  assert.equal(buildReplaceVideoPatch(assignment, 'v-1', {assetId: 'vid-3', now: 123}).comment.video_replaced_at, 123);
  assert.equal(buildDeleteInstructionPatch(assignment, 'c-1').patch.comments.length, 2);

  // finalizeAuthoringVideoJob: unavailable, aborted after sync, aborted before save, missing assetId, unchanged, and saved.
  await assert.rejects(() => finalizeAuthoringVideoJob({jobId: 'j1'}), /unavailable/);
  assert.deepEqual(await finalizeAuthoringVideoJob(
    {jobId: 'j1'},
    {media: {awaitVideoSynced: async () => ({asset_id: 'a'})}, active: () => false}
  ), {aborted: true, item: null});
  const abortCtrl = new AbortController();
  assert.deepEqual(await finalizeAuthoringVideoJob(
    {jobId: 'j1', mode: 'add', commentId: 'v-ab', body: 'Ab', timestamp: 1},
    {
      media: {awaitVideoSynced: async () => ({asset_id: 'vid-ab'})},
      getItem: () => assignment,
      signal: abortCtrl.signal,
      active: () => { abortCtrl.abort(); return true; }
    }
  ), {aborted: true, item: null});
  let checkCount = 0;
  assert.deepEqual(await finalizeAuthoringVideoJob(
    {jobId: 'j1', mode: 'add', commentId: 'v-ab2', body: 'Ab2', timestamp: 2},
    {
      media: {awaitVideoSynced: async () => ({asset_id: 'vid-ab2'})},
      getItem: () => assignment,
      active: () => (++checkCount === 1)
    }
  ), {aborted: true, item: null});
  await assert.rejects(() => finalizeAuthoringVideoJob(
    {jobId: 'j1'},
    {media: {awaitVideoSynced: async () => ({})}}
  ), /did not confirm/);
  assert.equal((await finalizeAuthoringVideoJob(
    {jobId: 'j1', mode: 'replace', targetId: '__prompt__'},
    {media: {awaitVideoSynced: async () => ({asset_id: 'vid-1'})}, getItem: () => assignment}
  )).unchanged, true);
  const savedPatches = [];
  const finalized = await finalizeAuthoringVideoJob(
    {jobId: 'j1', mode: 'add', commentId: 'v-new', body: 'New vid', timestamp: 9, parentCommentId: null},
    {
      media: {awaitVideoSynced: async () => ({receipt: {asset_id: 'vid-new'}})},
      getItem: () => assignment,
      savePatch: async patch => { savedPatches.push(patch); return {...assignment, ...patch}; },
      now: () => 500
    }
  );
  assert.equal(finalized.unchanged, false);
  assert.equal(savedPatches.length, 1);
  assert.equal(finalized.assetId, 'vid-new');
});

test('studio-question-controls covers checkpoint controls, quiz panel Escape/validation/dirty/setDisabled/onWrittenChange', async t => {
  const prevDoc = globalThis.document;
  const prevConfirm = globalThis.confirm;
  globalThis.document = {createElement: tag => new FakeElement(tag)};
  globalThis.confirm = () => false;
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevConfirm === undefined) delete globalThis.confirm;
    else globalThis.confirm = prevConfirm;
  });

  // Checkpoint controls without ownerDocument fallback.
  const noDocSelect = new FakeElement('select');
  assert.deepEqual(parseQuestionChoices('A\n\nB'), ['A', 'B']);
  syncQuestionChoicesSelect({value: 'One\nTwo'}, noDocSelect, '1');
  assert.equal(noDocSelect.value, '1');
  const savedDoc = globalThis.document;
  delete globalThis.document;
  assert.deepEqual(syncQuestionChoicesSelect({value: 'X'}, new FakeElement('select')), ['X']);
  globalThis.document = savedDoc;
  assert.equal(buildCheckpointQuestionPayload({prompt: 'Q', choices: ['A'], correctChoice: 0}).correct_choice, 0);
  assert.throws(() => buildCheckpointQuestionPayload({isReply: true}), /replies/);
  assert.throws(() => buildCheckpointQuestionPayload({canAuthor: false}), /unlocked/);
  assert.throws(() => buildCheckpointQuestionPayload({hasAttachments: true}), /attachments/);

  const cpRoot = new FakeElement('div');
  let cpChanges = 0;
  const cp = bindQuestionCheckpointControls(cpRoot, {onChange: () => { cpChanges++; }});
  cp.toggle.checked = true;
  cp.toggle.dispatchEvent(new Event('change'));
  assert.equal(cp.fields.hidden, false);
  cp.choicesEl.value = 'First\nSecond';
  cp.choicesEl.dispatchEvent(new Event('input'));
  cp.setDisabled(false);
  assert.equal(cp.selectEl.disabled, false);
  cp.choicesEl.value = '';
  cp.setDisabled(false);
  assert.equal(cp.selectEl.disabled, true);
  assert.equal(cpChanges, 2);

  // Missing section returns noop handle.
  const emptyRoot = {querySelector: () => null};
  const noop = bindAssessmentQuizPanel(emptyRoot);
  assert.equal(noop.isDirty(), false);
  assert.equal(noop.isSaving(), false);
  noop.refresh(null);
  noop.reset();
  noop.setDisabled(true);

  // Full quiz panel covering Escape cancel, invalid patch error, written toggle, setDisabled, delete.
  const qRoot = new FakeElement('div');
  const rowTemplate = qRoot.querySelector('[data-authoring-quiz-row]');
  rowTemplate.content = {
    cloneNode: () => {
      const row = new FakeElement('li');
      row.querySelector = s => {
        if (!row.fields.has(s)) row.fields.set(s, new FakeElement(s));
        return row.fields.get(s);
      };
      return row;
    }
  };
  let currentItem = {
    type: 'assignment',
    publication_state: 'draft',
    assessment: {
      type: 'quiz',
      written_response_enabled: false,
      questions: [{id: 'q1', timestamp_ms: 5000, type: 'multiple_choice', question: 'Sign?', choices: ['Yes', 'No'], correct_choice: 0}]
    }
  };
  const errors = [];
  const saved = [];
  const refreshed = [];
  const panel = bindAssessmentQuizPanel(qRoot, {
    getItem: () => currentItem,
    getPlayerSeconds: () => 8,
    onSavePatch: async patch => {
      saved.push(patch);
      currentItem = {...currentItem, ...patch};
      return currentItem;
    },
    onRefreshItem: item => refreshed.push(item),
    onError: msg => errors.push(msg)
  });
  panel.refresh(currentItem);
  assert.equal(panel.isDirty(), false);
  assert.equal(panel.isSaving(), false);
  const rowListBtn = new FakeElement('button');
  qRoot.querySelector('[data-authoring-quiz-list]').append(rowListBtn);
  panel.setDisabled(true);
  assert.equal(qRoot.querySelector('[data-authoring-quiz-add]').disabled, true);
  assert.equal(rowListBtn.disabled, true);
  panel.setDisabled(false);

  // Open form, mark dirty, press Escape with confirm=false -> stays open.
  qRoot.querySelector('[data-authoring-quiz-add]').dispatchEvent(new Event('click'));
  qRoot.querySelector('[data-authoring-quiz-prompt]').value = '';
  qRoot.querySelector('[data-authoring-quiz-prompt]').dispatchEvent(new Event('input'));
  assert.equal(panel.isDirty(), true);
  const esc = new Event('keydown', {cancelable: true});
  esc.key = 'Escape';
  qRoot.querySelector('[data-authoring-quiz-form]').dispatchEvent(esc);
  assert.equal(qRoot.querySelector('[data-authoring-quiz-form]').hidden, false);

  // Invalid question triggers tryBuildQuizPatch error path.
  qRoot.querySelector('[data-authoring-quiz-save]').dispatchEvent(new Event('click'));
  await new Promise(r => setImmediate(r));
  assert.ok(errors.some(e => e.length > 0));

  // Toggle written response triggers onWrittenChange save.
  qRoot.querySelector('[data-authoring-quiz-written]').checked = true;
  qRoot.querySelector('[data-authoring-quiz-written]').dispatchEvent(new Event('change'));
  await new Promise(r => setImmediate(r));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].assessment.written_response_enabled, true);
  assert.equal(refreshed.length, 1);

  assert.equal(buildQuizAssessmentPatch(currentItem, currentItem.assessment).unchanged, true);
});
