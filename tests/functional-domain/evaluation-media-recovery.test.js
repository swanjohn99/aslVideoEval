import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {createBrowserMediaStore} from '../../web/browser-media-store.js';
import {mountTeacherEvaluation} from '../../web/teacher-studio-evaluation.js';
import {IDBFactory} from 'fake-indexeddb';
import {createIndexedClassStorage} from '../../web/classes-data/workspace-store.js';
import {createTeacherFeedbackStore} from '../../web/teacher-feedback-controller.js';
import {acceptTeacherTimedFeedbackVideo, buildStudioRecordOwner} from '../../web/unit-discussion.js';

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
  get childNodes() { return this.children; }
  get firstChild() { return this.children[0] || null; }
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
    node._parent = this;
    return node;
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

test('teacher-studio-evaluation editor-record queues clip locally and attaches after recorder closes', async t => {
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
  t.after(() => hooks.deregister());
  const {mountTeacherEvaluation: mountEvalWithRecorder} = await import('../../web/teacher-studio-evaluation.js?cov-record=1');
  const {evalApi: api, byId, notices, waitUntil} = createEvaluationHarness(t, mountEvalWithRecorder);
  let captured;
  assert.equal(api.open({
    async acceptVideo({file, annotation}) {
      captured = file;
      return {annotation, entries: [annotation]};
    },
    ...context()
  }, {createNew: true}), true);
  byId('editor-record').onclick();
  await waitUntil(() => notices.some(n => /saved on this device as draft/.test(n.msg)), 'recorded draft accepted');
  assert.equal(captured.recordingSource, 'camera');
  assert.deepEqual([...new Uint8Array(await captured.arrayBuffer())], [9,8,7]);
  api.destroy();
});

function createEvaluationHarness(t, mount = mountTeacherEvaluation) {
  const prevDoc = globalThis.document;
  const prevConfirm = globalThis.confirm;
  const prevRAF = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = fn => fn();
  let confirmReply = true;
  globalThis.confirm = () => confirmReply;
  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    createElement: tag => { const el = new FakeEl(tag); el.ownerDocument = doc; return el; },
    createTextNode: textContent => ({nodeType: 3, textContent}),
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
  });
  const notices = [];
  const root = new FakeEl('div');
  root.ownerDocument = doc;
  const player = Object.assign(new FakeEl('video'), {paused: true, currentTime: 2, duration: 60, seeking: false});
  const evalApi = mount(root, {
    player,
    storage: {cachedPlaybackUrl: () => '', bindPlayer: async () => {}},
    notify: (msg, err) => notices.push({msg, err})
  });
  const panel = root.querySelector('.unit-comments').children.at(-1);
  const byId = id => [...panel.fields.values()].find(n => n.id === 'studio-evaluation-' + id);
  const fileInput = panel.children.find(c => c.type === 'file');
  const waitUntil = async (fn, msg) => {
    for (let i = 0; i < 150 && !fn(); i++) await new Promise(r => setTimeout(r, 10));
    assert.ok(fn(), msg);
  };
  return {notices, evalApi, root, panel, byId, fileInput, player, waitUntil, setConfirm: v => { confirmReply = v; }};
}

const selected = {id: 'a1', class_id: 'c1'};
const context = () => ({
  key: 'ctx', owner: buildStudioRecordOwner(selected, 'student'), authorId: 'teacher',
  videoInstanceId: 'submission', entries: [], canView: () => true, canEdit: () => true, seek: () => true
});

function upload(h) {
  h.byId('editor-upload').onclick();
  h.fileInput.files = [new File(['clip'], 'clip.webm', {type: 'video/webm'})];
  h.fileInput.onchange();
}

test('timed upload locks mutations during local acceptance and keeps notes private across reopening', async t => {
  const h = createEvaluationHarness(t);
  const ctx = context();
  let finish;
  ctx.acceptVideo = ({file, annotation}) => new Promise(resolve => {
    assert.equal(file.name, 'clip.webm');
    annotation.content.videos = [{instanceId: 'clip', assetId: 'local:clip'}];
    finish = () => resolve({annotation, entries: [annotation]});
  });
  h.evalApi.open(ctx, {createNew: true});
  for (const [id, text] of [['feedback-note', 'Check timing'], ['private-note', 'Internal']]) {
    h.byId(id).value = text;
    h.byId(id).oninput();
  }
  upload(h);
  assert.equal(h.byId('editor-upload').disabled, true);
  assert.equal(h.byId('feedback-note').readOnly, true);
  assert.equal(h.byId('close-feedback').disabled, false);
  assert.equal(h.evalApi.close(), false);
  finish();
  await h.waitUntil(() => !h.byId('editor-upload').disabled, 'accepted locally');
  assert.equal(ctx.entries[0].status, 'draft');
  assert.equal(ctx.entries[0].privateNote, 'Internal');
  assert.equal(ctx.entries[0].content.videos[0].assetId, 'local:clip');
  assert.equal(h.evalApi.hasPendingWork(), false);
  assert.equal(h.evalApi.close(), true);
  h.evalApi.open(ctx);
  assert.equal(h.byId('feedback-note').value, 'Check timing');
  assert.equal(h.byId('private-note').value, 'Internal');
  h.evalApi.destroy();
});

test('failed acceptance keeps unsaved edits until explicit removal and does not overwrite a different selection', async t => {
  const h = createEvaluationHarness(t);
  const ctx = context();
  ctx.acceptVideo = async () => { throw Error('Feedback changed'); };
  h.evalApi.open(ctx, {createNew: true});
  h.byId('feedback-note').value = 'Unsaved';
  h.byId('feedback-note').oninput();
  upload(h);
  await h.waitUntil(() => h.notices.some(n => n.err && n.msg === 'Feedback changed'), 'failure surfaced');
  assert.equal(h.byId('feedback-note').value, 'Unsaved');
  h.setConfirm(false);
  assert.equal(h.evalApi.open({...context(), key: 'different'}), false);
  h.setConfirm(true);
  h.byId('remove-feedback').onclick();
  await h.waitUntil(() => !h.evalApi.hasPendingWork(), 'removed unsaved draft');
  assert.deepEqual(ctx.entries, []);
  h.evalApi.destroy();
});

test('interrupted acceptance recovers a timed draft once, retaining the pin, request, revision and private note', async t => {
  const indexedDB = new IDBFactory();
  const accountId = 'teacher';
  const store = createBrowserMediaStore({indexedDB, accountId});
  t.after(() => store.close());
  const mediaSession = {
    userId: accountId, store, ready: Promise.resolve(),
    saveLocal: ({blob}) => store.saveLocal({blob, owner: accountId}),
    acceptMedia: args => store.acceptMedia({...args, owner: accountId})
  };
  const storage = {mediaSession, records: new Map()};
  const open = () => createTeacherFeedbackStore({
    accountId, mediaSession, mediaStorage: storage, online: () => false,
    storage: createIndexedClassStorage({environment: 'teacher-feedback', origin: 'https://app.test', accountId, fixture: 'timed', schema: 1}, indexedDB)
  });
  const first = open();
  const annotation = {id: 'note', owner: context().owner, authorId: accountId, authorRole: 'teacher',
    purpose: 'timedFeedback', timestampMs: 1250, videoInstanceId: 'submission', privateNote: 'Internal',
    status: 'draft', content: {richText: [], videos: []}, createdAt: 1, updatedAt: 1};
  let accepted;
  await assert.rejects(acceptTeacherTimedFeedbackVideo({
    userId: accountId, studentId: 'student', selected, annotation, storage, feedbackStore: first,
    file: new File(['clip'], 'clip.webm', {type: 'video/webm'}), expectedTeacherRevision: 3,
    onBeforeStoreWrite: op => { accepted = op; throw Error('Interrupted'); }
  }), /Interrupted/);
  first.close();
  const next = open();
  t.after(() => next.close());
  await next.recover();
  await next.recover();
  const state = await next.getStudentState('a1', 'student');
  assert.equal(state.pending_ops.length, 1);
  assert.equal(state.pending_ops[0].client_request_id, accepted.clientRequestId);
  assert.equal(state.pending_ops[0].expected_teacher_revision, 3);
  assert.deepEqual(state.projected.annotations, [accepted.annotation]);
  assert.equal(state.projected.annotations[0].privateNote, 'Internal');
  const media = await store.getMedia(accepted.mediaId, accountId);
  assert.ok(media.pins.some(pin => pin.startsWith('domain-pending:')));
});
