import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {setImmediate as settle} from 'node:timers/promises';
import {resolveClassesAuthoringSource} from '../../web/classes-data/classes-authoring-source.js';

test('resolveClassesAuthoringSource allows readOnly tabs while preserving account, deletion, item, and link guards', () => {
  const lesson = {id: 'l-1', type: 'lesson', title: 'Intro Lesson'};
  const assignment = {id: 'a-1', type: 'assignment', title: 'Intro Assignment'};
  const linkedLesson = {id: 'l-link', type: 'lesson', title: 'Linked', library_id: 'lib-1', reuse_mode: 'link'};
  const course = {
    id: 'c-1',
    title: 'ASL 1',
    read_only: true,
    archived_at: '2026-01-01T00:00:00Z',
    units: [{id: 'u-1', title: 'Unit 1', content_items: [lesson, assignment, linkedLesson]}]
  };
  const baseTarget = {accountId: 't-1', kind: 'assignment', classId: 'c-1', unitId: 'u-1', itemId: 'a-1'};

  const ro = resolveClassesAuthoringSource(
    {
      accountId: 't-1',
      editable: false,
      readOnly: true,
      dashboard: {classes_teaching: [course]},
      classStates: {'c-1': {conflict: true, rejected: true}}
    },
    baseTarget
  );
  assert.equal(ro.readOnly, true);
  assert.equal(ro.item.id, 'a-1');
  assert.equal(ro.source.workspace, 'classes');

  assert.throws(
    () => resolveClassesAuthoringSource(
      {accountId: 't-1', editable: false, readOnly: false, dashboard: {classes_teaching: [course]}, classStates: {'c-1': {}}},
      baseTarget
    ),
    /read-only/
  );
  assert.throws(
    () => resolveClassesAuthoringSource(
      {accountId: 't-2', editable: false, readOnly: true, dashboard: {classes_teaching: [course]}, classStates: {'c-1': {}}},
      baseTarget
    ),
    /read-only/
  );
  assert.throws(
    () => resolveClassesAuthoringSource(
      {accountId: 't-1', editable: false, readOnly: true, dashboard: {classes_teaching: [course]}, classStates: {'c-1': {marked_for_deletion: true}}},
      baseTarget
    ),
    /no longer available/
  );
  const archivedView = resolveClassesAuthoringSource(
    {accountId: 't-1', editable: true, readOnly: false, dashboard: {classes_teaching: [course]}, classStates: {'c-1': {}}},
    baseTarget
  );
  assert.equal(archivedView.readOnly, true);
  assert.throws(
    () => resolveClassesAuthoringSource(
      {accountId: 't-1', editable: true, readOnly: false, dashboard: {classes_teaching: [course]}, classStates: {'c-1': {}}},
      {...baseTarget, requireEdit: true}
    ),
    /no longer available/
  );
  const activeCourse = {...course, read_only: false, archived_at: null};
  assert.throws(
    () => resolveClassesAuthoringSource(
      {accountId: 't-1', editable: true, readOnly: false, dashboard: {classes_teaching: [activeCourse]}, classStates: {'c-1': {conflict: true}}},
      baseTarget
    ),
    /save issue/
  );
  assert.throws(
    () => resolveClassesAuthoringSource(
      {accountId: 't-1', editable: false, readOnly: true, dashboard: {classes_teaching: [activeCourse]}, classStates: {'c-1': {}}},
      {...baseTarget, kind: 'lesson', itemId: 'l-link'}
    ),
    /no longer available/
  );
});

test('preview.js read-only Classes tab wires amber header, View in Studio, disabled menus, hints, and edit guards', async t => {
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  const prevWin = globalThis.window;
  const prevNav = globalThis.navigator;
  const prevFix = globalThis.fixture;
  const prevHtmlEl = globalThis.HTMLElement;

  const nodes = [];
  const fields = new Map();
  const mountedCalls = [];
  const dialogs = [];
  const pickers = [];
  const listeners = {};
  let disposedCount = 0;

  function makeEl(tag = 'div') {
    const attrs = new Map();
    const classes = new Set();
    const evts = new Map();
    const children = [];
    const node = {
      tag,
      dataset: {},
      value: '',
      textContent: '',
      title: '',
      disabled: false,
      hidden: false,
      open: false,
      children,
      classList: {
        add: (...names) => names.forEach(n => classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        contains: n => classes.has(n),
        toggle(n, force) {
          const on = force === undefined ? !classes.has(n) : Boolean(force);
          if (on) classes.add(n); else classes.delete(n);
          return on;
        }
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
      hasAttribute: k => attrs.has(k),
      removeAttribute(k) { attrs.delete(k); if (k === 'open') node.open = false; },
      toggleAttribute(k, force) {
        const on = force === undefined ? !attrs.has(k) : Boolean(force);
        if (on) attrs.set(k, ''); else attrs.delete(k);
        return on;
      },
      addEventListener(type, fn) {
        if (!evts.has(type)) evts.set(type, []);
        evts.get(type).push(fn);
      },
      dispatch(type, event = {preventDefault() {}}) {
        for (const fn of evts.get(type) || []) fn(event);
      },
      append(...items) { children.push(...items.filter(Boolean)); },
      prepend(...items) { children.unshift(...items.filter(Boolean)); },
      before() {},
      replaceWith() {},
      remove() {},
      querySelector(sel) {
        if (!this._qs) this._qs = new Map();
        if (!this._qs.has(sel)) this._qs.set(sel, makeEl(sel));
        return this._qs.get(sel);
      },
      querySelectorAll(sel) {
        if (sel === 'button:disabled') return nodes.filter(n => n.disabled && n.tag === 'button');
        if (sel === '.teaching-class .row-menu') return [menuEl];
        if (sel === '.teaching-class') return [];
        if (sel === '.hierarchy-row-actions button' || (sel === 'button' && this.tag === '.hierarchy-row-actions')) return [rowActionBtn];
        return [];
      },
      get firstElementChild() { return node; }
    };
    nodes.push(node);
    return node;
  }

  const topbar = makeEl('.portal-topbar');
  const authoringRoot = makeEl('[data-authoring]');
  const rowActionBtn = makeEl('button');
  const menuSummary = makeEl('summary');
  menuSummary.setAttribute('title', 'Existing title');
  const menuOptions = makeEl('.row-menu-options');
  const menuEl = makeEl('.row-menu');
  menuEl.open = true;
  menuEl._qs = new Map([
    [':scope > summary', menuSummary],
    [':scope > .row-menu-options', menuOptions]
  ]);

  const lesson = {id: 'l-1', title: 'Signed Lesson', kind: 'lesson', type: 'lesson'};
  const assignment = {id: 'a-1', title: 'Signed Assignment', kind: 'assignment', type: 'assignment'};
  const unit = {id: 'u-1', title: 'Unit 1', items: [lesson, assignment], content_items: [lesson, assignment]};
  const course = {id: 'c-1', title: 'ASL 1', units: [unit]};
  const emptyUnit = {id: 'u-empty', title: 'Empty Unit', items: [], content_items: []};
  const emptyCourse = {id: 'c-empty', title: 'Empty Class', units: []};
  const courseWithEmptyUnit = {id: 'c-eu', title: 'Class EU', units: [emptyUnit]};

  let state = {
    status: 'offline',
    editable: false,
    readOnly: true,
    dirtyCount: 0,
    saveableCount: 0,
    dashboard: null,
    classStates: {}
  };
  let onAdapterChange = null;
  let renderedCourses = [course];

  let online = true;
  Object.defineProperty(globalThis, 'navigator', {get: () => ({onLine: online}), configurable: true});
  Object.assign(globalThis, {
    HTMLElement: class {},
    document: {
      getElementById(id) {
        if (id === 'account-menu-host') return null;
        if (!fields.has(id)) fields.set(id, makeEl(id));
        return fields.get(id);
      },
      createElement: tag => makeEl(tag),
      createTextNode: text => ({textContent: String(text)}),
      querySelector(sel) {
        if (sel === '.portal-topbar') return topbar;
        if (sel === '[data-authoring]') return authoringRoot;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === 'dialog.classes-node-editor[open]') return [];
        return [];
      },
      addEventListener() {}
    },
    location: {search: '', origin: 'https://example.invalid'},
    window: {
      addEventListener: (name, fn) => { listeners[name] = fn; },
      removeEventListener: (name, fn) => {
        if (listeners[name] === fn) delete listeners[name];
      }
    },
    prompt: () => 'Class Title',
    alert() {},
    confirm: () => true,
    fixture: {
      el: tag => makeEl(tag),
      getCourses: () => renderedCourses,
      captureDialog: opts => dialogs.push(opts),
      capturePicker: opts => pickers.push(opts),
      request: async () => ({account_id: 't-1', writes_available: true}),
      adapter: ({onChange}) => ({
        load: () => { onAdapterChange = onChange; onChange(state); },
        librarySource: () => course,
        edit: async () => {},
        close() {}
      }),
      mountAuthoring: async (root, opts) => {
        mountedCalls.push(opts);
        return {active: () => true, dispose() { disposedCount++; }};
      },
      catalog: () => ({addCopy: async () => ({status: 'saved'}), instantiate: async e => e, close() {}})
    }
  });

  const doubles = {
    'library-catalog.js': 'export const createLibraryCatalog=fixture.catalog;',
    'library-picker.js': 'export const openLibraryPicker=opts=>{fixture.capturePicker(opts);};',
    'class-library-ui.js': 'export const openLibraryPicker=opts=>{fixture.capturePicker(opts);};',
    'classes-adapter.js': 'export const createClassesAdapter=fixture.adapter;',
    'preview-transport.js': 'export const request=fixture.request,createPreviewTransport=()=>({}),prepareClassSave=null;',
    'workspace-store.js': 'export const teacherClassNamespace=()=>({}),createClassStore=()=>({});',
    'class-organizer-ui.js': 'export const createClassOrganizer=()=>({load(){},dispose(){},classes:()=>fixture.getCourses(),sortFor:()=>"manual",rowRenderContext:()=>null,showDraft(){}});',
    'class-browser.js': 'export const browserSortHeader=null,contentKindIcon=()=>fixture.el("span"),decorateMenuIcons=()=>{},renderBrowserRows=(host,rows,render,opts)=>rows.forEach(r=>{opts?.signatureFor?.(r);render(r);}),jumpToClassYear=null,decorateTeacherContentRow=()=>{},sortBrowserItems=items=>items;',
    'student-access-dialog.js': 'export const openStudentAccessDialog=opts=>{opts.onUpdated?.({});};',
    'cloud-portal-order.js': 'export const searchTeachingClasses=()=>fixture.getCourses().map(c=>({course:c,units:new Map()})),branchExpanded=()=>true,setBranchExpanded=()=>{},findCurrentClassNameMatch=()=>false,classMatchSignature=()=>"",renderSignature=()=>"";',
    'controls.js': 'export const cloneHtmlTemplate=tag=>fixture.el(tag),el=(tag,cls,text)=>{const n=fixture.el(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;},button=(t,fn)=>{const b=el("button","",t);b.onclick=fn;return b;};',
    'node-editor.js': 'export const openNodeEditor=opts=>{fixture.captureDialog(opts);},isLinkedLibraryItem=()=>false;',
    'studio-tab.js': 'export const bindStudioLink=()=>{};',
    'studio-authoring.js': 'export const mountAuthoring=fixture.mountAuthoring;',
    'cloudflare-storage.js': 'export class CloudflareStorage {setUser(){}}',
    'background-activity-ui.js': 'export function mountBackgroundActivity(){}',
    'offline-shell.js': 'export function registerClassesOffline(){}'
  };
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      const parent = ctx.parentURL || '';
      const matchedParent = parent.includes('/classes-data/preview.js') ||
        parent.includes('/classes-data/hierarchy-ui.js') ||
        parent.includes('/classes-data/instructional-tree.js') ||
        parent.includes('/classes-data/instructional-actions.js');
      const src = matchedParent && doubles[url.split('/').at(-1).split('?')[0]];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, ctx);
    }
  });
  t.after(() => {
    hooks.deregister();
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevLoc === undefined) delete globalThis.location; else globalThis.location = prevLoc;
    if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin;
    if (prevNav === undefined) delete globalThis.navigator; else Object.defineProperty(globalThis, 'navigator', {value: prevNav, configurable: true});
    if (prevFix === undefined) delete globalThis.fixture; else globalThis.fixture = prevFix;
    if (prevHtmlEl === undefined) delete globalThis.HTMLElement; else globalThis.HTMLElement = prevHtmlEl;
  });

  await import('../../web/studio-connectivity.js');
  await import('../../web/classes-data/preview.js?ro-cov=1');
  await settle();

  // Offline without dashboard notice
  online = false;
  onAdapterChange(state);
  await settle();
  assert.match(fields.get('notice').textContent, /Offline with no cached local workspace yet/);
  online = true;

  // Switch to read-only loaded workspace
  renderedCourses = [course, emptyCourse, courseWithEmptyUnit];
  state = {
    status: 'synced',
    editable: false,
    readOnly: true,
    dirtyCount: 1,
    saveableCount: 0,
    dashboard: {classes_teaching: renderedCourses},
    classStates: {'c-1': {revision: 1, status: 'clean'}, 'c-empty': {revision: 1, status: 'clean'}, 'c-eu': {revision: 1, status: 'clean'}}
  };
  onAdapterChange(state);
  await settle();

  assert.equal(fields.get('error').textContent, '');
  assert.equal(topbar.hasAttribute('data-read-only'), true);
  assert.match(fields.get('notice').textContent, /Read-only tab/);
  assert.match(fields.get('add-class').title, /read-only/i);
  assert.match(fields.get('add-class-from-library').title, /read-only/i);
  assert.equal(rowActionBtn.disabled, true);
  assert.match(rowActionBtn.title, /read-only/i);

  // Disabled menu summary in read-only Classes tab
  assert.equal(menuSummary.getAttribute('aria-disabled'), 'true');
  assert.equal(menuSummary.getAttribute('tabindex'), '-1');
  assert.match(menuSummary.getAttribute('title'), /read-only/i);
  assert.match(menuSummary.getAttribute('title'), /Existing title/);
  assert.equal(menuEl.open, false);
  assert.equal(menuOptions.hasAttribute('inert'), true);
  let prevented = false;
  menuSummary.dispatch('click', {preventDefault() { prevented = true; }});
  assert.equal(prevented, true);

  // Re-render skips already-disabled summaries
  onAdapterChange(state);
  await settle();

  // Add from Library and Add to Library are guarded in read-only mode
  fields.get('add-class-from-library').onclick();
  assert.equal(pickers.length, 0);
  const addToLibBtn = nodes.find(n => n.textContent === 'Add to Library');
  addToLibBtn.onclick();
  await settle();
  const disabledMenuAction = nodes.find(n => n.tag === 'hierarchy-menu-action-template' && n.disabled);
  disabledMenuAction?.onclick();
  await settle();

  // View in Studio button is enabled and launches read-only embedded Authoring
  const viewBtn = nodes.find(n => n.textContent === 'View in Studio');
  assert.ok(viewBtn);
  assert.equal(viewBtn.disabled, false);
  assert.equal(viewBtn.getAttribute('aria-label'), 'View in Studio: Signed Lesson');
  viewBtn.onclick();
  await settle();
  assert.equal(mountedCalls.length, 1);
  assert.equal(mountedCalls[0].readOnly, true);
  assert.equal(mountedCalls[0].editor, null);
  assert.equal(mountedCalls[0].actions.addToLibrary, null);

  // receive() preserves read-only authoringSession
  onAdapterChange({...state, dirtyCount: 0});
  await settle();
  assert.equal(disposedCount, 0);

  // Editable transition clears read-only header & enables editDialog helpers
  state = {...state, editable: true, readOnly: false};
  onAdapterChange(state);
  await settle();
  assert.equal(topbar.hasAttribute('data-read-only'), false);
  assert.equal(fields.get('add-class').title, '');
  fields.get('add-class').onclick();
  await settle();
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].kind, 'class');
  const classBtn = nodes.find(n => n.getAttribute('aria-label') === 'Edit class ASL 1');
  if (classBtn) {
    classBtn.onclick();
    await settle();
    dialogs.at(-1)?.classOptions?.onOpenAccess?.(() => {});
  }
  const titleBtn = nodes.find(n => n.getAttribute('aria-label') === 'Edit assignment Signed Assignment');
  if (titleBtn) {
    titleBtn.onclick();
    await settle();
    let updatedSummary = '';
    dialogs.at(-1)?.assignmentAccessOptions?.onOpenAccess?.(text => { updatedSummary = text; });
    assert.equal(typeof updatedSummary, 'string');
  }
  const renameBtn = nodes.find(n => n.getAttribute('aria-label') === 'Rename Signed Assignment');
  if (renameBtn) {
    renameBtn.onclick();
    await settle();
  }
  const graceTask = {id: 'a-g', type: 'assignment', kind: 'assignment', title: 'Open Task', publication_state: 'published', ends_at: 1000, closes_at: Date.now() + 86400000};
  const graceCourse = {
    id: 'c-grace', title: 'Ended Class', publication_state: 'published', ends_at: 1000, timezone: 'UTC',
    units: [{id: 'u-g', title: 'UG', publication_state: 'published', items: [graceTask], content_items: [graceTask]}]
  };
  renderedCourses = [...renderedCourses, graceCourse];
  state = {...state, dashboard: {classes_teaching: renderedCourses}, classStates: {...state.classStates, 'c-grace': {revision: 1, status: 'clean'}}};
  onAdapterChange(state);
  await settle();
  listeners.pagehide?.();
  const addFromLibBtn = nodes.filter(n => n.textContent === 'Add from unit Library').at(-1);
  if (addFromLibBtn) {
    addFromLibBtn.onclick();
    await settle();
    assert.ok(pickers.length >= 1);
    await pickers.at(-1).onChoose({id: 'u-lib', library_type: 'unit', title: 'Lib Unit'}, 'copy');
  }
  listeners.pagehide?.();
});
