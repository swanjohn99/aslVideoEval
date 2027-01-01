import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {libraryUrl, libraryType} from '../../web/library-route.js';
import {composeNodeSections} from '../../web/classes-data/views/node-editor.js';
import {editLibraryTree, resolveEntryForExport} from '../../web/class-library-ui.js';

function makeNode(tag = 'div', text = '') {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    nodeName: tag.toUpperCase(),
    textContent: text,
    value: '',
    disabled: false,
    hidden: false,
    open: false,
    title: '',
    href: '',
    type: '',
    dataset: new Proxy({}, {
      set(target, prop, val) {
        target[prop] = String(val);
        attrs.set('data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase()), String(val));
        return true;
      }
    }),
    style: {},
    parentElement: null,
    children: [],
    get childNodes() { return this.children; },
    get childElementCount() { return this.children.length; },
    get firstElementChild() { return this.children[0] || null; },
    get className() { return [...classes].join(' '); },
    set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
    classList: {
      add(...cs) { cs.forEach(c => classes.add(c)); },
      remove(...cs) { cs.forEach(c => classes.delete(c)); },
      toggle(c, f) { if (f === undefined ? !classes.has(c) : f) classes.add(c); else classes.delete(c); },
      contains: c => classes.has(c),
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    toggleAttribute(k, f) { if (f === undefined ? !attrs.has(k) : f) attrs.set(k, ''); else attrs.delete(k); },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    dispatch(type, evt = {}) { for (const fn of listeners.get(type) || []) fn(evt); },
    append(...items) {
      for (const item of items) {
        if (!item || typeof item === 'string') continue;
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
    after(...items) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      for (const item of items) {
        if (!item || typeof item === 'string') continue;
        item.parentElement = this.parentElement;
        this.parentElement.children.splice(idx + 1, 0, item);
      }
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
    contains(target) {
      if (target === this) return true;
      return this.children.some(c => c.contains?.(target));
    },
    replaceWith(other) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) { other.parentElement = this.parentElement; this.parentElement.children[idx] = other; }
    },
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    },
    matches(sel) {
      const s = sel.trim();
      if (s.startsWith('.')) return classes.has(s.slice(1));
      if (s.startsWith('[data-')) {
        const m = s.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (!m) return false;
        return m[2] === undefined ? attrs.has(m[1]) : attrs.get(m[1]) === m[2];
      }
      return this.tagName === s.toUpperCase();
    },
    querySelector(sel) {
      for (const part of sel.split(',')) {
        const tokens = part.trim().replace(/>/g, ' ').split(/\s+/).filter(Boolean);
        const search = (el, depth) => {
          for (const child of el.children) {
            if (child.matches(tokens[depth])) {
              if (depth === tokens.length - 1) return child;
              const deeper = search(child, depth + 1);
              if (deeper) return deeper;
            }
            const nested = search(child, depth);
            if (nested) return nested;
          }
          return null;
        };
        const found = search(this, 0);
        if (found) return found;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const parts = sel.split(',').map(p => p.trim().replace(/^:scope\s*>\s*/, ''));
      const walk = el => {
        for (const child of el.children) {
          if (parts.some(p => child.matches(p))) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    },
    closest(sel) {
      let cur = this;
      while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentElement; }
      return null;
    },
    cloneNode() {
      const copy = makeNode(tag, node.textContent);
      copy.className = node.className;
      for (const [k, v] of attrs) copy.setAttribute(k, v);
      for (const child of node.children) copy.append(child.cloneNode(true));
      return copy;
    },
    focus() {},
    click() {},
    showPopover() {},
    hidePopover() {},
    getBoundingClientRect: () => ({left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20}),
  };
  if (tag === 'dialog') {
    node.showModal = () => { node.open = true; };
    node.close = () => { node.open = false; node.onclose?.(); node.dispatch('close'); };
  }
  return node;
}

test('libraryUrl builds canonical library routes for every type and defaults unknown to lesson', () => {
  assert.equal(libraryUrl(), '/library?type=lesson');
  assert.equal(libraryUrl('class'), '/library?type=class');
  assert.equal(libraryUrl('composition'), '/library?type=unit');
  assert.equal(libraryUrl('unit'), '/library?type=lesson');
  assert.equal(libraryUrl('assignment'), '/library?type=assignment');
  assert.equal(libraryUrl('response'), '/library?type=response');
  assert.equal(libraryUrl('unknown'), '/library?type=lesson');
  assert.equal(libraryType('?type=unit'), 'composition');
});

test('composeNodeSections in library mode returns assessment editor only for non-quiz assignments', () => {
  const calls = [];
  const factories = {
    assessment: (item, opts) => { calls.push({item, opts}); return {kind: 'assessment'}; }
  };
  const assignmentSections = composeNodeSections(
    {kind: 'assignment', item: {id: 'a1', expected_response_format: 'written'}, mode: 'library'},
    factories
  );
  assert.equal(assignmentSections.length, 1);
  assert.deepEqual(calls[0].opts, {libraryMode: true});
  assert.deepEqual(
    composeNodeSections({kind: 'assignment', item: {id: 'a2', quiz: {questions: []}}, mode: 'library'}, factories),
    []
  );
  assert.deepEqual(
    composeNodeSections({kind: 'lesson', item: {id: 'l1'}, mode: 'library'}, factories),
    []
  );
  assert.deepEqual(
    composeNodeSections({kind: 'unit', item: {id: 'u1'}, mode: 'library'}, factories),
    []
  );
});

test('openNodeEditor renders locked-activity banner for started assignments in classes mode', async t => {
  const prevDoc = globalThis.document;
  const body = makeNode('body');
  const dialog = makeNode('dialog');
  const form = makeNode('form');
  const content = makeNode('div'); content.className = 'class-settings-body';
  const alertEl = makeNode('p'); alertEl.setAttribute('role', 'alert');
  const detailsSec = makeNode('section'); detailsSec.setAttribute('data-editor-section', 'details');
  detailsSec.append(makeNode('h3', 'Details'));
  const nameInput = makeNode('input'); nameInput.setAttribute('data-name', '');
  const nameLabel = makeNode('span', 'Name'); nameLabel.setAttribute('data-name-label', '');
  const banner = makeNode('div'); banner.className = 'classes-lock-banner'; banner.append(makeNode('strong'));
  const callout = makeNode('section'); callout.setAttribute('data-editor-section', 'studio-authoring');
  callout.append(makeNode('p'), Object.assign(makeNode('button'), {dataset: {editStudio: ''}}));
  content.append(alertEl, detailsSec, nameLabel, nameInput, banner, callout);
  const save = makeNode('button', 'Done'); save.setAttribute('data-save', '');
  const cancel = makeNode('button', 'Cancel'); cancel.setAttribute('data-cancel', '');
  const close = makeNode('button', '×'); close.setAttribute('data-close', '');
  form.append(Object.assign(makeNode('span'), {className: 'eyebrow'}), makeNode('h2'), content, save, cancel, close);
  dialog.append(form);
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.onclose?.(); };
  const templates = new Map([['classes-node-editor-template', {content: {firstElementChild: dialog}}]]);
  globalThis.document = {body, getElementById: id => templates.get(id) || null, createElement: tag => makeNode(tag)};
  const doubles = {
    'assessment-editor.js': 'export const createAssessmentEditor=()=>({element:globalThis.document.createElement("div"),changedPatch:()=>({})});',
    'schedule-section.js': 'export const createScheduleSection=()=>({element:globalThis.document.createElement("div"),assignmentDeadline:{element:globalThis.document.createElement("div"),changedPatch:()=>({})},changedPatch:()=>({})});',
    'class-settings-section.js': 'export const createClassSettingsSection=()=>({element:globalThis.document.createElement("div"),changedPatch:()=>({})});',
  };
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      const src = ctx.parentURL?.includes('/views/node-editor.js') && doubles[url.split('/').at(-1).split('?')[0]];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, ctx);
    }
  });
  t.after(() => {
    hooks.deregister();
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  });
  const {openNodeEditor} = await import('../../web/classes-data/views/node-editor.js?lock-cov=1');
  const opened = openNodeEditor({
    kind: 'assignment',
    item: {id: 'a1', title: 'Started Task'},
    mode: 'classes',
    lockedActivity: {students_started: 2, students_submitted: 1},
    canEdit: () => true,
    onDone: async () => true,
  });
  assert.match(opened.querySelector('.classes-lock-banner strong').textContent, /2 started · 1 submitted/);
  opened.close();
});

test('editLibraryTree handles patch, format, add, insert, detach, move, duplicate, remove, and resolveEntryForExport', async () => {
  let seq = 0;
  const allocate = () => 'id-' + (++seq);
  const assign = {
    id: 'a-root', library_type: 'assignment', title: 'Prompt', revision: 1,
    tags: [], favorite: false, comments: [], expected_response_format: 'video'
  };
  const patched = editLibraryTree(assign, {
    type: 'patch', id: 'a-root',
    fields: {title: 'Updated Prompt', expected_response_format: 'choice'}
  });
  assert.equal(patched.title, 'Updated Prompt');
  assert.equal(patched.expected_response_format, 'choice');

  const formatted = editLibraryTree(assign, {type: 'format', id: 'a-root', value: 'written'});
  assert.equal(formatted.expected_response_format, 'written');
  assert.throws(() => editLibraryTree({...assign, quiz: {checkpoints: []}}, {type: 'format', id: 'a-root', value: 'video'}), /Only submission assignments/);

  const unit = {
    id: 'u-root', library_type: 'unit', title: 'Unit 1', revision: 1,
    tags: [], favorite: false, items: []
  };
  const withLesson = editLibraryTree(unit, {type: 'add', id: 'u-root', kind: 'lesson', title: 'L1'}, {allocate});
  const withAssign = editLibraryTree(withLesson, {type: 'add', id: 'u-root', kind: 'assignment', title: 'A1'}, {allocate});
  assert.equal(withAssign.items.length, 2);
  assert.equal(withAssign.items[1].expected_response_format, 'choice');

  const moved = editLibraryTree(withAssign, {type: 'move', id: withAssign.items[1].id, direction: -1});
  assert.equal(moved.items[0].title, 'A1');
  assert.throws(() => editLibraryTree(moved, {type: 'move', id: moved.items[0].id, direction: -1}), /cannot move further/);

  const duped = editLibraryTree(moved, {type: 'duplicate', id: moved.items[0].id}, {allocate});
  assert.equal(duped.items.length, 3);
  assert.equal(duped.items[1].title, 'A1 copy');

  const linked = editLibraryTree(duped, {type: 'insert', id: 'u-root', child: assign, mode: 'link'}, {allocate});
  const linkedItem = linked.items.at(-1);
  assert.equal(linkedItem.library_id, 'a-root');
  assert.throws(() => editLibraryTree(duped, {type: 'insert', id: 'u-root', child: {...assign, revision: 0}, mode: 'link'}), /Save this entry online/);

  const copied = editLibraryTree(linked, {type: 'insert', id: 'u-root', child: assign, mode: 'copy'}, {allocate});
  assert.equal(copied.items.length, 5);

  const detached = editLibraryTree(copied, {type: 'detach', id: linkedItem.id, resolved: assign}, {allocate});
  assert.equal(detached.items[3].library_id, undefined);
  assert.throws(() => editLibraryTree(detached, {type: 'detach', id: detached.items[3].id, resolved: assign}), /Linked source is unavailable/);

  const removed = editLibraryTree(detached, {type: 'remove', id: detached.items[0].id});
  assert.equal(removed.items.length, 4);
  assert.throws(() => editLibraryTree(removed, {type: 'remove', id: 'u-root'}), /Use Delete/);
  assert.throws(() => editLibraryTree(removed, {type: 'unknown', id: 'u-root'}), /Unknown Library edit/);

  const course = {id: 'c-root', library_type: 'class', title: 'Class 1', revision: 1, tags: [], favorite: false, units: []};
  const withUnit = editLibraryTree(course, {type: 'add', id: 'c-root', kind: 'unit', title: 'U1'}, {allocate});
  assert.equal(withUnit.units.length, 1);
  const linkedUnit = editLibraryTree(withUnit, {type: 'insert', id: 'c-root', child: withAssign, mode: 'link'}, {allocate});
  const resolved = await resolveEntryForExport(linkedUnit, {
    dependencies: async () => new Map([['u-root', withAssign], ['a-root', assign]])
  });
  assert.equal(resolved.units.length, 2);
  assert.equal(resolved.units[1].items.length, 2);
});

test('class-browser libraryMode sort header and allowWithoutLifecycle content row decoration', async t => {
  const prevDoc = globalThis.document;
  const templates = new Map();
  const makeTpl = (id, root) => templates.set(id, {content: {firstElementChild: root}});

  const sortHeader = makeNode('div');
  sortHeader.className = 'browser-sort-header';
  for (const key of ['name', 'date', 'status']) {
    const b = makeNode('button', key);
    b.setAttribute('data-sort', key);
    sortHeader.append(b);
  }
  const studentsSpan = makeNode('span', 'Students');
  studentsSpan.className = 'browser-sort-students';
  sortHeader.append(studentsSpan);
  makeTpl('organizer-sort-header-template', sortHeader);

  const actionsTpl = makeNode('div'); actionsTpl.className = 'hierarchy-row-actions';
  makeTpl('hierarchy-actions-template', actionsTpl);
  const studentsCellTpl = makeNode('div'); studentsCellTpl.className = 'browser-students-cell';
  makeTpl('hierarchy-students-cell-template', studentsCellTpl);
  const studentsEmptyTpl = makeNode('span', '—'); studentsEmptyTpl.className = 'classes-students-empty';
  makeTpl('hierarchy-students-empty-template', studentsEmptyTpl);
  const endCellTpl = makeNode('div'); endCellTpl.className = 'browser-end-cell';
  makeTpl('hierarchy-end-cell-template', endCellTpl);
  const statusCellTpl = makeNode('div'); statusCellTpl.className = 'browser-status-cell';
  makeTpl('hierarchy-status-cell-template', statusCellTpl);
  const menuTpl = makeNode('details'); menuTpl.className = 'row-menu';
  menuTpl.append(makeNode('summary'), Object.assign(makeNode('div'), {className: 'row-menu-options'}));
  makeTpl('hierarchy-menu-template', menuTpl);

  globalThis.document = {
    getElementById: id => templates.get(id) || null,
    createElement: tag => makeNode(tag),
  };
  t.after(() => { if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc; });

  const {browserSortHeader, decorateTeacherContentRow} = await import('../../web/class-browser.js?lib-cov=1');
  let sorted = null;
  const header = browserSortHeader(
    {sortFor: () => ({key: 'name', direction: 'asc'}), setSort: (lvl, k) => { sorted = [lvl, k]; }},
    'classes',
    {libraryMode: true}
  );
  assert.equal(header.querySelector('[data-sort="date"]'), null);
  assert.equal(header.querySelector('[data-sort="status"]'), null);
  header.querySelector('[data-sort="name"]').onclick();
  assert.deepEqual(sorted, ['classes', 'name']);

  const row = makeNode('div');
  const name = makeNode('div');
  let opened = 0;
  decorateTeacherContentRow(row, {title: 'Lesson 1'}, name, () => { opened++; }, {allowWithoutLifecycle: true});
  assert.equal(row.classList.contains('teacher-content-outline'), true);
  assert.ok(row.querySelector('.hierarchy-row-actions'));
  const editBtn = row.querySelectorAll('button').find(b => b.textContent === 'Edit');
  editBtn.onclick();
  assert.equal(opened, 1);
});

test('hierarchy-ui shared controls: createRowMenu, createAddNodeMenu, createNodeNameControl, createLinkedSourceBadge, and createTagPopoverEditor', async t => {
  const prevDoc = globalThis.document;
  const templates = new Map();
  const body = makeNode('body');
  const makeTpl = (id, root) => templates.set(id, {content: {firstElementChild: root}});

  const menuTpl = makeNode('details'); menuTpl.className = 'row-menu';
  menuTpl.append(makeNode('summary'), Object.assign(makeNode('div'), {className: 'row-menu-options'}));
  makeTpl('hierarchy-menu-template', menuTpl);
  const actionTpl = makeNode('button'); actionTpl.className = 'secondary';
  makeTpl('hierarchy-menu-action-template', actionTpl);
  const nameTpl = makeNode('div'); nameTpl.className = 'content-outline-name';
  const titleBtn = makeNode('button'); titleBtn.setAttribute('data-title', '');
  const renameBtn = makeNode('button', '✎'); renameBtn.setAttribute('data-rename', '');
  nameTpl.append(titleBtn, renameBtn);
  makeTpl('hierarchy-teacher-name-template', nameTpl);
  const iconTpl = makeNode('span'); iconTpl.className = 'content-kind';
  makeTpl('hierarchy-icon-lesson-template', iconTpl);
  const pickerTpl = makeNode('div');
  const existingTags = makeNode('div'); existingTags.setAttribute('data-tag-part', 'existing-tags');
  pickerTpl.append(existingTags);
  makeTpl('collection-tag-picker-template', pickerTpl);

  globalThis.document = {
    body,
    getElementById: id => templates.get(id) || null,
    createElement: tag => makeNode(tag),
  };

  let boundHandlers = null;
  let lastRender = null;
  const popEl = makeNode('div');
  const inputEl = makeNode('input');
  const noteEl = makeNode('p');
  const doubles = {
    'collection-tags.js': `
      export const createTagPicker = () => globalThis.__tagTest.root;
      export const tagPickerElements = () => globalThis.__tagTest.elements;
      export const bindTagPicker = (_els, handlers) => { globalThis.__tagTest.bound(handlers); };
      export const renderTagPickerControls = (_els, opts) => { globalThis.__tagTest.render(opts); };
      export const positionTagPopover = () => {};
    `,
    'class-browser.js': `
      export const contentKindIcon = () => globalThis.document.createElement('span');
      export const decorateMenuIcons = () => {};
    `,
  };
  globalThis.__tagTest = {
    root: makeNode('div'),
    elements: {pop: popEl, input: inputEl, note: noteEl},
    bound: h => { boundHandlers = h; },
    render: o => { lastRender = o; },
  };
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      const src = ctx.parentURL?.includes('/classes-data/hierarchy-ui.js') && doubles[url.split('/').at(-1).split('?')[0]];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, ctx);
    }
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis.__tagTest;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  });

  const {createRowMenu, createAddNodeMenu, createNodeNameControl, createLinkedSourceBadge, createTagPopoverEditor} =
    await import('../../web/classes-data/hierarchy-ui.js?cov=1');

  let ran = 0;
  const menu = createRowMenu('More', [['Edit', () => { ran++; }, false, 'Reason', 'edit-id']]);
  menu.querySelector('button').onclick();
  assert.equal(ran, 1);

  const add = createAddNodeMenu({kind: 'lesson', onCreate: () => { ran++; }, onReuse: () => { ran += 2; }});
  assert.equal(add.getAttribute('data-testid'), 'add-lesson-menu');

  const nameWithRename = createNodeNameControl({kind: 'lesson', title: 'Intro', onOpen: () => { ran++; }, onRename: () => { ran++; }, enabled: true, branch: false});
  assert.equal(nameWithRename.querySelector('[data-title]').textContent, 'Intro');
  const nameNoRename = createNodeNameControl({kind: 'lesson', title: 'Intro 2', onOpen: () => {}, showRename: false});
  assert.equal(nameNoRename.querySelector('[data-rename]'), null);

  const badge = createLinkedSourceBadge({kind: 'lesson', libraryId: 'lib-1'});
  assert.equal(badge.href, '/library?type=lesson&entry=lib-1');

  let savedTags = null;
  const popEditor = createTagPopoverEditor({
    getKnownTags: () => ['ASL 1', 'Unit 1'],
    onSave: async (entry, tags) => { savedTags = {id: entry.id, tags}; }
  });
  assert.equal(popEditor.open({id: 'e1', tags: ['ASL 1']}, makeNode('button')), true);
  boundHandlers.onAdd('ASL 2, , ASL 1');
  lastRender.onChange(['ASL 1', 'ASL 2', 'ASL 3']);
  await boundHandlers.onSave();
  assert.deepEqual(savedTags, {id: 'e1', tags: ['ASL 1', 'ASL 2', 'ASL 3']});
  boundHandlers.onCancel();
  popEditor.dispose();

  // Fallback path when templates are missing
  templates.clear();
  const fallbackName = createNodeNameControl({kind: 'unit', title: 'Fallback', onOpen: () => {}, onRename: () => {}});
  assert.equal(fallbackName.querySelector('[data-title]').textContent, 'Fallback');
  assert.equal(popEditor.open({id: 'e1', tags: []}, makeNode('button')), false);
});

test('library-page.js mounts Classes view when templates exist and aligns Teacher Response Library header/nav', async t => {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
    localStorage: globalThis.localStorage,
  };
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete globalThis[k]; else globalThis[k] = v;
    }
  });

  // 1. Non-response library with Classes templates -> mounts mountLibraryClassesView
  let classesMounted = null;
  let disposed = 0, refreshed = 0;
  const winListeners = new Map();
  const mainEl = makeNode('main'); mainEl.className = 'cloud-main';
  const orgRoot = makeNode('div');
  const orgTabs = makeNode('div'); orgTabs.className = 'organizer-tabs';
  orgRoot.append(orgTabs);
  const byId = new Map([
    ['organizer-status-toolbar-template', {content: {firstElementChild: orgRoot}}],
    ['hierarchy-class-card-template', {content: {firstElementChild: makeNode('article')}}],
    ['account-menu-host', makeNode('div')],
    ['background-activity', makeNode('div')],
    ['message', makeNode('p')],
    ['library-page-notice', makeNode('p')],
    ['library-page-error', makeNode('p')],
  ]);
  globalThis.location = {search: '?type=lesson', origin: 'https://example.invalid', assign() {}};
  globalThis.localStorage = {setItem() {}};
  globalThis.window = {addEventListener: (k, fn) => winListeners.set(k, fn)};
  globalThis.document = {
    title: '',
    getElementById: id => byId.get(id) || null,
    querySelector: sel => sel === 'main.cloud-main' ? mainEl : null,
    createElement: tag => makeNode(tag),
  };
  globalThis.__lpTest = {
    mountClasses: opts => { classesMounted = opts; return {refresh: () => { refreshed++; }, dispose: () => { disposed++; }}; },
    responseCloseCalls: 0,
    responseRefreshCalls: 0,
    locationAssigned: null,
  };
  const doubles = {
    'background-activity-ui.js': 'export function mountBackgroundActivity(){}',
    'library-background-sync.js': 'export async function syncLibraryClasses(){} export async function recoverLibraryInstructions(){}',
    'library-catalog.js': 'export const createLibraryCatalog=()=>({workspace:()=>({}),cachedDeletionImpact:async()=>({})});',
    'library-classes-controller.js': 'export const mountLibraryClassesView=opts=>globalThis.__lpTest.mountClasses(opts);',
    'class-library-ui.js': 'export const mountClassLibrary=()=>({});',
    'active-app-session.js': 'export const createActiveAppSession=()=>({acquire:()=>true}),mountActiveAppNotice=null;',
    'offline-shell.js': 'export function registerLibraryOffline(){}',
    'release-guard.js': 'export const refreshWithReleaseCheck=fn=>fn();',
    'cloudflare-storage.js': 'export class CloudflareStorage{records=new Map();setUser(){}}',
    'submission-settings.js': 'export const getAccountStatus=()=>({user:{id:"t1"}});',
    'account-menu.js': 'export const mountAccountMenu=()=>({setUser(){}});',
    'lifecycle-app-gate.js': 'export const runGuardedLifecycleApp=({initialize})=>initialize();',
    'response-library-adapter.js': 'export const createStandaloneResponseRequest=({onWorkspace})=>{onWorkspace({assets:[{id:"a1"}]});return ()=>{};};',
    'studio-authoring.js': 'export const mountAuthoring=null;',
    'studio-authoring-preload.js': 'export const scheduleAuthoringPreload=()=>{};',
    'library-authoring-source.js': 'export const loadLibraryAuthoringTarget=null,saveLibraryAuthoringPatch=null;',
    'teaching-library.js?v=20261127-extra-options': `export const createTeachingLibrary=({onClose})=>({
      setUser(){}, open(){ globalThis.__lpTest.onClose = onClose; },
      refresh(){ globalThis.__lpTest.responseRefreshCalls++; },
      close(opts){ globalThis.__lpTest.responseCloseCalls++; onClose(opts); return true; }
    });`,
  };
  const hooks = registerHooks({
    resolve(url, _ctx, next) {
      const src = doubles[url.split('/').at(-1)];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, _ctx);
    }
  });
  t.after(() => { hooks.deregister(); delete globalThis.__lpTest; });

  await import('../../web/library-page.js?classes-branch=1');
  await new Promise(r => setTimeout(r, 20));
  assert.ok(classesMounted);
  assert.equal(classesMounted.type, 'lesson');
  winListeners.get('online')?.();
  winListeners.get('focus')?.();
  winListeners.get('pagehide')?.();
  assert.equal(refreshed, 2);
  assert.equal(disposed, 1);

  // 2. Teacher Response Library (?type=response) -> header brand, More.. nav links, Refresh workspace, close
  const headerEl = makeNode('header'); headerEl.className = 'teaching-library-header';
  const accountSlot = makeNode('div'); accountSlot.className = 'library-account-slot';
  const brandEl = makeNode('a'); brandEl.className = 'library-brand';
  const markEl = makeNode('span'); markEl.className = 'library-brand-mark';
  brandEl.append(markEl);
  const extraMenu = makeNode('details'); extraMenu.className = 'library-extra-menu';
  const extraSummary = makeNode('summary', 'Options');
  const importBtn = makeNode('button', 'Import');
  const menuNote = makeNode('p', 'Note'); menuNote.className = 'form-note';
  extraMenu.append(extraSummary, importBtn, menuNote);
  headerEl.append(brandEl, accountSlot, extraMenu);
  const closeBtn = makeNode('button', '×');
  const headingEl = makeNode('h1', 'Teacher Response Library');
  const activityEl = makeNode('div');
  const respById = new Map([
    ['teaching-library-import', importBtn],
    ['teaching-library-close', closeBtn],
    ['teaching-library-heading', headingEl],
    ['background-activity', activityEl],
    ['account-menu-host', makeNode('div')],
    ['message', makeNode('p')],
    ['library-page-notice', makeNode('p')],
    ['library-page-error', makeNode('p')],
  ]);
  globalThis.location = {
    search: '?type=response', origin: 'https://example.invalid',
    assign: url => { globalThis.__lpTest.locationAssigned = url; }
  };
  winListeners.clear();
  globalThis.document = {
    title: '',
    getElementById: id => respById.get(id) || null,
    querySelector: sel => sel === '#teaching-library-page .teaching-library-header' ? headerEl : null,
    createElement: tag => makeNode(tag),
  };

  await import('../../web/library-page.js?response-branch=1');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(extraSummary.textContent, 'More..');
  assert.ok(brandEl.querySelector('.brand-caption'));
  assert.match(closeBtn.getAttribute('aria-label'), /Teacher Response Library/);
  const navLinks = extraMenu.querySelectorAll('a');
  assert.ok(navLinks.some(a => a.href === '/classes'));
  assert.ok(navLinks.some(a => a.href === '/library?type=class'));
  let prevented = false;
  navLinks[0].dispatch('click', {button: 0, preventDefault() { prevented = true; }});
  assert.equal(prevented, true);
  assert.equal(globalThis.__lpTest.locationAssigned, '/classes');
  globalThis.__lpTest.locationAssigned = null;
  globalThis.__lpTest.onClose({selectingEntry: false});
  assert.equal(globalThis.__lpTest.locationAssigned, '/classes');
  const refreshBtn = extraMenu.querySelectorAll('button').find(b => b.textContent === 'Refresh workspace');
  refreshBtn.onclick();
  assert.equal(globalThis.__lpTest.responseRefreshCalls, 1);
  winListeners.get('focus')?.();
  assert.equal(globalThis.__lpTest.responseRefreshCalls, 2);
});

test('mountClassLibrary covers manager node editor dialog, tags, picker outline, and openLibraryPicker', async t => {
  const prevDoc = globalThis.document;
  const prevPrompt = globalThis.prompt;
  const prevConfirm = globalThis.confirm;
  const body = makeNode('body');
  const templates = new Map();
  const makeTpl = (id, root) => templates.set(id, {content: {firstElementChild: root}});

  const browserTpl = makeNode('section');
  const toolbar = makeNode('div'); toolbar.className = 'teaching-library-toolbar';
  const heading = makeNode('h1'); heading.setAttribute('data-title', '');
  const search = makeNode('input'); search.setAttribute('data-search', '');
  const status = makeNode('p'); status.setAttribute('data-status', '');
  const pickerNote = makeNode('p'); pickerNote.setAttribute('data-picker-note', '');
  const managerNote = makeNode('p'); managerNote.setAttribute('data-manager-note', '');
  const refresh = makeNode('button', 'Refresh'); refresh.setAttribute('data-refresh', '');
  const close = makeNode('button', 'Close'); close.setAttribute('data-close', '');
  const exp = makeNode('button', 'Export'); exp.setAttribute('data-library-export', '');
  const imp = makeNode('button', 'Import'); imp.setAttribute('data-library-import', '');
  const impFile = makeNode('input'); impFile.setAttribute('data-library-import-file', '');
  const filters = makeNode('div'); filters.setAttribute('data-library-filters', '');
  const entriesHost = makeNode('div'); entriesHost.setAttribute('data-entries', '');
  toolbar.append(heading, search, refresh, close, exp, imp, impFile);
  browserTpl.append(toolbar, pickerNote, managerNote, status, filters, entriesHost);
  makeTpl('class-library-browser-template', browserTpl);

  const cardTpl = makeNode('article');
  const detailsEl = makeNode('details');
  const nameHost = makeNode('div'); nameHost.className = 'class-library-entry-name';
  const titleBtn = makeNode('button'); titleBtn.setAttribute('data-title', '');
  nameHost.append(titleBtn);
  const summary = makeNode('p'); summary.setAttribute('data-entry-summary', '');
  const tagsEl = makeNode('p'); tagsEl.setAttribute('data-tags', '');
  const outline = makeNode('ul'); outline.setAttribute('data-outline', '');
  const actions = makeNode('div'); actions.setAttribute('data-actions', '');
  const linkBtn = makeNode('button', 'Add as Link'); linkBtn.setAttribute('data-link', '');
  const copyBtn = makeNode('button', 'Add as Copy'); copyBtn.setAttribute('data-copy', '');
  const renameBtn = makeNode('button', 'Rename'); renameBtn.setAttribute('data-rename', '');
  const delBtn = makeNode('button', 'Delete'); delBtn.setAttribute('data-delete', '');
  actions.append(linkBtn, copyBtn, renameBtn, delBtn);
  detailsEl.append(nameHost, outline);
  cardTpl.append(detailsEl, summary, tagsEl, actions);
  makeTpl('class-library-entry-template', cardTpl);

  for (const kind of ['class', 'unit', 'lesson', 'assignment']) {
    const icon = makeNode('span'); icon.append(makeNode('svg'));
    makeTpl('hierarchy-icon-' + kind + '-template', icon);
  }

  const editorTpl = makeNode('dialog');
  const editorForm = makeNode('form');
  const nameInput = makeNode('input'); nameInput.setAttribute('data-name', '');
  editorForm.append(nameInput);
  editorTpl.append(editorForm);
  makeTpl('classes-node-editor-template', editorTpl);

  globalThis.document = {
    body,
    getElementById: id => templates.get(id) || null,
    createElement: tag => {
      const n = makeNode(tag);
      if (tag === 'dialog') { n.showModal = () => { n.open = true; }; n.close = () => { n.open = false; n.dispatch('close'); }; }
      return n;
    },
  };
  globalThis.prompt = () => 'Tag1, Tag2';
  globalThis.confirm = () => true;

  const editorCalls = [];
  const tagPopovers = [];
  globalThis.__cluiTest = {
    openNodeEditor: opts => { editorCalls.push(opts); },
    tagPopover: opts => { tagPopovers.push(opts); return {open: () => false, dispose() {}}; },
  };
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      if (ctx.parentURL?.includes('/class-library-ui.js') && url.endsWith('instructional-actions.js')) {
        return next(url + '?mgr-cov=1', ctx);
      }
      if ((ctx.parentURL?.includes('/class-library-ui.js') || ctx.parentURL?.includes('/instructional-actions.js')) && url.endsWith('hierarchy-ui.js')) {
        const src = `
          export {createRowMenu, createAddNodeMenu, createNodeNameControl, createLinkedSourceBadge, hasHtmlTemplate} from '${new URL('../../web/classes-data/hierarchy-ui.js', import.meta.url)}';
          export const openNodeEditor = opts => globalThis.__cluiTest.openNodeEditor(opts);
          export const createTagPopoverEditor = opts => globalThis.__cluiTest.tagPopover(opts);
        `;
        return {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)};
      }
      return next(url, ctx);
    }
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis.__cluiTest;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevPrompt === undefined) delete globalThis.prompt; else globalThis.prompt = prevPrompt;
    if (prevConfirm === undefined) delete globalThis.confirm; else globalThis.confirm = prevConfirm;
  });

  const {mountClassLibrary, openLibraryPicker} = await import('../../web/class-library-ui.js?mgr-cov=1');
  const items = [
    {id: 'a-1', library_type: 'assignment', title: 'Sign 1', revision: 1, tags: ['ASL 1'], favorite: true, comments: [], expected_response_format: 'video'},
    {id: 'a-2', library_type: 'assignment', title: 'Sign 2', revision: 0, tags: [], favorite: false, comments: [], quiz: {checkpoints: []}},
  ];
  const saved = [];
  const ws = {
    isReadOnly: () => false,
    list: async () => items,
    records: async () => [],
    refresh: async () => {},
    save: async e => { saved.push(e); },
    remove: async () => {},
    get: async id => items.find(x => x.id === id),
    watchCopies: () => () => {},
  };
  const host = makeNode('div');
  mountClassLibrary(host, {
    type: 'assignment',
    workspace: ws,
    catalog: {workspace: () => ws, entries: async () => items, addCopy: async () => ({status: 'saved'})},
    selectedEntryId: 'a-1',
    onOpenStudio: async () => {},
  });
  await new Promise(r => setTimeout(r, 25));

  // Trigger tagPopover.onSave directly
  assert.ok(tagPopovers[0]);
  tagPopovers[0].getKnownTags();
  await tagPopovers[0].onSave(items[0], ['ASL 1', 'ASL 2']);

  // Trigger Create button -> opens node editor via openLibraryNodeDialog
  const createBtn = host.querySelectorAll('button').find(b => b.dataset.createTemplate !== undefined);
  createBtn.onclick();
  assert.equal(editorCalls.length, 1);
  await editorCalls[0].onDone({name: 'New Assign', patch: {}});
  assert.ok(saved.some(e => e.title === 'New Assign'));

  // Trigger Edit settings & Edit tags on expanded assignment card
  const editSettingsBtn = host.querySelectorAll('button').find(b => b.textContent === 'Edit settings');
  editSettingsBtn.onclick({currentTarget: editSettingsBtn});
  assert.equal(editorCalls.length, 2);
  await editorCalls[1].onDone({name: 'Sign 1', patch: {expected_response_format: 'written'}});

  const editTagsBtn = host.querySelectorAll('button').find(b => b.textContent === 'Edit tags');
  editTagsBtn.onclick({currentTarget: editTagsBtn});
  await new Promise(r => setTimeout(r, 15));

  // Trigger Favorites & Tag filters
  const favFilter = host.querySelector('[data-testid="filter-library-favorites"]');
  favFilter.onclick();
  favFilter.onclick();
  const tagFilterBtn = host.querySelector('[data-library-filters]').querySelectorAll('button').find(b => b.textContent.includes('ASL 1'));
  tagFilterBtn?.onclick();
  tagFilterBtn?.onclick();

  // Toggle card expand/collapse via details.ontoggle & trigger delete
  const entryCard = host.querySelector('[data-entries]').children[0];
  const cardDetails = entryCard.querySelector('details');
  cardDetails.open = false;
  cardDetails.ontoggle?.();
  cardDetails.open = true;
  cardDetails.ontoggle?.();
  entryCard.querySelector('[data-delete]').onclick();
  await new Promise(r => setTimeout(r, 15));

  // Manager mode on Unit Library: trigger add-library-lesson child creation dialog
  const unitHost = makeNode('div');
  const unitItems = [
    {id: 'u-1', library_type: 'unit', title: 'Unit A', revision: 1, tags: ['ASL 1'], favorite: false, items: [
      {id: 'i-1', type: 'lesson', title: 'L1', comments: []},
      {id: 'i-2', type: 'assignment', title: 'A1', library_id: 'a-1', reuse_mode: 'link'},
    ]},
    {id: 'u-2', library_type: 'unit', title: 'Empty Unit', revision: 1, tags: [], favorite: false, items: []},
  ];
  const unitWs = {...ws, list: async () => unitItems};
  mountClassLibrary(unitHost, {
    type: 'unit',
    workspace: unitWs,
    catalog: {workspace: () => unitWs, entries: async () => unitItems, addCopy: async () => ({status: 'saved'})},
    selectedEntryId: 'u-1',
    onOpenStudio: async () => {},
  });
  await new Promise(r => setTimeout(r, 25));
  const addLessonBtn = unitHost.querySelector('[data-testid="add-library-lesson"]');
  addLessonBtn?.onclick();
  if (editorCalls.length > 2) await editorCalls.at(-1).onDone({name: 'Child Lesson', patch: {}});

  // Trigger Picker mode + renderOutline + openLibraryPicker (both copy and link)
  let picked = null;
  openLibraryPicker({
    type: 'unit',
    catalog: {workspace: () => unitWs},
    onChoose: async (entry, mode) => { picked = {id: entry.id, mode}; }
  });
  await new Promise(r => setTimeout(r, 25));
  const dialog = body.children.find(c => c.tagName === 'DIALOG');
  assert.ok(dialog);
  dialog.querySelector('[data-link]').onclick();
  await new Promise(r => setTimeout(r, 15));
  assert.deepEqual(picked, {id: 'u-1', mode: 'link'});

  openLibraryPicker({
    type: 'unit',
    catalog: {workspace: () => unitWs},
    onChoose: async (entry, mode) => { picked = {id: entry.id, mode}; }
  });
  await new Promise(r => setTimeout(r, 25));
  const dialog2 = body.children.find(c => c.tagName === 'DIALOG');
  dialog2.querySelector('[data-copy]').onclick();
  await new Promise(r => setTimeout(r, 15));
  assert.deepEqual(picked, {id: 'u-1', mode: 'copy'});
});

test('mountLibraryClassesView exercises all four library types, menus, dialogs, search, transfer, watchCopies, and read-only mode', async t => {
  const prevDoc = globalThis.document;
  const prevConfirm = globalThis.confirm;
  const prevNode = globalThis.Node;
  const body = makeNode('body');
  const templates = new Map();
  const makeTpl = (id, root) => templates.set(id, {content: {firstElementChild: root}});

  makeTpl('hierarchy-class-card-template', Object.assign(makeNode('article'), {className: 'cloud-class teaching-class'}));
  makeTpl('hierarchy-unit-card-template', Object.assign(makeNode('section'), {className: 'teaching-unit'}));
  const classPanel = makeNode('div'); classPanel.className = 'class-expanded-panel';
  classPanel.append(Object.assign(makeNode('div'), {className: 'teaching-units'}));
  makeTpl('hierarchy-class-panel-template', classPanel);
  const unitPanel = makeNode('div'); unitPanel.className = 'unit-expanded-panel';
  unitPanel.append(Object.assign(makeNode('div'), {className: 'ordered-teaching-content'}));
  makeTpl('hierarchy-unit-panel-template', unitPanel);

  const branchRow = makeNode('div'); branchRow.className = 'accordion-row';
  const toggleBtn = makeNode('button'); toggleBtn.className = 'accordion-toggle';
  branchRow.append(
    toggleBtn,
    Object.assign(makeNode('div'), {className: 'accordion-name'}),
    Object.assign(makeNode('div'), {className: 'class-row-metadata'}),
    Object.assign(makeNode('div'), {className: 'hierarchy-row-actions'})
  );
  makeTpl('hierarchy-branch-row-template', branchRow);

  const contentGroup = makeNode('div'); contentGroup.className = 'ordered-content-group';
  const contentRow = makeNode('div'); contentRow.className = 'ordered-content-row';
  contentRow.append(Object.assign(makeNode('div'), {className: 'content-outline-name'}));
  contentGroup.append(contentRow);
  makeTpl('hierarchy-content-row-template', contentGroup);

  const nameTpl = makeNode('div'); nameTpl.className = 'content-outline-name';
  const nameTitle = makeNode('button'); nameTitle.setAttribute('data-title', '');
  const nameRename = makeNode('button', '✎'); nameRename.setAttribute('data-rename', '');
  nameTpl.append(nameTitle, nameRename);
  makeTpl('hierarchy-teacher-name-template', nameTpl);

  const menuTpl = makeNode('details'); menuTpl.className = 'row-menu';
  menuTpl.append(makeNode('summary'), Object.assign(makeNode('div'), {className: 'row-menu-options'}));
  makeTpl('hierarchy-menu-template', menuTpl);
  makeTpl('hierarchy-menu-action-template', Object.assign(makeNode('button'), {className: 'secondary'}));
  makeTpl('hierarchy-actions-template', Object.assign(makeNode('div'), {className: 'hierarchy-row-actions'}));
  makeTpl('hierarchy-students-cell-template', Object.assign(makeNode('div'), {className: 'browser-students-cell'}));
  makeTpl('hierarchy-students-empty-template', Object.assign(makeNode('span', '—'), {className: 'classes-students-empty'}));
  makeTpl('hierarchy-end-cell-template', Object.assign(makeNode('div'), {className: 'browser-end-cell'}));
  makeTpl('hierarchy-status-cell-template', Object.assign(makeNode('div'), {className: 'browser-status-cell'}));
  const sortHeader = makeNode('div'); sortHeader.className = 'browser-sort-header';
  for (const k of ['name', 'date', 'status']) {
    const b = makeNode('button', k); b.setAttribute('data-sort', k); sortHeader.append(b);
  }
  makeTpl('organizer-sort-header-template', sortHeader);
  for (const kind of ['class', 'unit', 'lesson', 'assignment']) {
    const icon = makeNode('span'); icon.append(makeNode('svg'));
    makeTpl('hierarchy-icon-' + kind + '-template', icon);
  }

  const docListeners = new Map();
  globalThis.Node = Object;
  globalThis.confirm = () => true;
  globalThis.document = {
    body,
    activeElement: null,
    getElementById: id => templates.get(id) || null,
    createElement: tag => makeNode(tag),
    createTextNode: text => makeNode('#text', text),
    querySelectorAll: sel => body.querySelectorAll(sel),
    addEventListener: (k, fn) => docListeners.set(k, fn),
  };

  const editorCalls = [];
  const pickerCalls = [];
  let orgOps = null;
  globalThis.__lccTest = {
    openNodeEditor: opts => { editorCalls.push(opts); },
    openLibraryPicker: opts => { pickerCalls.push(opts); },
    createOrganizer: opts => {
      orgOps = opts.operations;
      let loaded = [];
      return {
        load: async (_a, _v, list) => { loaded = list; },
        classes: () => loaded,
        sortFor: () => ({key: 'name', direction: 'asc'}),
        setSort: () => {},
        rowRenderContext: () => ({}),
        favorite: c => { const b = makeNode('button', '☆'); b.onclick = () => opts.operations.setFavorite(c.id, !c.favorite); return b; },
        associations: c => { const d = makeNode('div'); d.onclick = () => opts.operations.setTags(c.id, ['ASL 1']); return d; },
        dispose() {},
      };
    },
    exportZip: async (entries, opts) => {
      for (const e of entries) await opts.prepareEntry(e);
      opts.onProgress?.(1, entries.length);
      return {entries: entries.length, videos: 0, attachments: 0};
    },
    previewZip: async () => ({entries: [{id: 'imp-1', title: 'Imported', tags: [], favorite: false, units: [], items: [], comments: []}], videos: 0, attachments: 0}),
    importZip: async (_file, opts) => {
      opts.onProgress?.(1, 1);
      return {entries: [{id: 'imp-1', title: 'Imported', tags: [], favorite: false, units: [], items: [], comments: []}]};
    },
  };

  const doubles = {
    'hierarchy-ui.js': `
      export {createRowMenu, createAddNodeMenu, createNodeNameControl, createLinkedSourceBadge} from '${new URL('../../web/classes-data/hierarchy-ui.js', import.meta.url)}';
      export const openNodeEditor = opts => globalThis.__lccTest.openNodeEditor(opts);
    `,
    'class-library-ui.js': `
      export {editLibraryTree, resolveEntryForExport} from '${new URL('../../web/class-library-ui.js', import.meta.url)}';
      export const openLibraryPicker = opts => globalThis.__lccTest.openLibraryPicker(opts);
    `,
    'class-organizer-ui.js': 'export const createClassOrganizer = opts => globalThis.__lccTest.createOrganizer(opts);',
    'teaching-library-transfer.js': `
      export const exportLibraryZip = (e, o) => globalThis.__lccTest.exportZip(e, o);
      export const preflightLibraryZip = async () => ({});
      export const previewLibraryZip = (f, o) => globalThis.__lccTest.previewZip(f, o);
      export const importLibraryZip = (f, o) => globalThis.__lccTest.importZip(f, o);
      export const stageLibraryVideoLocally = async (s, f) => ({asset_id: 'local:staged', local_id: 'local:staged', job_id: 'j-staged'});
    `,
    'release-guard.js': 'export const refreshWithReleaseCheck = fn => fn();',
  };
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      if (ctx.parentURL?.includes('/library-classes-controller.js') && url.endsWith('instructional-actions.js')) {
        return next(url + '?cov=1', ctx);
      }
      const src = (ctx.parentURL?.includes('/library-classes-controller.js') || ctx.parentURL?.includes('/instructional-actions.js')) && doubles[url.split('/').at(-1).split('?')[0]];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, ctx);
    }
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis.__lccTest;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevConfirm === undefined) delete globalThis.confirm; else globalThis.confirm = prevConfirm;
    if (prevNode === undefined) delete globalThis.Node; else globalThis.Node = prevNode;
  });

  const {mountLibraryClassesView} = await import('../../web/classes-data/library-classes-controller.js?cov=1');

  // 1. Class Library: nested unit (owned + linked), nested lesson + assignment + linked item
  const linkedLesson = {id: 'l-src', library_type: 'lesson', title: 'Linked Src', revision: 1, tags: [], favorite: false, comments: []};
  let classEntries = [
    {
      id: 'c-1', library_type: 'class', title: 'ASL 101', revision: 1, tags: ['Core'], favorite: false,
      units: [
        {
          id: 'u-1', title: 'Unit 1',
          items: [
            {id: 'i-1', type: 'lesson', title: 'Lesson 1', comments: []},
            {id: 'i-2', type: 'assignment', title: 'Assign 1', comments: [], expected_response_format: 'video'},
            {id: 'i-3', type: 'lesson', title: 'Linked Lesson', library_id: 'l-src', reuse_mode: 'link'},
          ]
        },
        {id: 'u-2', title: 'Empty Unit', items: []},
      ]
    },
    {id: 'c-empty', library_type: 'class', title: 'Empty Class', revision: 1, tags: [], favorite: true, units: []},
  ];
  let roFlag = false;
  let watchCb = null;
  let studioOpened = 0;
  const makeWs = getList => ({
    isReadOnly: () => roFlag,
    list: async () => getList(),
    records: async () => [{id: 'pending-1', status: 'pending', outbox: {save_id: 's1'}}],
    refresh: async () => {},
    save: async next => {
      const list = getList();
      const idx = list.findIndex(e => e.id === next.id);
      if (idx >= 0) list[idx] = next; else list.push(next);
    },
    remove: async e => {
      const list = getList();
      const idx = list.findIndex(x => x.id === e.id);
      if (idx >= 0) list.splice(idx, 1);
    },
    get: async id => id === 'l-src' ? linkedLesson : getList().find(x => x.id === id),
    watchCopies: cb => { watchCb = cb; return () => {}; },
  });
  const classWs = makeWs(() => classEntries);
  const catalogService = {
    workspace: () => classWs,
    entries: async () => classEntries,
    dependencies: async () => new Map([['l-src', linkedLesson]]),
    addCopy: async () => ({status: 'saved'}),
  };
  const main = makeNode('main'); body.replaceChildren(main);
  const ctrl = mountLibraryClassesView({
    main,
    accountHost: makeNode('div'),
    activityHost: makeNode('div'),
    workspace: classWs,
    catalog: catalogService,
    storage: {},
    type: 'class',
    routeType: 'class',
    selectedEntryId: 'c-1',
    accountId: 't1',
    deletionImpact: async () => ({class_count: 1, assignment_occurrence_count: 2}),
    onOpenStudio: async () => { studioOpened++; },
  });
  await new Promise(r => setTimeout(r, 30));

  // Expand unit u-1 and u-2 to render nested owned & linked content rows
  for (const tBtn of body.querySelectorAll('.accordion-toggle').slice(1)) tBtn.onclick();
  await new Promise(r => setTimeout(r, 15));

  // Organizer operations: getOrganization, saveSelection, setTags, setFavorite
  orgOps.getOrganization();
  await orgOps.saveSelection({sort: {classes: {key: 'name', direction: 'asc'}}});
  await orgOps.setTags('c-1', ['Core', 'Fall']);
  await orgOps.setFavorite('c-1', true);

  // Create class via header Create button
  body.querySelector('[data-create-template]').onclick();
  await editorCalls.at(-1).onDone({name: 'ASL 102', patch: {}});

  // Add unit child via add-library-unit + reuse-library-unit
  const addUnitBtn = body.querySelector('[data-testid="add-library-unit"]');
  addUnitBtn.onclick();
  await editorCalls.at(-1).onDone({name: 'Unit 3', patch: {}});
  const reuseUnitBtn = body.querySelector('[data-testid="reuse-library-unit"]');
  reuseUnitBtn.onclick();
  await pickerCalls.at(-1).onChoose({id: 'u-p', library_type: 'unit', title: 'Picked Unit', revision: 1, tags: [], favorite: false, items: []}, 'copy');

  // Edit & Rename on a nested lesson + Studio button
  const studioBtn = body.querySelector('[data-studio-open]');
  assert.ok(studioBtn);
  await studioBtn.onclick();
  assert.equal(studioOpened, 1);

  const nestedTitle = body.querySelectorAll('[data-title]').find(b => b.textContent === 'Lesson 1');
  nestedTitle?.onclick();
  await editorCalls.at(-1).onDone({name: 'Lesson 1', patch: {title: 'Lesson 1 Updated'}});
  const nestedRename = body.querySelectorAll('[data-rename]').at(-1);
  nestedRename?.onclick();
  await editorCalls.at(-1).onDone({name: 'Renamed Item', patch: {}});

  // Row menu actions: Copy, Add to Library, Detach, Move up/down, Delete
  const detachBtn = body.querySelector('[data-testid="detach-library-node"]');
  detachBtn?.onclick();
  await new Promise(r => setTimeout(r, 20));
  const addToLibBtn = body.querySelectorAll('button').find(b => b.textContent === 'Add to Library');
  addToLibBtn?.onclick();
  await new Promise(r => setTimeout(r, 20));
  const copyBtn = body.querySelectorAll('button').find(b => b.textContent === 'Copy class');
  copyBtn?.onclick();
  await new Promise(r => setTimeout(r, 20));
  const moveDownBtn = body.querySelectorAll('button').find(b => b.textContent === 'Move down' && !b.disabled);
  moveDownBtn?.onclick();
  await new Promise(r => setTimeout(r, 20));
  const deleteRootBtn = body.querySelector('[data-delete]');
  deleteRootBtn?.onclick();
  await new Promise(r => setTimeout(r, 20));

  // Search, Export, Import, Refresh, watchCopies, syncLocal, document click, dispose
  const searchInput = body.querySelector('[data-search]');
  searchInput.value = 'ASL';
  searchInput.oninput();
  searchInput.value = '';
  searchInput.oninput();
  body.querySelector('[data-library-export]').onclick();
  await new Promise(r => setTimeout(r, 20));
  body.querySelector('[data-library-import]').onclick();
  body.querySelector('[data-library-import-file]').onchange({target: {files: [{}], value: 'x.zip'}});
  await new Promise(r => setTimeout(r, 20));
  body.querySelector('[data-refresh]').onclick();
  await new Promise(r => setTimeout(r, 20));
  watchCb?.();
  await new Promise(r => setTimeout(r, 20));
  await ctrl.syncLocal();
  docListeners.get('click')?.({target: makeNode('div')});
  assert.equal(ctrl.isBusy(), false);
  ctrl.dispose();

  // 2. Unit Library + Lesson Library + Read-only mode
  const unitEntries = [
    {id: 'u-root', library_type: 'unit', title: 'Greetings', revision: 1, tags: [], favorite: false, items: [{id: 'ul-1', type: 'lesson', title: 'Hello', comments: []}]},
    {id: 'u-empty', library_type: 'unit', title: 'Empty', revision: 1, tags: [], favorite: false, items: []},
  ];
  const main2 = makeNode('main'); body.replaceChildren(main2);
  const unitCtrl = mountLibraryClassesView({
    main: main2, accountHost: makeNode('div'), activityHost: makeNode('div'),
    workspace: makeWs(() => unitEntries), catalog: catalogService, storage: {},
    type: 'unit', routeType: 'composition', selectedEntryId: 'u-root', accountId: 't1', onOpenStudio: async () => {},
  });
  await new Promise(r => setTimeout(r, 25));
  unitCtrl.dispose();

  roFlag = true;
  const lessonEntries = [{id: 'l-root', library_type: 'lesson', title: 'Solo Lesson', revision: 1, tags: [], favorite: false, comments: []}];
  const main3 = makeNode('main'); body.replaceChildren(main3);
  const lessonCtrl = mountLibraryClassesView({
    main: main3, accountHost: makeNode('div'), activityHost: makeNode('div'),
    workspace: makeWs(() => lessonEntries), catalog: catalogService, storage: {},
    type: 'lesson', routeType: 'unit', accountId: 't1', onOpenStudio: async () => {},
  });
  await new Promise(r => setTimeout(r, 25));
  assert.equal(body.querySelector('.portal-topbar').hasAttribute('data-read-only'), true);
  lessonCtrl.dispose();
});
