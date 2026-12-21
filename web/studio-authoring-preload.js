let preloadPromise = null;

// Preload only side-effect-free Authoring modules after parent readiness.
// Never initializes media sessions, players, recorders, workers, or auth checks.
export function preloadAuthoringModules(loaders = null) {
  if (loaders) {
    const loadInstructions = loaders.loadInstructions || (() => import('./studio-authoring-instructions.js'));
    const loadEditor = loaders.loadEditor || (() => import('./studio-authoring-editor.js'));
    return Promise.all([loadInstructions(), loadEditor()]).then(([instructions, editor]) => ({instructions, editor}));
  }
  if (!preloadPromise) {
    preloadPromise = Promise.all([
      import('./studio-authoring-instructions.js'),
      import('./studio-authoring-editor.js')
    ]).then(([instructions, editor]) => ({instructions, editor})).catch(error => {
      preloadPromise = null;
      throw error;
    });
  }
  return preloadPromise;
}

export function scheduleAuthoringPreload({
  enabled = true,
  signal = null,
  win = globalThis.window,
  fallbackDelayMs = 1500,
  preload = () => preloadAuthoringModules()
} = {}) {
  if (!enabled || signal?.aborted) return () => {};
  let cancelled = false;
  let idleId = null;
  let timerId = null;
  const cleanup = () => {
    if (cancelled) return;
    cancelled = true;
    if (idleId !== null && typeof win?.cancelIdleCallback === 'function') {
      win.cancelIdleCallback(idleId);
      idleId = null;
    }
    if (timerId !== null) {
      (win?.clearTimeout || clearTimeout)(timerId);
      timerId = null;
    }
  };
  const run = () => {
    if (cancelled || signal?.aborted) return;
    cleanup();
    void Promise.resolve().then(preload).catch(() => {});
  };
  signal?.addEventListener?.('abort', cleanup, {once: true});
  if (typeof win?.requestIdleCallback === 'function') {
    idleId = win.requestIdleCallback(run, {timeout: fallbackDelayMs});
  } else {
    timerId = (win?.setTimeout || setTimeout)(run, fallbackDelayMs);
    if (typeof timerId !== 'number') Object(timerId).unref?.();
  }
  return cleanup;
}
