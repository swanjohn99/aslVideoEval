// Accessible read-only "How to edit" dialog for Teacher Evaluation Studio (#679).
// Checks live assignment participation only on open/retry and ignores stale responses.
import {buildStudioEditGuidance} from '../shared/classes-data/studio-edit-guidance.js';

function isDialogOpen(dialog) {
  return Boolean(dialog && (dialog.open || dialog.hasAttribute('open')));
}

function openModal(dialog) {
  if (!dialog) return;
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }
}

function closeModal(dialog) {
  if (!dialog) return;
  if (typeof dialog.close === 'function' && dialog.open) {
    dialog.close();
  } else {
    dialog.removeAttribute('open');
  }
}

function createParagraph(className, text) {
  const p = document.createElement('p');
  if (className) p.className = className;
  p.textContent = text;
  return p;
}

function renderGuidanceContent({titleEl, bodyEl, retryBtn, guidance}) {
  if (titleEl) titleEl.textContent = guidance.title || 'How to edit';
  if (retryBtn) retryBtn.hidden = !guidance.canRetry;
  if (!bodyEl) return;
  bodyEl.replaceChildren();
  if (guidance.countsLine) {
    const counts = createParagraph('unit-how-to-edit-counts', guidance.countsLine);
    counts.dataset.testid = 'how-to-edit-counts';
    bodyEl.append(counts);
  }
  if (guidance.summary) {
    const summary = createParagraph('unit-how-to-edit-summary', guidance.summary);
    summary.dataset.testid = 'how-to-edit-summary';
    bodyEl.append(summary);
  }
  if (guidance.emphasis) {
    const p = document.createElement('p');
    p.className = 'unit-how-to-edit-emphasis';
    const strong = document.createElement('strong');
    strong.textContent = guidance.emphasis;
    p.append(strong);
    bodyEl.append(p);
  }
  if (Array.isArray(guidance.details) && guidance.details.length) {
    const list = document.createElement('ul');
    list.className = 'unit-how-to-edit-details';
    for (const detail of guidance.details) {
      const li = document.createElement('li');
      li.textContent = detail;
      list.append(li);
    }
    bodyEl.append(list);
  }
  if (guidance.footer) {
    bodyEl.append(createParagraph('unit-how-to-edit-footer-note', guidance.footer));
  }
}

/**
 * @param {{
 *   button?: any,
 *   dialog?: any,
 *   getContext?: (() => any)|null,
 *   readEditContext?: any,
 *   readParticipation?: any,
 *   isOnline?: () => boolean,
 *   onClose?: (() => void)|null
 * }} [options]
 */
export function mountHowToEditDialog({
  button,
  dialog,
  getContext,
  readEditContext = null,
  readParticipation = null,
  isOnline = () => globalThis.navigator?.onLine !== false,
  onClose = null
} = {}) {
  if (!button || !dialog) {
    return {sync() {}, destroy() {}};
  }
  const titleEl = dialog.querySelector('[data-how-to-edit-title]');
  const bodyEl = dialog.querySelector('[data-how-to-edit-body]');
  const retryBtn = dialog.querySelector('[data-how-to-edit-retry]');
  const closeTopBtn = dialog.querySelector('[data-how-to-edit-close]');
  const closeBottomBtn = dialog.querySelector('[data-how-to-edit-close-bottom]');
  const abort = new AbortController();

  let destroyed = false;
  let requestToken = 0;
  let activeKey = '';
  let returnFocusEl = null;

  const contextKey = ctx => JSON.stringify([
    String(ctx?.accountId || ''),
    String(ctx?.classId || ''),
    String(ctx?.itemId || ''),
    String(ctx?.kind || '')
  ]);

  const isCurrentRequest = (token, expectedKey) => {
    if (destroyed || token !== requestToken || !isDialogOpen(dialog)) return false;
    return contextKey(getContext?.()) === expectedKey;
  };

  function dismiss({restoreFocus = true} = {}) {
    requestToken += 1;
    const wasOpen = isDialogOpen(dialog);
    if (wasOpen) closeModal(dialog);
    const target = restoreFocus ? (returnFocusEl || button) : null;
    returnFocusEl = null;
    if (wasOpen && target && !target.hidden && target.isConnected && typeof target.focus === 'function') {
      target.focus();
    }
    if (wasOpen) onClose?.();
  }

  async function resolveContextNodes(ctx, token, expectedKey) {
    let course = ctx.course || null;
    let unit = ctx.unit || null;
    let item = ctx.item || null;
    if (typeof readEditContext !== 'function' || !ctx.classId || !ctx.itemId) {
      return {course, unit, item};
    }
    try {
      const resolved = await readEditContext(ctx.classId, ctx.itemId);
      if (!isCurrentRequest(token, expectedKey)) return null;
      if (resolved) {
        course = resolved.course || course;
        unit = resolved.unit || unit;
        item = resolved.item || item;
      }
    } catch {
      if (!isCurrentRequest(token, expectedKey)) return null;
    }
    return {course, unit, item};
  }

  async function resolveParticipationGuidance({kind, course, unit, item, ctx, token, expectedKey}) {
    if (!isOnline() || typeof readParticipation !== 'function' || !ctx.classId) {
      return buildStudioEditGuidance({
        kind,
        course,
        unit,
        item,
        participationStatus: isOnline() ? 'error' : 'offline',
        errorMessage: isOnline() ? 'Student activity lookup is unavailable.' : ''
      });
    }
    try {
      const participation = await readParticipation(ctx.classId, ctx.itemId);
      if (!isCurrentRequest(token, expectedKey)) return null;
      return buildStudioEditGuidance({kind, course, unit, item, participation, participationStatus: 'ok'});
    } catch (error) {
      if (!isCurrentRequest(token, expectedKey)) return null;
      return buildStudioEditGuidance({
        kind,
        course,
        unit,
        item,
        participationStatus: isOnline() ? 'error' : 'offline',
        errorMessage: error?.message || ''
      });
    }
  }

  async function loadAndRender() {
    const ctx = getContext?.();
    if (!ctx?.itemId) return;
    const token = ++requestToken;
    const expectedKey = contextKey(ctx);
    const kind = ctx.kind === 'assignment' ? 'assignment' : 'lesson';

    const nodes = await resolveContextNodes(ctx, token, expectedKey);
    if (!nodes) return;
    const {course, unit, item} = nodes;

    const preliminary = buildStudioEditGuidance({
      kind,
      course,
      unit,
      item,
      participationStatus: kind === 'assignment' ? 'loading' : 'ok'
    });
    renderGuidanceContent({titleEl, bodyEl, retryBtn, guidance: preliminary});
    if (kind !== 'assignment' || preliminary.outcome !== 'loading') return;

    const guidance = await resolveParticipationGuidance({kind, course, unit, item, ctx, token, expectedKey});
    if (guidance && isCurrentRequest(token, expectedKey)) {
      renderGuidanceContent({titleEl, bodyEl, retryBtn, guidance});
    }
  }

  function handleOpen() {
    if (destroyed || button.hidden) return;
    returnFocusEl = document.activeElement instanceof HTMLElement ? document.activeElement : button;
    openModal(dialog);
    closeTopBtn?.focus?.();
    void loadAndRender();
  }

  button.addEventListener('click', handleOpen, {signal: abort.signal});
  closeTopBtn?.addEventListener('click', () => dismiss(), {signal: abort.signal});
  closeBottomBtn?.addEventListener('click', () => dismiss(), {signal: abort.signal});
  retryBtn?.addEventListener('click', () => {
    if (!destroyed && isDialogOpen(dialog)) void loadAndRender();
  }, {signal: abort.signal});
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    dismiss();
  }, {signal: abort.signal});
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dismiss();
  }, {signal: abort.signal});

  return {
    /** @param {{visible?: boolean, itemKey?: string}} [state] */
    sync({visible, itemKey = ''} = {}) {
      button.hidden = !visible;
      if (!visible || (activeKey && itemKey !== activeKey)) {
        dismiss({restoreFocus: false});
      }
      activeKey = itemKey;
    },
    destroy() {
      destroyed = true;
      requestToken += 1;
      abort.abort();
      if (isDialogOpen(dialog)) closeModal(dialog);
    }
  };
}
