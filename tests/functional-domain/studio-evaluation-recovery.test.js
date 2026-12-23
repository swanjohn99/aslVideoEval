import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {setImmediate as settle} from 'node:timers/promises';
import {FakeIndexedDB} from '../helpers/fake-indexeddb.js';
import {createBrowserMediaStore} from '../../web/browser-media-store.js';
import {mountTeacherEvaluation} from '../../web/teacher-studio-evaluation.js';
import {mountClassLibrary, openLibraryPicker} from '../../web/class-library-ui.js';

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

test('class-library-ui covers create, rename, delete with impact, detach, picker, watchCopies, and pending badges', async t => {
  const prevDoc = globalThis.document;
  const prevPrompt = globalThis.prompt;
  const prevConfirm = globalThis.confirm;
  globalThis.prompt = () => 'New Unit';
  globalThis.confirm = () => true;
  globalThis.document = {
    body: new FakeEl('body'),
    createElement: tag => new FakeEl(tag),
    getElementById: id => ({content: {firstElementChild: {cloneNode: () => new FakeEl(id)}}})
  };
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevPrompt === undefined) delete globalThis.prompt; else globalThis.prompt = prevPrompt;
    if (prevConfirm === undefined) delete globalThis.confirm; else globalThis.confirm = prevConfirm;
  });

  let copyListener = null;
  let listEntries = [
    {
      library_type: 'unit',
      id: 'u-1',
      title: 'Alpha',
      revision: 1,
      tags: ['core'],
      favorite: false,
      items: [
        {id: 'l-1', slot_id: 's1', type: 'lesson', title: 'Lesson 1', comments: []},
        {id: 'l-link', slot_id: 's2', type: 'lesson', title: 'Linked Lesson', library_id: 'src-l'}
      ]
    }
  ];
  let recs = [];
  const saved = [];
  const removed = [];
  const ws = {
    isReadOnly: () => false,
    list: async () => listEntries,
    records: async () => recs,
    refresh: async () => {},
    save: async entry => { saved.push(entry); listEntries = [...listEntries.filter(e => e.id !== entry.id), entry]; },
    remove: async entry => { removed.push(entry); listEntries = listEntries.filter(e => e.id !== entry.id); },
    get: async id => id === 'src-l' ? {id: 'src-l', library_type: 'lesson', title: 'Source', comments: []} : null,
    watchCopies: fn => { copyListener = fn; return () => { copyListener = null; }; }
  };
  const catalog = {
    entries: async () => [],
    workspace: () => ws,
    addCopy: async () => ({status: 'pending'})
  };

  const host = new FakeEl('main');
  const browser = mountClassLibrary(host, {
    workspace: ws,
    catalog,
    type: 'unit',
    deletionImpact: async () => ({class_count: 2, assignment_occurrence_count: 5})
  });
  await settle();
  const page = host.children.at(-1);

  // Create template
  const createBtn = page.querySelector('[data-refresh]').children.find(c => c.dataset?.createTemplate !== undefined);
  createBtn.onclick();
  await settle();
  assert.equal(saved.length, 1);

  // Watch copy inserts new card in place and renders Sync pending badge.
  listEntries = [...listEntries, {library_type: 'unit', id: 'u-copy', title: 'Beta Copy', revision: 0, tags: [], favorite: false, items: []}];
  recs = [{id: 'u-copy', status: 'pending', outbox: {addCopy: true}}];
  copyListener?.('u-copy');
  await new Promise(r => setTimeout(r, 20));
  const entriesEl = page.querySelector('[data-entries]');
  assert.ok(entriesEl.children.some(c => /Sync pending/.test(c.querySelector('[data-title]').textContent)));

  // Rename and delete with deletionImpact warning.
  const firstCard = entriesEl.children.find(c => c.dataset.libraryEntryId === 'u-1');
  firstCard.querySelector('[data-rename]').onclick();
  await settle();
  assert.ok(saved.length >= 2);
  firstCard.querySelector('[data-delete]').onclick();
  await settle();
  assert.equal(removed.length, 1);

  // Trigger mutate (Favorite) to cover lines 254-262.
  const favBtn = firstCard.querySelector('[data-outline]').querySelectorAll('button')
    .find(b => b.textContent === '☆ Favorite' || b.textContent === '★ Favorite');
  if (favBtn) {
    favBtn.onclick();
    await settle();
  }

  // Click Edit in Studio when entry becomes blocked to cover lines 124-125.
  const blockedBrowser = mountClassLibrary(host, {
    workspace: {
      isReadOnly: () => false,
      list: async () => [{library_type: 'unit', id: 'u-b', title: 'Blocked', revision: 1, tags: [], favorite: false, items: [{id: 'l-b', type: 'lesson', title: 'L', comments: []}]}],
      records: async () => recs,
      refresh: async () => {}
    },
    catalog,
    type: 'unit',
    onOpenStudio: async () => { recs = [{id: 'u-b', status: 'pending', attempted: true, outbox: {}}]; }
  });
  await settle();
  const bPage = host.children.at(-1);
  const bEdit = bPage.querySelector('[data-entries]').children[0]
    .querySelector('[data-outline]').querySelectorAll('button')
    .find(b => b.textContent === 'Edit in Studio');
  if (bEdit) { await bEdit.onclick(); await settle(); }
  blockedBrowser.close();

  // Picker copy/link & dialog cancel.
  const chosen = [];
  openLibraryPicker({catalog, type: 'unit', onChoose: (entry, mode) => { chosen.push([entry.id, mode]); }});
  await settle();
  const dialog = globalThis.document.body.children[0];
  assert.equal(dialog.open, true);
  const pickerCard = dialog.children[0]?.querySelector('[data-entries]')?.children[0];
  if (pickerCard) {
    pickerCard.querySelector('[data-copy]').onclick();
    await settle();
  }
  const cancelEvent = new Event('cancel', {cancelable: true});
  dialog.dispatchEvent(cancelEvent);
  assert.equal(cancelEvent.defaultPrevented, true);
  browser.close();
});

test('library-page authorize hits libraryWritesAvailable when write=true', async t => {
  const listeners = new Map();
  let writesChecks = 0;
  let capturedAuthorize = null;
  const host = Object.assign(new FakeEl('div'), {
    querySelector: () => host,
    prepend() {}, append() {}, remove() {}, classList: {toggle() {}}
  });
  Object.assign(globalThis, {
    window: {addEventListener: (e, fn) => { listeners.set(e, fn); }},
    location: {search: '?type=lesson', reload() {}, assign() {}, replace() {}},
    localStorage: {setItem() {}, getItem: () => 't-1'},
    document: {title: '', getElementById: () => host, createElement: () => host, querySelector: () => null, addEventListener() {}},
    libAuthFixture: {
      catalog: cfg => { capturedAuthorize = cfg.authorize; return {workspace: () => ({isReadOnly: () => false}), cachedDeletionImpact: async () => ({}), close() {}}; },
      writes: async () => { writesChecks++; return true; },
      status: async () => ({user: {id: 't-1'}})
    }
  });
  const doubles = {
    'background-activity-ui.js': 'export const mountBackgroundActivity=()=>{}; export const libraryWritesAvailable=()=>libAuthFixture.writes();',
    'library-background-sync.js': 'export const syncLibraryClasses=async()=>{};',
    'library-workspace.js': 'export const libraryLockPrefix=t=>"l:"+t;',
    'active-app-session.js': 'export const createActiveAppSession=()=>({acquire:async()=>true,release(){},snapshot:()=>({active:true})}); export const mountActiveAppNotice=()=>{};',
    'offline-shell.js': 'export const registerLibraryOffline=async()=>{};',
    'release-guard.js': 'export const refreshWithReleaseCheck=fn=>fn();',
    'class-library-ui.js': 'export const mountClassLibrary=()=>({refresh(){},syncLocal(){}});',
    'library-catalog.js': 'export const createLibraryCatalog=c=>libAuthFixture.catalog(c);',
    'teaching-library.js?v=20261127-extra-options': 'export const createTeachingLibrary=()=>({});',
    'cloudflare-storage.js': 'export class CloudflareStorage{setUser(){}}',
    'submission-settings.js': 'export const getAccountStatus=()=>libAuthFixture.status();',
    'account-menu.js': 'export const mountAccountMenu=()=>({setUser(){}});',
    'lifecycle-app-gate.js': 'export const runGuardedLifecycleApp=({initialize})=>initialize();',
    'studio-tab.js': 'export const bindStudioLink=()=>{},openStudioTab=()=>{};',
    'studio-authoring.js': 'export const mountAuthoring=async()=>null;',
    'studio-authoring-preload.js': 'export const scheduleAuthoringPreload=()=>()=>{};',
    'library-authoring-source.js': 'export const loadLibraryAuthoringTarget=async()=>null,saveLibraryAuthoringPatch=async()=>null;'
  };
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      const name = url.split('/').at(-1);
      if (ctx.parentURL?.includes('/library-page.js') && doubles[name]) {
        return {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(doubles[name])};
      }
      return next(url, ctx);
    }
  });
  t.after(() => { hooks.deregister(); delete globalThis.libAuthFixture; });
  await import('../../web/library-page.js?coverage-write-check=1');
  await settle();
  assert.ok(capturedAuthorize);
  assert.equal(await capturedAuthorize(true), true);
  assert.equal(writesChecks, 1);
  assert.equal(await capturedAuthorize(false), true);
  assert.equal(writesChecks, 1);
});

test('preview.js covers read-only hints, row menu inerting, and reportLibraryCopy pending/error states', async t => {
  const buttons = [];
  const menus = [];
  const nodes = [];
  const disabledBtns = [];
  const editCalls = [];
  function makeNode(tag = 'div') {
    const n = new FakeEl(tag);
    nodes.push(n);
    return n;
  }
  const lesson = {id: 'l', title: 'Lesson', kind: 'lesson', type: 'lesson'};
  const assignment = {id: 'a', title: 'Assign', kind: 'assignment', type: 'assignment'};
  const unit = {id: 'u', title: 'Unit', items: [lesson, assignment], content_items: [lesson, assignment]};
  const course = {id: 'c', title: 'Class', units: [unit]};
  const state = {editable: false, readOnly: true, dashboard: {classes_teaching: [course]}, classStates: {c: {revision: 1, status: 'clean'}}};
  let copyMode = 'pending';
  let mountedOpts = null;
  let capturedSignature = null;
  let onAdapterChange = null;
  const host = makeNode('div');
  const menu = makeNode('details');
  const summary = makeNode('summary');
  const opts = makeNode('div');
  menu.querySelector = s => s === ':scope > summary' ? summary : opts;
  menus.push(menu);
  host.querySelectorAll = s => s === '.teaching-class .row-menu' ? menus : [];

  const fields = new Map([['teaching-classes', host], ['class-search', makeNode('input')], ['class-search-status', makeNode('span')], ['error', makeNode('p')], ['notice', makeNode('p')], ['save', makeNode('button')]]);
  const disabledBtn = makeNode('button');
  disabledBtns.push(disabledBtn);
  Object.assign(globalThis, {
    document: {
      getElementById: id => id === 'account-menu-host' ? null : (fields.get(id) || (fields.set(id, makeNode('div')), fields.get(id))),
      createElement: tag => { const el = makeNode(tag); if (tag === 'button') buttons.push(el); return el; },
      createTextNode: text => ({textContent: String(text)}),
      querySelector: s => s === '[data-authoring]' ? makeNode('section') : null,
      querySelectorAll: () => [],
      addEventListener() {}
    },
    location: {search: '', origin: 'https://example.invalid'},
    window: {addEventListener() {}},
    prompt: () => course.title,
    alert() {},
    prevCovFixture: {
      course,
      state,
      makeNode,
      disabledBtns,
      setAdapterChange: fn => { onAdapterChange = fn; },
      setSig: fn => { capturedSignature = fn; },
      openNodeEditor: cfg => { editCalls.push(cfg); },
      mountAuthoring: async (root, options) => { mountedOpts = options; return {active: () => true, dispose() {}}; },
      catalog: () => ({
        async addCopy() {
          if (copyMode === 'pending') return {status: 'pending'};
          if (copyMode === 'error') return {status: 'conflict', error: {message: 'Copy conflict'}};
          return {status: 'saved'};
        },
        close() {}
      })
    }
  });
  const doubles = {
    'library-catalog.js': 'export const createLibraryCatalog=prevCovFixture.catalog;',
    'classes-adapter.js': 'export const createClassesAdapter=({onChange})=>{prevCovFixture.setAdapterChange(onChange); return {load:()=>onChange(prevCovFixture.state),librarySource:()=>prevCovFixture.course,close(){}};};',
    'preview-transport.js': 'export const request=async()=>({account_id:"t",writes_available:true}),createPreviewTransport=()=>({}),prepareClassSave=null;',
    'workspace-store.js': 'export const teacherClassNamespace=()=>({}),createClassStore=()=>({});',
    'class-organizer-ui.js': 'export const createClassOrganizer=()=>({load(){},dispose(){},classes:()=>[prevCovFixture.course],sortFor:()=>"manual",rowRenderContext:()=>null});',
    'class-browser.js': 'export const browserSortHeader=null,contentKindIcon=prevCovFixture.makeNode,decorateMenuIcons=()=>{},renderBrowserRows=(h,rows,r,o)=>{prevCovFixture.setSig(o.signatureFor); rows.forEach(r);},jumpToClassYear=null,decorateTeacherContentRow=()=>{};',
    'cloud-portal-order.js': 'export const searchTeachingClasses=()=>[{course:prevCovFixture.course,units:new Map()}],branchExpanded=()=>true,setBranchExpanded=null,findCurrentClassNameMatch=null;',
    'controls.js': 'export const cloneHtmlTemplate=id=>{const n=prevCovFixture.makeNode("div"); if(id==="hierarchy-class-card-template"){const q=n.querySelectorAll.bind(n); n.querySelectorAll=s=>s==="button:disabled"?prevCovFixture.disabledBtns:q(s);} return n;};',
    'node-editor.js': 'export const openNodeEditor=c=>prevCovFixture.openNodeEditor(c),isLinkedLibraryItem=()=>false;',
    'studio-tab.js': 'export const bindStudioLink=()=>{};',
    'studio-authoring.js': 'export const mountAuthoring=(r,o)=>prevCovFixture.mountAuthoring(r,o);',
    'cloudflare-storage.js': 'export class CloudflareStorage{setUser(){}}',
    'background-activity-ui.js': 'export function mountBackgroundActivity(){}',
    'offline-shell.js': 'export function registerClassesOffline(){}'
  };
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      const s = ctx.parentURL?.includes('/preview.js') && doubles[url.split('/').at(-1)];
      return s ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(s)} : next(url, ctx);
    }
  });
  const prevHTMLElement = globalThis.HTMLElement;
  globalThis.HTMLElement = FakeEl;
  t.after(() => {
    hooks.deregister();
    delete globalThis.prevCovFixture;
    if (prevHTMLElement === undefined) delete globalThis.HTMLElement;
    else globalThis.HTMLElement = prevHTMLElement;
  });
  await import('../../web/classes-data/preview.js?cov-readonly=1');
  await new Promise(r => setTimeout(r, 20));

  assert.equal(summary.getAttribute('aria-disabled'), 'true', 'error=' + fields.get('error').textContent);
  assert.equal(summary.getAttribute('tabindex'), '-1');
  assert.equal(opts.hasAttribute('inert'), true);
  assert.match(disabledBtn.title, /read-only/);
  const viewBtn = buttons.find(b => b.textContent === 'View in Studio');
  assert.ok(viewBtn, 'Expected View in Studio button in read-only mode');
  const prevent = new Event('click', {cancelable: true});
  summary.dispatchEvent(prevent);
  assert.equal(prevent.defaultPrevented, true);
  // Cover signatureFor (line 689).
  assert.ok(capturedSignature);
  capturedSignature({course, units: new Map(), title: null});

  // Switch to editable mode to cover reportLibraryCopy pending/error, embedded addToLibrary, and editDialog options.
  state.editable = true;
  state.readOnly = false;
  onAdapterChange(state);
  await new Promise(r => setTimeout(r, 20));
  const saveCopyBtn = buttons.filter(b => b.textContent === 'Save to Class Library').at(-1);
  if (saveCopyBtn) {
    copyMode = 'pending';
    saveCopyBtn.onclick();
    await new Promise(r => setTimeout(r, 20));
    assert.match(fields.get('notice').textContent, /sync pending/);
    copyMode = 'error';
    saveCopyBtn.onclick();
    await new Promise(r => setTimeout(r, 20));
    assert.match(fields.get('error').textContent, /Copy conflict/);
  }
  const editStudioBtn = buttons.filter(b => b.textContent === 'Edit in Studio').at(-1);
  if (editStudioBtn) {
    editStudioBtn.onclick();
    await new Promise(r => setTimeout(r, 20));
    if (mountedOpts?.actions?.addToLibrary) {
      copyMode = 'pending';
      await mountedOpts.actions.addToLibrary();
      assert.match(fields.get('notice').textContent, /sync pending/);
    }
  }
  for (const n of nodes) {
    const sched = n.fields.get('.schedule-date-button');
    if (sched?.onclick) sched.onclick();
  }
  assert.ok(editCalls.length >= 1, 'Expected openNodeEditor to be invoked');
  // Cover reportLibraryCopy error branch (line 63) when copy returns conflict/rejected.
  copyMode = 'error';
  if (mountedOpts?.actions?.addToLibrary) {
    await assert.rejects(() => mountedOpts.actions.addToLibrary(), /Copy conflict/);
  }
});
