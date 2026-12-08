export const STUDIO_TAB_NAME = 'clipresponse-studio';
export const STUDIO_TAB_CHANNEL = 'clipresponse:studio-tab:v1';
export const STUDIO_LOCK_PREFIX = 'clipresponse:active-app:v1:';

const STUDIO_IDENTITY_PARAMS = [
  'view',
  'tab',
  'class',
  'unit',
  'unit_lesson',
  'assignment',
  'library_entry',
  'library_type'
];

const cachedStudioTabs = new WeakMap();

export function isSameStudioTarget(currentHref, targetUrl, baseOrigin = globalThis.location?.origin || 'https://example.invalid') {
  if (!currentHref || !targetUrl) return false;
  try {
    const current = new URL(currentHref, baseOrigin);
    const target = new URL(targetUrl, baseOrigin);
    if (current.origin !== target.origin || current.pathname !== '/studio' || target.pathname !== '/studio') {
      return false;
    }
    return STUDIO_IDENTITY_PARAMS.every(key => (current.searchParams.get(key) || '') === (target.searchParams.get(key) || ''));
  } catch {
    return false;
  }
}

function isAllowedStudioTarget(targetUrl, baseOrigin) {
  try {
    const target = new URL(targetUrl, baseOrigin);
    return target.origin === baseOrigin && target.pathname === '/studio';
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

function getCachedStudioTab(win) {
  const cached = cachedStudioTabs.get(win) || null;
  if (!cached) return null;
  try {
    if (cached.closed) {
      cachedStudioTabs.delete(win);
      return null;
    }
  } catch {
    cachedStudioTabs.delete(win);
    return null;
  }
  return cached;
}

function focusCachedStudioTab(win) {
  const cached = getCachedStudioTab(win);
  if (!cached) return false;
  try {
    cached.focus?.();
    return true;
  } catch {
    return false;
  }
}

export async function hasActiveStudioLock({
  locks = globalThis.navigator?.locks,
  accountId = null,
  lockPrefix = STUDIO_LOCK_PREFIX
} = {}) {
  if (typeof locks?.query !== 'function') return null;
  try {
    const state = await locks.query();
    const held = Array.isArray(state?.held) ? state.held : [];
    const normalizedId = accountId === null || accountId === undefined ? '' : String(accountId).trim();
    if (normalizedId) {
      const exactName = lockPrefix + encodeURIComponent(normalizedId);
      return held.some(entry => entry?.name === exactName);
    }
    return held.some(entry => typeof entry?.name === 'string' && entry.name.startsWith(lockPrefix));
  } catch {
    return null;
  }
}

export function listenForStudioTabRequests({
  win = globalThis.window,
  BroadcastChannelImpl = globalThis.BroadcastChannel,
  channelName = STUDIO_TAB_CHANNEL,
  canNavigate = () => true,
  getAccountId = () => null
} = {}) {
  claimStudioWindowName(win);
  if (!win || typeof BroadcastChannelImpl !== 'function') {
    return {close() {}};
  }
  let channel = null;
  try {
    channel = new BroadcastChannelImpl(channelName);
    channel.unref?.();
  } catch {
    return {close() {}};
  }
  const onMessage = event => {
    const data = event?.data;
    if (!data || data.type !== 'studio-open-request' || !data.requestId || !data.url) return;
    const requestedAccount = data.accountId === null || data.accountId === undefined ? '' : String(data.accountId).trim();
    const currentAccountRaw = typeof getAccountId === 'function' ? getAccountId() : null;
    const currentAccount = currentAccountRaw === null || currentAccountRaw === undefined ? '' : String(currentAccountRaw).trim();
    if (requestedAccount && currentAccount && requestedAccount !== currentAccount) return;
    const baseOrigin = win.location?.origin || 'https://example.invalid';
    if (!isAllowedStudioTarget(data.url, baseOrigin)) return;
    const currentHref = win.location?.href || '';
    const sameTarget = isSameStudioTarget(currentHref, data.url, baseOrigin);
    if (sameTarget) {
      try {
        channel.postMessage({type: 'studio-open-ack', requestId: data.requestId, status: 'focused', sameTarget: true});
      } catch {}
      try {
        win.focus?.();
      } catch {}
      return;
    }
    if (typeof canNavigate === 'function' && canNavigate() === false) {
      try {
        channel.postMessage({type: 'studio-open-ack', requestId: data.requestId, status: 'busy', sameTarget: false});
      } catch {}
      return;
    }
    try {
      channel.postMessage({type: 'studio-open-ack', requestId: data.requestId, status: 'navigated', sameTarget: false});
    } catch {}
    try {
      win.location?.assign?.(data.url);
    } catch {}
    try {
      win.focus?.();
    } catch {}
  };
  const close = () => {
    if (!channel) return;
    const active = channel;
    channel = null;
    try {
      if (typeof active.removeEventListener === 'function') {
        active.removeEventListener('message', onMessage);
      } else if (active.onmessage === onMessage) {
        active.onmessage = null;
      }
      active.close?.();
    } catch {}
  };
  if (typeof channel.addEventListener === 'function') {
    channel.addEventListener('message', onMessage);
  } else {
    channel.onmessage = onMessage;
  }
  win.addEventListener?.('pagehide', close, {once: true});
  return {close};
}

function requestExistingStudioTab(url, {
  BroadcastChannelImpl = globalThis.BroadcastChannel,
  channelName = STUDIO_TAB_CHANNEL,
  accountId = null,
  timeoutMs = 250
} = {}) {
  if (typeof BroadcastChannelImpl !== 'function') return Promise.resolve(null);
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
        } catch {}
      }
      resolve(result);
    };
    const onMessage = event => {
      const data = event?.data;
      if (!data || data.type !== 'studio-open-ack' || data.requestId !== requestId) return;
      finish({status: data.status || 'navigated', sameTarget: Boolean(data.sameTarget)});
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
        accountId: accountId === null || accountId === undefined ? null : String(accountId).trim() || null
      });
    } catch {
      finish(null);
    }
  });
}

function openNamedStudioWindow(url, {win, name}) {
  const baseHref = win.location?.href || 'https://example.invalid';
  const targetHref = new URL(url, baseHref).href;
  const tab = typeof win.open === 'function' ? win.open('', name) : null;
  if (!tab) {
    win.location?.assign?.(url);
    return null;
  }
  cachedStudioTabs.set(win, tab);
  let currentHref = '';
  try {
    currentHref = tab.location?.href || '';
  } catch {
    currentHref = '';
  }
  if (!isSameStudioTarget(currentHref, targetHref, win.location?.origin)) {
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
  } catch {}
  return tab;
}

export async function openStudioTab(url, {
  win = globalThis.window,
  name = STUDIO_TAB_NAME,
  locks = globalThis.navigator?.locks,
  BroadcastChannelImpl = globalThis.BroadcastChannel,
  channelName = STUDIO_TAB_CHANNEL,
  accountId = null,
  lockPrefix = STUDIO_LOCK_PREFIX,
  timeoutMs = 250,
  onStatus = null
} = {}) {
  if (!url || !win) return null;
  const lockHeld = await hasActiveStudioLock({locks, accountId, lockPrefix});
  if (lockHeld === true) {
    const ack = await requestExistingStudioTab(url, {BroadcastChannelImpl, channelName, accountId, timeoutMs});
    const focused = focusCachedStudioTab(win);
    if (ack?.status === 'busy') {
      onStatus?.('Studio is already open with unsaved work. Switch to your Studio tab before opening another item.', {
        status: 'busy',
        isError: true
      });
    } else if (ack) {
      if (!focused) {
        onStatus?.('Opened in your existing Studio tab. Switch to the Studio tab to continue.', {
          status: ack.status,
          isError: false
        });
      }
    } else if (!focused) {
      onStatus?.('Studio is already open in another tab. Switch to your existing Studio tab to continue.', {
        status: 'locked',
        isError: true
      });
    }
    return getCachedStudioTab(win);
  }
  if (lockHeld === null && typeof BroadcastChannelImpl === 'function') {
    const ack = await requestExistingStudioTab(url, {BroadcastChannelImpl, channelName, accountId, timeoutMs});
    if (ack) {
      const focused = focusCachedStudioTab(win);
      if (ack.status === 'busy') {
        onStatus?.('Studio is already open with unsaved work. Switch to your Studio tab before opening another item.', {
          status: 'busy',
          isError: true
        });
      } else if (!focused) {
        onStatus?.('Opened in your existing Studio tab. Switch to the Studio tab to continue.', {
          status: ack.status,
          isError: false
        });
      }
      return getCachedStudioTab(win);
    }
  }
  return openNamedStudioWindow(url, {win, name});
}

