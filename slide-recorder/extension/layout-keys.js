// Recorder keys are active only in the explicitly arranged web tab. This
// script runs in every permitted frame so a focused Slides iframe can relay a
// command without the top frame also seeing the same key event.
(() => {
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  let enabled = false;
  let sequence = 0;
  let titlePhase = null;
  let baseTitle = document.title;
  let renderedTitle = document.title;
  const frameId = globalThis.crypto?.randomUUID?.() ?? `frame-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const available = () => {
    try { return Boolean(chrome.runtime.id); }
    catch { return false; }
  };
  const titleForPhase = () => titlePhase === 'recording'
    ? `REC${baseTitle ? ` · ${baseTitle}` : ''}`
    : titlePhase === 'paused'
      ? `PAUSED${baseTitle ? ` · ${baseTitle}` : ''}`
      : baseTitle;
  const applyTitle = () => {
    if (window !== window.top) return;
    renderedTitle = titleForPhase();
    if (document.title !== renderedTitle) document.title = renderedTitle;
  };
  const syncBaseTitle = () => {
    if (window !== window.top || document.title === renderedTitle) return;
    baseTitle = document.title;
    applyTitle();
  };
  const setTitlePhase = (phase) => {
    if (window !== window.top) return;
    syncBaseTitle();
    titlePhase = phase === 'recording' || phase === 'paused' ? phase : null;
    applyTitle();
  };
  const disable = () => { enabled = false; setTitlePhase(null); };
  const send = (message, callback = () => {}) => {
    if (!available()) { disable(); callback(undefined); return; }
    let settled = false;
    const finish = (response) => {
      if (settled) return;
      settled = true;
      callback(response);
    };
    try {
      const pending = chrome.runtime.sendMessage(message, (response) => {
        try {
          if (chrome.runtime.lastError) { disable(); finish(undefined); }
          else finish(response);
        } catch { disable(); finish(undefined); }
      });
      if (pending?.catch) pending.catch(() => { disable(); finish(undefined); });
    } catch { disable(); finish(undefined); }
  };
  const update = () => send({ type: 'recorder-keyboard-enabled' }, (response) => {
    enabled = response?.ok === true && response.value === true;
    if (!enabled) setTitlePhase(null);
  });
  const showNotice = (message, error = false) => {
    if (!message || typeof document === 'undefined' || !document.documentElement) return;
    let notice = document.querySelector('[data-recorder-key-notice]');
    if (!notice) {
      notice = document.createElement('div');
      notice.dataset.recorderKeyNotice = '';
      Object.assign(notice.style, {
        position: 'fixed', right: '16px', bottom: '16px', zIndex: '2147483647', maxWidth: '360px',
        padding: '9px 12px', borderRadius: '8px', color: '#fff', font: '13px/1.35 system-ui, sans-serif',
        boxShadow: '0 4px 18px #0005', pointerEvents: 'none',
      });
      document.documentElement.append(notice);
    }
    notice.textContent = message;
    notice.style.background = error ? '#9b1c1c' : '#26334d';
    clearTimeout(notice._recorderTimer);
    notice._recorderTimer = setTimeout(() => notice.remove(), 2600);
  };

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.arrangementState) update();
  });
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== 'slide-recording-phase' || window !== window.top) return;
    setTitlePhase(message.phase);
    sendResponse({ ok: true });
  });
  const observeTitle = () => {
    if (!document.head || window !== window.top) return;
    new MutationObserver(syncBaseTitle).observe(document.head, { childList: true, subtree: true, characterData: true });
    syncBaseTitle();
  };
  if (document.head) observeTitle();
  else document.addEventListener('DOMContentLoaded', observeTitle, { once: true });
  update();

  window.addEventListener('keydown', (event) => {
    if (!enabled || !available() || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return;
    const defaultKey = !isMac && /^Digit[23]$/.test(event.code) && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey
      ? event.code.slice(-1)
      : '';
    const macKey = isMac && /^Key[SD]$/.test(event.code) && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey
      ? ({ KeyS: '2', KeyD: '3' })[event.code]
      : '';
    const key = defaultKey || macKey;
    if (!key) return;
    const path = event.composedPath();
    const editable = path.some((element) => element?.isContentEditable || element?.matches?.('input, textarea, select, [contenteditable], [role="textbox"]'));
    const mediaControl = path.some((element) => element?.matches?.('video, audio, button, [role="button"], [role="slider"]'));
    const embeddedMediaFrame = typeof document !== 'undefined' && window !== window.top && Boolean(document.querySelector('video, audio'));
    if (editable || mediaControl || embeddedMediaFrame) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    const commandId = `${frameId}:${Date.now()}:${++sequence}`;
    send({ type: 'recorder-key-command', commandId, key }, (response) => {
      const ack = response?.value;
      if (!ack || ack.status === 'failed' || ack.status === 'rejected') {
        showNotice(ack?.message || response?.error || 'The recorder is unavailable.', ack?.status === 'failed' || !ack);
      }
    });
  }, true);
})();
