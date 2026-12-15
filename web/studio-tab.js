export const STUDIO_TAB_NAME = 'clipresponse-studio';
export const STUDIO_TAB_CHANNEL = 'clipresponse:studio-tab:v1';
export const STUDIO_LOCK_PREFIX = 'clipresponse:active-app:v1:';
export const STUDIO_LAUNCH_LOCK_PREFIX = 'clipresponse:studio-launch:v1:';

const cachedStudioTabs = new WeakMap();
const inFlightLaunches = new WeakMap();

function normalizeAccountId(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function normalizeStudioTarget(targetUrl, baseOrigin = globalThis.location?.origin || 'https://example.invalid') {
  if (!targetUrl) return null;
  try {
    const parsed = new URL(targetUrl, baseOrigin);
    if (parsed.origin !== baseOrigin) return null;
    const rawPath = parsed.pathname.replace(/\/+$/, '') || '/';
    if (rawPath !== '/studio' && rawPath !== '/student' && rawPath !== '/index.html') {
      return null;
    }
    const params = parsed.searchParams;
    const view = params.get('view') || (rawPath === '/student' ? 'participating' : '');
    const classId = params.get('class') || '';
    const unit = params.get('unit') || '';
    const unit_lesson = params.get('unit_lesson') || '';
    const assignment = params.get('assignment') || '';
    const library_entry = params.get('library_entry') || '';
    const library_type = params.get('library_type') || '';
    const library_workspace = params.get('library_workspace') || '';
    const library_node = params.get('library_node') || '';
    const explicitTab = params.get('tab') || '';
    const tab = explicitTab || (unit_lesson ? 'lessons' : assignment ? 'assignments' : '');
    const hasExplicitItem = Boolean(classId || unit || unit_lesson || assignment || library_entry || library_type || library_workspace || library_node || explicitTab);
    return {
      view,
      classId,
      unit,
      unit_lesson,
      assignment,
      library_entry,
      library_type,
      library_workspace,
      library_node,
      explicitTab,
      tab,
      hasExplicitItem
    };
  } catch {
    return null;
  }
}

export function isAllowedStudioTarget(targetUrl, baseOrigin = globalThis.location?.origin || 'https://example.invalid') {
  return normalizeStudioTarget(targetUrl, baseOrigin) !== null;
}

export function isSameStudioTarget(currentHref, targetUrl, baseOrigin = globalThis.location?.origin || 'https://example.invalid') {
  const current = normalizeStudioTarget(currentHref, baseOrigin);
  const target = normalizeStudioTarget(targetUrl, baseOrigin);
  if (!current || !target) return false;
  if (current.view !== target.view) return false;
  if (target.library_entry || current.library_entry) {
    return (
      current.library_entry === target.library_entry &&
      current.library_type === target.library_type &&
      current.library_workspace === target.library_workspace &&
      current.library_node === target.library_node
    );
  }
  if (target.unit_lesson || target.assignment || target.explicitTab) {
    return (
      current.tab === target.tab &&
      current.classId === target.classId &&
      current.unit === target.unit &&
      current.unit_lesson === target.unit_lesson &&
      current.assignment === target.assignment
    );
  }
  if (target.classId && target.unit) {
    return current.classId === target.classId && current.unit === target.unit;
  }
  if (target.classId) {
    return current.classId === target.classId;
  }
  return !current.hasExplicitItem;
}

function matchesPreservedStudioTarget(currentHref, targetUrl, baseOrigin = globalThis.location?.origin || 'https://example.invalid') {
  const current = normalizeStudioTarget(currentHref, baseOrigin);
  const target = normalizeStudioTarget(targetUrl, baseOrigin);
  if (!current || !target || target.hasExplicitItem) return false;
  return !target.view || !current.view || current.view === target.view;
}

function isEmbeddedResponseLibraryUrl(href, baseOrigin) {
  if (!href) return false;
  try {
    const parsed = new URL(href, baseOrigin);
    const rawPath = parsed.pathname.replace(/\/+$/, '') || '/';
    return parsed.origin === baseOrigin && rawPath === '/library' && parsed.searchParams.get('type') === 'response';
  } catch {
    return false;
  }
}

export function claimStudioWindowName(win = globalThis.window) {
  if (!win) return;
  try {
    win.name = STUDIO_TAB_NAME;
  } catch {}
}

export function releaseStudioWindowName(win = globalThis.window) {
  if (!win) return;
  try {
    if (win.name === STUDIO_TAB_NAME) win.name = '';
  } catch {}
}

function getCachedStudioTab(win) {
  const cached = cachedStudioTabs.get(win) || null;
  if (!cached) return null;
  try {
    if (cached.closed) {
      cachedStudioTabs.delete(win);
      return null;
    }
    const baseOrigin = win.location?.origin || 'https://example.invalid';
    const href = cached.location?.href || '';
    if (
      href &&
      href !== 'about:blank' &&
      !isAllowedStudioTarget(href, baseOrigin) &&
      !isEmbeddedResponseLibraryUrl(href, baseOrigin)
    ) {
      cachedStudioTabs.delete(win);
      return null;
    }
  } catch {
    cachedStudioTabs.delete(win);
    return null;
  }
  return cached;
}

function isTabFocusCorroborated(tab, callerWin) {
  try {
    if (typeof tab.document?.hasFocus === 'function') {
      return Boolean(tab.document.hasFocus());
    }
    if (typeof tab.document?.visibilityState === 'string' && typeof callerWin?.document?.visibilityState === 'string') {
      return tab.document.visibilityState === 'visible' && callerWin.document.visibilityState === 'hidden';
    }
    if (typeof callerWin?.document?.hasFocus === 'function') {
      return !callerWin.document.hasFocus();
    }
  } catch {}
  return false;
}

function focusCachedStudioTab(win) {
  const cached = getCachedStudioTab(win);
  if (!cached) return false;
  try {
    cached.focus?.();
  } catch {
    return false;
  }
  return isTabFocusCorroborated(cached, win);
}

async function queryStudioLocks({
  locks = globalThis.navigator?.locks,
  accountId = null,
  lockPrefix = STUDIO_LOCK_PREFIX,
  launchLockPrefix = STUDIO_LAUNCH_LOCK_PREFIX
} = {}) {
  const normalizedId = normalizeAccountId(accountId);
  if (!normalizedId || typeof locks?.query !== 'function') {
    return {active: null, launching: null};
  }
  try {
    const state = await locks.query();
    const held = Array.isArray(state?.held) ? state.held : [];
    const encoded = encodeURIComponent(normalizedId);
    const activeName = lockPrefix + encoded;
    const launchName = launchLockPrefix + encoded;
    return {
      active: held.some(entry => entry?.name === activeName),
      launching: held.some(entry => entry?.name === launchName)
    };
  } catch {
    return {active: null, launching: null};
  }
}

export async function hasActiveStudioLock({
  locks = globalThis.navigator?.locks,
  accountId = null,
  lockPrefix = STUDIO_LOCK_PREFIX
} = {}) {
  const {active} = await queryStudioLocks({locks, accountId, lockPrefix});
  return active;
}

export function listenForStudioTabRequests({
  win = globalThis.window,
  BroadcastChannelImpl = globalThis.BroadcastChannel,
  channelName = STUDIO_TAB_CHANNEL,
  canNavigate = () => true,
  getAccountId = () => null,
  isActiveOwner = () => true,
  getCurrentHref = null
} = {}) {
  const activeOwner = () => (typeof isActiveOwner === 'function' ? isActiveOwner() !== false : true);
  if (activeOwner()) {
    claimStudioWindowName(win);
  }
  if (!win || typeof BroadcastChannelImpl !== 'function') {
    return {
      close() {
        releaseStudioWindowName(win);
      }
    };
  }
  let channel = null;
  try {
    channel = new BroadcastChannelImpl(channelName);
    channel.unref?.();
  } catch {
    return {
      close() {
        releaseStudioWindowName(win);
      }
    };
  }
  const onMessage = event => {
    const data = event?.data;
    if (!data || data.type !== 'studio-open-request' || !data.requestId || !data.url) return;
    if (!activeOwner()) return;
    const requestedAccount = normalizeAccountId(data.accountId);
    const currentAccount = normalizeAccountId(typeof getAccountId === 'function' ? getAccountId() : null);
    if (!requestedAccount || !currentAccount || requestedAccount !== currentAccount) return;
    const baseOrigin = win.location?.origin || 'https://example.invalid';
    if (!isAllowedStudioTarget(data.url, baseOrigin)) return;
    const currentHref = (typeof getCurrentHref === 'function' ? getCurrentHref() : '') || win.location?.href || '';
    const sameTarget = isSameStudioTarget(currentHref, data.url, baseOrigin);
    const preserveMatch = Boolean(data.preserveTarget) && matchesPreservedStudioTarget(currentHref, data.url, baseOrigin);
    if (data.checkOnly === true) {
      const blocked = !(sameTarget || preserveMatch) && typeof canNavigate === 'function' && canNavigate() === false;
      const status = (sameTarget || preserveMatch) ? 'focused' : (blocked ? 'busy' : 'ready');
      try {
        channel.postMessage({
          type: 'studio-open-ack',
          requestId: data.requestId,
          status,
          sameTarget: Boolean(sameTarget || preserveMatch),
          focused: false
        });
      } catch {}
      return;
    }
    if (sameTarget || preserveMatch) {
      try {
        win.focus?.();
      } catch {}
      let focused = false;
      try {
        focused = Boolean(win.document?.hasFocus?.());
      } catch {}
      try {
        channel.postMessage({type: 'studio-open-ack', requestId: data.requestId, status: 'focused', sameTarget: true, focused});
      } catch {}
      return;
    }
    if (typeof canNavigate === 'function' && canNavigate() === false) {
      try {
        channel.postMessage({type: 'studio-open-ack', requestId: data.requestId, status: 'busy', sameTarget: false, focused: false});
      } catch {}
      return;
    }
    try {
      if (typeof win.location?.assign !== 'function') throw new Error('Navigation unavailable.');
      win.location.assign(data.url);
    } catch {
      try {
        channel.postMessage({type: 'studio-open-ack', requestId: data.requestId, status: 'error', sameTarget: false, focused: false});
      } catch {}
      return;
    }
    try {
      win.focus?.();
    } catch {}
    let focused = false;
    try {
      focused = Boolean(win.document?.hasFocus?.());
    } catch { /* Continue if this optional browser operation is unavailable. */ }
    try {
      channel.postMessage({type: 'studio-open-ack', requestId: data.requestId, status: 'navigated', sameTarget: false, focused});
    } catch { /* Continue if this optional browser operation is unavailable. */ }
  };
  const close = () => {
    if (channel) {
      const active = channel;
      channel = null;
      try {
        if (typeof active.removeEventListener === 'function') {
          active.removeEventListener('message', onMessage);
        } else if (active.onmessage === onMessage) {
          active.onmessage = null;
        }
        active.close?.();
      } catch { /* Continue if this optional browser operation is unavailable. */ }
    }
    releaseStudioWindowName(win);
  };
  if (typeof channel.addEventListener === 'function') {
    channel.addEventListener('message', onMessage);
  } else {
    channel.onmessage = onMessage;
  }
  win.addEventListener?.('pagehide', close, {once: true});
  if (activeOwner()) {
    const readyAccount = normalizeAccountId(typeof getAccountId === 'function' ? getAccountId() : null);
    if (readyAccount) {
      try {
        channel.postMessage({type: 'studio-ready', accountId: readyAccount});
      } catch { /* Continue if this optional browser operation is unavailable. */ }
    }
  }
  return {close};
}

function requestExistingStudioTab(url, {
  BroadcastChannelImpl = globalThis.BroadcastChannel,
  channelName = STUDIO_TAB_CHANNEL,
  accountId = null,
  timeoutMs = 800,
  preserveTarget = false,
  checkOnly = false
} = {}) {
  const normalizedAccount = normalizeAccountId(accountId);
  if (!normalizedAccount || typeof BroadcastChannelImpl !== 'function') return Promise.resolve(null);
  return new Promise(resolve => {
    let channel = null;
    let settled = false;
    let timer = null;
    const requestId = typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const finish = result => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      if (channel) {
        try {
          if (typeof channel.removeEventListener === 'function') {
            channel.removeEventListener('message', onMessage);
          } else if (channel.onmessage === onMessage) {
            channel.onmessage = null;
          }
          channel.close?.();
        } catch { /* Continue if this optional browser operation is unavailable. */ }
      }
      resolve(result);
    };
    const onMessage = event => {
      const data = event?.data;
      if (!data || data.type !== 'studio-open-ack' || data.requestId !== requestId) return;
      finish({
        status: data.status || 'navigated',
        sameTarget: Boolean(data.sameTarget),
        focused: Boolean(data.focused)
      });
    };
    try {
      channel = new BroadcastChannelImpl(channelName);
      channel.unref?.();
      if (typeof channel.addEventListener === 'function') {
        channel.addEventListener('message', onMessage);
      } else {
        channel.onmessage = onMessage;
      }
      timer = setTimeout(() => finish(null), Math.max(0, timeoutMs));
      channel.postMessage({
        type: 'studio-open-request',
        requestId,
        url,
        accountId: normalizedAccount,
        preserveTarget: Boolean(preserveTarget),
        checkOnly: Boolean(checkOnly)
      });
    } catch {
      finish(null);
    }
  });
}

function waitForStudioReady({
  win = null,
  BroadcastChannelImpl = globalThis.BroadcastChannel,
  channelName = STUDIO_TAB_CHANNEL,
  accountId = null,
  locks = null,
  lockPrefix = STUDIO_LOCK_PREFIX,
  timeoutMs = 1500,
  unrefTimer = false
} = {}) {
  const normalizedAccount = normalizeAccountId(accountId);
  if (timeoutMs <= 0) return Promise.resolve('timeout');
  return new Promise(resolve => {
    let channel = null;
    let settled = false;
    let timer = null;
    const onPageHide = () => finish('aborted');
    const finish = reason => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      try {
        win?.removeEventListener?.('pagehide', onPageHide);
      } catch { /* Continue if this optional browser operation is unavailable. */ }
      if (channel) {
        try {
          if (typeof channel.removeEventListener === 'function') {
            channel.removeEventListener('message', onMessage);
          } else if (channel.onmessage === onMessage) {
            channel.onmessage = null;
          }
          channel.close?.();
        } catch { /* Continue if this optional browser operation is unavailable. */ }
      }
      resolve(reason);
    };
    const onMessage = event => {
      const data = event?.data;
      if (!data || !normalizedAccount) return;
      if (normalizeAccountId(data.accountId) !== normalizedAccount) return;
      if (data.type === 'studio-ready') finish('ready');
      else if (data.type === 'studio-launch-aborted') finish('aborted');
    };
    try {
      win?.addEventListener?.('pagehide', onPageHide, {once: true});
      if (typeof BroadcastChannelImpl === 'function') {
        channel = new BroadcastChannelImpl(channelName);
        channel.unref?.();
        if (typeof channel.addEventListener === 'function') {
          channel.addEventListener('message', onMessage);
        } else {
          channel.onmessage = onMessage;
        }
      }
      if (locks && normalizedAccount) {
        void hasActiveStudioLock({locks, accountId: normalizedAccount, lockPrefix}).then(active => {
          if (active === true) finish('ready');
        });
      }
      timer = setTimeout(() => finish('timeout'), Math.max(0, timeoutMs));
      if (unrefTimer) timer.unref?.();
    } catch {
      finish('timeout');
    }
  });
}

function notifyLaunchAborted({
  BroadcastChannelImpl = globalThis.BroadcastChannel,
  channelName = STUDIO_TAB_CHANNEL,
  accountId = null
} = {}) {
  const normalizedAccount = normalizeAccountId(accountId);
  if (!normalizedAccount || typeof BroadcastChannelImpl !== 'function') return;
  try {
    const channel = new BroadcastChannelImpl(channelName);
    channel.unref?.();
    channel.postMessage({type: 'studio-launch-aborted', accountId: normalizedAccount});
    channel.close?.();
  } catch { /* Continue if this optional browser operation is unavailable. */ }
}

function openNamedStudioWindow(url, {win, name, preserveTarget = false, allowSameTabFallback = false, onStatus = null}) {
  const baseOrigin = win.location?.origin || 'https://example.invalid';
  const baseHref = win.location?.href || baseOrigin;
  if (!isAllowedStudioTarget(url, baseOrigin)) return null;
  const targetHref = new URL(url, baseHref).href;
  const tab = typeof win.open === 'function' ? win.open('', name) : null;
  if (!tab) {
    if (allowSameTabFallback) {
      win.location?.assign?.(url);
      return null;
    }
    onStatus?.('Your browser blocked opening Studio in a new tab. Allow pop-ups for this site and try again.', {
      status: 'popup-blocked',
      isError: true,
      focused: false,
      sameTarget: false,
      url
    });
    return null;
  }
  cachedStudioTabs.set(win, tab);
  let currentHref = '';
  try {
    currentHref = tab.location?.href || '';
  } catch {
    currentHref = '';
  }
  const shouldReuseCurrent =
    isSameStudioTarget(currentHref, targetHref, baseOrigin) ||
    (preserveTarget && matchesPreservedStudioTarget(currentHref, targetHref, baseOrigin));
  if (!shouldReuseCurrent) {
    try {
      if (currentHref === 'about:blank' && typeof tab.location?.replace === 'function') {
        tab.location.replace(url);
      } else if (typeof tab.location?.assign === 'function') {
        tab.location.assign(url);
      } else {
        win.open(url, name);
      }
    } catch {
      win.open(url, name);
    }
  }
  try {
    tab.focus?.();
  } catch { /* Continue if this optional browser operation is unavailable. */ }
  return tab;
}

function handleHandoffOutcome({win, ack, onStatus}) {
  const cachedFocused = focusCachedStudioTab(win);
  const focused = Boolean(ack?.focused || cachedFocused);
  if (ack?.status === 'busy') {
    onStatus?.('Studio is already open with unsaved work. Switch to your Studio tab before opening another item.', {
      status: 'busy',
      isError: true,
      focused,
      sameTarget: false
    });
  } else if (ack?.status === 'error') {
    onStatus?.('Could not navigate your existing Studio tab. Switch to the Studio tab and try again.', {
      status: 'error',
      isError: true,
      focused,
      sameTarget: false
    });
  } else if (ack) {
    if (!focused) {
      const sameTarget = Boolean(ack.sameTarget);
      onStatus?.(
        sameTarget
          ? 'Your existing Studio tab is already showing this item. Switch to the Studio tab to continue.'
          : 'Opened in your existing Studio tab. Switch to the Studio tab to continue.',
        {
          status: ack.status,
          isError: false,
          focused: false,
          sameTarget
        }
      );
    }
  } else {
    onStatus?.('Studio is already open in another tab. Switch to your existing Studio tab to continue.', {
      status: 'locked',
      isError: true,
      focused: false,
      sameTarget: false
    });
  }
  return getCachedStudioTab(win);
}

async function runOpenStudioTab(url, {
  win = globalThis.window,
  name = STUDIO_TAB_NAME,
  locks = globalThis.navigator?.locks,
  BroadcastChannelImpl = globalThis.BroadcastChannel,
  channelName = STUDIO_TAB_CHANNEL,
  accountId = null,
  lockPrefix = STUDIO_LOCK_PREFIX,
  launchLockPrefix = STUDIO_LAUNCH_LOCK_PREFIX,
  timeoutMs = 800,
  launchHoldMs = 1500,
  preserveTarget = false,
  allowSameTabFallback = false,
  onStatus = null
} = {}) {
  const baseOrigin = win?.location?.origin || 'https://example.invalid';
  if (!url || !win || !isAllowedStudioTarget(url, baseOrigin)) return null;
  const normalizedAccount = normalizeAccountId(accountId);
  const {active: lockHeld, launching: launchHeld} = await queryStudioLocks({
    locks,
    accountId: normalizedAccount,
    lockPrefix,
    launchLockPrefix
  });
  if (lockHeld === true) {
    const ack = await requestExistingStudioTab(url, {
      BroadcastChannelImpl,
      channelName,
      accountId: normalizedAccount,
      timeoutMs,
      preserveTarget
    });
    return handleHandoffOutcome({win, ack, onStatus});
  }
  if (lockHeld === null && normalizedAccount && typeof BroadcastChannelImpl === 'function') {
    const ack = await requestExistingStudioTab(url, {
      BroadcastChannelImpl,
      channelName,
      accountId: normalizedAccount,
      timeoutMs,
      preserveTarget
    });
    if (ack) {
      return handleHandoffOutcome({win, ack, onStatus});
    }
  }
  if (launchHeld === true && normalizedAccount) {
    const readyReason = await waitForStudioReady({
      BroadcastChannelImpl,
      channelName,
      accountId: normalizedAccount,
      locks,
      lockPrefix,
      timeoutMs: launchHoldMs
    });
    if (readyReason !== 'aborted') {
      const ack = await requestExistingStudioTab(url, {
        BroadcastChannelImpl,
        channelName,
        accountId: normalizedAccount,
        timeoutMs,
        preserveTarget
      });
      return handleHandoffOutcome({win, ack, onStatus});
    }
    const afterAbort = await hasActiveStudioLock({locks, accountId: normalizedAccount, lockPrefix});
    if (afterAbort === true) {
      const ack = await requestExistingStudioTab(url, {
        BroadcastChannelImpl,
        channelName,
        accountId: normalizedAccount,
        timeoutMs,
        preserveTarget
      });
      return handleHandoffOutcome({win, ack, onStatus});
    }
  }
  if (normalizedAccount && typeof locks?.request === 'function') {
    return new Promise((resolve, reject) => {
      let settled = false;
      const resolveOnce = value => {
        if (!settled) {
          settled = true;
          resolve(value);
        }
      };
      Promise.resolve()
        .then(() =>
          locks.request(
            launchLockPrefix + encodeURIComponent(normalizedAccount),
            {mode: 'exclusive', ifAvailable: true},
            async lock => {
              if (!lock) {
                const readyReason = await waitForStudioReady({
                  BroadcastChannelImpl,
                  channelName,
                  accountId: normalizedAccount,
                  locks,
                  lockPrefix,
                  timeoutMs: launchHoldMs
                });
                if (readyReason === 'aborted') {
                  const activeAfterAbort = await hasActiveStudioLock({
                    locks,
                    accountId: normalizedAccount,
                    lockPrefix
                  });
                  if (activeAfterAbort !== true) {
                    resolveOnce(openNamedStudioWindow(url, {win, name, preserveTarget, allowSameTabFallback, onStatus}));
                    return;
                  }
                }
                const ack = await requestExistingStudioTab(url, {
                  BroadcastChannelImpl,
                  channelName,
                  accountId: normalizedAccount,
                  timeoutMs,
                  preserveTarget
                });
                resolveOnce(handleHandoffOutcome({win, ack, onStatus}));
                return;
              }
              const activeNow = await hasActiveStudioLock({
                locks,
                accountId: normalizedAccount,
                lockPrefix
              });
              if (activeNow === true) {
                const ack = await requestExistingStudioTab(url, {
                  BroadcastChannelImpl,
                  channelName,
                  accountId: normalizedAccount,
                  timeoutMs,
                  preserveTarget
                });
                resolveOnce(handleHandoffOutcome({win, ack, onStatus}));
                return;
              }
              const tab = openNamedStudioWindow(url, {win, name, preserveTarget, allowSameTabFallback, onStatus});
              resolveOnce(tab);
              if (!tab) {
                notifyLaunchAborted({BroadcastChannelImpl, channelName, accountId: normalizedAccount});
                return;
              }
              await waitForStudioReady({
                win,
                BroadcastChannelImpl,
                channelName,
                accountId: normalizedAccount,
                timeoutMs: launchHoldMs,
                unrefTimer: true
              });
            }
          )
        )
        .catch(error => {
          if (!settled) reject(error);
        });
    });
  }
  return openNamedStudioWindow(url, {win, name, preserveTarget, allowSameTabFallback, onStatus});
}

export async function openStudioTab(url, options = {}) {
  const win = options?.win ?? globalThis.window;
  if (!url || !win) return null;
  const previous = inFlightLaunches.get(win);
  const current = (previous ? previous.catch(() => null) : Promise.resolve())
    .then(() => runOpenStudioTab(url, options));
  inFlightLaunches.set(win, current);
  try {
    return await current;
  } finally {
    if (inFlightLaunches.get(win) === current) inFlightLaunches.delete(win);
  }
}

export async function canNavigateExistingStudioTab(url, {
  win = globalThis.window,
  locks = globalThis.navigator?.locks,
  BroadcastChannelImpl = globalThis.BroadcastChannel,
  channelName = STUDIO_TAB_CHANNEL,
  accountId = null,
  lockPrefix = STUDIO_LOCK_PREFIX,
  launchLockPrefix = STUDIO_LAUNCH_LOCK_PREFIX,
  timeoutMs = 800,
  launchHoldMs = 1500,
  preserveTarget = false,
  onStatus = null
} = {}) {
  const baseOrigin = win?.location?.origin || 'https://example.invalid';
  if (!url || !win || !isAllowedStudioTarget(url, baseOrigin)) return false;
  const normalizedAccount = normalizeAccountId(accountId);
  if (!normalizedAccount) return true;
  let {active: lockHeld, launching: launchHeld} = await queryStudioLocks({
    locks,
    accountId: normalizedAccount,
    lockPrefix,
    launchLockPrefix
  });
  if (lockHeld === false && launchHeld === true) {
    const readyReason = await waitForStudioReady({
      BroadcastChannelImpl,
      channelName,
      accountId: normalizedAccount,
      locks,
      lockPrefix,
      timeoutMs: launchHoldMs
    });
    if (readyReason !== 'aborted') {
      ({active: lockHeld} = await queryStudioLocks({
        locks,
        accountId: normalizedAccount,
        lockPrefix,
        launchLockPrefix
      }));
    }
  }
  if (lockHeld === false) return true;
  const ack = (lockHeld === true || typeof BroadcastChannelImpl === 'function')
    ? await requestExistingStudioTab(url, {
      BroadcastChannelImpl,
      channelName,
      accountId: normalizedAccount,
      timeoutMs,
      preserveTarget,
      checkOnly: true
    })
    : null;
  if (ack?.status === 'busy') {
    const focused = focusCachedStudioTab(win);
    onStatus?.('Studio is already open with unsaved work. Switch to your Studio tab before opening another item.', {
      status: 'busy',
      isError: true,
      focused,
      sameTarget: false
    });
    return false;
  }
  if (lockHeld === true && !ack) {
    const focused = focusCachedStudioTab(win);
    onStatus?.('Studio is already open in another tab. Switch to your existing Studio tab to continue.', {
      status: 'locked',
      isError: true,
      focused,
      sameTarget: false
    });
    return false;
  }
  return true;
}

export function bindStudioLink(element, {
  url = null,
  getUrl = null,
  win = null,
  preserveTarget = false,
  allowSameTabFallback = false,
  accountId = null,
  getAccountId = null,
  onStatus = null,
  locks,
  BroadcastChannelImpl,
  channelName,
  lockPrefix,
  launchLockPrefix,
  timeoutMs,
  launchHoldMs
} = {}) {
  if (!element || typeof element.addEventListener !== 'function') return () => {};
  const onClick = event => {
    if (!event || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    const targetAttr = (element.getAttribute?.('target') || element.target || '').trim().toLowerCase();
    if (targetAttr && targetAttr !== '_self') return;
    const activeWin = win ?? element.ownerDocument?.defaultView ?? globalThis.window;
    const baseOrigin = activeWin?.location?.origin || 'https://example.invalid';
    const resolvedUrl = typeof getUrl === 'function'
      ? getUrl(element)
      : (url ?? (element.getAttribute?.('href') || element.href || ''));
    if (!resolvedUrl || !activeWin || !isAllowedStudioTarget(resolvedUrl, baseOrigin)) return;
    event.preventDefault();
    const activeAccount = typeof getAccountId === 'function' ? getAccountId(element) : accountId;
    const openOptions = {
      win: activeWin,
      accountId: activeAccount,
      preserveTarget,
      allowSameTabFallback,
      onStatus
    };
    if (locks !== undefined) openOptions.locks = locks;
    if (BroadcastChannelImpl !== undefined) openOptions.BroadcastChannelImpl = BroadcastChannelImpl;
    if (channelName !== undefined) openOptions.channelName = channelName;
    if (lockPrefix !== undefined) openOptions.lockPrefix = lockPrefix;
    if (launchLockPrefix !== undefined) openOptions.launchLockPrefix = launchLockPrefix;
    if (timeoutMs !== undefined) openOptions.timeoutMs = timeoutMs;
    if (launchHoldMs !== undefined) openOptions.launchHoldMs = launchHoldMs;
    void openStudioTab(resolvedUrl, openOptions).catch(error => {
      onStatus?.(error?.message || 'Could not open Studio.', {
        status: 'error',
        isError: true,
        focused: false,
        sameTarget: false
      });
    });
  };
  element.addEventListener('click', onClick);
  return () => {
    element.removeEventListener?.('click', onClick);
  };
}

