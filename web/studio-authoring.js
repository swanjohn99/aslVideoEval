import {bindStudioShell} from './studio-authoring-shell.js';
import {createActiveAppSession} from './active-app-session.js';
import {composerModeLabels} from './studio-composer-labels.js';

const sessions = new WeakSet();
export const AUTHORING_LOCK_PREFIX = 'clipresponse:studio:authoring:v1:';

export function authoringKey({accountId, workspace, documentId, nodeId}) {
  const parts = [accountId, workspace, documentId, nodeId];
  if (parts.some(value => typeof value !== 'string' || !value.trim())) throw Error('Missing instructional source.');
  return JSON.stringify(parts);
}

export async function isAuthoringLocked(source, locks = globalThis.navigator?.locks) {
  if (!locks?.request) return false;
  return locks.request(AUTHORING_LOCK_PREFIX + authoringKey(source), {ifAvailable: true}, lock => !lock);
}

function backNotice({recording = false, saving = false, dirty = false} = {}) {
  if (recording) return 'Finish or cancel the recording before going back.';
  if (saving) return 'Please wait until saving finishes before going back.';
  if (dirty) return 'Save or discard your draft before going back.';
  return '';
}

function bindBack({historyWindow, pendingWork, actions}, status, active, signal) {
  const blocked = () => {
    status.textContent = backNotice(pendingWork?.());
    return Boolean(status.textContent);
  };
  const exit = () => actions.back({signal, active});
  if (!historyWindow || !actions.back) return () => { if (!blocked()) exit(); };

  const {history} = historyWindow;
  const parentState = history.state;
  let navigating = false;
  const enter = () => history.pushState({authoring:true}, '');
  enter();
  historyWindow.addEventListener('popstate', () => {
    navigating = false;
    if (blocked()) enter();
    else exit();
  }, {signal});
  signal.addEventListener('abort', () => {
    if (history.state?.authoring !== true) return;
    // Neutralize the abandoned entry before returning to the parent's entry.
    // A Back already requested by the button must not be requested twice.
    history.replaceState(parentState, '');
    if (!navigating) history.back();
  }, {once:true});
  return () => {
    if (navigating || blocked()) return;
    navigating = true;
    history.back();
  };
}

function bindControls(root, options, active, signal) {
  const {actions, backLabel, breadcrumb} = options;
  const field = name => root.querySelector('[data-authoring-' + name + ']');
  const labels = composerModeLabels({isStudyMaterial:true});
  const status = field('status');
  status.textContent = '';
  const requestBack = bindBack(options, status, active, signal);
  field('breadcrumb').textContent = breadcrumb;
  field('back').textContent = backLabel;
  for (const [name, label] of Object.entries({text:labels.openButton, record:labels.recordButton, upload:labels.uploadButton})) {
    const control = field(name);
    if (control) control.textContent = label;
  }
  for (const name of ['back', 'text', 'record', 'upload']) {
    const button = field(name);
    const action = actions[name];
    if (!button) continue;
    button.disabled = typeof action !== 'function';
    if (!button.disabled) button.addEventListener('click', () => {
      if (name === 'back') requestBack();
      else if (active()) action({signal, active});
    }, {signal});
  }
  root.hidden = root.inert = false;
  field('back').focus();
  if (root.ownerDocument && root.querySelector('#unit-discussion')) bindStudioShell(root, options, signal);
}

function renderInstructionRows(root, instructions, select, active, signal) {
  const list = root.querySelector('[data-authoring-list]');
  const empty = root.querySelector('[data-authoring-empty]');
  const template = root.querySelector('[data-authoring-row]');
  list.replaceChildren();
  empty.hidden = instructions.length !== 0;
  for (const {id,label,preview} of instructions) {
    const row = template.content.cloneNode(true);
    const button = row.querySelector('[data-authoring-select]');
    button.dataset.authoringId = id;
    button.textContent = label;
    button.setAttribute('aria-label', preview ? label + ': ' + preview : label);
    row.querySelector('[data-authoring-body]').textContent = preview;
    button.disabled = typeof select !== 'function';
    if (!button.disabled) button.addEventListener('click', () => {
      if (active()) select({id,signal,active});
    }, {signal});
    const card = root.querySelector('#studio-comment-card-template')?.content?.cloneNode(true);
    if (card) {
      card.querySelector('article').classList.add('is-instruction');
      card.querySelector('header').append(button);
      const entry = row.querySelector('li');
      card.querySelector('p').append(row.querySelector('[data-authoring-body]'));
      entry.append(card);
    }
    list.append(row);
  }
}

function bindInstructionList(root, {instructions, actions}, active, signal) {
  if (instructions === undefined) return () => {};
  const list = root.querySelector('[data-authoring-list]');
  const empty = root.querySelector('[data-authoring-empty]');
  signal.addEventListener('abort', () => {
    list.replaceChildren();
    empty.hidden = true;
  }, {once:true});
  const render = rows => renderInstructionRows(root, rows, actions.select, active, signal);
  render(instructions);
  return render;
}

function mergePendingWork(parentPending, editorPending) {
  if (!parentPending && !editorPending) return undefined;
  return () => {
    const a = parentPending?.() || {};
    const b = editorPending?.() || {};
    return {
      recording: Boolean(a.recording || b.recording),
      saving: Boolean(a.saving || b.saving),
      dirty: Boolean(a.dirty || b.dirty)
    };
  };
}

export {preloadAuthoringModules, scheduleAuthoringPreload} from './studio-authoring-preload.js';

async function resolveInstructions({instructions, item}) {
  if (instructions !== undefined || item === undefined) return instructions;
  const {authoringInstructionRows, authoringItemInstructions} = await import('./studio-authoring-instructions.js');
  return authoringInstructionRows(authoringItemInstructions(item));
}

async function loadEditorBinder(options) {
  if (!options.editor) return null;
  const {bindAuthoringEditor} = await import('./studio-authoring-editor.js');
  return bindAuthoringEditor;
}

function suspendParent(root, {parentRegions, returnFocus}, signal) {
  if (!parentRegions?.length) return;
  const view = root.ownerDocument?.defaultView;
  const x = view?.scrollX, y = view?.scrollY;
  const previous = parentRegions.map(region=>[region,region.hidden,region.inert]);
  signal.addEventListener('abort', () => {
    for (const [region,hidden,inert] of previous) {
      region.hidden = hidden;
      region.inert = inert;
    }
    returnFocus?.focus({preventScroll:true});
    view?.scrollTo(x,y);
  }, {once:true});
  for (const region of parentRegions) region.hidden = region.inert = true;
}

// The parent supplies only authorized actions and stays responsible for its own lock.
// Async actions must recheck active() at the mutation boundary after any await.
export async function mountAuthoring(root, options) {
  const {source, canEdit, locks, parentSignal} = options;
  if (parentSignal?.aborted || sessions.has(root) || !canEdit()) return null;
  const key = authoringKey(source);
  const controller = new AbortController();
  const session = createActiveAppSession({locks, prefix:AUTHORING_LOCK_PREFIX,
    onChange:state => { if (state.state === 'lost') dispose(); }});
  const active = () => !controller.signal.aborted && session.snapshot().active && canEdit();
  function dispose() {
    if (controller.signal.aborted) return;
    root.hidden = root.inert = true;
    controller.abort();
    sessions.delete(root);
    session.release();
  }
  sessions.add(root);
  parentSignal?.addEventListener("abort", dispose, {once:true, signal:controller.signal});
  try {
    const [acquired, instructions, bindEditor] = await Promise.all([
      session.acquire(key),
      resolveInstructions(options),
      loadEditorBinder(options)
    ]);
    if (!acquired || !active()) {
      dispose();
      return null;
    }
    const renderRef = {current: null};
    const boundEditor = bindEditor
      ? bindEditor(root, {
          item: options.item,
          editor: options.editor,
          active,
          signal: controller.signal,
          renderList: rows => renderRef.current?.(rows)
        })
      : null;
    const mergedOptions = boundEditor
      ? {
          ...options,
          actions: {...boundEditor.actions, ...options.actions},
          pendingWork: mergePendingWork(options.pendingWork, boundEditor.pendingWork)
        }
      : options;
    suspendParent(root, mergedOptions, controller.signal);
    renderRef.current = bindInstructionList(root, {...mergedOptions, instructions}, active, controller.signal);
    bindControls(root, mergedOptions, active, controller.signal);
    if (root.ownerDocument && boundEditor && instructions?.length) {
      boundEditor.actions.select({id:instructions[0].id, initial:true});
    }
    return {active, dispose};
  } catch (error) {
    dispose();
    throw error;
  }
}
