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
  byId('editor-record').onclick();
  for (let i = 0; i < 100 && !notices.some(n => /attached/.test(n.msg)); i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(notices.some(n => /attached/.test(n.msg)), JSON.stringify(notices));
  api.destroy();
});
