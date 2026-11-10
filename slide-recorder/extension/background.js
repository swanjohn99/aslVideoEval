const ARRANGEMENT_KEY = 'arrangementState';
const RECORDER_SESSIONS_KEY = 'recorderSessions';
const HOSTED_RECORDER_PATHS = new Map([["https://www.hudsongetaways.com","/sliderecorder"],["https://clipresponse-staging.michelle-boruah.workers.dev","/slide-recorder"],["https://lms.visiblyed.com","/slide-recorder"]]);
const RECORDER_REQUEST_TIMEOUT_MS = 6000;
const ALLOWED_SLIDES_FRACTIONS = new Set([0.5, 0.65, 0.75, 1]);
const COMMAND_RESULT_LIMIT = 256;
const RECORDING_PHASES = new Set(['idle', 'preparing', 'armed', 'recording', 'paused', 'finalizing', 'error']);
const RECORDING_COMMAND_KEYS = Object.freeze({
  'select-layout-1': '1',
  'select-layout-4': '4',
  'recording-start-stop': 'START_STOP',
  'recording-pause-resume': 'PAUSE_RESUME',
});
const SHORTCUT_KEY_LABELS = Object.freeze({ START_STOP: 'Ctrl+Shift+Space', PAUSE_RESUME: 'Ctrl+Shift+X' });
const DEFAULT_ARRANGEMENT = {
  slideTabId: null,
  recorderTabId: null,
  recorderWindowId: null,
  popupWindowId: null,
  originalWindowId: null,
  originalIndex: null,
  status: 'idle',
  message: 'Select a recorder and presentation, then choose Start.',
};

let recorderRequestSequence = 0;
let mutationQueue = Promise.resolve();
const commandResults = new Map();
const recordingPhaseUpdates = new Map();

async function readRecorderSessions() {
  const stored = await chrome.storage.session.get(RECORDER_SESSIONS_KEY);
  const value = stored[RECORDER_SESSIONS_KEY];
  return value && typeof value === 'object' && value.sessions && typeof value.sessions === 'object'
    ? { selectedSessionId: typeof value.selectedSessionId === 'string' ? value.selectedSessionId : null, sessions: value.sessions }
    : { selectedSessionId: null, sessions: {} };
}

async function saveRecorderSessions(value) {
  await chrome.storage.session.set({ [RECORDER_SESSIONS_KEY]: value });
  return value;
}

async function readArrangement() {
  const stored = await chrome.storage.local.get(ARRANGEMENT_KEY);
  return { ...DEFAULT_ARRANGEMENT, ...(stored[ARRANGEMENT_KEY] ?? {}) };
}

async function saveArrangement(next) {
  const state = { ...DEFAULT_ARRANGEMENT, ...next };
  await chrome.storage.local.set({ [ARRANGEMENT_KEY]: state });
  return state;
}

function chromeError(error, fallback) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function shortcutLogContext({ commandId, key }, sender, source, command) {
  return {
    key: SHORTCUT_KEY_LABELS[key] ?? key,
    source,
    commandId,
    ...(command ? { command } : {}),
    tabId: Number.isInteger(sender?.tab?.id) ? sender.tab.id : null,
    frameId: Number.isInteger(sender?.frameId) ? sender.frameId : null,
  };
}

function logShortcutReceived(context) {
  console.info('[Slide Camera Recorder shortcut] received', context);
}

function logShortcutOutcome(context, result) {
  const details = {
    ...context,
    status: result?.status ?? 'failed',
    operation: result?.operation ?? 'NONE',
    state: result?.state ?? null,
    message: result?.message ?? 'No command result was returned.',
  };
  if (result?.status === 'succeeded') console.info('[Slide Camera Recorder shortcut] completed', details);
  else if (result?.status === 'rejected') console.warn('[Slide Camera Recorder shortcut] rejected', details);
  else console.error('[Slide Camera Recorder shortcut] failed', details);
}

async function executeLoggedShortcut(message, sender, context) {
  try {
    const result = await executeRemoteKey(message, sender);
    logShortcutOutcome(context, result);
    return result;
  } catch (error) {
    console.error('[Slide Camera Recorder shortcut] failed', {
      ...context,
      status: 'failed',
      operation: 'NONE',
      state: null,
      message: chromeError(error, 'The shortcut handler threw an unknown error.'),
    });
    throw error;
  }
}

function isRecorderUrl(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    const basePath = HOSTED_RECORDER_PATHS.get(url.origin);
    return (url.protocol === 'http:' && url.hostname === '127.0.0.1') ||
      Boolean(basePath && (url.pathname === basePath || url.pathname.startsWith(basePath + '/')));
  }
  catch { return false; }
}

function isRecorderTab(tab) {
  return Number.isInteger(tab?.id) && isRecorderUrl(tab.url);
}

function isRecorderSender(sender) {
  if (sender?.frameId !== 0 || !isRecorderTab(sender.tab) || !isRecorderUrl(sender.url)) return false;
  try { return new URL(sender.url).origin === new URL(sender.tab.url).origin; }
  catch { return false; }
}

function isTrustedPopupSender(sender) {
  return sender?.id === chrome.runtime.id && !sender.tab && sender.url === chrome.runtime.getURL('popup.html');
}

function isEligibleTargetTab(tab) {
  if (!Number.isInteger(tab?.id) || tab.discarded === true || tab.incognito === true || !tab.url || isRecorderTab(tab)) return false;
  try {
    const url = new URL(tab.url);
    return url.protocol === 'http:' || url.protocol === 'https:';
  }
  catch { return false; }
}

function enqueueMutation(work) {
  const result = mutationQueue.then(work);
  mutationQueue = result.catch(() => undefined);
  return result;
}

function recorderRequestId() {
  recorderRequestSequence += 1;
  return `worker-${Date.now()}-${recorderRequestSequence}`;
}

async function requestRecorderPage(recorderTabId, action) {
  const recorder = await chrome.tabs.get(recorderTabId).catch(() => null);
  if (!isRecorderTab(recorder)) throw new Error('Only the recorder page can provide window geometry.');
  const requestId = recorderRequestId();
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (error, response) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (error) reject(error);
      else if (response?.ok === true) resolve(response.value);
      else reject(new Error(response?.error || 'The recorder page could not provide its geometry. Refresh the website and extension, then try again.'));
    };
    const timer = setTimeout(() => finish(new Error('The recorder page did not respond. The website or extension may need updating or refreshing.')), RECORDER_REQUEST_TIMEOUT_MS);
    try {
      const pending = chrome.tabs.sendMessage(
        recorderTabId,
        { type: 'recorder-page-request', requestId, action },
        { frameId: 0 },
        (response) => {
          const lastError = chrome.runtime.lastError?.message;
          finish(lastError ? new Error(`Could not reach the recorder page: ${lastError}. Reload the extension and refresh the website.`) : null, response);
        },
      );
      if (pending?.then) pending.then((response) => finish(null, response)).catch((error) => finish(new Error(`Could not reach the recorder page: ${chromeError(error, 'message delivery failed')}. Reload the extension and refresh the website.`)));
    } catch (error) {
      finish(new Error(`Could not reach the recorder page: ${chromeError(error, 'message delivery failed')}. Reload the extension and refresh the website.`));
    }
  });
}

function validateGeometry(geometry) {
  if (!geometry || typeof geometry !== 'object') throw new Error('The recorder returned invalid window geometry. Refresh the website and extension.');
  for (const field of ['left', 'top', 'width', 'height', 'innerWidth', 'innerHeight', 'outerWidth', 'outerHeight']) {
    if (!Number.isFinite(geometry[field])) throw new Error(`The recorder returned an invalid ${field} measurement. Refresh the website and extension.`);
  }
  for (const field of ['width', 'height', 'innerWidth', 'innerHeight', 'outerWidth', 'outerHeight']) {
    if (geometry[field] <= 0) throw new Error(`The recorder returned a non-positive ${field} measurement. Widen the recorder window and try again.`);
  }
  if (!ALLOWED_SLIDES_FRACTIONS.has(geometry.slidesFraction)) throw new Error('The recorder returned an unsupported page layout. Refresh the website and extension.');
  if (typeof geometry.recordingView !== 'boolean') throw new Error('The recorder returned an invalid camera-view state. Refresh the website and extension.');
  return geometry;
}

async function getWorkspace() {
  const [allTabs, arrangement] = await Promise.all([chrome.tabs.query({}), readArrangement()]);
  return {
    slidesTabs: allTabs.filter(isEligibleTargetTab).map(({ id, title, windowId, active }) => ({ id, title: title || 'Untitled web page', windowId, active })),
    recorderTabs: allTabs.filter(isRecorderTab).map(({ id, title, windowId, active }) => ({ id, title: title || 'Slide Camera Recorder', windowId, active })),
    arrangement,
    layoutShortcuts: [1, 2, 3, 4].map((position) => ({ position, shortcut: `Ctrl+Shift+${position}` })),
  };
}

function recordingViewportFromGeometry(geometry, recorderWindow, target, targetWindow, captureOuterWidth = targetWindow.width, captureOuterHeight = targetWindow.height) {
  if (![target.width, target.height, targetWindow.width, targetWindow.height, captureOuterWidth, captureOuterHeight].every(Number.isFinite)) {
    throw new Error('Chrome did not report the arranged page dimensions. Realign the page and try again.');
  }
  const frameWidth = targetWindow.width - target.width;
  const frameHeight = targetWindow.height - target.height;
  const scaleX = recorderWindow.width / geometry.outerWidth;
  const scaleY = recorderWindow.height / geometry.outerHeight;
  const fullOuterWidth = Math.round(geometry.width * scaleX);
  const fullOuterHeight = Math.round(geometry.height * scaleY);
  const recordingViewport = {
    fullViewportWidth: Math.round(fullOuterWidth - frameWidth),
    fullViewportHeight: Math.round(fullOuterHeight - frameHeight),
    captureViewportWidth: Math.round(captureOuterWidth - frameWidth),
    captureViewportHeight: Math.round(captureOuterHeight - frameHeight),
  };
  if (![frameWidth, frameHeight].every((value) => Number.isFinite(value) && value >= 0) ||
      !Object.values(recordingViewport).every((value) => Number.isInteger(value) && value > 0)) {
    throw new Error('Chrome reported invalid page frame dimensions. Realign the page and try again.');
  }
  return recordingViewport;
}

async function readTargetBounds(recorderTabId, slideTabId, action, includeRecordingViewport = false) {
  const recorder = await chrome.tabs.get(recorderTabId).catch(() => null);
  const target = await chrome.tabs.get(slideTabId).catch(() => null);
  if (!isRecorderTab(recorder) || !isEligibleTargetTab(target)) throw new Error('Choose an open recorder page and an HTTP or HTTPS presentation tab.');
  const [rawGeometry, recorderWindow, targetWindow] = await Promise.all([
    requestRecorderPage(recorderTabId, action),
    chrome.windows.get(recorder.windowId),
    chrome.windows.get(target.windowId),
  ]);
  const geometry = validateGeometry(rawGeometry);
  if (!geometry.recordingView) {
    if (action === 'get-geometry') return null;
    throw new Error('Enter the camera view in the recorder first, then arrange the page.');
  }
  if (recorderWindow.state === 'fullscreen' || targetWindow.state === 'fullscreen') throw new Error('Exit Chrome fullscreen on the recorder and page windows, then arrange again.');
  const scaleX = recorderWindow.width / geometry.outerWidth;
  const scaleY = recorderWindow.height / geometry.outerHeight;
  const insetX = Math.max(0, geometry.outerWidth - geometry.innerWidth) / 2;
  const insetY = Math.max(0, geometry.outerHeight - geometry.innerHeight);
  const bounds = {
    left: Math.round(recorderWindow.left + (insetX + geometry.left) * scaleX),
    top: Math.round(recorderWindow.top + (insetY + geometry.top) * scaleY),
    width: Math.round(geometry.width * scaleX * geometry.slidesFraction),
    height: Math.round(geometry.height * scaleY),
  };
  if (!Object.values(bounds).every(Number.isFinite) || !Object.values(bounds).every(Number.isInteger)) throw new Error('The recorder geometry could not be converted to valid Chrome window bounds.');
  if (bounds.width < 240 || bounds.height < 180) throw new Error('The page area is too small for a Chrome window. Widen the recorder window and try again.');
  return {
    bounds,
    recordingViewport: includeRecordingViewport
      ? recordingViewportFromGeometry(geometry, recorderWindow, target, targetWindow, bounds.width, bounds.height)
      : undefined,
  };
}

async function readRecordingViewport(recorderTabId, slideTabId) {
  const recorder = await chrome.tabs.get(recorderTabId).catch(() => null);
  const target = await chrome.tabs.get(slideTabId).catch(() => null);
  if (!isRecorderTab(recorder) || !isEligibleTargetTab(target)) throw new Error('The recorder or arranged page is no longer available.');
  const [rawGeometry, recorderWindow, targetWindow] = await Promise.all([
    requestRecorderPage(recorderTabId, 'get-geometry'),
    chrome.windows.get(recorder.windowId),
    chrome.windows.get(target.windowId),
  ]);
  const geometry = validateGeometry(rawGeometry);
  if (!geometry.recordingView) throw new Error('Open the camera view before starting a page recording.');
  if (recorderWindow.state === 'fullscreen' || targetWindow.state === 'fullscreen') {
    throw new Error('Exit Chrome fullscreen on the recorder and page windows, then try again.');
  }
  return recordingViewportFromGeometry(geometry, recorderWindow, target, targetWindow);
}

async function focusArrangedPresentation(recorderTabId) {
  const arrangement = await readArrangement();
  if (arrangement.status !== 'arranged' || arrangement.recorderTabId !== recorderTabId ||
      !Number.isInteger(arrangement.slideTabId) || !Number.isInteger(arrangement.popupWindowId)) {
    throw new Error('This recorder page does not own an arranged presentation.');
  }
  const presentation = await chrome.tabs.get(arrangement.slideTabId).catch(() => null);
  if (!isEligibleTargetTab(presentation) || presentation.windowId !== arrangement.popupWindowId) {
    throw new Error('The arranged presentation window is no longer available.');
  }
  await chrome.windows.update(arrangement.popupWindowId, { focused: true });
  return true;
}

async function dispatchRecorderCommand(recorderTabId, action, payload) {
  const session = await verifiedRecorderSession(recorderTabId);
  if (!session) return false;
  const acknowledgment = await sendRecorderOperation(session, recorderRequestId(), action, payload);
  return acknowledgment.status === 'succeeded';
}

async function setSlideRecordingPhase(slideTabId, phase) {
  if (!Number.isInteger(slideTabId)) return false;
  const visiblePhase = phase === 'recording' || phase === 'paused' ? phase : 'idle';
  try {
    await chrome.tabs.sendMessage(slideTabId, {
      type: 'slide-recording-phase',
      phase: visiblePhase,
    }, { frameId: 0 });
    return true;
  } catch {
    return false;
  }
}

async function registerRecorder(sender, sessionId) {
  if (!isRecorderSender(sender) || typeof sessionId !== 'string' || sessionId.length < 8 || sessionId.length > 128) {
    throw new Error('Invalid recorder registration.');
  }
  const registry = await readRecorderSessions();
  const sessions = { ...registry.sessions };
  let selectedSessionId = registry.selectedSessionId;
  for (const [id, session] of Object.entries(sessions)) {
    if (session.tabId === sender.tab.id) {
      delete sessions[id];
      recordingPhaseUpdates.delete(id);
      if (selectedSessionId === id) selectedSessionId = sessionId;
    }
  }
  sessions[sessionId] = { tabId: sender.tab.id, sessionId, url: sender.tab.url };
  await saveRecorderSessions({ selectedSessionId, sessions });
  return { tabId: sender.tab.id, sessionId };
}

async function selectRecorderSession(tabId) {
  const registry = await readRecorderSessions();
  const session = Object.values(registry.sessions).find((item) => item.tabId === tabId);
  if (!session) throw new Error('The selected recorder has not registered yet. Refresh its page and try again.');
  await saveRecorderSessions({ ...registry, selectedSessionId: session.sessionId });
  return session;
}

async function verifiedRecorderSession(tabId) {
  const registry = await readRecorderSessions();
  const session = Object.values(registry.sessions).find((item) => item.tabId === tabId);
  if (!session) return null;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!isRecorderTab(tab) || tab.url !== session.url) return null;
  return session;
}

async function sendRecorderOperation(session, commandId, operation, payload) {
  try {
    const response = await chrome.tabs.sendMessage(session.tabId, {
      type: 'recorder-page-command', targetSessionId: session.sessionId,
      commandId, action: operation, ...(payload === undefined ? {} : { payload }),
    }, { frameId: 0 });
    if (response?.commandId !== commandId || !['succeeded', 'failed', 'rejected'].includes(response?.status)) {
      return { commandId, status: 'failed', operation, message: 'The recorder returned an invalid acknowledgment.' };
    }
    return response;
  } catch (error) {
    return { commandId, status: 'failed', operation, message: `The recorder did not acknowledge the command: ${chromeError(error, 'message delivery failed')}` };
  }
}

function commandAck(commandId, status, operation, message, state) {
  return { commandId, status, operation, message, ...(state ? { state } : {}) };
}

function captureGrantMessage(error) {
  const message = chromeError(error, 'Chrome refused page capture.');
  if (/not been invoked|activeTab permission/i.test(message)) {
    return 'Open the extension from the arranged page and select Start, or focus the arranged page and press Ctrl+Shift+Space. This shortcut starts and stops recording.';
  }
  return `Chrome could not capture the arranged page: ${message}`;
}

async function executeRemoteKey(message, sender) {
  const { commandId, key } = message;
  if (typeof commandId !== 'string' || commandId.length < 8 || commandId.length > 160 || !['1', '2', '3', '4', 'START_STOP', 'PAUSE_RESUME'].includes(key)) {
    return commandAck(String(commandId || ''), 'rejected', 'NONE', 'Invalid keyboard command.');
  }
  if (commandResults.has(commandId)) return commandResults.get(commandId);
  const work = (async () => {
    const arrangement = await readArrangement();
    const fromRecorder = isRecorderSender(sender);
    const fromArrangedPage = arrangement.status === 'arranged' && sender.tab?.id === arrangement.slideTabId && isEligibleTargetTab(sender.tab);
    if (!fromRecorder && !fromArrangedPage) return commandAck(commandId, 'rejected', 'NONE', 'Keyboard control is not enabled for this page.');
    const recorderTabId = fromRecorder ? sender.tab.id : arrangement.recorderTabId;
    const session = await verifiedRecorderSession(recorderTabId);
    if (!session) return commandAck(commandId, 'failed', 'NONE', 'The recorder is unavailable. Refresh the recorder page and try again.');

    if (/^[1-4]$/.test(key)) {
      const result = await sendRecorderOperation(session, commandId, 'SELECT_LAYOUT', { position: Number(key) });
      if (result.status !== 'succeeded' || !fromRecorder) return result;

      const presentation = await chrome.tabs.get(arrangement.slideTabId).catch(() => null);
      if (!isEligibleTargetTab(presentation) || !Number.isInteger(arrangement.popupWindowId) || presentation.windowId !== arrangement.popupWindowId) {
        return commandAck(commandId, 'failed', 'FOCUS_PRESENTATION', `Layout ${key} was selected, but the arranged presentation window is no longer available.`);
      }
      try {
        await chrome.windows.update(arrangement.popupWindowId, { focused: true });
      } catch (error) {
        return commandAck(commandId, 'failed', 'FOCUS_PRESENTATION', `Layout ${key} was selected, but Chrome could not focus the presentation: ${chromeError(error, 'window focus failed')}`);
      }
      return { ...result, message: `Layout ${key} selected and presentation focused.` };
    }

    const status = await sendRecorderOperation(session, `${commandId}:status`, 'GET_STATUS');
    if (status.status !== 'succeeded' || typeof status.state !== 'string') {
      return commandAck(commandId, 'failed', 'GET_STATUS', status.message || 'Could not reconcile recorder state.');
    }
    if (key === 'PAUSE_RESUME') {
      if (status.state === 'recording') return sendRecorderOperation(session, commandId, 'PAUSE');
      if (status.state === 'paused') return sendRecorderOperation(session, commandId, 'RESUME');
      return commandAck(commandId, 'rejected', 'PAUSE', 'Pause is available only after recording has started.', status.state);
    }

    if (status.state === 'recording' || status.state === 'paused') {
      return sendRecorderOperation(session, commandId, 'STOP');
    }
    if (!['idle', 'armed', 'error'].includes(status.state)) {
      return commandAck(commandId, 'rejected', 'START', 'The recorder is busy. Try again when preparation or saving finishes.', status.state);
    }
    const ownsArrangement = arrangement.status === 'arranged' && arrangement.recorderTabId === session.tabId && Number.isInteger(arrangement.slideTabId);
    let startPayload;
    if (!(status.state === 'armed' && status.pageCapture === true) && (fromArrangedPage || (fromRecorder && ownsArrangement))) {
      try {
        startPayload = await readRecordingViewport(session.tabId, arrangement.slideTabId);
      } catch (error) {
        return commandAck(commandId, 'failed', 'START', chromeError(error, 'Could not measure the arranged page.'), status.state);
      }
      const captures = await chrome.tabCapture.getCapturedTabs();
      const active = captures.some(({ tabId, status: captureStatus }) =>
        tabId === arrangement.slideTabId && (captureStatus === 'pending' || captureStatus === 'active'));
      if (!active) {
        let streamId;
        try {
          streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: arrangement.slideTabId, consumerTabId: session.tabId });
        } catch (error) {
          return commandAck(commandId, 'failed', 'START', captureGrantMessage(error), status.state);
        }
        if (!streamId) return commandAck(commandId, 'failed', 'START', 'Chrome did not create a capture stream for the arranged page.');
        const prepared = await sendRecorderOperation(session, `${commandId}:capture`, 'PREPARE_CAPTURE', { streamId, ...startPayload });
        if (prepared.status !== 'succeeded') return commandAck(commandId, prepared.status, 'START', prepared.message, prepared.state);
      }
    }
    return sendRecorderOperation(session, commandId, 'START', startPayload);
  })();
  commandResults.set(commandId, work);
  while (commandResults.size > COMMAND_RESULT_LIMIT) commandResults.delete(commandResults.keys().next().value);
  return work;
}

async function restoreArrangementTab(arrangement, { focus = true } = {}) {
  if (!Number.isInteger(arrangement.slideTabId)) return false;
  const target = await chrome.tabs.get(arrangement.slideTabId).catch(() => null);
  if (!target) return false;
  const destination = Number.isInteger(arrangement.originalWindowId)
    ? await chrome.windows.get(arrangement.originalWindowId, { populate: true }).catch(() => null)
    : null;
  if (destination) {
    const index = Math.min(arrangement.originalIndex ?? 0, Math.max(0, destination.tabs?.length ?? 0));
    await chrome.tabs.move(arrangement.slideTabId, { windowId: arrangement.originalWindowId, index });
    await chrome.windows.update(arrangement.originalWindowId, { state: 'normal', ...(focus ? { focused: true } : {}) }).catch(() => undefined);
  } else {
    const restored = await chrome.windows.create({ tabId: arrangement.slideTabId, type: 'normal', focused: focus });
    if (!restored?.id) throw new Error('Chrome could not create a window for the restored presentation tab.');
    await chrome.tabs.move(arrangement.slideTabId, { windowId: restored.id, index: 0 }).catch(() => undefined);
  }
  return true;
}

function sameArrangement(first, second) {
  return first.slideTabId === second.slideTabId && first.recorderTabId === second.recorderTabId &&
    first.popupWindowId === second.popupWindowId && first.status === second.status;
}

async function arrangeSlideshow({ recorderTabId, slideTabId, focus = true, geometryAction = 'prepare-view', requireOwnership = false, includeRecordingViewport = false }) {
  const before = await readArrangement();
  if (requireOwnership && (before.recorderTabId !== recorderTabId || before.slideTabId !== slideTabId || before.status !== 'arranged')) {
    throw new Error('This recorder page does not own the arranged page.');
  }
  const measurement = await readTargetBounds(recorderTabId, slideTabId, geometryAction, includeRecordingViewport);
  const current = await readArrangement();
  if (!sameArrangement(before, current)) throw new Error('The arrangement changed while the recorder was measuring. Try again.');
  if (measurement === null) return current;
  const { bounds, recordingViewport } = measurement;

  const recorderTab = await chrome.tabs.get(recorderTabId).catch(() => null);
  const currentTarget = await chrome.tabs.get(slideTabId).catch(() => null);
  if (!isRecorderTab(recorderTab) || !isEligibleTargetTab(currentTarget)) throw new Error('The recorder or selected presentation tab is no longer available for arrangement.');
  if (requireOwnership && (current.recorderTabId !== recorderTabId || current.slideTabId !== slideTabId || current.status !== 'arranged')) {
    throw new Error('This recorder page no longer owns the arranged page.');
  }
  const alreadyArranged = current.slideTabId === slideTabId && Number.isInteger(current.popupWindowId) && currentTarget.windowId === current.popupWindowId;
  if (alreadyArranged) {
    await chrome.windows.update(current.popupWindowId, { ...bounds, state: 'normal', ...(focus ? { focused: true } : {}) });
    const updated = await saveArrangement({
      ...current,
      recorderTabId: recorderTab.id,
      recorderWindowId: recorderTab.windowId,
      status: 'arranged',
      message: focus ? 'Page realigned and brought forward.' : 'Page realigned to the camera view.',
    });
    return recordingViewport ? { ...updated, recordingViewport } : updated;
  }

  const switching = Number.isInteger(current.slideTabId) && current.slideTabId !== slideTabId;
  if (switching) {
    await setSlideRecordingPhase(current.slideTabId, 'idle');
    await restoreArrangementTab(current, { focus: false });
    if (current.recorderTabId !== recorderTabId) await dispatchRecorderCommand(current.recorderTabId, 'exit-recording-view');
  }

  const targetTab = await chrome.tabs.get(slideTabId).catch(() => null);
  const latestRecorder = await chrome.tabs.get(recorderTabId).catch(() => null);
  if (!isRecorderTab(latestRecorder) || !isEligibleTargetTab(targetTab)) {
    if (switching) await saveArrangement({ ...current, status: 'orphaned', message: 'The previous page was restored; the replacement page is no longer eligible.' });
    throw new Error('The selected presentation tab is no longer available for arrangement.');
  }
  const originalWindowId = targetTab.windowId;
  const originalIndex = targetTab.index;
  try {
    const popup = await chrome.windows.create({ tabId: slideTabId, type: 'popup', ...bounds, focused: focus });
    if (!popup?.id) throw new Error('Chrome could not create a page window. Restore the tab and try again.');
    const updated = await saveArrangement({
      slideTabId,
      recorderTabId,
      recorderWindowId: latestRecorder.windowId,
      popupWindowId: popup.id,
      originalWindowId,
      originalIndex,
      status: 'arranged',
      message: 'Page arranged beside the camera.',
    });
    return recordingViewport ? { ...updated, recordingViewport } : updated;
  } catch (error) {
    if (switching) {
      await saveArrangement({ ...current, status: 'orphaned', message: 'The previous page was restored, but the replacement could not be arranged. Its restoration details were retained.' }).catch(() => undefined);
    }
    throw error;
  }
}

async function realignSlideshow(recorderTabId, { focus, geometryAction, includeRecordingViewport = false }) {
  const arrangement = await readArrangement();
  if (!Number.isInteger(arrangement.slideTabId) || arrangement.status !== 'arranged') throw new Error('There is no arranged page to realign.');
  if (Number.isInteger(recorderTabId) && arrangement.recorderTabId !== recorderTabId) throw new Error('This recorder page does not own the arranged page.');
  return arrangeSlideshow({
    recorderTabId: arrangement.recorderTabId,
    slideTabId: arrangement.slideTabId,
    focus,
    geometryAction,
    includeRecordingViewport,
    requireOwnership: true,
  });
}

async function restoreSlideshow() {
  const current = await readArrangement();
  if (!Number.isInteger(current.slideTabId)) return saveArrangement({ ...DEFAULT_ARRANGEMENT, message: 'There is no arranged page to restore.' });
  await setSlideRecordingPhase(current.slideTabId, 'idle');
  const restored = await restoreArrangementTab(current);
  await dispatchRecorderCommand(current.recorderTabId, 'exit-recording-view');
  return saveArrangement({ ...DEFAULT_ARRANGEMENT, message: restored ? 'Presentation tab returned to its original window.' : 'The presentation tab was already closed.' });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const work = (async () => {
    if (message?.type === 'recorder-register') return registerRecorder(sender, message.sessionId);
    if (message?.type === 'recorder-keyboard-enabled') {
      const arrangement = await readArrangement();
      if (isRecorderSender(sender)) return Boolean(await verifiedRecorderSession(sender.tab.id));
      return arrangement.status === 'arranged' && sender.tab?.id === arrangement.slideTabId && isEligibleTargetTab(sender.tab) &&
        Boolean(await verifiedRecorderSession(arrangement.recorderTabId));
    }
    if (message?.type === 'recorder-key-command') {
      const context = shortcutLogContext(message, sender, 'content-script');
      logShortcutReceived(context);
      return enqueueMutation(() => executeLoggedShortcut(message, sender, context));
    }
    if (message?.type === 'recorder-bridge') {
      if (!isRecorderSender(sender)) throw new Error('Only an allowed top-level Slide Camera Recorder page can control window placement.');
      if (message.action === 'get-workspace') {
        const workspace = await getWorkspace();
        return {
          ...workspace,
          currentRecorderTabId: sender.tab.id,
          ownsArrangement: workspace.arrangement.status === 'arranged' && workspace.arrangement.recorderTabId === sender.tab.id,
        };
      }
      if (message.action === 'arrange') return enqueueMutation(async () => {
        const recorderTabId = Number(message.payload?.recorderTabId ?? sender.tab.id);
        const recorder = await chrome.tabs.get(recorderTabId).catch(() => null);
        if (!isRecorderTab(recorder)) throw new Error('The selected recorder page is no longer available.');
        await selectRecorderSession(recorder.id);
        try {
          return await arrangeSlideshow({ recorderTabId: recorder.id, slideTabId: Number(message.payload?.slideTabId) });
        } catch (error) {
          await dispatchRecorderCommand(recorder.id, 'exit-recording-view');
          throw error;
        }
      });
      if (message.action === 'realign') return enqueueMutation(() => realignSlideshow(sender.tab.id, { focus: true, geometryAction: 'prepare-view' }));
      if (message.action === 'restore') return enqueueMutation(async () => {
        const arrangement = await readArrangement();
        if (arrangement.recorderTabId !== sender.tab.id) throw new Error('This recorder page does not own the arranged page.');
        return restoreSlideshow();
      });
      if (message.action === 'recording-viewport') {
        const arrangement = await readArrangement();
        if (arrangement.status !== 'arranged' || arrangement.recorderTabId !== sender.tab.id || !Number.isInteger(arrangement.slideTabId)) {
          throw new Error('This recorder page does not own an arranged presentation.');
        }
        return readRecordingViewport(sender.tab.id, arrangement.slideTabId);
      }
      if (message.action === 'focus-presentation') return focusArrangedPresentation(sender.tab.id);
      if (message.action === 'layout-changed') {
        return enqueueMutation(async () => {
          const arrangement = await readArrangement();
          if (arrangement.recorderTabId !== sender.tab.id || arrangement.status !== 'arranged') return arrangement;
          return realignSlideshow(sender.tab.id, {
            focus: message.payload?.focus === true,
            geometryAction: 'get-geometry',
            includeRecordingViewport: true,
          });
        });
      }
      if (message.action === 'recording-phase-changed') {
        return enqueueMutation(async () => {
          const phase = message.payload?.phase;
          const slideTabId = Number(message.payload?.slideTabId);
          const sequence = Number(message.payload?.sequence);
          if (!RECORDING_PHASES.has(phase)) throw new Error('The recorder sent an invalid recording phase.');
          if (!Number.isInteger(sequence) || sequence < 1) throw new Error('The recorder sent an invalid recording phase sequence.');
          const arrangement = await readArrangement();
          if (arrangement.status !== 'arranged' || arrangement.recorderTabId !== sender.tab.id || arrangement.slideTabId !== slideTabId) {
            return false;
          }
          const session = await verifiedRecorderSession(sender.tab.id);
          if (!session) return false;
          const previousSequence = recordingPhaseUpdates.get(session.sessionId) ?? 0;
          if (sequence <= previousSequence) return false;
          recordingPhaseUpdates.set(session.sessionId, sequence);
          return setSlideRecordingPhase(slideTabId, phase);
        });
      }
      throw new Error('Unknown recorder request.');
    }

    if (!isTrustedPopupSender(sender)) throw new Error('Only the extension popup can make this request.');
    if (message?.type === 'get-workspace') return getWorkspace();
    if (message?.type === 'extension-arrange') {
      return enqueueMutation(async () => {
        const recorder = await chrome.tabs.get(Number(message.recorderTabId)).catch(() => null);
        if (!isRecorderTab(recorder)) throw new Error('Open the published Slide Camera Recorder page or start it with the local launcher first.');
        await selectRecorderSession(recorder.id);
        try {
          return await arrangeSlideshow({ recorderTabId: recorder.id, slideTabId: Number(message.slideTabId) });
        } catch (error) {
          await dispatchRecorderCommand(recorder.id, 'exit-recording-view');
          throw error;
        }
      });
    }
    if (message?.type === 'extension-realign') return enqueueMutation(() => realignSlideshow(null, { focus: true, geometryAction: 'prepare-view' }));
    if (message?.type === 'extension-restore') return enqueueMutation(restoreSlideshow);
    throw new Error('Unknown extension request.');
  })();
  work.then((value) => sendResponse({ ok: true, value })).catch((error) => sendResponse({ ok: false, error: chromeError(error, 'The request failed.') }));
  return true;
});

chrome.commands.onCommand.addListener((command, activeTab) => {
  const key = RECORDING_COMMAND_KEYS[command];
  if (!key || !activeTab) return;
  const commandId = `chrome-command:${command}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  const message = { commandId, key };
  // Chrome command events provide the active tab rather than a normal message
  // sender. Preserve its URL so the same recorder-source validation used for
  // content-script commands can authorize the focused recorder tab.
  const sender = { tab: activeTab, frameId: 0, url: activeTab.url };
  const context = shortcutLogContext(message, sender, 'chrome-command', command);
  logShortcutReceived(context);
  return enqueueMutation(() => executeLoggedShortcut(message, sender, context)).catch(async (error) => {
    const arrangement = await readArrangement();
    await saveArrangement({ ...arrangement, message: chromeError(error, 'The recording shortcut failed.') }).catch(() => undefined);
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  return enqueueMutation(async () => {
    const registry = await readRecorderSessions();
    const sessions = Object.fromEntries(Object.entries(registry.sessions).filter(([, session]) => session.tabId !== tabId));
    await saveRecorderSessions({ selectedSessionId: sessions[registry.selectedSessionId] ? registry.selectedSessionId : null, sessions });
    const arrangement = await readArrangement();
    if (arrangement.slideTabId === tabId) {
      await dispatchRecorderCommand(arrangement.recorderTabId, 'exit-recording-view');
      await saveArrangement({ ...DEFAULT_ARRANGEMENT, message: 'The arranged presentation tab was closed.' });
    } else if (arrangement.recorderTabId === tabId) {
      await setSlideRecordingPhase(arrangement.slideTabId, 'idle');
      await saveArrangement({ ...arrangement, status: 'orphaned', message: 'The recorder tab closed. Restore the page from this popup.' });
    }
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) return enqueueMutation(async () => {
    const registry = await readRecorderSessions();
    const sessions = Object.fromEntries(Object.entries(registry.sessions).filter(([, session]) => session.tabId !== tabId || session.url === changeInfo.url));
    await saveRecorderSessions({ selectedSessionId: sessions[registry.selectedSessionId] ? registry.selectedSessionId : null, sessions });
    const arrangement = await readArrangement();
    if (arrangement.slideTabId === tabId && !isEligibleTargetTab({ id: tabId, url: changeInfo.url })) {
      await dispatchRecorderCommand(arrangement.recorderTabId, 'exit-recording-view');
      await saveArrangement({ ...arrangement, status: 'orphaned', message: 'The selected tab left the web. Restore it or choose another page.' });
    } else if (arrangement.recorderTabId === tabId && !isRecorderTab({ id: tabId, url: changeInfo.url })) {
      await setSlideRecordingPhase(arrangement.slideTabId, 'idle');
      await saveArrangement({ ...arrangement, status: 'orphaned', message: 'The recorder tab navigated away. Restore the page from this popup.' });
    }
  });
});

const realignTimers = new Map();
const restoreTimers = new Map();
async function restoreMinimizedPresentation(windowId) {
  const arrangement = await readArrangement();
  if (arrangement.status !== 'arranged' || arrangement.popupWindowId !== windowId) return;
  const popup = await chrome.windows.get(windowId).catch(() => null);
  if (popup?.state !== 'minimized') return;
  // Restore without requesting focus, so switching to another application stays possible.
  await chrome.windows.update(windowId, { state: 'normal' }).catch(() => undefined);
}
function schedulePresentationRestore(windowId) {
  clearTimeout(restoreTimers.get(windowId));
  restoreTimers.set(windowId, setTimeout(() => {
    restoreTimers.delete(windowId);
    void restoreMinimizedPresentation(windowId);
  }, 200));
}
chrome.windows.onFocusChanged.addListener((windowId) => {
  void readArrangement().then((arrangement) => {
    if (arrangement.status !== 'arranged') return;
    if (windowId === arrangement.popupWindowId) return;
    // Focus changes do not affect recording; check separately for minimization.
    schedulePresentationRestore(arrangement.popupWindowId);
  });
});
chrome.windows.onBoundsChanged.addListener((windowInfo) => {
  void readArrangement().then((arrangement) => {
    if (arrangement.status === 'arranged' && windowInfo.id === arrangement.popupWindowId) {
      if (windowInfo.state === 'minimized') schedulePresentationRestore(windowInfo.id);
      return;
    }
    if (arrangement.status !== 'arranged' || windowInfo.id !== arrangement.recorderWindowId) return;
    clearTimeout(realignTimers.get(windowInfo.id));
    realignTimers.set(windowInfo.id, setTimeout(() => {
      realignTimers.delete(windowInfo.id);
      void enqueueMutation(async () => {
        const latest = await readArrangement();
        if (latest.status !== 'arranged' || latest.recorderWindowId !== windowInfo.id) return;
        try { return await realignSlideshow(latest.recorderTabId, { focus: false, geometryAction: 'get-geometry' }); }
        catch (error) {
          const current = await readArrangement();
          if (current.slideTabId !== latest.slideTabId || current.status !== 'arranged') return current;
          const target = await chrome.tabs.get(latest.slideTabId).catch(() => null);
          await setSlideRecordingPhase(latest.slideTabId, 'idle');
          return saveArrangement({ ...latest, status: isEligibleTargetTab(target) ? 'error' : 'orphaned', message: chromeError(error, 'Could not realign the page.') });
        }
      });
    }, 250));
  });
});
