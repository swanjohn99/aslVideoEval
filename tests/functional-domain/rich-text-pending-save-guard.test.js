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
            (selector === '[data-attachment-control]' && c.dataset.attachmentControl)
          ) results.push(c);
          walk(c);
        }
      };
      walk(this);
      return results;
    },
    querySelector(selector) {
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

test('switching entries cancels pending preparation without inserting into the next draft', async t => {
  installMinimalDom(t);
  const {createTeachingDescriptionEditor} = await import('../../web/teaching-description.js');
  let finish;
  const editor = createTeachingDescriptionEditor({
    editor: createMockElement(), imageInput: createMockElement('input'), notify: assert.fail, onChange() {},
    storage: {saveAttachment: (_, {signal}) => new Promise(resolve => {
      finish = () => { assert.ok(signal.aborted); resolve({type: 'attachment', id: 'stale'}); };
    })}
  });
  editor.select('first', []);
  const task = editor.insertImages([{name: 'picture.png', type: 'image/png'}]);
  editor.select('first', []);
  assert.equal(editor.hasPending(), true);
  assert.throws(() => editor.get(), /being prepared/);
  editor.select('next', []);
  assert.equal(editor.hasPending(), false);
  finish();
  await task;
  assert.deepEqual(editor.get(), []);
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

test('Response Library blocks incomplete saves with an alert and restores Save after preparation', async t => {
  const {createResponseInlineEditor} = await import('../../web/classes-data/response-inline-editor.js');
  installMinimalDom(t);
  let release;
  const saved = [];
  const host = createResponseInlineEditor({
    entry: {title: 'Feedback', description: [{type: 'text', text: 'Hello'}]}, isNew: true,
    storage: {
      registerAttachment() {},
      async saveAttachment(file) {
        await new Promise(resolve => { release = resolve; });
        return {type: 'attachment', id: 'attachment:22222222-2222-4222-8222-222222222222', name: file.name, size: 10, created_at: 2};
      }
    },
    onSave: value => saved.push(value)
  });
  t.after(() => host.dispose());
  const nodes = [host.element];
  for (const node of nodes) nodes.push(...(node.children || []));
  const byId = id => nodes.find(node => node.dataset?.testid === 'response-editor-' + id);
  const save = byId('save');
  const desc = byId('description');
  const alert = nodes.find(node => node.getAttribute?.('role') === 'alert');
  desc.dispatchEvent({type: 'drop', preventDefault() {}, dataTransfer: {files: [{name: 'hand.png', type: 'image/png', size: 10}]}});
  desc.dispatchEvent({type: 'input'});
  assert.equal(save.disabled, true);
  assert.equal(byId('cancel').disabled, false);
  save.click();
  assert.equal(saved.length, 0);
  assert.equal(alert.hidden, false);
  assert.match(alert.textContent, /still being prepared/i);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(save.disabled, false);
  save.click();
  assert.equal(saved.length, 1);
  assert.equal(alert.hidden, true);
  assert.match(JSON.stringify(saved[0].description), /hand.png/);
});
