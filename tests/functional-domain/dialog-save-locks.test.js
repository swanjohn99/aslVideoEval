import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {setImmediate as settle} from 'node:timers/promises';

function makeEl(tag = 'div') {
  const attrs = new Map();
  const classes = new Set();
  const evts = new Map();
  const children = [];
  const node = {
    tag,
    dataset: {},
    value: '',
    checked: false,
    textContent: '',
    innerHTML: '',
    title: '',
    disabled: false,
    readOnly: false,
    hidden: false,
    open: false,
    isConnected: true,
    style: {cssText: ''},
    children,
    elements: {},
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
    removeAttribute: k => attrs.delete(k),
    matches: () => true,
    hidePopover() {},
    showPopover() {},
    focus() {},
    click() { node.onclick?.(); },
    pause() {},
    load() {},
    showModal() { node.open = true; },
    close() {
      if (!node.open) return;
      node.open = false;
      node.onclose?.();
      node.dispatchEvent('close', {});
    },
    append(...items) {
      for (const item of items) if (item) children.push(item);
    },
    prepend(...items) {
      for (const item of items.reverse()) if (item) children.unshift(item);
    },
    replaceChildren(...items) {
      children.length = 0;
      node.append(...items);
    },
    before() {},
    after() {},
    remove() { node.isConnected = false; },
    closest: () => null,
    contains: () => false,
    addEventListener(type, fn, opts) {
      if (!evts.has(type)) evts.set(type, []);
      evts.get(type).push({fn, once: Boolean(opts?.once)});
    },
    removeEventListener(type, fn) {
      if (!evts.has(type)) return;
      evts.set(type, evts.get(type).filter(entry => entry.fn !== fn));
    },
    dispatchEvent(type, event = {}) {
      const list = [...(evts.get(type) || [])];
      for (const entry of list) {
        if (entry.once) node.removeEventListener(type, entry.fn);
        entry.fn(event);
      }
    },
    querySelector(sel) {
      if (!node._qs) node._qs = new Map();
      if (!node._qs.has(sel)) node._qs.set(sel, makeEl(sel));
      return node._qs.get(sel);
    },
    querySelectorAll(sel) {
      if (node._qsa?.has(sel)) return node._qsa.get(sel);
      return [];
    },
    get firstElementChild() { return node; },
    get lastElementChild() { return node; }
  };
  return node;
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return {promise, resolve, reject};
}

test('openNodeEditor guards !canEdit, mounts access callout, confirms discard, locks controls during save, and handles false/error/success', async t => {
  const prevDoc = globalThis.document;
  const prevConfirm = globalThis.confirm;
  const bodyChildren = [];
  let confirmAnswers = [];
  const made = new Map();
  const dialog = makeEl('dialog');
  const form = dialog.querySelector('form');
  const body = dialog.querySelector('.class-settings-body');
  const msg = body.querySelector('[role="alert"]');
  const title = body.querySelector('[data-name]');
  const extraInput = makeEl('input');
  extraInput.disabled = true;
  const cancel = dialog.querySelector('[data-cancel]');
  const close = dialog.querySelector('[data-close]');
  body._qsa = new Map([
    ['input,select,textarea', [title]],
    ['input,select,textarea,button', [title, extraInput]]
  ]);
  const accessCallout = makeEl('access-callout');
  const summaryEl = accessCallout.querySelector('[data-access-summary]');
  const manageBtn = accessCallout.querySelector('[data-manage-access]');

  globalThis.document = {
    body: {append: el => bodyChildren.push(el)},
    createElement: tag => makeEl(tag)
  };
  globalThis.confirm = () => confirmAnswers.shift() ?? true;
  globalThis.__neFix = {dialog, accessCallout};
  const doubles = {
    'controls.js': 'export const cloneHtmlTemplate=id=>id==="node-editor-access-callout-template"?globalThis.__neFix.accessCallout:globalThis.__neFix.dialog; export const button=(text,opts={})=>Object.assign(document.createElement("button"),{textContent:text,...opts});',
    'schedule-section.js': 'export const createScheduleSection=()=>({element:{},changedPatch:()=>({}),valid:()=>true,assignmentDeadline:{element:{},changedPatch:()=>({}),valid:()=>true}});',
    'class-settings-section.js': 'export const createClassSettingsSection=()=>({element:{},changedPatch:()=>({}),valid:()=>true});',
    'assessment-editor.js': 'export const createAssessmentEditor=()=>({element:{},changedPatch:()=>({}),valid:()=>true});'
  };
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      const src = ctx.parentURL?.includes('/node-editor.js') && doubles[url.split('/').at(-1).split('?')[0]];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, ctx);
    }
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis.__neFix;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevConfirm === undefined) delete globalThis.confirm; else globalThis.confirm = prevConfirm;
  });

  const {openNodeEditor} = await import('../../web/classes-data/views/node-editor.js?cov=1');

  // !canEdit early return
  assert.equal(openNodeEditor({kind: 'assignment', item: {id: 'a-1', title: 'Intro'}, canEdit: () => false, onDone: async () => true}), undefined);
  assert.equal(bodyChildren.length, 0);

  // Editable assignment with access callout
  let accessOpened = null;
  const saveGate = deferred();
  let mode = 'false';
  const opened = openNodeEditor({
    kind: 'assignment',
    item: {id: 'a-1', title: 'Intro'},
    course: {id: 'c-1', title: 'ASL 1'},
    unit: {id: 'u-1', title: 'Unit 1'},
    assignmentAccessOptions: {
      summaryText: () => '',
      onOpenAccess: cb => { accessOpened = cb; cb('3 students'); }
    },
    canEdit: () => true,
    onDone: async () => {
      if (mode === 'wait') return saveGate.promise;
      if (mode === 'false') return false;
      if (mode === 'throw') throw Error('Save boom');
      return true;
    }
  });
  assert.equal(opened, dialog);
  assert.equal(summaryEl.textContent, 'All students');
  manageBtn.onclick();
  assert.ok(accessOpened);
  assert.equal(summaryEl.textContent, '3 students');

  // Dirty dismiss cancelled, then accepted
  title.value = 'Edited';
  confirmAnswers = [false];
  let cancelPrevented = false;
  dialog.dispatchEvent('cancel', {preventDefault() { cancelPrevented = true; }});
  assert.equal(cancelPrevented, true);
  assert.equal(dialog.open, true);

  // Saving blocks dismiss, disables controls, and restores original disabled state
  mode = 'wait';
  const submitPromise = form.onsubmit({preventDefault() {}});
  assert.equal(title.disabled, true);
  assert.equal(extraInput.disabled, true);
  assert.match(msg.textContent, /Saving changes/);
  cancel.onclick();
  assert.equal(dialog.open, true);
  saveGate.resolve(false);
  await submitPromise;
  assert.equal(title.disabled, false);
  assert.equal(extraInput.disabled, true);
  assert.match(msg.textContent, /not saved/i);

  // Throwing save reports error message
  mode = 'throw';
  await form.onsubmit({preventDefault() {}});
  assert.equal(msg.textContent, 'Save boom');

  // Successful save closes dialog
  mode = 'ok';
  await form.onsubmit({preventDefault() {}});
  assert.equal(dialog.open, false);

  // Clean close does not prompt; dirty confirmed close closes
  title.value = 'Intro';
  confirmAnswers = [false];
  openNodeEditor({kind: 'lesson', item: {id: 'l-1', title: 'Intro'}, canEdit: () => true, onDone: async () => true});
  title.value = 'Changed';
  confirmAnswers = [true];
  close.onclick();
  assert.equal(dialog.open, false);
  void made;
});

test('openStudentAccessDialog blocks close while mutating, clears errors on success, and ignores stale load callbacks', async t => {
  const prevDoc = globalThis.document;
  const dialog = makeEl('dialog');
  const closeBtn = dialog.querySelector('[data-close]');
  const footerClose = dialog.querySelector('[data-footer-close]');
  const errorEl = dialog.querySelector('[role="alert"]');
  const bodyChildren = [];
  globalThis.document = {
    body: {append: el => bodyChildren.push(el)},
    createElement: tag => makeEl(tag)
  };
  globalThis.__sadFix = {dialog};
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      if (ctx.parentURL?.includes('/student-access-dialog.js') && url.endsWith('/controls.js')) {
        return {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export const el=(tag,cls="",text="")=>({tag,className:cls,textContent:text,dataset:{},attrs:{},children:[],append(...n){this.children.push(...n);},setAttribute(k,v){this.attrs[k]=String(v);},querySelector:()=>({textContent:""}),addEventListener(){}});export const cloneHtmlTemplate=()=>globalThis.__sadFix.dialog;')};
      }
      return next(url, ctx);
    }
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis.__sadFix;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  });

  const {openStudentAccessDialog} = await import('../../web/classes-data/views/student-access-dialog.js?cov=1');

  // Stale load resolve ignored after close
  const load1 = deferred();
  let updates = 0;
  openStudentAccessDialog({
    title: 'Class A',
    kind: 'class',
    saved: true,
    editable: true,
    loadAccess: () => load1.promise,
    onUpdated: () => { updates++; }
  });
  closeBtn.onclick();
  assert.equal(dialog.open, false);
  load1.resolve({editable: true, denied: [], granted: []});
  await settle();
  assert.equal(updates, 0);

  // Stale load reject ignored after close
  const load2 = deferred();
  openStudentAccessDialog({
    title: 'Class B',
    kind: 'class',
    saved: true,
    editable: true,
    loadAccess: () => load2.promise,
    onUpdated: () => { updates++; }
  });
  footerClose.onclick();
  load2.reject(Error('stale error'));
  await settle();
  assert.equal(errorEl.textContent, '');

  // Mutation blocks close/cancel and clears previous error on success
  const mutDialog = makeEl('dialog');
  globalThis.__sadFix.dialog = mutDialog;
  const mutGate = deferred();
  const baseState = {editable: true, mode: 'selected', members: [{user_id: 's-1', email: 'a@x', has_access: false}]};
  openStudentAccessDialog({
    title: 'Class C',
    kind: 'assignment',
    saved: true,
    editable: true,
    loadAccess: async () => baseState,
    updateAccess: () => mutGate.promise
  });
  await settle();
  const mutErr = mutDialog.querySelector('[role="alert"]');
  const mutClose = mutDialog.querySelector('[data-close]');
  const allRadio = mutDialog.querySelector('[data-mode-radio="all"]');
  mutErr.textContent = 'Previous failure';
  allRadio.checked = true;
  allRadio.onchange();
  let prevented = false;
  mutDialog.dispatchEvent('cancel', {preventDefault() { prevented = true; }});
  assert.equal(prevented, true);
  assert.equal(mutDialog.open, true);
  assert.match(mutErr.textContent, /Saving student access/);
  mutGate.resolve({...baseState, mode: 'all'});
  await settle();
  assert.equal(mutErr.textContent, '');
  mutClose.onclick();
  assert.equal(mutDialog.open, false);
});

test('openSubmissionSettingsDialog confirms discard, locks zone/time during save, and handles error/success', async t => {
  const prevDoc = globalThis.document;
  const prevConfirm = globalThis.confirm;
  const prevOption = globalThis.Option;
  const dialog = makeEl('dialog');
  const form = dialog.querySelector('form');
  const zone = makeEl('select');
  const time = makeEl('input');
  form.elements = {timezone: zone, deadline: time};
  const cancel = makeEl('button');
  const save = makeEl('button');
  form._qsa = new Map([['button', [cancel, save]]]);
  const note = dialog.querySelector('[role=alert]');
  let confirmResult = false;

  globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.confirm = () => confirmResult;
  globalThis.document = {
    body: {append() {}},
    querySelector: () => null,
    createElement: () => dialog
  };
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevConfirm === undefined) delete globalThis.confirm; else globalThis.confirm = prevConfirm;
    if (prevOption === undefined) delete globalThis.Option; else globalThis.Option = prevOption;
  });

  const {openSubmissionSettingsDialog} = await import('../../web/submission-settings.js?cov=1');
  const gate = deferred();
  let shouldThrow = true;
  openSubmissionSettingsDialog({
    timezone: 'UTC',
    deadline: '17:00',
    onSave: () => (shouldThrow ? gate.promise : Promise.resolve())
  });

  // Dirty cancel rejected then accepted
  zone.value = 'America/New_York';
  confirmResult = false;
  let prevented = false;
  dialog.oncancel({preventDefault() { prevented = true; }});
  assert.equal(prevented, true);
  assert.equal(dialog.open, true);

  // Saving locks zone/time and blocks dismiss
  const pendingSave = form.onsubmit({preventDefault() {}});
  assert.equal(zone.disabled, true);
  assert.equal(time.disabled, true);
  assert.equal(save.disabled, true);
  assert.match(note.textContent, /Saving settings/);
  cancel.onclick();
  assert.equal(dialog.open, true);
  gate.reject(Error('Network down'));
  await pendingSave;
  assert.equal(zone.disabled, false);
  assert.equal(time.disabled, false);
  assert.equal(note.textContent, 'Network down');

  // Confirmed dirty close succeeds
  confirmResult = true;
  cancel.onclick();
  assert.equal(dialog.open, false);

  // Successful save closes dialog
  shouldThrow = false;
  openSubmissionSettingsDialog({timezone: 'UTC', deadline: '17:00', onSave: async () => {}});
  await form.onsubmit({preventDefault() {}});
  assert.equal(dialog.open, false);
});

test('createClassOrganizer tag picker confirms discard, blocks close while saving, and stops re-entry when blocked', async t => {
  const prevDoc = globalThis.document;
  const prevConfirm = globalThis.confirm;
  const host = makeEl('div');
  const scope = makeEl('div');
  const pop = makeEl('popover');
  const input = makeEl('input');
  const note = makeEl('p');
  const cancelBtn = makeEl('button');
  const saveBtn = makeEl('button');
  let boundHandlers = null;
  let triggerChange = null;
  let openPickerCb = null;
  let confirmResult = false;

  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.confirm = () => confirmResult;
  const globalRangeButtons = [];
  const origCreateEl = tag => makeEl(tag);
  globalThis.document = {
    body: {append() {}},
    createElement: origCreateEl,
    createTextNode: text => ({textContent: String(text)})
  };
  const createdScopes = [];
  const origQS = scope.querySelector.bind(scope);
  scope.querySelector = sel => {
    const el = origQS(sel);
    if (sel === '[data-organizer-focus="date-range"]') createdScopes.push(el);
    return el;
  };
  const origHostQS = host.querySelector.bind(host);
  host.querySelector = sel => {
    const el = origHostQS(sel);
    if (sel === '[data-organizer-focus="date-range"]') createdScopes.push(el);
    return el;
  };
  const periodsNode = origHostQS('.organizer-periods') || makeEl('periods');
  if (host._qs) host._qs.set('.organizer-periods', periodsNode);
  const origPeriodsQS = periodsNode.querySelector.bind(periodsNode);
  periodsNode.querySelector = sel => {
    const el = origPeriodsQS(sel);
    if (sel === '[data-organizer-focus="date-range"]') globalRangeButtons.push(el);
    return el;
  };
  globalThis.__orgFix = {
    scope,
    controls: {pop, input, note, cancel: cancelBtn, save: saveBtn},
    bind(c, handlers) { boundHandlers = handlers; },
    render(c, opts) { triggerChange = opts.onChange; },
    captureTagRow(opts) { openPickerCb = opts.onEdit; }
  };
  const doubles = {
    'controls.js': 'export const cloneHtmlTemplate=()=>globalThis.__orgFix.scope;',
    'collection-tag-model.js': 'export const addTagValues=(draft,raw)=>[...draft,raw];',
    'collection-tags.js': 'export const renderTagRow=(r,t,o)=>globalThis.__orgFix.captureTagRow(o),positionTagPopover=()=>{},tagFilterButton=()=>{},configureFavoriteButton=()=>{},createTagPicker=()=>({}),tagPickerElements=()=>globalThis.__orgFix.controls,bindTagPicker=(c,h)=>globalThis.__orgFix.bind(c,h),renderTagPickerControls=(c,o)=>globalThis.__orgFix.render(c,o);',
    'class-organization.js': 'export const organizedClasses=c=>c,organizerSelection=()=>({statuses:["inactive"],tagIds:[],favoritesOnly:false,from:"",to:"",range:"all"}),classFilterStatus=()=>"all",openAssignmentCount=()=>0,relevantClassYears=()=>[],nextSort=()=>"manual",sortBrowserItems=c=>c;',
    'classes-render-reconcile.js': 'export const renderSignature=()=>"";'
  };
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      const src = ctx.parentURL?.includes('/class-organizer-ui.js') && doubles[url.split('/').at(-1).split('?')[0]];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, ctx);
    }
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis.__orgFix;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevConfirm === undefined) delete globalThis.confirm; else globalThis.confirm = prevConfirm;
  });

  const saveGate = deferred();
  const {createClassOrganizer} = await import('../../web/class-organizer-ui.js?cov=1');
  const organizer = createClassOrganizer({
    host,
    operations: {
      getOrganization: async () => ({labels: [], memberships: [], views: [], favorites: [], selection: {statuses: ['inactive'], tagIds: [], favoritesOnly: false, from: '', to: '', range: 'all'}}),
      setTags: () => saveGate.promise
    },
    onChange() {}
  });
  const course = {id: 'c-1', title: 'ASL 1'};
  await organizer.load('t-1', 'teaching', [course]);
  const anchor = makeEl('button');
  organizer.associations(course);
  openPickerCb(anchor);
  assert.ok(boundHandlers);

  // Dirty draft: Escape + declined confirm keeps picker open and blocks opening another picker
  triggerChange(['Spring']);
  confirmResult = false;
  let prevented = false;
  pop.onkeydown({key: 'Escape', preventDefault() { prevented = true; }});
  assert.equal(prevented, true);
  assert.equal(scope.isConnected, true);
  organizer.associations({id: 'c-2', title: 'ASL 2'});
  openPickerCb(anchor);
  assert.equal(scope.isConnected, true);
  // Range popover button also respects activePicker() returning false
  assert.ok([...createdScopes, ...globalRangeButtons].length > 0, 'Expected inactive date-range button to be rendered');
  for (const rb of [...createdScopes, ...globalRangeButtons]) rb.onclick?.();
  assert.equal(scope.isConnected, true);

  // Saving blocks cancel/close and sets saving note
  boundHandlers.onSave();
  assert.match(note.textContent, /Saving tags/);
  boundHandlers.onCancel();
  assert.equal(scope.isConnected, true);
  saveGate.resolve();
  await settle();
  assert.equal(scope.isConnected, false);
});

test('mountAuthoring ignores nested popstate while history.state.authoring is true', async t => {
  const prevDoc = globalThis.document;
  const popListeners = [];
  let historyState = {parent: true};
  let backCalls = 0;
  const root = makeEl('section');
  root.ownerDocument = {defaultView: {scrollX: 0, scrollY: 0, scrollTo() {}}};
  globalThis.document = {
    createElement: tag => makeEl(tag),
    getElementById: id => ({content: {firstElementChild: {cloneNode: () => makeEl(id)}}})
  };
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  });
  const historyWindow = {
    history: {
      get state() { return historyState; },
      pushState(next) { historyState = next; },
      replaceState(next) { historyState = next; },
      back() { historyState = {parent: true}; }
    },
    addEventListener(type, fn) { if (type === 'popstate') popListeners.push(fn); }
  };
  const {mountAuthoring} = await import('../../web/studio-authoring.js?nested-pop=1');
  const session = await mountAuthoring(root, {
    source: {accountId: 't-1', workspace: 'library', documentId: 'l-1', nodeId: 'l-1'},
    item: {id: 'l-1', title: 'Lesson 1', comments: []},
    readOnly: true,
    canEdit: () => false,
    historyWindow,
    backLabel: '← Back',
    breadcrumb: 'Lesson 1',
    actions: {back() { backCalls++; }}
  });
  assert.equal(historyState?.authoring, true);
  for (const fn of popListeners) fn();
  assert.equal(backCalls, 0);
  assert.equal(session.active(), true);
  historyState = {parent: true};
  for (const fn of popListeners) fn();
  assert.equal(backCalls, 1);
  session.dispose();
});
