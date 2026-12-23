import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {FakeIndexedDB} from '../helpers/fake-indexeddb.js';
import {createBrowserMediaStore} from '../../web/browser-media-store.js';
import {mountTeacherEvaluation} from '../../web/teacher-studio-evaluation.js';
import {studioMediaIntents} from '../../web/studio-media-intents.js';

class FakeEl extends EventTarget {
  constructor(tag = 'div', id = '') {
    super();
    this.tag = tag;
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.children = [];
    this.fields = new Map();
    this.attrs = new Map();
    this.dataset = {};
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.title = '';
    this.hidden = false;
    this.disabled = false;
    this.readOnly = false;
    this.htmlFor = '';
    this.isConnected = true;
    this.files = [];
    this.onclick = null;
    this.onchange = null;
    this.oninput = null;
    this.ontoggle = null;
    this.ownerDocument = null;
    this.classList = {
      _set: new Set(),
      add: (...c) => c.forEach(x => this.classList._set.add(x)),
      contains: c => this.classList._set.has(c),
      toggle: (c, f) => {
        const on = f === undefined ? !this.classList._set.has(c) : Boolean(f);
        if (on) this.classList._set.add(c); else this.classList._set.delete(c);
        return on;
      }
    };
  }
  get parentElement() { return this._parent || null; }
  set parentElement(p) { this._parent = p; }
  get childElementCount() { return this.children.length; }
  get firstElementChild() { return this.children[0] || this.fields.get('first') || (this.fields.set('first', new FakeEl('div')), this.fields.get('first')); }
  append(...nodes) { for (const n of nodes) { if (n) { n._parent = this; this.children.push(n); } } }
  prepend(...nodes) { for (const n of nodes.reverse()) { if (n) { n._parent = this; this.children.unshift(n); } } }
  before(...nodes) { if (this._parent) this._parent.children.unshift(...nodes); }
  after(node) { if (node) { node._parent = this._parent || this; (this._parent || this).children.push(node); } }
  insertBefore(node, ref) {
    const i = this.children.indexOf(node);
    if (i >= 0) this.children.splice(i, 1);
    const at = ref ? this.children.indexOf(ref) : -1;
    if (at < 0) this.children.push(node); else this.children.splice(at, 0, node);
  }
  replaceChildren(...nodes) { this.children = nodes.filter(Boolean); for (const n of this.children) n._parent = this; }
  replaceWith() {}
  remove() { if (this._parent) this._parent.children = this._parent.children.filter(c => c !== this); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  removeAttribute(k) { this.attrs.delete(k); }
  toggleAttribute(k, force) {
    const on = force === undefined ? !this.attrs.has(k) : Boolean(force);
    if (on) this.attrs.set(k, ''); else this.attrs.delete(k);
    return on;
  }
  hasAttribute(k) { return this.attrs.has(k); }
  focus() {}
  pause() {}
  load() {}
  play() { return Promise.resolve(); }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
  click() { this.onclick?.(); this.dispatchEvent(new Event('click')); }
  closest() { return this.fields.get('closest') || (this.fields.set('closest', new FakeEl('div')), this.fields.get('closest')); }
  querySelector(sel) {
    if (sel === ':scope > [data-library-entry-id]') return this.children.filter(c => c.dataset?.libraryEntryId);
    if (!this.fields.has(sel)) {
      const child = new FakeEl(sel);
      child.ownerDocument = this.ownerDocument;
      this.fields.set(sel, child);
    }
    return this.fields.get(sel);
  }
  querySelectorAll(sel) {
    if (sel === '[id]') return [...this.fields.values()];
    if (sel === 'label[for]') return [];
    if (sel === ':scope > [data-library-entry-id]') return this.children.filter(c => c.dataset?.libraryEntryId);
    if (sel === 'dialog[open]') return [];
    const tags = sel.split(',');
    return this.children.flatMap(child => [
      ...(tags.includes(child.tag) ? [child] : []),
      ...(child.querySelectorAll ? child.querySelectorAll(sel) : [])
    ]);
  }
  cloneNode() {
    const clone = new FakeEl(this.tag, this.id);
    clone.ownerDocument = this.ownerDocument;
    for (const [id, child] of this.fields) {
      const c = new FakeEl(child.tag, id);
      c.ownerDocument = this.ownerDocument;
      c._parent = clone;
      clone.fields.set(id, c);
    }
    return clone;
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

test('teacher-studio-evaluation covers mediaDrafts queueing, recovery conflict/retry, close staging, and library/upload actions', async t => {
  const prevDoc = globalThis.document;
  const prevConfirm = globalThis.confirm;
  const prevRAF = globalThis.requestAnimationFrame;
  const prevIndexedDB = globalThis.indexedDB;
  const fakeDb = new FakeIndexedDB();
  globalThis.indexedDB = fakeDb;
  globalThis.requestAnimationFrame = fn => fn();
  let confirmReply = true;
  globalThis.confirm = () => confirmReply;

  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    createElement: tag => {
      const el = new FakeEl(tag);
      el.ownerDocument = doc;
      return el;
    },
    getElementById: id => id === 'feedback-panel' ? templatePanel : null
  });
  const templatePanel = new FakeEl('section', 'feedback-panel');
  templatePanel.ownerDocument = doc;
  for (const id of [
    'feedback-clip-video', 'feedback-resize-handle', 'close-feedback', 'feedback-start',
    'feedback-text-editor', 'feedback-clip-edit-controls', 'feedback-clip-preview',
    'private-note', 'feedback-note', 'editor-record', 'editor-upload', 'remove-feedback',
    'done-feedback', 'attached-clips', 'feedback-note-display', 'published-feedback-text',
    'feedback-clip-empty', 'editor-library', 'feedback-save-library', 'no-feedback',
    'feedback-editor', 'published-feedback-note'
  ]) {
    const el = new FakeEl('div', id);
    el.ownerDocument = doc;
    templatePanel.fields.set(id, el);
  }
  globalThis.document = doc;
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevConfirm === undefined) delete globalThis.confirm; else globalThis.confirm = prevConfirm;
    if (prevRAF === undefined) delete globalThis.requestAnimationFrame; else globalThis.requestAnimationFrame = prevRAF;
    if (prevIndexedDB === undefined) delete globalThis.indexedDB; else globalThis.indexedDB = prevIndexedDB;
  });

  const store = createBrowserMediaStore({indexedDB: fakeDb, accountId: 'teacher-ev'});
  let syncedAsset = 'srv-clip-1';
  const mediaSession = {
    userId: 'teacher-ev',
    ready: Promise.resolve(),
    submissionJournal: store,
    saveLocal: ({blob, context}) => store.saveLocal({blob, owner: 'teacher-ev', metadata: context}),
    acceptMedia: payload => store.acceptMedia({...payload, owner: 'teacher-ev'}),
    retry: async () => {},
    awaitSynced: async () => ({asset_id: syncedAsset})
  };
  const notices = [];
  let chosenLibraryCallback = null;
  let savedLibraryArgs = null;
  const root = new FakeEl('div');
  root.ownerDocument = doc;
  const player = Object.assign(new FakeEl('video'), {paused: true, currentTime: 5, duration: 60, seeking: false});

  const evalApi = mountTeacherEvaluation(root, {
    player,
    storage: {
      mediaSession,
      cachedPlaybackUrl: () => '',
      bindPlayer: async () => {},
      saveVideo: async file => ({id: 'direct-1', name: file.name})
    },
    notify: (msg, err) => notices.push({msg, err}),
    chooseLibrary: cb => { chosenLibraryCallback = cb; },
    saveLibrary: (clip, note) => { savedLibraryArgs = {clip, note}; }
  });
  const panel = root.querySelector('.unit-comments').children.at(-1);
  const byId = id => [...panel.fields.values()].find(n => n.id === 'studio-evaluation-' + id);

  let serverEntries = [{id: 'e-1', start: 5, end: 5, note: 'Initial', private_note: '', status: 'draft', clips: [], clip_subtitle: 'Subtitle note'}];
  const ctx = {
    key: 'ctx-1',
    title: 'Submission 1',
    entries: serverEntries,
    canView: () => true,
    canEdit: () => true,
    seek: () => true,
    save: async (entry, remove) => {
      if (remove) serverEntries = serverEntries.filter(e => e.id !== entry.id);
      else serverEntries = [...serverEntries.filter(e => e.id !== entry.id), entry];
      return serverEntries;
    }
  };

  assert.equal(evalApi.open(ctx), true);
  for (let i = 0; i < 100 && byId('editor-library').disabled; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(byId('editor-library').disabled, false);
  assert.equal(byId('feedback-note').value, 'Initial');
  // Line 201: clip_subtitle different from note renders muted subtitle element.
  assert.equal(byId('attached-clips').children.some(c => /Clip subtitle: Subtitle note/.test(c.textContent)), true);

  // Choose from library attaches clip + note.
  byId('editor-library').onclick();
  chosenLibraryCallback({asset_id: 'lib-asset-1', title: 'Lib clip', note: 'From lib', id: 'lib-1'});
  assert.equal(byId('feedback-note').value, 'From lib');
  byId('feedback-save-library').onclick();
  assert.equal(savedLibraryArgs.clip.asset_id, 'lib-asset-1');

  // Upload queues clip in mediaDrafts journal, resolves, attaches, and completes.
  const fileInput = panel.children.find(c => c.type === 'file');
  byId('editor-upload').onclick();
  const clipFile = new File([new Uint8Array([1, 2, 3])], 'reply.webm', {type: 'video/webm'});
  fileInput.files = [clipFile];
  fileInput.onchange();
  for (let i = 0; i < 100 && !notices.some(n => /attached/.test(n.msg)); i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(notices.some(n => /attached/.test(n.msg)), JSON.stringify(notices));

  // Done persists draft and remembers durableSnapshot; close succeeds.
  byId('done-feedback').onclick();
  for (let i = 0; i < 100 && !notices.some(n => /saved as draft/.test(n.msg)); i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(notices.some(n => /saved as draft/.test(n.msg)));

  // Close with unsaved changes respects confirm(false) then confirm(true).
  assert.equal(evalApi.open(ctx), true);
  for (let i = 0; i < 100 && byId('done-feedback').disabled; i++) await new Promise(r => setTimeout(r, 5));
  byId('feedback-note').value = 'Unsaved edit';
  byId('feedback-note').oninput();
  assert.equal(evalApi.hasPendingWork(), true);
  confirmReply = false;
  assert.equal(evalApi.close(), false);
  confirmReply = true;
  assert.equal(evalApi.close(), true);

  // Recover pending video with changed base -> warns without retry, confirms with retry.
  const pendingRow = await mediaSession.acceptMedia({
    mediaId: (await mediaSession.saveLocal({blob: new Blob(['v'], {type: 'video/webm'}), context: {}})).media.id,
    target: {accountId: 'teacher-ev', kind: 'studio-media', id: JSON.stringify(['feedback', 'ctx-2'])},
    destination: {kind: 'reference', filename: 'pending.webm'},
    mutation: {
      client_request_id: 'rec-job-1',
      attachment_token: 'rec-tok-1',
      filename: 'pending.webm',
      studioIntent: {
        title: 'Submission 2',
        filename: 'pending.webm',
        target: {id: 'e-2', start: 2, end: 2, note: 'Draft 2', private_note: '', status: 'draft', clips: []},
        drafts: [{id: 'e-2', start: 2, end: 2, note: 'Draft 2', private_note: '', status: 'draft', clips: []}],
        base: [{id: 'old', start: 0, end: 0, note: 'Old', clips: []}]
      }
    }
  });
  assert.ok(pendingRow.jobId);
  const ctx2 = {
    ...ctx,
    key: 'ctx-2',
    title: 'Submission 2',
    entries: [{id: 'e-2', start: 2, end: 2, note: 'Server changed', private_note: '', status: 'draft', clips: []}]
  };
  evalApi.open(ctx2);
  for (let i = 0; i < 100 && !notices.some(n => /Feedback changed/.test(n.msg)); i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(notices.some(n => /Feedback changed/.test(n.msg)));
  const retryBtn = panel.children.find(c => c.textContent === 'Retry pending feedback video');
  assert.equal(retryBtn.hidden, false);
  confirmReply = true;
  syncedAsset = 'srv-recovered-2';
  const attachedCount = notices.filter(n => /attached/.test(n.msg)).length;
  retryBtn.onclick();
  for (let i = 0; i < 100 && notices.filter(n => /attached/.test(n.msg)).length <= attachedCount; i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(notices.filter(n => /attached/.test(n.msg)).length > attachedCount);

  // Publish & remove.
  const publishBtn = panel.children.find(c => c.textContent === 'Publish');
  publishBtn.onclick();
  for (let i = 0; i < 100 && !notices.some(n => /published/.test(n.msg)); i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(notices.some(n => /published/.test(n.msg)));

  // Line 102: open with show=false while pending video triggers restoreRecoveredDrafts else renderTimeline().
  const pendingRowShowFalse = await mediaSession.acceptMedia({
    mediaId: (await mediaSession.saveLocal({blob: new Blob(['v2'], {type: 'video/webm'}), context: {}})).media.id,
    target: {accountId: 'teacher-ev', kind: 'studio-media', id: JSON.stringify(['feedback', 'ctx-3'])},
    destination: {kind: 'reference', filename: 'pending3.webm'},
    mutation: {
      client_request_id: 'rec-job-3',
      attachment_token: 'rec-tok-3',
      filename: 'pending3.webm',
      studioIntent: {
        title: 'Submission 3',
        filename: 'pending3.webm',
        target: {id: 'e-3', start: 3, end: 3, note: 'Draft 3', private_note: '', status: 'draft', clips: []},
        drafts: [{id: 'e-3', start: 3, end: 3, note: 'Draft 3', private_note: '', status: 'draft', clips: []}],
        base: []
      }
    }
  });
  assert.ok(pendingRowShowFalse.jobId);
  evalApi.open({...ctx, key: 'ctx-3', title: 'Submission 3', entries: []}, {show: false});
  await new Promise(r => setTimeout(r, 30));

  // Line 292: attach completes after user closes/changes selection.
  let releaseSync;
  mediaSession.awaitSynced = () => new Promise(r => { releaseSync = r; });
  assert.equal(evalApi.open(ctx), true);
  for (let i = 0; i < 100 && byId('editor-upload').disabled; i++) await new Promise(r => setTimeout(r, 5));
  byId('editor-upload').onclick();
  fileInput.files = [new File([new Uint8Array([4, 5])], 'late.webm', {type: 'video/webm'})];
  fileInput.onchange();
  for (let i = 0; i < 100 && !releaseSync; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(typeof releaseSync, 'function');
  byId('close-feedback').onclick();
  releaseSync({asset_id: 'srv-late-attach'});
  await new Promise(r => setTimeout(r, 30));

  evalApi.destroy();
});

test('teacher-studio-evaluation editor-record queues clip locally and attaches after recorder closes', async t => {
  const prevDoc = globalThis.document;
  const prevRAF = globalThis.requestAnimationFrame;
  const prevIndexedDB = globalThis.indexedDB;
  const fakeDb = new FakeIndexedDB();
  globalThis.indexedDB = fakeDb;
  globalThis.requestAnimationFrame = fn => fn();
  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    createElement: tag => { const el = new FakeEl(tag); el.ownerDocument = doc; return el; },
    getElementById: id => id === 'feedback-panel' ? tpl : null
  });
  const tpl = new FakeEl('section', 'feedback-panel');
  tpl.ownerDocument = doc;
  for (const id of [
    'feedback-clip-video', 'feedback-resize-handle', 'close-feedback', 'feedback-start',
    'feedback-text-editor', 'feedback-clip-edit-controls', 'feedback-clip-preview',
    'private-note', 'feedback-note', 'editor-record', 'editor-upload', 'remove-feedback',
    'done-feedback', 'attached-clips', 'feedback-note-display', 'published-feedback-text',
    'feedback-clip-empty', 'editor-library', 'feedback-save-library', 'no-feedback',
    'feedback-editor', 'published-feedback-note'
  ]) {
    const el = new FakeEl('div', id);
    el.ownerDocument = doc;
    tpl.fields.set(id, el);
  }
  globalThis.document = doc;
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      if (ctx.parentURL?.includes('/teacher-studio-evaluation.js') && url.endsWith('/student-recorder.js')) {
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent(
            'export async function recordStudentSubmission({onSubmit, onClose}) { await onSubmit(new File([new Uint8Array([9,8,7])], "rec.webm", {type:"video/webm"})); onClose(); }'
          )
        };
      }
      return next(url, ctx);
    }
  });
  t.after(() => {
    hooks.deregister();
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevRAF === undefined) delete globalThis.requestAnimationFrame; else globalThis.requestAnimationFrame = prevRAF;
    if (prevIndexedDB === undefined) delete globalThis.indexedDB; else globalThis.indexedDB = prevIndexedDB;
  });
  const {mountTeacherEvaluation: mountEvalWithRecorder} = await import('../../web/teacher-studio-evaluation.js?cov-record=1');
  const store = createBrowserMediaStore({indexedDB: fakeDb, accountId: 'teacher-rec'});
  const notices = [];
  const root = new FakeEl('div');
  root.ownerDocument = doc;
  const player = Object.assign(new FakeEl('video'), {paused: true, currentTime: 1, duration: 30, seeking: false});
  const api = mountEvalWithRecorder(root, {
    player,
    storage: {
      mediaSession: {
        userId: 'teacher-rec',
        ready: Promise.resolve(),
        submissionJournal: store,
        saveLocal: ({blob, context}) => store.saveLocal({blob, owner: 'teacher-rec', metadata: context}),
        acceptMedia: payload => store.acceptMedia({...payload, owner: 'teacher-rec'}),
        retry: async () => {},
        awaitSynced: async () => ({asset_id: 'srv-rec-1'})
      },
      cachedPlaybackUrl: () => '',
      bindPlayer: async () => {}
    },
    notify: (msg, err) => notices.push({msg, err})
  });
  const panel = root.querySelector('.unit-comments').children.at(-1);
  const byId = id => [...panel.fields.values()].find(n => n.id === 'studio-evaluation-' + id);
  assert.equal(api.open({key: 'ctx-r', title: 'Rec', entries: [], canView: () => true, canEdit: () => true, seek: () => true, save: async e => [e]}, {createNew: true}), true);
  for (let i = 0; i < 100 && byId('editor-record').disabled; i++) await new Promise(r => setTimeout(r, 5));
  byId('editor-record').onclick();
  for (let i = 0; i < 100 && !notices.some(n => /attached/.test(n.msg)); i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(notices.some(n => /attached/.test(n.msg)), JSON.stringify(notices));
  api.destroy();
});

function createEvaluationHarness(t, mediaSessionOverrides = {}) {
  const prevDoc = globalThis.document;
  const prevConfirm = globalThis.confirm;
  const prevRAF = globalThis.requestAnimationFrame;
  const prevIndexedDB = globalThis.indexedDB;
  const fakeDb = new FakeIndexedDB();
  globalThis.indexedDB = fakeDb;
  globalThis.requestAnimationFrame = fn => fn();
  let confirmReply = true;
  globalThis.confirm = () => confirmReply;
  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    createElement: tag => { const el = new FakeEl(tag); el.ownerDocument = doc; return el; },
    getElementById: id => id === 'feedback-panel' ? tpl : null
  });
  const tpl = new FakeEl('section', 'feedback-panel');
  tpl.ownerDocument = doc;
  for (const id of [
    'feedback-clip-video', 'feedback-resize-handle', 'close-feedback', 'feedback-start',
    'feedback-text-editor', 'feedback-clip-edit-controls', 'feedback-clip-preview',
    'private-note', 'feedback-note', 'editor-record', 'editor-upload', 'remove-feedback',
    'done-feedback', 'attached-clips', 'feedback-note-display', 'published-feedback-text',
    'feedback-clip-empty', 'editor-library', 'feedback-save-library', 'no-feedback',
    'feedback-editor', 'published-feedback-note'
  ]) {
    const el = new FakeEl('div', id);
    el.ownerDocument = doc;
    tpl.fields.set(id, el);
  }
  globalThis.document = doc;
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevConfirm === undefined) delete globalThis.confirm; else globalThis.confirm = prevConfirm;
    if (prevRAF === undefined) delete globalThis.requestAnimationFrame; else globalThis.requestAnimationFrame = prevRAF;
    if (prevIndexedDB === undefined) delete globalThis.indexedDB; else globalThis.indexedDB = prevIndexedDB;
  });
  const store = createBrowserMediaStore({indexedDB: fakeDb, accountId: 'teacher-p1'});
  const notices = [];
  const mediaSession = {
    userId: 'teacher-p1',
    ready: Promise.resolve(),
    submissionJournal: store,
    saveLocal: ({blob, context}) => store.saveLocal({blob, owner: 'teacher-p1', metadata: context}),
    acceptMedia: payload => store.acceptMedia({...payload, owner: 'teacher-p1'}),
    retry: async () => {},
    awaitSynced: async () => ({asset_id: 'srv-p1-1'}),
    ...mediaSessionOverrides
  };
  const root = new FakeEl('div');
  root.ownerDocument = doc;
  const player = Object.assign(new FakeEl('video'), {paused: true, currentTime: 2, duration: 60, seeking: false});
  const evalApi = mountTeacherEvaluation(root, {
    player,
    storage: {mediaSession, cachedPlaybackUrl: () => '', bindPlayer: async () => {}},
    notify: (msg, err) => notices.push({msg, err})
  });
  const panel = root.querySelector('.unit-comments').children.at(-1);
  const byId = id => [...panel.fields.values()].find(n => n.id === 'studio-evaluation-' + id);
  const fileInput = panel.children.find(c => c.type === 'file');
  const waitUntil = async (fn, msg) => {
    for (let i = 0; i < 150 && !fn(); i++) await new Promise(r => setTimeout(r, 10));
    assert.ok(fn(), msg);
  };
  return {store, mediaSession, notices, evalApi, root, panel, byId, fileInput, player, waitUntil, setConfirm: v => { confirmReply = v; }};
}

test('P1 #1: newer draft recorded during offline media acceptance beats older empty saved.drafts on reload', async t => {
  let online = true;
  let syncedId = 'srv-first-clip';
  const h = createEvaluationHarness(t, {
    awaitSynced: async () => {
      if (!online) throw Error('Offline');
      return {asset_id: syncedId};
    }
  });
  let serverEntries = [];
  const makeCtx = () => ({
    key: 'ctx-rev',
    title: 'Rev test',
    entries: structuredClone(serverEntries),
    canView: () => true,
    canEdit: () => true,
    seek: () => true,
    save: async (entry, remove) => {
      if (remove) serverEntries = serverEntries.filter(e => e.id !== entry.id);
      else serverEntries = [...serverEntries.filter(e => e.id !== entry.id), structuredClone(entry)];
      return structuredClone(serverEntries);
    }
  });

  // 1. Save feedback containing a video (writes saved.drafts = [] with lower draftRevision).
  assert.equal(h.evalApi.open(makeCtx(), {createNew: true}), true);
  await h.waitUntil(() => !h.byId('done-feedback').disabled, 'initial recovery unlocked');
  h.byId('feedback-note').value = 'First saved note';
  h.byId('feedback-note').oninput();
  h.byId('editor-upload').onclick();
  h.fileInput.files = [new File([new Uint8Array([1, 2])], 'clip1.webm', {type: 'video/webm'})];
  h.fileInput.onchange();
  await h.waitUntil(() => h.notices.some(n => /attached/.test(n.msg)), 'first clip attached');
  h.byId('done-feedback').onclick();
  await h.waitUntil(() => h.notices.some(n => /saved as draft/.test(n.msg)), 'first feedback saved');
  assert.equal(h.evalApi.close(), true);

  // 2. Reopen, edit text again, and attach another video while offline.
  assert.equal(h.evalApi.open(makeCtx()), true);
  await h.waitUntil(() => !h.byId('feedback-note').readOnly, 'reopen unlocked');
  h.byId('feedback-note').value = 'Newer edited note';
  h.byId('feedback-note').oninput();
  online = false;
  h.byId('editor-upload').onclick();
  h.fileInput.files = [new File([new Uint8Array([3, 4])], 'clip2.webm', {type: 'video/webm'})];
  h.fileInput.onchange();
  await h.waitUntil(() => h.notices.some(n => /Offline/.test(n.msg)), 'offline upload surfaced');

  // Verify saved.drafts is still empty (older revision) while pending intent has newer edited draft.
  const identity = {accountId: 'teacher-p1', kind: 'studio-media', id: JSON.stringify(['feedback', 'ctx-rev'])};
  const record = await h.store.getDraft(identity, 'teacher-p1');
  assert.deepEqual(record.studentDraft.drafts, []);
  const pendingRow = Object.values(record.attachments).find(a => a.studioIntent && !record.studentDraft.completed?.includes(a.jobId));
  assert.ok(pendingRow.studioIntent.draftRevision > record.studentDraft.draftRevision);
  assert.equal(pendingRow.studioIntent.drafts[0].note, 'Newer edited note');

  // 3. Leave Studio and reopen online: newer edited draft MUST be restored and preserved.
  assert.equal(h.evalApi.close(), true);
  online = true;
  syncedId = 'srv-second-clip';
  const beforeAttach = h.notices.filter(n => /attached/.test(n.msg)).length;
  assert.equal(h.evalApi.open(makeCtx()), true);
  await h.waitUntil(() => h.notices.filter(n => /attached/.test(n.msg)).length > beforeAttach, 'pending clip recovered');
  assert.equal(h.byId('feedback-note').value, 'Newer edited note');
  h.evalApi.destroy();
});

test('P1 #1: newer saved.drafts wins over stale pending intent and handles missing saved.drafts', async t => {
  const h = createEvaluationHarness(t);
  const identity = {accountId: 'teacher-p1', kind: 'studio-media', id: JSON.stringify(['feedback', 'ctx-stale'])};
  const local = await h.store.saveLocal({blob: new Blob(['v'], {type: 'video/webm'}), owner: 'teacher-p1'});
  await h.store.acceptMedia({
    mediaId: local.media.id,
    target: identity,
    owner: 'teacher-p1',
    destination: {kind: 'reference', filename: 'old.webm'},
    mutation: {
      client_request_id: 'stale-job-1',
      attachment_token: 'stale-tok-1',
      filename: 'old.webm',
      studioIntent: {
        title: 'Stale',
        filename: 'old.webm',
        draftRevision: 1,
        target: {id: 'e-stale', start: 1, end: 1, note: 'Old draft', private_note: '', status: 'draft', clips: []},
        drafts: [{id: 'e-stale', start: 1, end: 1, note: 'Old draft', private_note: '', status: 'draft', clips: []}],
        base: []
      }
    }
  });
  await h.store.saveDraft(identity, {drafts: [], base: [], draftRevision: 5});
  const ctx = {key: 'ctx-stale', title: 'Stale', entries: [], canView: () => true, canEdit: () => true, seek: () => true, save: async e => [e]};
  assert.equal(h.evalApi.open(ctx), true);
  await h.waitUntil(() => h.notices.some(n => /attached/.test(n.msg)), 'recovery finished');
  assert.equal(h.byId('feedback-note').value, '');
  // Verify saved.drafts === undefined falls back cleanly to pending row drafts (revision -1 < 0).
  const id2 = {accountId: 'teacher-p1', kind: 'studio-media', id: JSON.stringify(['feedback', 'ctx-nosaved'])};
  const local2 = await h.store.saveLocal({blob: new Blob(['v2'], {type: 'video/webm'}), owner: 'teacher-p1'});
  await h.store.acceptMedia({
    mediaId: local2.media.id,
    target: id2,
    owner: 'teacher-p1',
    destination: {kind: 'reference', filename: 'only-row.webm'},
    mutation: {
      client_request_id: 'nosaved-job-1',
      attachment_token: 'nosaved-tok-1',
      filename: 'only-row.webm',
      studioIntent: {
        title: 'NoSaved',
        filename: 'only-row.webm',
        target: {id: 'e-ns', start: 1, end: 1, note: 'Row only', private_note: '', status: 'draft', clips: []},
        drafts: [{id: 'e-ns', start: 1, end: 1, note: 'Row only', private_note: '', status: 'draft', clips: []}],
        base: []
      }
    }
  });
  // Also ensure a non-array intent.drafts is ignored cleanly.
  const local3 = await h.store.saveLocal({blob: new Blob(['v3'], {type: 'video/webm'}), owner: 'teacher-p1'});
  await h.store.acceptMedia({
    mediaId: local3.media.id,
    target: id2,
    owner: 'teacher-p1',
    destination: {kind: 'reference', filename: 'nodrafts.webm'},
    mutation: {
      client_request_id: 'nosaved-job-2',
      attachment_token: 'nosaved-tok-2',
      filename: 'nodrafts.webm',
      studioIntent: {
        title: 'NoSaved',
        filename: 'nodrafts.webm',
        target: {id: 'e-ns', start: 1, end: 1, note: 'Row only', private_note: '', status: 'draft', clips: []},
        base: []
      }
    }
  });
  assert.equal(h.evalApi.close(true), true);
  assert.equal(h.evalApi.open({...ctx, key: 'ctx-nosaved', title: 'NoSaved'}), true);
  const markerList = h.root.querySelector('[data-evaluation-markers]');
  await h.waitUntil(() => markerList.children.some(m => /Row only/.test(m.title)), 'row-only draft restored to timeline');
  markerList.children[0].onclick();
  assert.equal(h.byId('feedback-note').value, 'Row only');
  h.evalApi.destroy();
});

test('P1 #2: explicitly removing unsaved feedback and clearing blank unsaved feedback persist to journal', async t => {
  const h = createEvaluationHarness(t);
  const ctx = {
    key: 'ctx-remove',
    title: 'Remove test',
    entries: [],
    canView: () => true,
    canEdit: () => true,
    seek: () => true,
    save: async e => [e]
  };
  assert.equal(h.evalApi.open(ctx, {createNew: true}), true);
  await h.waitUntil(() => !h.byId('editor-upload').disabled, 'initial recovery unlocked');
  h.byId('editor-upload').onclick();
  h.fileInput.files = [new File([new Uint8Array([7, 8])], 'unsaved.webm', {type: 'video/webm'})];
  h.fileInput.onchange();
  await h.waitUntil(() => h.notices.some(n => /attached/.test(n.msg)), 'unsaved clip attached');

  // Remove the unsaved feedback entry and verify durable state is cleared.
  h.byId('remove-feedback').onclick();
  await h.waitUntil(() => h.byId('feedback-editor').hidden === true && !h.byId('done-feedback').disabled, 'unsaved feedback removed');
  const identity = {accountId: 'teacher-p1', kind: 'studio-media', id: JSON.stringify(['feedback', 'ctx-remove'])};
  const afterRemove = await h.store.getDraft(identity, 'teacher-p1');
  assert.deepEqual(afterRemove.studentDraft.drafts, []);

  assert.equal(h.evalApi.close(), true);
  assert.equal(h.evalApi.open(ctx), true);
  await h.waitUntil(() => !h.byId('editor-upload').disabled, 'reopen unlocked');
  assert.equal(h.byId('feedback-editor').hidden, true);
  assert.equal(h.byId('no-feedback').hidden, false);

  // Also cover done() on a blank unsaved feedback item updating the durable journal.
  assert.equal(h.evalApi.open(ctx, {createNew: true}), true);
  h.byId('done-feedback').onclick();
  await h.waitUntil(() => !h.byId('done-feedback').disabled && h.panel.hidden === true, 'blank done completed');
  const afterDone = await h.store.getDraft(identity, 'teacher-p1');
  assert.deepEqual(afterDone.studentDraft.drafts, []);
  h.evalApi.destroy();
});

test('P1 #3: recovery locks mutations before async IndexedDB reads while keeping Close and playback accessible', async t => {
  let releaseDraftRead;
  let draftReadStarted = false;
  const h = createEvaluationHarness(t);
  const origGetDraft = h.store.getDraft.bind(h.store);
  let blockReads = true;
  h.store.getDraft = async (...args) => {
    if (blockReads) {
      draftReadStarted = true;
      await new Promise(r => { releaseDraftRead = r; });
    }
    return origGetDraft(...args);
  };
  const ctx = {
    key: 'ctx-guard',
    title: 'Guard test',
    entries: [{id: 'e-g', start: 2, end: 2, note: 'Original', private_note: '', status: 'draft', clips: []}],
    canView: () => true,
    canEdit: () => true,
    seek: () => true,
    save: async () => { throw Error('should not save while recovery holds guard'); }
  };

  assert.equal(h.evalApi.open(ctx), true);
  await h.waitUntil(() => draftReadStarted, 'getDraft started');
  // While IndexedDB read is still pending, mutation controls MUST already be locked.
  assert.equal(h.byId('feedback-note').readOnly, true);
  assert.equal(h.byId('done-feedback').disabled, true);
  assert.equal(h.byId('editor-upload').disabled, true);
  assert.equal(h.byId('remove-feedback').disabled, true);

  // Attempting edits/saves during recovery is blocked.
  h.byId('feedback-note').value = 'Attempted edit';
  h.byId('feedback-note').oninput();
  h.byId('done-feedback').onclick();
  assert.equal(h.byId('feedback-note').value, 'Attempted edit');
  assert.equal(h.notices.length, 0);

  // Playback and Close remain accessible during recovery reads.
  await h.player.play();
  assert.equal(h.evalApi.hasPendingWork(), false);
  h.byId('close-feedback').onclick();
  assert.equal(h.panel.hidden, true);
  assert.equal(h.evalApi.close(), true);

  // Release the old read after closing: it must not clobber a new context's recovery guard.
  const staleRelease = releaseDraftRead;
  let releaseSecondRead;
  h.store.getDraft = async (...args) => {
    if (blockReads && args[0].id.includes('ctx-guard-2')) {
      await new Promise(r => { releaseSecondRead = r; });
    }
    return origGetDraft(...args);
  };
  assert.equal(h.evalApi.open({...ctx, key: 'ctx-guard-2'}), true);
  await h.waitUntil(() => typeof releaseSecondRead === 'function', 'second read started');
  staleRelease();
  await new Promise(r => setTimeout(r, 20));
  // Still locked because second context's recovery operation is active.
  assert.equal(h.byId('done-feedback').disabled, true);
  blockReads = false;
  releaseSecondRead();
  await h.waitUntil(() => !h.byId('done-feedback').disabled, 'second recovery unlocked cleanly');
  h.evalApi.destroy();
});
