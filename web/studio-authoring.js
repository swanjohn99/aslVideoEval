import {createActiveAppSession} from './active-app-session.js';

import {AUTHORING_LOCK_PREFIX, authoringKey} from './studio-authoring-lock.js';
export {AUTHORING_LOCK_PREFIX, authoringKey, isAuthoringLocked} from './studio-authoring-lock.js';

const sessions = new WeakSet();
let nextHistorySession = 0;
const NAVIGATING_TIMEOUT_MS = 400;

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
  const sessionId = ++nextHistorySession;
  const enteredOnStale = history.state?.authoring === true;
  const parentState = enteredOnStale ? null : history.state;
  const entryState = () => ({authoring:true, authoringSession:sessionId});
  const isOwnState = () =>
    history.state?.authoring === true &&
    history.state?.authoringSession === sessionId &&
    !history.state?.recorder;
  let navigating = false;
  let navigatingTimer = null;
  const clearNavigating = () => {
    navigating = false;
    if (navigatingTimer !== null) {
      clearTimeout(navigatingTimer);
      navigatingTimer = null;
    }
  };
  const pushEntry = () => history.pushState(entryState(), '');
  if (enteredOnStale && typeof history.replaceState === 'function') {
    history.replaceState(entryState(), '');
  } else {
    pushEntry();
  }
  historyWindow.addEventListener('popstate', () => {
    clearNavigating();
    if (isOwnState()) return;
    if (blocked()) pushEntry();
    else exit();
  }, {signal});
  signal.addEventListener('abort', () => {
    const inFlight = navigating;
    clearNavigating();
    if (!isOwnState()) return;
    // Neutralize the abandoned entry before returning to the parent's entry.
    // A Back already requested by the button must not be requested twice.
    history.replaceState?.(parentState, '');
    if (!inFlight) history.back();
  }, {once:true});
  return () => {
    if (navigating || blocked()) return;
    if (!isOwnState()) {
      exit();
      return;
    }
    navigating = true;
    navigatingTimer = setTimeout(clearNavigating, NAVIGATING_TIMEOUT_MS);
    /** @type {any} */ (navigatingTimer)?.unref?.();
    try {
      history.back();
    } catch {
      clearNavigating();
    }
  };
}

export {preloadAuthoringModules, scheduleAuthoringPreload} from './studio-authoring-preload.js';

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

function fitPrototypeBanner(root, signal) {
  const banner = root.ownerDocument?.querySelector?.('body > aside[data-prototype-banner]');
  if (!banner) return;
  const fit = () => root.style.top = banner.getBoundingClientRect().height + 'px';
  const observer = new ResizeObserver(fit);
  observer.observe(banner);
  fit();
  signal.addEventListener('abort', () => {
    observer.disconnect();
    root.style.removeProperty('top');
  }, {once:true});
}

// The parent supplies only authorized actions and stays responsible for its own lock.
// Async actions must recheck active() at the mutation boundary after any await.
export async function mountAuthoring(root, options) {
  const {source, canEdit, locks, parentSignal, readOnly = false} = options;
  if (parentSignal?.aborted || sessions.has(root) || (!readOnly && !canEdit())) return null;
  const key = authoringKey(source);
  const controller = new AbortController();
  const {signal} = controller;
  const session = readOnly ? null : createActiveAppSession({locks, prefix:AUTHORING_LOCK_PREFIX,
    onChange:state => { if (state.state === 'lost') dispose(); }});
  const active = () => !signal.aborted && (readOnly || (session.snapshot().active && canEdit()));
  function dispose() {
    if (signal.aborted) return;
    root.hidden = root.inert = true;
    controller.abort();
    sessions.delete(root);
    session?.release();
  }
  sessions.add(root);
  parentSignal?.addEventListener('abort', dispose, {once:true, signal});
  try {
    const [acquired, shell] = await Promise.all([
      readOnly || session.acquire(key), options.editor || options.viewerMedia ? import('./studio-authoring-shell.js') : null
    ]);
    if (!acquired || !active()) {
      dispose();
      return null;
    }
    const status = root.querySelector('[data-authoring-status]');
    const back = root.querySelector('[data-authoring-back]');
    // Push the Studio history entry before hiding the parent collapses its scroll height.
    let pendingWork = options.pendingWork;
    const requestBack = bindBack({...options, pendingWork:()=>pendingWork?.()}, status, active, signal);
    suspendParent(root, options, signal);
    status.textContent = '';
    back.textContent = options.backLabel;
    root.querySelector('.authoring-header')?.toggleAttribute?.('data-read-only', Boolean(readOnly));
    fitPrototypeBanner(root, signal);
    root.hidden = root.inert = false;
    if (shell) pendingWork = shell.bindStudioShell(root, options, active, signal);
    if (typeof options.actions?.back === 'function') back.addEventListener('click', requestBack, {signal});
    back.focus();
    return {active, dispose, readOnly};
  } catch (error) {
    dispose();
    throw error;
  }
}
