import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {setImmediate as settle} from 'node:timers/promises';

import {openStudentAccommodationsDialog} from '../../web/classes-data/views/student-accommodations-dialog.js';
import {createIndexedClassStorage, createClassStore, createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {saveLibraryAuthoringPatch} from '../../web/classes-data/library-authoring-source.js';
import {createLibraryDecoder, createPreviewTransport} from '../../web/classes-data/preview-transport.js';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {createLibraryWorkspace, createLibraryTransport} from '../../web/classes-data/library-workspace.js';

function saveGlobals(names) {
  const saved = new Map();
  for (const name of names) {
    const desc = Object.getOwnPropertyDescriptor(globalThis, name);
    saved.set(name, desc || null);
  }
  return () => {
    for (const [name, desc] of saved.entries()) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete globalThis[name];
    }
  };
}

function makeDomNode(tag = 'div', text = '') {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const datasetStore = {};
  const node = {
    nodeType: 1,
    isConnected: true,
    tagName: String(tag).toUpperCase(),
    nodeName: String(tag).toUpperCase(),
    textContent: text,
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    open: false,
    readOnly: false,
    title: '',
    href: '',
    download: '',
    type: '',
    name: '',
    id: '',
    placeholder: '',
    min: '',
    max: '',
    step: '',
    style: {},
    parentElement: null,
    children: [],
    dataset: new Proxy(datasetStore, {
      set(target, prop, val) {
        target[prop] = String(val);
        attrs.set('data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase()), String(val));
        return true;
      },
      get(target, prop) {
        return target[prop];
      }
    }),
    get childNodes() { return this.children; },
    get childElementCount() { return this.children.length; },
    get firstElementChild() { return this.children[0] || null; },
    get className() { return [...classes].join(' '); },
    set className(v) {
      classes.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
    },
    classList: {
      add(...cs) { cs.forEach(c => classes.add(c)); },
      remove(...cs) { cs.forEach(c => classes.delete(c)); },
      toggle(c, f) { if (f === undefined ? !classes.has(c) : f) classes.add(c); else classes.delete(c); },
      contains(c) { return classes.has(c); }
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') this.id = String(v);
      if (k === 'type') this.type = String(v);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        datasetStore[camel] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    toggleAttribute(k, f) { if (f === undefined ? !attrs.has(k) : f) attrs.set(k, ''); else attrs.delete(k); },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({fn, once: Boolean(opts?.once)});
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(type, list.filter(item => item.fn !== fn));
    },
    dispatchEvent(evt) {
      const type = evt?.type || '';
      const list = [...(listeners.get(type) || [])];
      for (const item of list) {
        if (item.once) this.removeEventListener(type, item.fn);
        item.fn(evt);
      }
      if (typeof this['on' + type] === 'function') this['on' + type](evt);
      return true;
    },
    dispatch(type, evt = {}) {
      return this.dispatchEvent({type, preventDefault() {}, stopPropagation() {}, ...evt});
    },
    append(...items) {
      for (const item of items) {
        if (item === null || item === undefined) continue;
        if (typeof item === 'string') {
          this.children.push({nodeType: 3, textContent: item, parentElement: this});
          continue;
        }
        item.parentElement = this;
        this.children.push(item);
      }
    },
    prepend(...items) {
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        if (!item || typeof item === 'string') continue;
        item.parentElement = this;
        this.children.unshift(item);
      }
    },
    insertBefore(item, ref) {
      item.parentElement = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, item);
      else this.children.push(item);
    },
    replaceChildren(...items) { this.children.length = 0; this.append(...items); },
    replaceWith(...items) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx < 0) return;
      const normalized = items.filter(x => x !== null && x !== undefined).map(x => typeof x === 'string' ? {nodeType: 3, textContent: x, parentElement: this.parentElement} : (x.parentElement = this.parentElement, x));
      this.parentElement.children.splice(idx, 1, ...normalized);
      this.parentElement = null;
    },
    before(...items) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      for (const item of items) {
        if (!item || typeof item === 'string') continue;
        item.parentElement = this.parentElement;
        this.parentElement.children.splice(idx, 0, item);
      }
    },
    after(...items) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      for (const item of items) {
        if (!item || typeof item === 'string') continue;
        item.parentElement = this.parentElement;
        this.parentElement.children.splice(idx + 1, 0, item);
      }
    },
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    },
    contains(target) {
      if (target === this) return true;
      return this.children.some(c => c.contains?.(target));
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches?.(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    matches(sel) {
      return String(sel).split(',').some(part => {
        const s = part.trim();
        if (!s) return false;
        if (s.startsWith('#')) return this.id === s.slice(1);
        if (s.startsWith('.')) return classes.has(s.slice(1));
        const m = s.match(/^([a-z0-9_-]*)\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/i);
        if (m) {
          const [, tName, aName, aVal] = m;
          if (tName && this.tagName !== tName.toUpperCase()) return false;
          if (aName === 'type') return aVal === undefined ? Boolean(this.type) : this.type === aVal;
          return aVal === undefined ? attrs.has(aName) : attrs.get(aName) === aVal;
        }
        return this.tagName === s.toUpperCase();
      });
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = el => {
        for (const child of el.children || []) {
          if (child.nodeType === 1) {
            if (child.matches?.(sel)) out.push(child);
            walk(child);
          }
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    cloneNode() {
      const copy = makeDomNode(tag, this.textContent);
      copy.className = this.className;
      for (const [k, v] of attrs) copy.setAttribute(k, v);
      for (const child of this.children) {
        if (child.cloneNode) copy.append(child.cloneNode(true));
        else copy.append(child.textContent);
      }
      return copy;
    },
    focus() {},
    click() { this.onclick?.({preventDefault() {}, stopPropagation() {}, target: this}); },
    showModal() { this.open = true; },
    close() {
      this.open = false;
      this.onclose?.();
      this.dispatchEvent({type: 'close'});
    },
    showPopover() { this.open = true; },
    hidePopover() { this.open = false; }
  };
  return node;
}

class FakeOption {
  constructor(text, value) {
    this.nodeType = 1;
    this.tagName = 'OPTION';
    this.textContent = String(text ?? '');
    this.value = String(value ?? text ?? '');
  }
}

function collectText(node) {
  if (!node) return '';
  if (node.nodeType === 3) return node.textContent || '';
  const parts = [];
  if (node.textContent && (!node.children || node.children.length === 0)) parts.push(node.textContent);
  for (const child of node.children || []) parts.push(collectText(child));
  return parts.join(' ');
}

// 1. web/classes-data/views/student-accommodations-dialog.js
test('openStudentAccommodationsDialog covers unsaved, load error, filtering, editing, saving, resetting, and closing', async t => {
  const restore = saveGlobals(['document', 'Option']);
  t.after(restore);

  const body = makeDomNode('body');
  globalThis.Option = FakeOption;
  globalThis.document = {
    body,
    createElement: tag => makeDomNode(tag),
    createTextNode: txt => ({nodeType: 3, textContent: txt})
  };

  // Unsaved class message and cancel event close
  const unsavedDialog = openStudentAccommodationsDialog({
    title: 'Intro Signing',
    saved: false,
    editable: true,
    loadAccommodations: async () => ({}),
    saveAccommodation: async () => ({})
  });
  assert.match(collectText(unsavedDialog), /Save this class before configuring student accommodations/);
  let cancelPrevented = false;
  unsavedDialog.dispatch('cancel', {preventDefault() { cancelPrevented = true; }});
  assert.equal(cancelPrevented, true);
  assert.equal(unsavedDialog.open, false);

  // Load error branch
  const errDialog = openStudentAccommodationsDialog({
    title: 'Error Assignment',
    saved: true,
    editable: true,
    loadAccommodations: async () => { throw new Error('Load failed'); },
    saveAccommodation: async () => ({})
  });
  await settle();
  assert.equal(errDialog.querySelector('[role="alert"]').textContent, 'Load failed');
  errDialog.close();

  // Quiz defaults & empty members list
  const quizDialog = openStudentAccommodationsDialog({
    title: 'Quiz Check',
    saved: true,
    editable: true,
    loadAccommodations: async () => ({
      defaults: {type: 'quiz'},
      editable: true,
      is_quiz: true,
      members: []
    }),
    saveAccommodation: async () => ({})
  });
  await settle();
  assert.match(collectText(quizDialog), /Class defaults: No time limit/);
  assert.match(collectText(quizDialog), /No enrolled students in this class yet/);
  quizDialog.close();

  // Full interactive flow: defaults with 1 attempt + timed + continuous, 3 member label shapes, search, edit, save, reset, error
  const savedPayloads = [];
  let failSave = false;
  const makeState = (aliceAcc, defaultsOverride = {}) => ({
    defaults: {
      type: 'submission',
      timed_recording: true,
      time_limit_seconds: 120,
      max_attempts: 1,
      continuous_recording: true,
      ...defaultsOverride
    },
    editable: true,
    is_quiz: false,
    members: [
      {
        user_id: 's1',
        display_name: 'Alice Signer',
        email: 'alice@example.edu',
        has_access: true,
        attempts_used: 1,
        accommodation: aliceAcc
      },
      {
        user_id: 's2',
        display_name: '',
        email: 'bob@example.edu',
        has_access: false,
        attempts_used: 0,
        accommodation: null
      },
      {
        user_id: 's3',
        display_name: '',
        email: '',
        has_access: true,
        attempts_used: 2,
        accommodation: {max_attempts_mode: 'unlimited', max_attempts: null, time_limit_mode: 'unlimited', time_limit_seconds: null, continuous_recording_mode: 'allowed'}
      }
    ]
  });

  const dialog = openStudentAccommodationsDialog({
    title: 'Unit 1 Narrative',
    subtitle: 'ASL 101',
    saved: true,
    editable: true,
    loadAccommodations: async () => makeState(null),
    saveAccommodation: async (userId, payload) => {
      savedPayloads.push({userId, payload});
      if (failSave) throw new Error('Save rejected');
      return makeState(payload, {timed_recording: false, time_limit_seconds: null, max_attempts: 3, continuous_recording: false});
    }
  });
  await settle();

  assert.match(collectText(dialog), /Class: ASL 101/);
  assert.match(collectText(dialog), /1 attempt/);
  assert.match(collectText(dialog), /Continuous recording/);
  assert.match(collectText(dialog), /No access/);
  assert.equal(dialog.querySelectorAll('[data-testid="accommodation-student-row"]').length, 3);

  // Filter search -> match by email, then no matches, then clear
  const search = dialog.querySelector('[data-testid="accommodations-search"]');
  search.value = 'bob@example';
  search.oninput();
  assert.equal(dialog.querySelectorAll('[data-testid="accommodation-student-row"]').length, 1);
  search.value = 'no-such-student';
  search.oninput();
  assert.match(collectText(dialog), /No matching students/);
  search.value = '';
  search.oninput();
  assert.equal(dialog.querySelectorAll('[data-testid="accommodation-student-row"]').length, 3);

  // Expand Alice row and edit controls
  const aliceRow = dialog.querySelectorAll('[data-testid="accommodation-student-row"]')[0];
  const editBtn = aliceRow.querySelector('button');
  editBtn.onclick();

  const attemptsMode = dialog.querySelector('[data-testid="accommodation-attempts-mode"]');
  const attemptsValue = dialog.querySelector('[data-testid="accommodation-attempts-value"]');
  const timeMode = dialog.querySelector('[data-testid="accommodation-time-mode"]');
  const timeValue = dialog.querySelector('[data-testid="accommodation-time-value"]');
  const contMode = dialog.querySelector('[data-testid="accommodation-continuous-mode"]');
  const form = dialog.querySelector('form');

  attemptsMode.value = 'limit';
  attemptsMode.onchange();
  attemptsValue.value = '4';
  timeMode.value = 'limit';
  timeMode.onchange();
  timeValue.value = '300';
  contMode.value = 'allowed';
  contMode.onchange();

  form.onsubmit({preventDefault() {}});
  await settle();
  await settle();

  assert.equal(savedPayloads.length, 1);
  assert.deepEqual(savedPayloads[0], {
    userId: 's1',
    payload: {
      max_attempts_mode: 'limit',
      max_attempts: 4,
      time_limit_mode: 'limit',
      time_limit_seconds: 300,
      continuous_recording_mode: 'allowed'
    }
  });
  assert.match(dialog.querySelector('[role="status"]').textContent, /Accommodation saved/);
  assert.match(collectText(dialog), /3 attempts/);
  assert.match(collectText(dialog), /Pause allowed/);

  // Reset to class default
  const resetBtn = dialog.querySelector('[data-testid="accommodation-reset"]');
  assert.equal(resetBtn.disabled, false);
  resetBtn.onclick();
  await settle();
  await settle();
  assert.equal(savedPayloads.length, 2);
  assert.equal(savedPayloads[1].payload.max_attempts_mode, 'inherit');

  // Save error path
  failSave = true;
  const form2 = dialog.querySelector('form');
  form2.onsubmit({preventDefault() {}});
  await settle();
  await settle();
  assert.equal(dialog.querySelector('[role="alert"]').textContent, 'Save rejected');

  // Collapse row and close via Done button
  const hideBtn = dialog.querySelectorAll('[data-testid="accommodation-student-row"]')[0].querySelector('button');
  hideBtn.onclick();
  assert.equal(dialog.querySelector('form'), null);
  dialog.close();
});

// 2. web/classes-data/workspace-store.js: IndexedDB readAll(reconcile) put/delete/abort/closed
test('createIndexedClassStorage readAll(reconcile) handles put, delete, meta update, and abort on error', async () => {
  function makeFakeIndexedDB() {
    const stores = new Map([['classes', new Map()], ['meta', new Map()]]);
    const db = {
      objectStoreNames: {contains: name => stores.has(name)},
      createObjectStore(name) { stores.set(name, new Map()); },
      close() {},
      transaction() {
        let aborted = false;
        const tx = {
          error: null,
          oncomplete: null,
          onabort: null,
          onerror: null,
          abort() {
            if (aborted) return;
            aborted = true;
            queueMicrotask(() => tx.onabort?.());
          },
          objectStore(storeName) {
            const map = stores.get(storeName);
            return {
              get(key) {
                const req = {result: undefined, onsuccess: null};
                queueMicrotask(() => {
                  req.result = map.has(key) ? structuredClone(map.get(key)) : undefined;
                  req.onsuccess?.();
                });
                return req;
              },
              put(val, key) { map.set(key, structuredClone(val)); },
              delete(key) { map.delete(key); },
              openCursor() {
                const entries = [...map.entries()];
                let i = 0;
                const req = {result: null, onsuccess: null};
                const step = () => {
                  if (aborted) return;
                  if (i < entries.length) {
                    const [k, v] = entries[i++];
                    req.result = {key: k, value: structuredClone(v), continue: () => queueMicrotask(step)};
                    req.onsuccess?.();
                  } else {
                    req.result = null;
                    req.onsuccess?.();
                    if (!aborted) queueMicrotask(() => tx.oncomplete?.());
                  }
                };
                queueMicrotask(step);
                return req;
              }
            };
          }
        };
        return tx;
      }
    };
    return {
      stores,
      indexedDB: {
        open() {
          const req = {result: db, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null};
          queueMicrotask(() => {
            req.onupgradeneeded?.();
            req.onsuccess?.();
          });
          return req;
        }
      }
    };
  }

  const fake = makeFakeIndexedDB();
  fake.stores.get('classes').set('c1', {class_id: 'c1', revision: 1});
  fake.stores.get('classes').set('c2', {class_id: 'c2', revision: 1});
  fake.stores.get('meta').set('meta', {organizer_preferences: {}, library_revision: 2});

  const ns = {environment: 'test', origin: 'https://a.test', accountId: 'u1', fixture: 'basic', schema: 3};
  const storage = createIndexedClassStorage(ns, fake.indexedDB);

  const reconciled = await storage.readAll(({classes, meta}) => {
    classes.c1 = {class_id: 'c1', revision: 2};
    delete classes.c2;
    meta.library_revision = 5;
    return ['c1', 'c2'];
  });
  assert.equal(reconciled.classes.c1.revision, 2);
  assert.equal(reconciled.classes.c2, undefined);
  assert.equal(reconciled.meta.library_revision, 5);
  assert.equal(fake.stores.get('classes').has('c2'), false);
  assert.equal(fake.stores.get('classes').get('c1').revision, 2);

  // Error inside reconcile aborts transaction
  await assert.rejects(
    () => storage.readAll(() => { throw new Error('Reconcile boom'); }),
    /Reconcile boom/
  );

  // Close mid-readAll triggers CLOSED guard
  const storage2 = createIndexedClassStorage(ns, fake.indexedDB);
  await storage2.readAll();
  const p = storage2.readAll(() => {
    storage2.close();
    return [];
  });
  await p;
  await assert.rejects(() => storage2.readAll(), /Workspace closed/);
  storage.close();
});

// 3. web/classes-data/library-authoring-source.js: quiz_mode patch clears quiz_mode
test('saveLibraryAuthoringPatch clears quiz when quiz_mode is false', async () => {
  const savedEntries = [];
  const entry = {
    id: 'a1',
    library_type: 'assignment',
    title: 'ASL Assignment',
    revision: 1,
    tags: [],
    favorite: false,
    expected_response_format: 'video',
    quiz_mode: true,
    comments: [],
    annotations: []
  };
  const workspace = {
    isReadOnly: () => false,
    records: async () => [{id: 'a1', outbox: null}],
    get: async () => structuredClone(entry),
    save: async next => { savedEntries.push(next); return {status: 'saved'}; }
  };

  await saveLibraryAuthoringPatch({
    accountId: 't1',
    workspace,
    entryId: 'a1',
    patch: {quiz_mode: false, assessment: null}
  });
  assert.equal(savedEntries.length, 1);
  assert.equal(savedEntries[0].quiz_mode, undefined);
});

// 4. web/classes-data/preview-transport.js: createLibraryDecoder + accommodation transport endpoints
test('preview-transport createLibraryDecoder and accommodation transport methods work', async t => {
  const restore = saveGlobals(['Worker', 'fetch', 'location']);
  t.after(restore);

  globalThis.location = {pathname: '/library'};
  let createdWorkers = 0;
  let terminatedWorkers = 0;
  globalThis.Worker = class FakeWorker {
    constructor() {
      createdWorkers++;
      this.onmessage = null;
      this.onerror = null;
      this.onmessageerror = null;
    }
    postMessage(msg) {
      queueMicrotask(() => {
        this.onmessage?.({data: {result: {op: msg.operation, len: msg.bytes.byteLength}}});
      });
    }
    terminate() { terminatedWorkers++; }
  };

  const decode = createLibraryDecoder();
  const [r1, r2] = await Promise.all([
    decode(new Uint8Array([1, 2, 3])),
    decode(new Uint8Array([4, 5]))
  ]);
  assert.deepEqual(r1, {op: 'decodeLibraryEntry', len: 3});
  assert.deepEqual(r2, {op: 'decodeLibraryEntry', len: 2});
  assert.equal(createdWorkers, 1);

  // Wait for 5s idle release timer so release() runs and cleans up the worker
  t.mock.timers.enable({apis: ['setTimeout']});
  const decode2 = createLibraryDecoder();
  await decode2(new Uint8Array([9]));
  t.mock.timers.tick(5050);
  t.mock.timers.reset();
  assert.ok(terminatedWorkers >= 1);

  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({url, opts});
    return {ok: true, status: 200, json: async () => ({ok: true, url})};
  };
  const transport = createPreviewTransport();
  const loaded = await transport.readAssignmentAccommodations('cls 1', 'asg 1');
  assert.equal(loaded.ok, true);
  assert.match(calls[0].url, /\/teacher\/classes\/cls%201\/assignments\/asg%201\/accommodations$/);

  const saved = await transport.saveAssignmentAccommodation('cls 1', 'asg 1', 'stu 1', {max_attempts_mode: 'unlimited'});
  assert.equal(saved.ok, true);
  assert.equal(calls[1].opts.method, 'PUT');
  assert.match(calls[1].url, /\/accommodations\/stu%201$/);
});

// 5. web/classes-data/views/node-editor.js: mountAccommodationsCallout in classes mode
test('openNodeEditor mounts accommodations callout for non-quiz assignments and omits it for quiz assignments', async t => {
  const restore = saveGlobals(['document']);
  t.after(restore);

  const body = makeDomNode('body');
  const buildEditorTemplate = () => {
    const dialog = makeDomNode('dialog');
    const form = makeDomNode('form');
    const content = makeDomNode('div'); content.className = 'class-settings-body';
    const alertEl = makeDomNode('p'); alertEl.setAttribute('role', 'alert');
    const detailsSec = makeDomNode('section'); detailsSec.setAttribute('data-editor-section', 'details');
    detailsSec.append(makeDomNode('h3', 'Details'));
    const nameInput = makeDomNode('input'); nameInput.setAttribute('data-name', '');
    const nameLabel = makeDomNode('span', 'Name'); nameLabel.setAttribute('data-name-label', '');
    const banner = makeDomNode('div'); banner.className = 'classes-lock-banner'; banner.append(makeDomNode('strong'));
    const callout = makeDomNode('section'); callout.setAttribute('data-editor-section', 'studio-authoring');
    const studioBtn = makeDomNode('button'); studioBtn.setAttribute('data-edit-studio', '');
    callout.append(makeDomNode('p'), studioBtn);
    content.append(alertEl, detailsSec, nameLabel, nameInput, banner, callout);
    const save = makeDomNode('button', 'Done'); save.setAttribute('data-save', '');
    const cancel = makeDomNode('button', 'Cancel'); cancel.setAttribute('data-cancel', '');
    const close = makeDomNode('button', '×'); close.setAttribute('data-close', '');
    form.append(Object.assign(makeDomNode('span'), {className: 'eyebrow'}), makeDomNode('h2'), content, save, cancel, close);
    dialog.append(form);
    return dialog;
  };
  const accTpl = makeDomNode('section');
  const manageAccBtn = makeDomNode('button', 'Manage accommodations');
  manageAccBtn.setAttribute('data-manage-accommodations', '');
  accTpl.append(manageAccBtn);

  const templates = new Map([
    ['classes-node-editor-template', {content: {firstElementChild: buildEditorTemplate()}}],
    ['node-editor-accommodations-callout-template', {content: {firstElementChild: accTpl}}]
  ]);
  globalThis.document = {
    body,
    getElementById: id => templates.get(id) || null,
    createElement: tag => makeDomNode(tag)
  };
  const doubles = {
    'assessment-editor.js': 'export const createAssessmentEditor=()=>({element:globalThis.document.createElement("div"),changedPatch:()=>({})});',
    'schedule-section.js': 'export const createScheduleSection=()=>({element:globalThis.document.createElement("div"),assignmentDeadline:{element:globalThis.document.createElement("div"),changedPatch:()=>({})},changedPatch:()=>({})});',
    'class-settings-section.js': 'export const createClassSettingsSection=()=>({element:globalThis.document.createElement("div"),changedPatch:()=>({})});'
  };
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      const src = ctx.parentURL?.includes('/views/node-editor.js') && doubles[url.split('/').at(-1).split('?')[0]];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, ctx);
    }
  });
  t.after(() => hooks.deregister());

  const {openNodeEditor} = await import('../../web/classes-data/views/node-editor.js?acc-cov=1');

  let openedAcc = 0;
  openNodeEditor({
    kind: 'assignment',
    item: {id: 'a1', title: 'ASL 1', assessment: {type: 'submission'}},
    course: {id: 'c1', title: 'Class 1'},
    mode: 'classes',
    canEdit: () => true,
    assignmentAccommodationsOptions: {onOpenAccommodations: () => { openedAcc++; }},
    onDone: async () => true
  });
  const btn = body.querySelector('[data-manage-accommodations]');
  assert.ok(btn);
  btn.onclick();
  assert.equal(openedAcc, 1);
  body.querySelector('dialog').close();

  // Quiz assignment does not mount accommodations callout
  openNodeEditor({
    kind: 'assignment',
    item: {id: 'a2', title: 'Quiz 1', quiz_mode: true},
    course: {id: 'c1', title: 'Class 1'},
    mode: 'classes',
    canEdit: () => true,
    assignmentAccommodationsOptions: {onOpenAccommodations: () => { openedAcc++; }},
    onDone: async () => true
  });
  assert.equal(body.querySelector('[data-manage-accommodations]'), null);
  body.querySelector('dialog').close();
});

// 6. web/classes-data/classes-adapter.js: syncRemoteActivity fallback, syncRemoteAccess, pruneDeletedCleanClasses,
//    maybeUpdateClassMeta, buildReadOnlyRecord, flushInactiveAndReprocessedClasses, accommodations, fresh catch throw
test('createClassesAdapter covers remote sync helpers, read-only records, inactive/reprocessed flush, and accommodations', async () => {
  const ns = {environment: 'test', origin: 'https://a.test', accountId: 'u1', fixture: 'basic', schema: 3};
  const pastEndCourse = {
    id: 'c-old',
    title: 'Past Class',
    publication_state: 'published',
    ends_at: Date.UTC(2020, 4, 1),
    units: []
  };
  const activeCourse = {
    id: 'c-dirty',
    title: 'Dirty Class',
    publication_state: 'draft',
    units: []
  };
  const staleOutboxCourse = {
    id: 'c-stale',
    title: 'Stale Outbox Class',
    publication_state: 'draft',
    units: []
  };
  const deletedCourse = {
    id: 'c-deleted',
    title: 'Deleted Remote Class',
    publication_state: 'draft',
    units: []
  };

  const memory = createMemoryClassStorage();
  const classStore = createClassStore(ns, {storage: memory});
  await classStore.installCleanClass('c-old', pastEndCourse, {revision: 1, active: 1, student_revision: 0, member_count: 1, updated_at: '2025-01-01'});
  await classStore.installCleanClass('c-deleted', deletedCourse, {revision: 1, active: 1, student_revision: 0, member_count: 0, updated_at: null});
  const dirtyRec = await classStore.installCleanClass('c-dirty', activeCourse, {revision: 1, active: 1, student_revision: 0, member_count: 1, updated_at: '2025-01-01'});
  await classStore.editClass('c-dirty', {...activeCourse, title: 'Dirty Class Edited'}, dirtyRec.serial);
  // Seed a stale outbox from a previous release directly in storage so hydrateLocal adds it to reprocessAfterRelease
  await memory.updateClass('c-stale', () => ({
    class_id: 'c-stale',
    working: staleOutboxCourse,
    saved: staleOutboxCourse,
    revision: 1,
    active: 1,
    student_revision: 0,
    member_count: 0,
    updated_at: null,
    dirty: true,
    marked_for_deletion: false,
    outbox: {save_id: 'old-save', status: 'pending', release_id: 'older-release', proposed: false},
    last_server_save: null,
    serial: 1
  }));

  let readActivityMode = 'ok';
  const committedIds = [];
  const transport = {
    async readRevisions({active} = {}) {
      if (active === 0) return [];
      const list = [
        {class_id: 'c-old', revision: 1, active: 1, student_revision: 0, member_count: 2, updated_at: '2025-02-01', assignment_access: {a1: {mode: 'selected', allowed_count: 1}}},
        {class_id: 'c-dirty', revision: 1, active: 1, student_revision: 0, member_count: 4, updated_at: '2025-02-02'},
        {class_id: 'c-stale', revision: 1, active: 1, student_revision: 0, member_count: 0, updated_at: null}
      ];
      list.inactive_classes_revision = 2;
      return list;
    },
    async readActivity() {
      if (readActivityMode === 'fail') throw new Error('activity unavailable');
      return {'c-old': {a1: {students_started: 1, students_submitted: 0}}};
    },
    async readClass(id) {
      return {class_id: id, active: 1, revision: 2, student_revision: 0, course: {id, title: 'Downloaded ' + id, units: []}};
    },
    async commitClass(req) {
      committedIds.push(req.class_id);
      return {class_id: req.class_id, revision: req.base_revision + 1, active: req.active, accepted_at: Date.now()};
    },
    async readAssignmentAccommodations(cId, aId) { return {class_id: cId, assignment_id: aId, members: []}; },
    async saveAssignmentAccommodation(cId, aId, uId, body) { return {class_id: cId, assignment_id: aId, user_id: uId, body}; }
  };

  const adapterErrors = [];
  const adapter = createClassesAdapter({
    namespace: ns,
    store: classStore,
    transport,
    gate: {acquire: async () => true, release() {}, snapshot: () => ({active: true})},
    prepareSave: async rec => ({
      class_id: rec.class_id,
      base_revision: rec.revision,
      save_id: 'save-' + rec.class_id,
      action: 'save',
      active: rec.class_id === 'c-old' ? 0 : 1,
      teacher_bytes: new Uint8Array([1]),
      student_bytes: new Uint8Array([1]),
      student_asset_ids: [],
      student_asset_signature: ''
    }),
    onError: e => adapterErrors.push(e?.message || String(e)),
    releaseId: 'rel-current',
    now: () => Date.UTC(2026, 4, 1),
    online: () => true
  });

  await adapter.load();
  // c-deleted should be pruned; c-old (inactive) and c-stale (reprocessAfterRelease) should be committed
  assert.equal(await memory.readClass('c-deleted'), null);
  assert.ok(committedIds.includes('c-old'), 'committedIds=' + JSON.stringify(committedIds) + ' errors=' + JSON.stringify(adapterErrors));
  assert.ok(committedIds.includes('c-stale'));
  assert.equal((await memory.readClass('c-dirty')).member_count, 4);

  // readActivity failure returns false (line 327)
  readActivityMode = 'fail';
  await adapter.refresh();

  // Accommodations wrapper methods (lines 871-880)
  const acc = await adapter.loadAssignmentAccommodations('c-dirty', 'a1');
  assert.equal(acc.assignment_id, 'a1');
  const savedAcc = await adapter.saveAssignmentAccommodation('c-dirty', 'a1', 'stu1', {max_attempts_mode: 'unlimited'});
  assert.equal(savedAcc.user_id, 'stu1');
  adapter.close();
  await assert.rejects(() => adapter.loadAssignmentAccommodations('c-dirty', 'a1'), /Workspace closed/);

  // Read-only adapter hits buildReadOnlyRecord (lines 365-380) and unsupported accommodations
  const roAdapter = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createMemoryClassStorage()}),
    transport: {
      async readRevisions() { return [{class_id: 'c-ro', revision: 3, active: 1, student_revision: 1, member_count: 5, updated_at: '2026-01-01'}]; },
      async readClass(id) { return {class_id: id, active: 1, revision: 3, student_revision: 1, course: {id, title: 'RO Class', units: []}}; }
    },
    gate: {acquire: async () => false, release() {}, snapshot: () => ({active: false})},
    online: () => true
  });
  const snap = await roAdapter.load();
  assert.equal(snap.dashboard.classes_teaching[0].title, 'RO Class');
  await assert.rejects(() => roAdapter.loadAssignmentAccommodations('c-ro', 'a1'), /unavailable/);
  roAdapter.close();

  // Unhydrated fresh() error throws (line 479)
  const errAdapter = createClassesAdapter({
    namespace: ns,
    store: createClassStore(ns, {storage: createMemoryClassStorage()}),
    transport: {
      async readRevisions() { throw new Error('network down'); }
    },
    gate: {acquire: async () => false, release() {}, snapshot: () => ({active: false})},
    online: () => true
  });
  await assert.rejects(() => errAdapter.refresh(), /network down/);
  errAdapter.close();
});

// 7. web/classes-data/library-workspace.js: invalid revision header, cache eviction, locked check, media flush, broadcastSaved
test('library-workspace covers invalid revision, cache eviction, locked check, media flush, and broadcastSaved', async () => {
  // Invalid X-Library-Revision header (line 37)
  const badTransport = createLibraryTransport({
    accountId: 't1',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Headers({'X-Library-Revision': '0', 'X-Library-Type': 'lesson'}),
      body: new ReadableStream({start(c) { c.enqueue(new Uint8Array([1])); c.close(); }})
    })
  });
  await assert.rejects(() => badTransport.read('l1'), /Invalid Library revision/);

  // Cache eviction > 8_000_000 bytes (lines 207-210)
  const storage = createMemoryClassStorage();
  const bigBytes1 = new Uint8Array(4_500_000);
  const bigBytes2 = new Uint8Array(4_500_000);
  bigBytes1[0] = 1;
  bigBytes2[0] = 2;
  await storage.updateClass('l1', () => ({id: 'l1', type: 'lesson', revision: 1, bytes: bigBytes1, status: 'clean', outbox: null}));
  await storage.updateClass('l2', () => ({id: 'l2', type: 'lesson', revision: 1, bytes: bigBytes2, status: 'clean', outbox: null}));

  const savedBroadcasts = [];
  let mediaResolveCalls = 0;
  let mediaResolvedOnce = false;
  const ws = createLibraryWorkspace({
    accountId: 't1',
    type: 'lesson',
    origin: 'https://a.test',
    storage,
    encode: async entry => new TextEncoder().encode(JSON.stringify(entry)),
    decode: async bytes => {
      if (bytes.byteLength > 1_000_000) {
        const id = bytes[0] === 1 ? 'l1' : 'l2';
        return {id, library_type: 'lesson', title: 'Big ' + id, comments: []};
      }
      return JSON.parse(new TextDecoder().decode(bytes));
    },
    transport: {
      async manifest() { return {library_revision: 2, entries: []}; },
      async read() { throw new Error('unused'); },
      async commit(box) {
        return {entry_id: box.id, save_id: box.save_id, revision: box.revision + 1, library_type: 'lesson', library_revision: 3};
      }
    },
    resolveMedia: async (entry, opts) => {
      mediaResolveCalls++;
      if (!opts?.wait) return {ready: mediaResolvedOnce, changed: false, entry};
      mediaResolvedOnce = true;
      return {ready: true, changed: true, entry: {...entry, title: entry.title + ' (resolved)'}};
    },
    onSaved: msg => savedBroadcasts.push(msg),
    online: () => true,
    canWrite: () => true,
    canAddCopy: () => true,
    authorize: async () => true
  });

  const listed = await ws.list();
  assert.equal(listed.length, 2);

  // Save with pending media triggers scheduleMediaFlush -> locked() + storage.updateClass (lines 147, 295)
  const pendingEntry = {id: 'l-media', library_type: 'lesson', title: 'Media Lesson', revision: 0, comments: []};
  await ws.save(pendingEntry);
  for (let i = 0; i < 20 && savedBroadcasts.length === 0; i++) {
    await new Promise(r => setTimeout(r, 20));
  }
  assert.ok(mediaResolveCalls >= 2);
  assert.equal(savedBroadcasts.length, 1);

  // Pre-seed an additive copy with propagate: true and call resumeCopies to hit broadcastSaved (lines 371-375)
  const copyEntry = {id: 'l-copy', library_type: 'lesson', title: 'Copied Lesson', revision: 0, comments: []};
  const copyBytes = new TextEncoder().encode(JSON.stringify(copyEntry));
  await storage.updateClass('l-copy', () => ({
    id: 'l-copy',
    type: 'lesson',
    revision: 0,
    bytes: copyBytes,
    status: 'pending',
    attempted: false,
    accepted_bytes: null,
    outbox: {
      id: 'l-copy',
      type: 'lesson',
      revision: 0,
      save_id: 'copy-save-1',
      deleted: false,
      bytes: copyBytes,
      addCopy: true,
      title: 'Copied Lesson',
      protectedContentChanged: false,
      propagate: true,
      base_library_revision: 2
    }
  }));
  await ws.resumeCopies('l-copy');
  await settle();
  assert.ok(savedBroadcasts.some(m => m.libraryEntryId === 'l-copy'));
  ws.close();
});

// 8. web/classes-data/library-classes-controller.js: add unit (250-253), makeAddChildMenu (386-394),
//    refresh offline & error (640-647), import while busy (branch 709)
test('library-classes-controller covers add unit, add child menu, offline/error refresh, and queued import while busy', async t => {
  const restore = saveGlobals(['document', 'window', 'navigator', 'confirm', 'HTMLElement']);
  t.after(restore);

  globalThis.HTMLElement = Object;
  globalThis.confirm = () => true;
  let isOnline = true;
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {get onLine() { return isOnline; }}});
  globalThis.window = {addEventListener() {}, removeEventListener() {}, innerHeight: 800, innerWidth: 1024};

  const parent = makeDomNode('div');
  const main = makeDomNode('main');
  parent.append(main);
  const accountHost = makeDomNode('div');
  const activityHost = makeDomNode('div');
  const sortHeaderTpl = {
    content: {
      firstElementChild: {
        cloneNode: () => {
          const h = makeDomNode('div');
          for (const k of ['name', 'date', 'status']) {
            const b = makeDomNode('button'); b.dataset.sort = k;
            h.append(b);
          }
          return h;
        }
      }
    }
  };
  globalThis.document = {
    body: makeDomNode('body'),
    createElement: tag => makeDomNode(tag),
    createTextNode: txt => ({nodeType: 3, textContent: txt}),
    getElementById: id => id === 'organizer-sort-header-template' ? sortHeaderTpl : null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };

  let entries = [{id: 'c-1', library_type: 'class', title: 'ASL Class', revision: 1, units: []}];
  let failRefresh = false;
  let releaseSlowSave = null;
  let slowSave = false;
  const workspace = {
    list: async () => structuredClone(entries),
    records: async () => [],
    refresh: async () => {
      if (failRefresh) throw new Error('Remote sync failed');
      return structuredClone(entries);
    },
    pending: async () => [],
    save: async next => {
      if (slowSave) await new Promise(r => { releaseSlowSave = r; });
      const updated = {...next, revision: (next.revision || 0) + 1};
      entries = entries.map(e => e.id === updated.id ? updated : e);
      return {status: 'saved'};
    },
    remove: async target => {
      entries = entries.filter(e => e.id !== target.id);
    },
    isReadOnly: () => false,
    watchUpdates: () => () => {},
    watchCopies: () => () => {},
    close() {}
  };

  let capturedDialog = null;
  let capturedPicker = null;
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      if (ctx.parentURL?.includes('/library-classes-controller.js') || ctx.parentURL?.includes('/instructional-tree.js') || ctx.parentURL?.includes('/hierarchy-ui.js')) {
        const name = url.split('/').at(-1).split('?')[0];
        if (name === 'class-organizer-ui.js') {
          return {
            shortCircuit: true,
            url: 'data:text/javascript,' + encodeURIComponent(
              'export function createClassOrganizer(){let list=[];return {async load(_a,_v,courses){list=courses||[];},dispose(){},classes:()=>list,sortFor:()=>"manual",rowRenderContext:()=>null,includeStatus(){},favorite:()=>document.createElement("button"),associations:()=>document.createElement("span")};}'
            )
          };
        }
        if (name === 'node-editor.js') {
          return {
            shortCircuit: true,
            url: 'data:text/javascript,' + encodeURIComponent(
              'export function openNodeEditor(opts){globalThis.__lccHooks.dialog(opts);}' +
              'export function isLinkedLibraryItem(){return false;}'
            )
          };
        }
        if (name === 'class-library-ui.js') {
          return {
            shortCircuit: true,
            url: 'data:text/javascript,' + encodeURIComponent(
              'export function editLibraryTree(entry,cmd){if(cmd.type==="add"&&cmd.kind==="unit")return {...entry,units:[...(entry.units||[]),{id:"u-new",title:cmd.title,items:[]}]};if(cmd.type==="insert")return {...entry,units:[...(entry.units||[]),{id:"u-reuse",title:cmd.child.title,items:[]}]};return entry;}' +
              'export function resolveEntryForExport(e){return e;}' +
              'export function openLibraryPicker(opts){globalThis.__lccHooks.picker(opts);}'
            )
          };
        }
        if (name === 'controls.js') {
          return {
            shortCircuit: true,
            url: 'data:text/javascript,' + encodeURIComponent(
              'export function cloneHtmlTemplate(id){if(id==="hierarchy-menu-template"){const d=document.createElement("details");const s=document.createElement("summary");const o=document.createElement("div");o.className="row-menu-options";d.append(s,o);return d;}if(id==="hierarchy-class-panel-template"){const p=document.createElement("div");const u=document.createElement("div");u.className="teaching-units";p.append(u);return p;}if(id==="hierarchy-unit-panel-template"){const p=document.createElement("div");const l=document.createElement("div");l.className="ordered-teaching-content";p.append(l);return p;}if(id==="hierarchy-branch-row-template"){const r=document.createElement("div");const t=document.createElement("button");t.className="accordion-toggle";const n=document.createElement("div");n.className="accordion-name";const a=document.createElement("div");a.className="hierarchy-row-actions";const m=document.createElement("div");m.className="class-row-metadata";r.append(t,n,a,m);return r;}const g=document.createElement("div");const r=document.createElement("div");const name=document.createElement("div");name.className="content-outline-name";const actions=document.createElement("div");actions.className="hierarchy-row-actions";const ba=document.createElement("div");ba.className="browser-actions";const mo=document.createElement("div");mo.className="row-menu-options";ba.append(mo);r.append(name,actions,ba);g.append(r);return g;}' +
              'export function el(t,c,txt){const n=document.createElement(t);if(c)n.className=c;if(txt!==undefined)n.textContent=txt;return n;}' +
              'export function button(txt,fn,cls){const b=el("button",cls,txt);b.onclick=fn;return b;}' +
              'export function menu(label,choices){const d=el("details","row-menu");const s=el("summary","",label);const o=el("div","row-menu-options");for(const c of choices||[]){const b=button(c[0],c[1]);b.disabled=Boolean(c[2]);if(c[4])b.setAttribute("data-testid",c[4]);o.append(b);}d.append(s,o);return d;}'
            )
          };
        }
      }
      return next(url, ctx);
    }
  });
  globalThis.__lccHooks = {
    dialog: opts => { capturedDialog = opts; },
    picker: opts => { capturedPicker = opts; }
  };
  t.after(() => {
    hooks.deregister();
    delete globalThis.__lccHooks;
  });

  const {mountLibraryClassesView} = await import('../../web/classes-data/library-classes-controller.js?aac-cov=1');
  const ctrl = mountLibraryClassesView({
    main,
    accountHost,
    activityHost,
    workspace,
    catalog: {workspace: () => ({get: async () => null})},
    storage: {user: {id: 't1'}},
    type: 'class',
    routeType: 'class',
    selectedEntryId: 'c-1',
    accountId: 't1'
  });
  await new Promise(r => setTimeout(r, 30));

  // Trigger Create new unit & Add from unit Library via makeAddChildMenu (lines 250-253, 386-394)
  const addUnitBtn = main.querySelector('[data-testid="add-library-unit"]');
  assert.ok(addUnitBtn, 'addUnitBtn missing; alert=' + (parent.querySelector('[role="alert"]')?.textContent || ''));
  addUnitBtn.click();
  assert.ok(capturedDialog);
  await capturedDialog.onDone({name: 'Unit 1', patch: {}});
  assert.equal(entries[0].units.length, 1);

  const reuseUnitBtn = main.querySelector('[data-testid="reuse-library-unit"]');
  assert.ok(reuseUnitBtn);
  reuseUnitBtn.click();
  assert.ok(capturedPicker);
  await capturedPicker.onChoose({id: 'lib-u1', title: 'Reused Unit', items: []}, 'copy');
  assert.ok(entries[0].units.some(u => u.id === 'u-reuse'));

  // Trigger import while busy === true (branch 709)
  slowSave = true;
  addUnitBtn.click();
  const slowDone = capturedDialog.onDone({name: 'Unit Slow', patch: {}});
  await settle();
  const importInput = parent.querySelector('input[type="file"]');
  importInput.onchange({target: {files: [new Blob(['bad'])], value: 'bad.zip'}});
  await settle();
  releaseSlowSave?.();
  await slowDone;
  slowSave = false;
  await settle();

  // Offline refresh (lines 640-642)
  const {studioConnectivity} = await import('../../web/studio-connectivity.js');
  isOnline = false;
  studioConnectivity.reportFailure({name: 'TypeError'});
  await ctrl.refresh();
  const noticeEl = parent.querySelector('[role="status"]');
  assert.match(noticeEl.textContent, /Offline/);

  // Online refresh error (lines 645-647)
  studioConnectivity.reportSuccess();
  isOnline = true;
  failRefresh = true;
  await ctrl.refresh();
  const errorEl = parent.querySelector('[role="alert"]');
  assert.match(errorEl.textContent, /Remote sync failed/);

  // Delete top-level entry (lines 386-394)
  failRefresh = false;
  const deleteClassBtn = main.querySelectorAll('button').find(b => b.textContent === 'Delete class');
  assert.ok(deleteClassBtn);
  deleteClassBtn.click();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(entries.length, 0);

  ctrl.dispose();
});

// 9. web/classes-data/preview.js: openAssignmentAccommodations, appendClassOrganizerExtras, downloadOutline,
//    branchRow onRename, contentRow 0-started assignment, editDialog rename, online event save+refresh
test('preview.js covers accommodations dialog, organizer extras, outline download, rename, 0-started assignment, and online sync', async t => {
  const restore = saveGlobals(['document', 'location', 'window', 'navigator', 'localStorage', 'HTMLElement', 'URL', 'confirm', 'prompt', 'fixture']);
  t.after(restore);

  globalThis.HTMLElement = Object;
  globalThis.confirm = () => true;
  globalThis.prompt = (_msg, def) => def || 'From Library';
  const createdUrls = [];
  const revokedUrls = [];
  const OrigURL = globalThis.URL;
  globalThis.URL = Object.assign(function FakeURL(p, b) { return new OrigURL(p, b); }, {
    createObjectURL: () => { createdUrls.push('blob:outline'); return 'blob:outline'; },
    revokeObjectURL: u => { revokedUrls.push(u); }
  });

  const fields = new Map();
  const makeEl = id => {
    if (!fields.has(id)) {
      const n = makeDomNode('div');
      n.id = id;
      fields.set(id, n);
    }
    return fields.get(id);
  };
  const winListeners = new Map();
  const accountMeta = {content: 't1', setAttribute() {}};
  const userMeta = {content: JSON.stringify({id: 't1', display_name: 'Teacher', studio_view: 'teaching'}), setAttribute() {}};
  const topbar = makeDomNode('header'); topbar.className = 'portal-topbar';

  globalThis.document = {
    body: makeDomNode('body'),
    getElementById: id => makeEl(id),
    createElement: tag => makeDomNode(tag),
    createTextNode: txt => ({nodeType: 3, textContent: txt}),
    querySelector(sel) {
      if (sel === 'meta[name="classes-account"]') return accountMeta;
      if (sel === 'meta[name="classes-user"]') return userMeta;
      if (sel === '.portal-topbar') return topbar;
      return null;
    },
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };
  globalThis.location = {search: '', origin: 'https://app.example', assign() {}};
  globalThis.window = {
    confirm: () => true,
    addEventListener(type, fn) { winListeners.set(type, fn); },
    removeEventListener() {},
    history: {pushState() {}, replaceState() {}}
  };
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {onLine: true}});
  globalThis.localStorage = {getItem: () => null, setItem() {}, removeItem() {}};

  const assignment = {id: 'a1', kind: 'assignment', type: 'assignment', title: 'ASL Narrative', assessment: {type: 'submission'}};
  const unit = {id: 'u1', title: 'Unit 1', content_items: [assignment]};
  const emptyUnit = {id: 'u2', title: 'Unit 2'};
  const course = {id: 'c1', title: 'ASL 101', publication_state: 'draft', units: [unit, emptyUnit]};
  const emptyCourse = {id: 'c2', title: 'Empty Class', publication_state: 'draft'};

  let onAdapterChange = null;
  let capturedDialogs = [];
  let capturedPicker = null;
  let openedAccDialog = null;
  const commands = [];
  let loadAccCalls = 0;
  let saveAccCalls = 0;
  let expandClasses = false;

  globalThis.fixture = {
    el: tag => makeDomNode(tag),
    getCourses: () => [course, emptyCourse],
    isExpanded: () => expandClasses,
    catalog: () => ({
      close() {},
      instantiate: async (entry, {title}) => ({id: 'c-lib-new', title, units: []})
    }),
    capturePicker: opts => { capturedPicker = opts; },
    captureDialog: opts => { capturedDialogs.push(opts); },
    captureAccDialog: opts => { openedAccDialog = opts; return makeDomNode('dialog'); },
    request: async () => ({account_id: 't1', writes_available: true, user: {id: 't1', studio_view: 'teaching'}}),
    adapter: opts => {
      onAdapterChange = opts.onChange;
      return {
        async load({beforeFresh}) { await beforeFresh?.(); },
        async save() {},
        async refresh() {},
        async edit(cmd) { commands.push(cmd); },
        async loadAssignmentAccommodations() { loadAccCalls++; return {members: []}; },
        async saveAssignmentAccommodation() { saveAccCalls++; return {members: []}; },
        close() {}
      };
    }
  };

  const doubles = {
    'library-catalog.js': 'export const createLibraryCatalog=fixture.catalog;',
    'library-picker.js': 'export const openLibraryPicker=opts=>{fixture.capturePicker(opts);};',
    'class-library-ui.js': 'export const openLibraryPicker=opts=>{fixture.capturePicker(opts);};',
    'classes-adapter.js': 'export const createClassesAdapter=fixture.adapter;',
    'preview-transport.js': 'export const request=fixture.request,createPreviewTransport=()=>({}),prepareClassSave=null;',
    'workspace-store.js': 'export const teacherClassNamespace=()=>({}),createClassStore=()=>({});',
    'class-organizer-ui.js': 'export const createClassOrganizer=()=>({load(){},dispose(){},classes:()=>fixture.getCourses(),sortFor:()=>"manual",rowRenderContext:()=>null,showDraft(){},includeStatus(){},favorite:()=>fixture.el("button"),associations:()=>fixture.el("span")});',
    'class-browser.js': 'export const browserSortHeader=null,contentKindIcon=()=>fixture.el("span"),decorateMenuIcons=()=>{},renderBrowserRows=(host,rows,render)=>rows.forEach(r=>host.append(render(r))),jumpToClassYear=null,decorateTeacherContentRow=()=>{},sortBrowserItems=items=>items||[];',
    'student-access-dialog.js': 'export const openStudentAccessDialog=()=>{};',
    'student-accommodations-dialog.js': 'export const openStudentAccommodationsDialog=opts=>fixture.captureAccDialog(opts);',
    'cloud-portal-order.js': 'export const searchTeachingClasses=()=>fixture.getCourses().map(c=>({course:c,units:new Map((c.units||[]).map(u=>[u.id,{unit:u,items:new Set((u.content_items||[]).map(i=>i.id))}]))})),branchExpanded=()=>fixture.isExpanded(),setBranchExpanded=()=>{},findCurrentClassNameMatch=()=>false,classMatchSignature=()=>"",renderSignature=()=>"";',
    'controls.js': 'export const cloneHtmlTemplate=id=>{const n=fixture.el("div");n.dataset.tpl=id;if(id==="hierarchy-menu-template"){const d=fixture.el("details");const s=fixture.el("summary");const o=fixture.el("div");o.className="row-menu-options";d.append(s,o);return d;}if(id==="hierarchy-lifecycle-template"){const p=fixture.el("div");p.className="lifecycle-primary-actions";const d=fixture.el("button");d.className="schedule-date-button";const r=fixture.el("span");r.className="classes-outline-date-range";const inh=fixture.el("span");inh.className="classes-outline-inheritance";d.append(r,inh);n.append(p,d);return n;}if(id==="hierarchy-class-panel-template"){const u=fixture.el("div");u.className="teaching-units";n.append(u);return n;}if(id==="hierarchy-unit-panel-template"){const l=fixture.el("div");l.className="ordered-teaching-content";n.append(l);return n;}if(id==="hierarchy-branch-row-template"){const t=fixture.el("button");t.className="accordion-toggle";const nm=fixture.el("div");nm.className="accordion-name";const act=fixture.el("div");act.className="hierarchy-row-actions";const m=fixture.el("div");m.className="class-row-metadata";n.append(t,nm,act,m);}if(id==="hierarchy-content-row-template"){const row=fixture.el("div");const nm=fixture.el("div");nm.className="content-outline-name";const act=fixture.el("div");act.className="hierarchy-row-actions";const ba=fixture.el("div");ba.className="browser-actions";const mo=fixture.el("div");mo.className="row-menu-options";ba.append(mo);row.append(nm,act,ba);n.append(row);}if(id==="hierarchy-activity-template"){const p=fixture.el("span");p.className="classes-activity-meta";n.append(p);}return n;},el=(tag,cls,text)=>{const n=fixture.el(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;},button=(t,fn)=>{const b=el("button","",t);b.onclick=fn;return b;},menu=(label,choices)=>{const d=el("details","row-menu");const s=el("summary","",label);const o=el("div","row-menu-options");for(const c of choices||[]){const b=button(c[0],c[1]);b.disabled=Boolean(c[2]);o.append(b);}d.append(s,o);return d;};',
    'node-editor.js': 'export const openNodeEditor=opts=>{fixture.captureDialog(opts);},isLinkedLibraryItem=()=>false;',
    'studio-tab.js': 'export const bindStudioLink=()=>{};',
    'studio-authoring.js': 'export const mountAuthoring=()=>({dispose(){}});',
    'cloudflare-storage.js': 'export class CloudflareStorage {setUser(){}}',
    'background-activity-ui.js': 'export function mountBackgroundActivity(){}',
    'offline-shell.js': 'export function registerClassesOffline(){}',
    'account-menu.js': 'export function mountAccountMenu(){return {setUser(){}};} export async function signOutAccount(){}',
    'release-guard.js': 'export const refreshWithReleaseCheck=fn=>fn();',
    'submission-settings.js': 'export const getNewClassSubmissionDefaults=async()=>({});'
  };
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      if (ctx.parentURL?.includes('/classes-data/preview.js') && (url.endsWith('/hierarchy-ui.js') || url.endsWith('/instructional-tree.js') || url.endsWith('/instructional-actions.js'))) {
        return {shortCircuit: true, url: new URL(url, ctx.parentURL).href + '?preview-cov=1'};
      }
      if ((ctx.parentURL?.includes('/classes-data/instructional-tree.js?preview-cov=1') || ctx.parentURL?.includes('/classes-data/instructional-actions.js?preview-cov=1')) && url.endsWith('/hierarchy-ui.js')) {
        return {shortCircuit: true, url: new URL(url, ctx.parentURL).href + '?preview-cov=1'};
      }
      const src = (ctx.parentURL?.includes('/classes-data/preview.js') || ctx.parentURL?.includes('/classes-data/hierarchy-ui.js?preview-cov=1') || ctx.parentURL?.includes('/classes-data/instructional-tree.js?preview-cov=1') || ctx.parentURL?.includes('/classes-data/instructional-actions.js?preview-cov=1')) &&
        doubles[url.split('/').at(-1).split('?')[0]];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, ctx);
    }
  });
  t.after(() => hooks.deregister());

  await import('../../web/classes-data/preview.js?aac-cov=1');
  await settle();

  const snapshot = {
    status: 'clean',
    editable: true,
    readOnly: false,
    dirty: false,
    pending: false,
    saveableCount: 1,
    dashboard: {classes_teaching: [course, emptyCourse]},
    classStates: {c1: {revision: 1, status: 'clean', memberCount: 2}, c2: {revision: 1, status: 'clean', memberCount: 0}},
    assignmentActivity: {c1: {a1: {students_started: 0, students_submitted: 0}}},
    assignmentAccess: {}
  };

  // 1) Collapsed class -> appendClassOrganizerExtras (lines 453-458) + Download class outline (branch 434) + Rename (fn 489) + Create unit (line 829)
  expandClasses = false;
  onAdapterChange(snapshot);
  await new Promise(r => setTimeout(r, 30));

  const host = fields.get('teaching-classes');
  const buttons = host.querySelectorAll('button');
  const outlineBtns = buttons.filter(b => b.textContent === 'Download class outline');
  assert.equal(outlineBtns.length, 2);
  for (const b of outlineBtns) b.click();
  assert.equal(createdUrls.length, 2);
  assert.equal(revokedUrls.length, 2);

  const renameBtn = host.querySelector('.rename-trigger');
  assert.ok(renameBtn);
  renameBtn.click();
  const renameDialog = capturedDialogs.at(-1);
  assert.equal(renameDialog.renameOnly, true);
  await renameDialog.onDone({name: 'ASL 101 Renamed', patch: {}});
  assert.equal(commands.at(-1).type, 'rename');

  // Create new unit under class -> hits line 829 (if (parent) treeState.openRoots.add(parent.id))
  const createUnitBtn = host.querySelector('[data-testid="create-unit"]');
  assert.ok(createUnitBtn);
  createUnitBtn.click();
  const createUnitDialog = capturedDialogs.at(-1);
  await createUnitDialog.onDone({name: 'Unit 2', patch: {}});
  assert.equal(commands.at(-1).type, 'create');

  // Add class from library -> hits line 972 (treeState.openRoots.add(course.id))
  fields.get('add-class-from-library').click();
  assert.ok(capturedPicker);
  await capturedPicker.onChoose({id: 'lib-c1', title: 'Library Class'}, 'copy');
  assert.equal(commands.at(-1).type, 'create_from_library');

  // 2) Expanded class -> contentRow with 0-started assignment (lines 617, 621) + openAssignmentAccommodations (lines 361-371)
  course.units = [unit];
  expandClasses = true;
  host.replaceChildren();
  onAdapterChange({...snapshot});
  await new Promise(r => setTimeout(r, 30));

  const editAsgBtn = host.querySelectorAll('button').find(b => b.textContent === 'ASL Narrative');
  assert.ok(editAsgBtn, 'editAsgBtn missing; buttons=' + host.querySelectorAll('button').map(b => b.textContent).join('|'));
  editAsgBtn.click();
  await new Promise(r => setTimeout(r, 15));
  const asgDialog = capturedDialogs.at(-1);
  assert.ok(asgDialog.assignmentAccommodationsOptions);
  asgDialog.assignmentAccommodationsOptions.onOpenAccommodations();
  assert.ok(openedAccDialog);
  await openedAccDialog.loadAccommodations();
  await openedAccDialog.saveAccommodation('s1', {max_attempts_mode: 'unlimited'});
  assert.equal(loadAccCalls, 1);
  assert.equal(saveAccCalls, 1);
});

// 10. web/library-page.js: fallback mountClassLibrary branch + online/focus handlers (branch 277)
test('library-page.js covers fallback mountClassLibrary branch and online/focus listeners', async t => {
  const restore = saveGlobals(['document', 'window', 'location', 'localStorage', 'navigator']);
  t.after(restore);

  let fallbackMounted = 0;
  let refreshed = 0;
  const winListeners = new Map();
  const host = makeDomNode('div');
  const toolbar = makeDomNode('div');
  toolbar.className = 'teaching-library-toolbar';
  host.append(toolbar);
  const accountHost = makeDomNode('div');

  const byId = new Map([
    ['teaching-library-host', host],
    ['account-menu-host', accountHost],
    ['background-activity', makeDomNode('div')],
    ['message', makeDomNode('p')],
    ['library-page-notice', makeDomNode('p')],
    ['library-page-error', makeDomNode('p')]
  ]);

  globalThis.location = {search: '?type=unit', origin: 'https://example.invalid', assign() {}};
  globalThis.localStorage = {setItem() {}, getItem: () => null};
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {onLine: true}});
  globalThis.window = {addEventListener: (k, fn) => winListeners.set(k, fn), removeEventListener() {}};
  globalThis.document = {
    title: '',
    getElementById: id => byId.get(id) || null,
    querySelector: () => null,
    createElement: tag => makeDomNode(tag)
  };
  globalThis.__lpFallbackTest = {
    mountFallback() {
      fallbackMounted++;
      return {refresh: () => { refreshed++; }};
    }
  };

  const doubles = {
    'background-activity-ui.js': 'export function mountBackgroundActivity(){}',
    'library-background-sync.js': 'export async function syncLibraryClasses(){} export async function recoverLibraryInstructions(){}',
    'library-catalog.js': 'export const createLibraryCatalog=()=>({workspace:()=>({}),cachedDeletionImpact:async()=>({})});',
    'library-classes-controller.js': 'export const mountLibraryClassesView=()=>({refresh(){},dispose(){}});',
    'class-library-ui.js': 'export const mountClassLibrary=()=>globalThis.__lpFallbackTest.mountFallback();',
    'active-app-session.js': 'export const createActiveAppSession=()=>({acquire:()=>true}),mountActiveAppNotice=null;',
    'offline-shell.js': 'export function registerLibraryOffline(){}',
    'release-guard.js': 'export const refreshWithReleaseCheck=fn=>fn();',
    'cloudflare-storage.js': 'export class CloudflareStorage{records=new Map();setUser(){}}',
    'submission-settings.js': 'export const getAccountStatus=()=>({user:{id:"t1"}});',
    'account-menu.js': 'export const mountAccountMenu=()=>({setUser(){}});',
    'lifecycle-app-gate.js': 'export const runGuardedLifecycleApp=({initialize})=>initialize();',
    'response-library-adapter.js': 'export const createStandaloneResponseRequest=()=>()=>{};',
    'studio-authoring.js': 'export const mountAuthoring=null;',
    'studio-authoring-preload.js': 'export const scheduleAuthoringPreload=()=>{};',
    'library-authoring-source.js': 'export const loadLibraryAuthoringTarget=null,saveLibraryAuthoringPatch=null;',
    'teaching-library.js?v=20261127-extra-options': 'export const createTeachingLibrary=()=>({});'
  };
  const hooks = registerHooks({
    resolve(url, _ctx, next) {
      const src = doubles[url.split('/').at(-1)];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, _ctx);
    }
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis.__lpFallbackTest;
  });

  await import('../../web/library-page.js?fallback-cov=1');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(fallbackMounted, 1);
  assert.ok(toolbar.children.includes(accountHost));
  winListeners.get('still-studio-online')?.();
  await new Promise(r => setTimeout(r, 10));
  winListeners.get('focus')?.();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(refreshed, 2);

  // Also exercise the top-level .catch(error => notify('Unable to open Library: ...', true)) branch
  doubles['lifecycle-app-gate.js'] = 'export const runGuardedLifecycleApp=()=>Promise.reject(new Error("boom"));';
  await import('../../web/library-page.js?fallback-cov=2');
  await new Promise(r => setTimeout(r, 20));
  assert.match(byId.get('message').textContent, /Unable to open Library: boom/);
});
