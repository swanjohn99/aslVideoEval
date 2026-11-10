// Keep this allowlist in sync with isRecorderTab in background.js. Messages
// never cross page origins, even between the published and local recorders.
(() => {
  const hostedPaths = new Map([["https://www.hudsongetaways.com","/sliderecorder"],["https://clipresponse-staging.michelle-boruah.workers.dev","/slide-recorder"],["https://lms.visiblyed.com","/slide-recorder"]]);
  const hostedPath = hostedPaths.get(location.origin);
  const isRecorder = (location.protocol === 'http:' && location.hostname === '127.0.0.1') ||
    Boolean(hostedPath && (location.pathname === hostedPath || location.pathname.startsWith(hostedPath + '/')));
  if (!isRecorder) return;
  const recorderOrigin = location.origin;
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const channel = 'slide-camera-recorder';
  const pendingPageRequests = new Map();
  const pendingCommands = new Map();
  const commandResults = new Map();
  const sessionId = globalThis.crypto?.randomUUID?.() ?? `recorder-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let keyboardEnabled = false;
  const reloadMessage = 'The extension was reloaded. Refresh the recorder and detached page, then use the recording shortcut again.';
  const runtimeError = (message) => typeof message === 'string' && message.includes('Extension context invalidated') ? reloadMessage : message;

  const sendRuntime = (message, callback = () => {}) => {
    try {
      const pending = chrome.runtime.sendMessage(message, (response) => {
        try { callback(chrome.runtime.lastError ? undefined : response); }
        catch { callback(undefined); }
      });
      if (pending?.catch) pending.catch(() => callback(undefined));
    } catch { callback(undefined); }
  };
  const refreshKeyboard = () => sendRuntime({ type: 'recorder-keyboard-enabled' }, (response) => {
    keyboardEnabled = response?.ok === true && response.value === true;
  });
  sendRuntime({ type: 'recorder-register', sessionId }, (response) => {
    keyboardEnabled = response?.ok === true;
    if (keyboardEnabled) refreshKeyboard();
  });

  const showNotice = (message, error = false) => {
    if (!message || typeof document === 'undefined' || !document.documentElement) return;
    let notice = document.querySelector('[data-recorder-key-notice]');
    if (!notice) {
      notice = document.createElement('div');
      notice.dataset.recorderKeyNotice = '';
      Object.assign(notice.style, { position: 'fixed', right: '16px', bottom: '16px', zIndex: '2147483647', maxWidth: '360px', padding: '10px 12px', borderRadius: '8px', font: '13px/1.4 system-ui,sans-serif', color: '#fff', boxShadow: '0 3px 14px #0005', pointerEvents: 'none' });
      document.documentElement.append(notice);
    }
    notice.textContent = message;
    notice.style.background = error ? '#9b1c1c' : '#26334d';
    clearTimeout(notice._recorderTimer);
    notice._recorderTimer = setTimeout(() => notice.remove(), 2600);
  };

  window.addEventListener('keydown', (event) => {
    if (!keyboardEnabled || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return;
    const defaultKey = !isMac && /^Digit[23]$/.test(event.code) && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey
      ? event.code.slice(-1)
      : '';
    const macKey = isMac && /^Key[SD]$/.test(event.code) && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey
      ? ({ KeyS: '2', KeyD: '3' })[event.code]
      : '';
    const key = defaultKey || macKey;
    if (!key) return;
    const blocked = event.composedPath().some((element) => element?.isContentEditable || element?.matches?.('input, textarea, select, [contenteditable], [role="textbox"], video, audio, button, [role="button"], [role="slider"]'));
    if (blocked) return;
    try {
      if (!chrome.runtime.id) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const commandId = `${sessionId}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
      sendRuntime({ type: 'recorder-key-command', commandId, key }, (response) => {
        const ack = response?.value;
        if (!ack || ack.status === 'failed' || ack.status === 'rejected') {
          showNotice(ack?.message || response?.error || 'The recorder is unavailable.', !ack || ack.status === 'failed');
        }
      });
    } catch { /* An invalidated extension context must not break the recorder. */ }
  }, true);

  const completePageRequest = (requestId, response) => {
    const pending = pendingPageRequests.get(requestId);
    if (!pending) return;
    pendingPageRequests.delete(requestId);
    clearTimeout(pending.timer);
    pending.sendResponse(response);
  };

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== recorderOrigin) return;
    const request = event.data;
    if (request?.channel === channel && request.direction === 'command-response' && typeof request.commandId === 'string') {
      const pending = pendingCommands.get(request.commandId);
      if (!pending) return;
      pendingCommands.delete(request.commandId);
      clearTimeout(pending.timer);
      const response = {
        commandId: request.commandId,
        status: ['succeeded', 'failed', 'rejected'].includes(request.status) ? request.status : 'failed',
        operation: request.operation,
        message: request.message,
        state: request.state,
        pageCapture: request.pageCapture === true,
      };
      commandResults.set(request.commandId, response);
      while (commandResults.size > 256) commandResults.delete(commandResults.keys().next().value);
      for (const reply of pending.replies) reply(response);
      return;
    }
    if (request?.channel === channel && request.direction === 'extension-response' && typeof request.requestId === 'string') {
      if (!pendingPageRequests.has(request.requestId)) return;
      if (request.ok === true) completePageRequest(request.requestId, { ok: true, value: request.value });
      else completePageRequest(request.requestId, { ok: false, error: typeof request.error === 'string' && request.error ? request.error : 'The recorder page rejected the request.' });
      return;
    }
    if (request?.channel !== channel || request.direction !== 'request' || typeof request.action !== 'string') return;
    let replied = false;
    const reply = (response, error) => {
      if (replied) return;
      replied = true;
      window.postMessage({
        channel, direction: 'response', requestId: request.requestId,
        ok: !error && response?.ok === true, value: response?.value, error: runtimeError(error) ?? response?.error,
      }, recorderOrigin);
    };
    try {
      const pending = chrome.runtime.sendMessage({ type: 'recorder-bridge', action: request.action, payload: request.payload ?? {} }, (response) => {
        try { reply(response, chrome.runtime.lastError?.message); }
        catch { reply(undefined, reloadMessage); }
      });
      if (pending?.catch) pending.catch((error) => {
        reply(undefined, runtimeError(error instanceof Error ? error.message : '') || reloadMessage);
      });
    } catch (error) {
      reply(undefined, runtimeError(error instanceof Error ? error.message : '') || reloadMessage);
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'recorder-page-command') {
      if (typeof message.commandId === 'string') {
        if (message.targetSessionId !== sessionId) {
          sendResponse({ commandId: message.commandId, status: 'rejected', operation: message.action, message: 'This recorder session is no longer active.' });
          return;
        }
        if (commandResults.has(message.commandId)) {
          sendResponse(commandResults.get(message.commandId));
          return;
        }
        const existing = pendingCommands.get(message.commandId);
        if (existing) {
          existing.replies.push(sendResponse);
          return true;
        }
        const timer = setTimeout(() => {
          const pending = pendingCommands.get(message.commandId);
          if (!pending) return;
          pendingCommands.delete(message.commandId);
          const response = { commandId: message.commandId, status: 'failed', operation: message.action, message: 'The recorder page did not acknowledge the command.' };
          commandResults.set(message.commandId, response);
          for (const reply of pending.replies) reply(response);
        }, 10000);
        pendingCommands.set(message.commandId, { replies: [sendResponse], timer });
        window.postMessage({ channel, direction: 'command', commandId: message.commandId, action: message.action, payload: message.payload }, recorderOrigin);
        return true;
      }
      window.postMessage({
        channel,
        direction: 'command',
        action: message.action,
        ...(message.payload === undefined ? {} : { payload: message.payload }),
      }, recorderOrigin);
      sendResponse({ ok: true });
      return;
    }
    if (message?.type !== 'recorder-page-request' || typeof message.requestId !== 'string' ||
      !['get-geometry', 'prepare-view'].includes(message.action)) return;
    if (pendingPageRequests.has(message.requestId)) {
      sendResponse({ ok: false, error: 'A recorder page request with this ID is already pending.' });
      return;
    }
    const timer = setTimeout(() => {
      completePageRequest(message.requestId, {
        ok: false,
        error: 'The recorder website did not respond. The website or extension may need updating or refreshing.',
      });
    }, 5000);
    pendingPageRequests.set(message.requestId, { sendResponse, timer });
    try {
      window.postMessage({ channel, direction: 'extension-request', requestId: message.requestId, action: message.action }, recorderOrigin);
    } catch (error) {
      completePageRequest(message.requestId, { ok: false, error: error instanceof Error ? error.message : 'Could not request recorder geometry.' });
    }
    return true;
  });

  window.addEventListener('pagehide', () => {
    for (const requestId of [...pendingPageRequests.keys()]) {
      completePageRequest(requestId, { ok: false, error: 'The recorder page closed before it could respond.' });
    }
    for (const [commandId, pending] of pendingCommands) {
      clearTimeout(pending.timer);
      for (const reply of pending.replies) reply({ commandId, status: 'failed', message: 'The recorder page closed before acknowledging the command.' });
    }
    pendingCommands.clear();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.arrangementState) return;
    window.postMessage({ channel, direction: 'state', arrangement: changes.arrangementState.newValue }, recorderOrigin);
  });
})();
