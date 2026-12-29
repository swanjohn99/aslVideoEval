export const DEFAULT_TOAST_DURATION_MS = 3000;
export const ERROR_TOAST_DURATION_MS = 9000;
export const INVITATION_COPY_SUCCESS = 'Invitation link copied to clipboard.';
export const INVITATION_COPY_ERROR = 'Could not copy the invitation link. Allow clipboard access and try again.';

function hideToastElement(el) {
  if (!el) return;
  el.hidden = true;
  if (typeof el.hidePopover === 'function') {
    try { el.hidePopover(); } catch { /* ignore when popover is already closed */ }
  }
}

export function createToastNotifier({
  getDocument = () => globalThis.document,
  elementId = 'toast',
  defaultDurationMs = DEFAULT_TOAST_DURATION_MS,
  errorDurationMs = ERROR_TOAST_DURATION_MS,
  setTimer = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimer = id => globalThis.clearTimeout(id)
} = {}) {
  let timerId = null;

  function ensureElement() {
    const doc = getDocument();
    if (!doc) return null;
    const existing = doc.getElementById?.(elementId);
    if (existing) return existing;
    if (typeof doc.createElement !== 'function' || !doc.body) return null;
    const node = doc.createElement('div');
    node.id = elementId;
    node.className = 'toast';
    node.setAttribute?.('role', 'status');
    node.setAttribute?.('aria-live', 'polite');
    node.setAttribute?.('aria-atomic', 'true');
    node.hidden = true;
    doc.body.append(node);
    return node;
  }

  function dismiss() {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
    hideToastElement(ensureElement());
  }

  function showToastPopover(el) {
    if (typeof el.showPopover === 'function') {
      if (el.getAttribute?.('popover') !== 'manual') el.setAttribute?.('popover', 'manual');
      try { el.showPopover(); } catch { /* ignore when popover API is unavailable in state */ }
    }
  }

  /**
   * @param {string} [message]
   * @param {boolean | {error?: boolean, durationMs?: number}} [optionsOrError]
   */
  function notify(message = '', optionsOrError = false) {
    const el = ensureElement();
    if (!el) return false;
    const opts = typeof optionsOrError === 'boolean' ? {error: optionsOrError} : (optionsOrError || {});
    const isError = Boolean(opts.error);
    const durationMs = Number.isFinite(opts.durationMs)
      ? opts.durationMs
      : (isError ? errorDurationMs : defaultDurationMs);

    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }

    el.setAttribute?.('role', isError ? 'alert' : 'status');
    el.setAttribute?.('aria-live', isError ? 'assertive' : 'polite');
    el.setAttribute?.('aria-atomic', 'true');
    el.classList?.toggle?.('error', isError);
    el.textContent = '';
    el.textContent = String(message ?? '');
    el.hidden = false;

    showToastPopover(el);
    if (durationMs > 0) {
      timerId = setTimer(() => {
        timerId = null;
        hideToastElement(el);
      }, durationMs);
    }
    return true;
  }

  notify.dismiss = dismiss;
  return notify;
}

export const showToast = createToastNotifier();

export async function copyTextToClipboard(text, {clipboard} = {}) {
  const target = clipboard ?? globalThis.navigator?.clipboard;
  if (typeof text !== 'string' || !text) throw Error('Nothing to copy.');
  if (typeof target?.writeText !== 'function') throw Error('Clipboard unavailable.');
  await target.writeText(text);
}

export async function copyTextWithFeedback(text, {
  successMessage = 'Copied to clipboard.',
  errorMessage = 'Could not copy to clipboard. Allow clipboard access and try again.',
  notify = showToast,
  clipboard,
  durationMs = DEFAULT_TOAST_DURATION_MS,
  notifyOnError = true,
  rethrow = false
} = {}) {
  try {
    await copyTextToClipboard(text, {clipboard});
  } catch (cause) {
    if (notifyOnError) notify?.(errorMessage, {error: true});
    if (rethrow) throw Error(errorMessage, {cause});
    return {ok: false, error: errorMessage};
  }
  notify?.(successMessage, {error: false, durationMs});
  return {ok: true};
}
