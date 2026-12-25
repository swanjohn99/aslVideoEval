import test from 'node:test';
import assert from 'node:assert/strict';

function createMockElement(tag = 'div', id = '') {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    id,
    dataset: {},
    style: {},
    hidden: false,
    disabled: false,
    readOnly: false,
    value: '',
    textContent: '',
    contentEditable: 'false',
    files: [],
    parentElement: null,
    parentNode: null,
    get ownerDocument() { return globalThis.document; },
    after() {},
    get childNodes() { return children; },
    get children() { return children; },
    classList: {
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) { classes.delete(name); return false; }
          classes.add(name); return true;
        }
        if (force) classes.add(name); else classes.delete(name);
        return Boolean(force);
      },
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); }
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event);
      return true;
    },
    click() {
      if (typeof this.onclick === 'function') this.onclick({preventDefault() {}, stopPropagation() {}});
      this.dispatchEvent({type: 'click', preventDefault() {}, stopPropagation() {}});
    },
    append(...nodes) {
      for (const n of nodes) {
        if (n?.isFragment) { this.append(...n.childNodes); continue; }
        if (typeof n === 'string') { children.push({nodeType: 3, textContent: n}); continue; }
        n.parentElement = this;
        n.parentNode = this;
        children.push(n);
      }
    },
    replaceChildren(...nodes) {
      children.length = 0;
      this.append(...nodes);
    },
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.childNodes.indexOf(this);
      if (idx >= 0) this.parentElement.childNodes.splice(idx, 1);
      this.parentElement = null;
      this.parentNode = null;
    },
    contains(node) {
      if (node === this) return true;
      return children.some(c => c === node || (typeof c.contains === 'function' && c.contains(node)));
    },
    pause() {},
    load() {},
    focus() {},
    select() {},
    querySelectorAll(selector) {
      const results = [];
      const walk = node => {
        for (const c of node.childNodes || []) {
          if (c.nodeType !== 1) continue;
          if (
            (selector === '[id]' && c.id) ||
            (selector === '[data-unit-format]' && c.dataset.unitFormat) ||
            (selector === '[data-attachment-control]' && c.dataset.attachmentControl)
          ) results.push(c);
          walk(c);
        }
      };
      walk(this);
      return results;
    },
    querySelector(selector) {
      const fieldMatch = /^\[data-lesson-field="([^"]+)"\]$/.exec(selector);
      if (fieldMatch) {
        const key = fieldMatch[1];
        const stack = [...children];
        while (stack.length) {
          const c = stack.shift();
          if (c.nodeType !== 1) continue;
          if (c.dataset.lessonField === key) return c;
          stack.push(...(c.childNodes || []));
        }
        return null;
      }
      return this.querySelectorAll(selector)[0] || null;
    }
  };
  return el;
}

function installMinimalDom(t) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNode = globalThis.Node;
  const prevEvent = globalThis.Event;
  globalThis.Node = {TEXT_NODE: 3, ELEMENT_NODE: 1};
  if (typeof globalThis.Event !== 'function') {
    globalThis.Event = class Event { constructor(type) { this.type = type; } };
  }
  globalThis.document = {
    activeElement: null,
    createElement: tag => createMockElement(tag),
    createTextNode: text => ({nodeType: 3, textContent: String(text)}),
    createDocumentFragment: () => {
      const kids = [];
      return {
        isFragment: true,
        childNodes: kids,
        append(...nodes) {
          for (const n of nodes) {
            if (n?.isFragment) kids.push(...n.childNodes);
            else kids.push(n);
          }
        }
      };
    }
  };
  globalThis.window = {
    getSelection: () => null,
    addEventListener() {},
    removeEventListener() {}
  };
  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.Node = prevNode;
    globalThis.Event = prevEvent;
  });
}

test('createTeachingDescriptionEditor exposes shared pending-state contract and non-silent flush()', async t => {
  installMinimalDom(t);
  const {createTeachingDescriptionEditor} = await import('../../web/teaching-description.js');

  const editorEl = createMockElement('div');
  const imageParent = createMockElement('div');
  const imageInput = createMockElement('input');
  imageParent.append(imageInput);

  let release = null;
  const pendingChanges = [];
  const flushed = [];
  const notices = [];
  const storage = {
    user: {id: 'u1'},
    registerAttachment() {},
    async saveAttachment(file, {signal}) {
      await new Promise(resolve => { release = resolve; });
      if (signal?.aborted) throw new Error('Aborted');
      return {type: 'attachment', id: 'attachment:11111111-1111-4111-8111-111111111111', name: file.name, size: file.size || 4, created_at: 1};
    }
  };

  const desc = createTeachingDescriptionEditor({
    editor: editorEl,
    imageInput,
    storage,
    notify: (msg, isErr) => notices.push({msg, isErr}),
    onChange: (id, value) => flushed.push({id, value}),
    onPendingChange: pending => pendingChanges.push(pending)
  });

  // Idle flush returns true when unselected or selected.
  assert.equal(desc.hasPending(), false);
  assert.equal(desc.flush(), true);
  desc.select('doc-1', [{type: 'text', text: 'Hello'}]);
  assert.equal(desc.flush(), true);
  assert.equal(flushed.length, 1);

  // Start delayed image preparation: hasPending() becomes true, flush() returns false.
  const imgFile = {name: 'photo.png', type: 'image/png', size: 12};
  const task = desc.insertImages([imgFile]);
  assert.equal(desc.hasPending(), true);
  assert.equal(desc.flush(), false);
  assert.deepEqual(pendingChanges, [true]);

  // Complete preparation: hasPending() returns to false and flush() succeeds.
  release();
  await task;
  assert.equal(desc.hasPending(), false);
  assert.deepEqual(pendingChanges, [true, false]);
  assert.equal(desc.flush(), true);

  // cancelPending() aborts in-flight work and clears pending state immediately.
  const task2 = desc.insertImages([imgFile]);
  assert.equal(desc.hasPending(), true);
  desc.cancelPending();
  assert.equal(desc.hasPending(), false);
  release();
  await task2;
  assert.deepEqual(pendingChanges, [true, false, true, false]);

  // Encode/onChange error causes flush() to return false and notify.
  const errDesc = createTeachingDescriptionEditor({
    editor: createMockElement('div'),
    imageInput: createMockElement('input'),
    notify: (msg, isErr) => notices.push({msg, isErr}),
    onChange: () => { throw new Error('save failed'); }
  });
  errDesc.select('doc-err', []);
  assert.equal(errDesc.flush(), false);
  assert.equal(notices.some(n => n.isErr && n.msg === 'save failed'), true);
});

test('createLessonContentEditor blocks Save to Library while pending, preserves Clear, and restores availability', async t => {
  installMinimalDom(t);
  const {createLessonContentEditor} = await import('../../web/lesson-content-editor.js');

  const root = createMockElement('section');
  const ids = [
    'unit-lesson-title', 'unit-lesson-video-preview', 'unit-lesson-no-video',
    'unit-lesson-record', 'unit-lesson-upload', 'unit-lesson-video-file',
    'unit-lesson-remove-video', 'unit-lesson-media-status', 'unit-lesson-description',
    'unit-lesson-image-file', 'unit-lesson-insert-image', 'unit-lesson-clear-description',
    'unit-lesson-from-unit', 'unit-lesson-from-assignment', 'unit-lesson-save-library'
  ];
  const byId = {};
  for (const id of ids) {
    const tag = id.includes('video-preview') ? 'video' : id.includes('file') || id.includes('title') ? 'input' : id.includes('status') || id.includes('no-video') ? 'p' : 'button';
    const el = createMockElement(tag, id);
    byId[id] = el;
    root.append(el);
  }
  const fmt = createMockElement('button');
  fmt.dataset.unitFormat = 'bold';
  root.append(fmt);

  let release = null;
  let saveCalls = 0;
  const notices = [];
  const storage = {
    user: {id: 'u1'},
    registerAttachment() {},
    cachedPlaybackUrl: async () => '',
    async saveAttachment(file, {signal}) {
      await new Promise(resolve => { release = resolve; });
      if (signal?.aborted) throw new Error('Aborted');
      return {type: 'attachment', id: 'attachment:22222222-2222-4222-8222-222222222222', name: file.name, size: 10, created_at: 2};
    }
  };

  const host = createLessonContentEditor({
    root,
    storage,
    notify: (msg, isErr) => notices.push({msg, isErr}),
    onSaveLibrary: () => { saveCalls++; }
  });

  host.select({id: 'lesson-a', title: 'Lesson A', description: []});
  assert.equal(byId['unit-lesson-media-status'].getAttribute('role'), 'status');
  assert.equal(host.hasPendingAttachments(), false);
  assert.equal(host.isBusy(), false);

  const imgFile = {name: 'slide.png', type: 'image/png', size: 10};
  const prep = host.editor.insertImages([imgFile]);
  assert.equal(host.hasPendingAttachments(), true);
  assert.equal(host.isBusy(), true);
  assert.equal(byId['unit-lesson-save-library'].disabled, true);
  assert.equal(byId['unit-lesson-save-library'].getAttribute('aria-busy'), 'true');
  assert.equal(byId['unit-lesson-media-status'].textContent, 'Preparing attachments…');

  // Re-selecting the same lesson while pending does not wipe pending preparation.
  host.select({id: 'lesson-a', title: 'Lesson A', description: []});
  assert.equal(host.hasPendingAttachments(), true);

  // Direct click on Save to Library while pending blocks without invoking onSaveLibrary.
  byId['unit-lesson-save-library'].click();
  assert.equal(saveCalls, 0);
  assert.equal(notices.some(n => n.isErr && /prepared/i.test(n.msg)), true);

  // Complete preparation -> save restores and succeeds.
  release();
  await prep;
  assert.equal(host.hasPendingAttachments(), false);
  assert.equal(byId['unit-lesson-save-library'].disabled, false);
  byId['unit-lesson-save-library'].click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(saveCalls, 1);

  // Switching lessons while pending cancels preparation cleanly.
  const prep2 = host.editor.insertImages([imgFile]);
  assert.equal(host.hasPendingAttachments(), true);
  host.select({id: 'lesson-b', title: 'Lesson B', description: []});
  assert.equal(host.hasPendingAttachments(), false);
  release();
  await prep2;
  assert.deepEqual(host.getDescription(), []);
});

test('createCommentEditor exposes onPendingChange and cancelPending()', async t => {
  installMinimalDom(t);
  const {createCommentEditor} = await import('../../web/studio-comment-rich-text.js');

  let release = null;
  const pendingEvents = [];
  const storage = {
    user: {id: 'u1'},
    async saveAttachment(file, {signal}) {
      await new Promise(resolve => { release = resolve; });
      if (signal?.aborted) throw new Error('Aborted');
      return {type: 'attachment', id: 'attachment:3', name: file.name, size: 10, created_at: 3};
    }
  };
  const comment = createCommentEditor({
    storage,
    onPendingChange: isPending => pendingEvents.push(isPending)
  });

  // Trigger drop with an image file.
  comment.editor.dispatchEvent({
    type: 'drop',
    preventDefault() {},
    dataTransfer: {files: [{name: 'pic.png', type: 'image/png', size: 10}]}
  });
  assert.equal(comment.hasPending(), true);
  assert.equal(comment.isValid(), false);
  assert.deepEqual(pendingEvents, [true]);

  comment.cancelPending();
  assert.equal(comment.hasPending(), false);
  assert.equal(comment.isValid(), true);
  assert.deepEqual(pendingEvents, [true, false]);
  release();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(comment.read().rich_text.length, 0);
});

test('createTeachingLibrary blocks saveEntry, updates status, guards input, and reports hasPendingWork while preparing', async t => {
  installMinimalDom(t);
  const prevStorage = globalThis.localStorage;
  const prevHistory = globalThis.history;
  const prevLocation = globalThis.location;
  const prevMO = globalThis.MutationObserver;
  const prevRAF = globalThis.requestAnimationFrame;
  const storeData = new Map();
  globalThis.localStorage = {
    getItem: k => storeData.has(k) ? storeData.get(k) : null,
    setItem: (k, v) => storeData.set(k, String(v)),
    removeItem: k => storeData.delete(k)
  };
  globalThis.history = {state: null, replaceState() {}, pushState() {}};
  globalThis.location = {search: '', origin: 'https://example.invalid'};
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.requestAnimationFrame = () => 0;
  t.after(() => {
    if (prevStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevStorage;
    if (prevHistory === undefined) delete globalThis.history; else globalThis.history = prevHistory;
    if (prevLocation === undefined) delete globalThis.location; else globalThis.location = prevLocation;
    if (prevMO === undefined) delete globalThis.MutationObserver; else globalThis.MutationObserver = prevMO;
    if (prevRAF === undefined) delete globalThis.requestAnimationFrame; else globalThis.requestAnimationFrame = prevRAF;
  });

  const byId = new Map();
  const makeRichEl = id => {
    const el = createMockElement('div', id);
    el.content = {firstElementChild: {cloneNode: () => makeRichEl(id + '-clone')}};
    el.closest = () => null;
    el.before = () => {};
    el.matches = () => false;
    el.scrollIntoView = () => {};
    el.querySelector = sel => makeRichEl(sel);
    el.querySelectorAll = () => [];
    el.lastElementChild = createMockElement('div', id + '-last');
    return el;
  };
  const pageEl = makeRichEl('teaching-library-page');
  pageEl.hidden = true;
  byId.set('teaching-library-page', pageEl);
  globalThis.document.body = {append() {}};
  globalThis.document.createComment = () => makeRichEl('comment');
  globalThis.document.addEventListener = () => {};
  globalThis.document.querySelector = sel => makeRichEl(sel);
  globalThis.document.querySelectorAll = () => [];
  globalThis.document.getElementById = id => {
    if (!byId.has(id)) byId.set(id, makeRichEl(id));
    return byId.get(id);
  };
  const prevCreate = globalThis.document.createElement;
  globalThis.document.createElement = tag => {
    const el = prevCreate(tag);
    el.closest = () => null;
    el.before = () => {};
    el.matches = () => false;
    return el;
  };
  let confirmCalls = 0;
  globalThis.window.confirm = () => { confirmCalls++; return true; };
  globalThis.window.location = globalThis.location;

  let release = null;
  let saveRequests = 0;
  const {createTeachingLibrary} = await import('../../web/teaching-library.js');
  const lib = createTeachingLibrary({
    request: async (_path, opts) => {
      if (opts?.method === 'POST' || opts?.method === 'PATCH') saveRequests++;
      return {entries: []};
    },
    storage: {
      user: {id: 'teacher-node'},
      registerAttachment() {},
      cachedPlaybackUrl: async () => '',
      async saveAttachment(file, {signal}) {
        await new Promise(resolve => { release = resolve; });
        if (signal?.aborted) throw new Error('Aborted');
        return {type: 'attachment', id: 'attachment:33333333-3333-4333-8333-333333333333', name: file.name, size: 10, created_at: 3};
      }
    },
    notify() {},
    pendingNamespace: 'node-367'
  });

  lib.open('response', {navigate: false, initial: {title: 'Node response', description: []}});
  const descEl = globalThis.document.getElementById('teaching-library-description');
  const saveBtn = globalThis.document.getElementById('teaching-library-save');
  const syncStatus = globalThis.document.getElementById('teaching-library-sync-status');
  const errEl = globalThis.document.getElementById('teaching-library-validation-error');

  // Start delayed attachment preparation via drop.
  descEl.dispatchEvent({
    type: 'drop',
    preventDefault() {},
    dataTransfer: {files: [{name: 'node-pic.png', type: 'image/png', size: 10}]}
  });
  assert.equal(lib.hasPendingWork(), true);
  assert.equal(saveBtn.disabled, true);
  assert.equal(syncStatus.textContent, 'Preparing attachments…');

  // Typing while preparing does not throw or break state.
  descEl.dispatchEvent({type: 'input'});
  assert.equal(saveBtn.disabled, true);

  // Forced Save click while preparing blocks and displays validation error.
  saveBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(saveRequests, 0);
  assert.equal(errEl.hidden, false);
  assert.match(errEl.textContent, /still being prepared/i);

  // Completing preparation clears the pending validation error and restores Save.
  release();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(errEl.hidden, true);
  assert.equal(saveBtn.disabled, false);

  // Clicking Save now flushes and persists the completed entry.
  saveBtn.click();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(saveRequests, 1);

  // Reopen via New entry and close while preparing prompts discard confirmation.
  globalThis.document.getElementById('teaching-library-new-entry').click();
  descEl.dispatchEvent({
    type: 'drop',
    preventDefault() {},
    dataTransfer: {files: [{name: 'node-pic-2.png', type: 'image/png', size: 10}]}
  });
  assert.equal(lib.close({navigate: false}), true);
  assert.equal(confirmCalls, 1);
  release();
  await new Promise(r => setTimeout(r, 10));
});
