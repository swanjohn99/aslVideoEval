import {RELEASE_ID} from './release-id.js';
import {boundedFetch} from './studio-connectivity.js';

export const RELEASE_HEADER = 'X-ClipResponse-Release';
const CHANNEL_NAME = 'clipresponse-release';
const STORAGE_KEY = 'clipresponse:release-reload';
const ACTIVE_RELEASE_KEY = 'clipresponse:active-release-id';
const FOCUS_THROTTLE_MS = 5_000;
const LOOP_WINDOW_MS = 30_000;
const MAX_AUTO_RELOADS = 2;
const RETRY_DELAY_MS = 1_500;
const SW_UPDATE_TIMEOUT_MS = 5_000;
const SW_ACTIVATE_TIMEOUT_MS = 2_000;

function sweepStalePendingLocalStorage(localStorageObj, activeReleaseId) {
  if (!localStorageObj || !activeReleaseId) return 0;
  let removed = 0;
  try {
    const keys = [];
    for (let i = 0; i < localStorageObj.length; i++) {
      const key = localStorageObj.key(i);
      if (key) keys.push(key);
    }
    for (const key of keys) {
      const isPendingComment = key.startsWith('clipresponse:pending-comment:');
      const isPendingQuiz = key.startsWith('["quiz-answer",');
      if (!isPendingComment && !isPendingQuiz) continue;
      let parsed = null;
      try { parsed = JSON.parse(localStorageObj.getItem(key) || 'null'); } catch {}
      if (!parsed || parsed.release_id !== activeReleaseId) {
        localStorageObj.removeItem(key);
        removed++;
      }
    }
  } catch {
    // Ignore storage access errors.
  }
  return removed;
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise(resolve => setTimeout(resolve, ms)),
  ]);
}

function showReloadBanner(doc, win) {
  if (!doc?.body || doc.getElementById('clipresponse-release-banner')) return;
  const host = doc.createElement('div');
  host.id = 'clipresponse-release-banner';
  host.setAttribute('role', 'alertdialog');
  host.setAttribute('aria-modal', 'true');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,0.88);color:#fff;display:grid;place-items:center;padding:24px;font-family:system-ui,-apple-system,sans-serif';
  const card = doc.createElement('div');
  card.style.cssText = 'max-width:420px;background:#1e293b;border:1px solid rgba(255,255,255,0.16);border-radius:12px;padding:24px;text-align:center;box-shadow:0 20px 50px rgba(0,0,0,0.4)';
  const title = doc.createElement('h2');
  title.textContent = 'Update required';
  title.style.cssText = 'margin:0 0 8px;font-size:1.25rem';
  const message = doc.createElement('p');
  message.textContent = 'A new version of ClipResponse has been deployed. Reload this window to continue with the latest version.';
  message.style.cssText = 'margin:0 0 18px;line-height:1.5;color:#e2e8f0';
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = 'Reload now';
  button.style.cssText = 'background:#38bdf8;color:#0f172a;border:0;border-radius:8px;padding:10px 18px;font-weight:600;cursor:pointer;font-size:0.95rem';
  button.onclick = () => win.location.reload();
  card.append(title, message, button);
  host.append(card);
  doc.body.append(host);
  button.focus?.();
}

async function activateWaitingServiceWorkers(navigatorObj) {
  const sw = navigatorObj?.serviceWorker;
  if (!sw?.getRegistrations) return;
  let registrations = [];
  try {
    registrations = await withTimeout(sw.getRegistrations(), SW_UPDATE_TIMEOUT_MS) || [];
  } catch {
    return;
  }
  if (!registrations.length) return;
  let activatedAny = false;
  const controllerChanged = sw.controller
    ? new Promise(resolve => {
        const done = () => {
          sw.removeEventListener?.('controllerchange', done);
          resolve();
        };
        sw.addEventListener?.('controllerchange', done, {once: true});
      })
    : Promise.resolve();

  for (const reg of registrations) {
    try {
      await withTimeout(reg.update(), SW_UPDATE_TIMEOUT_MS);
    } catch {
      // Ignore update errors (e.g. transient network issue); fall through to reload.
    }
    if (reg.installing) {
      await withTimeout(new Promise(resolve => {
        const worker = reg.installing;
        if (!worker || worker.state === 'installed' || worker.state === 'activated' || worker.state === 'redundant') {
          resolve();
          return;
        }
        const onState = () => {
          if (worker.state === 'installed' || worker.state === 'activated' || worker.state === 'redundant') {
            worker.removeEventListener?.('statechange', onState);
            resolve();
          }
        };
        worker.addEventListener?.('statechange', onState);
      }), SW_UPDATE_TIMEOUT_MS);
    }
    if (reg.waiting) {
      activatedAny = true;
      try {
        reg.waiting.postMessage('SKIP_WAITING');
      } catch {
        // Ignore postMessage failure.
      }
    }
  }
  if (activatedAny) {
    await withTimeout(controllerChanged, SW_ACTIVATE_TIMEOUT_MS);
  }
}

function readReloadState(storage) {
  try {
    const raw = storage?.getItem?.(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeReloadState(storage, value) {
  try {
    if (value == null) storage?.removeItem?.(STORAGE_KEY);
    else storage?.setItem?.(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Ignore storage access errors (private browsing / disabled storage).
  }
}

export function installReleaseGuard({
  window: win = globalThis.window,
  document: doc = globalThis.document,
  navigator: nav = globalThis.navigator,
  releaseId = RELEASE_ID,
  BroadcastChannelImpl = globalThis.BroadcastChannel,
  focusThrottleMs = FOCUS_THROTTLE_MS,
  retryDelayMs = RETRY_DELAY_MS,
  now = Date.now,
} = {}) {
  if (!win || typeof win.fetch !== 'function') return null;
  if (win.__clipresponseReleaseGuard) return win.__clipresponseReleaseGuard;

  const origin = win.location?.origin || '';
  const storage = win.sessionStorage;
  const localStore = win.localStorage;
  let currentRelease = typeof releaseId === 'string' && releaseId ? releaseId : null;
  let reloading = false;
  let lastCheckAt = 0;
  let releaseChanged = false;

  if (currentRelease && localStore) {
    try {
      const previousRelease = localStore.getItem(ACTIVE_RELEASE_KEY);
      if (previousRelease && previousRelease !== currentRelease) {
        releaseChanged = true;
        sweepStalePendingLocalStorage(localStore, currentRelease);
      }
      localStore.setItem(ACTIVE_RELEASE_KEY, currentRelease);
    } catch {
      // Ignore storage access errors.
    }
  }

  // Clear previous reload-loop tracking once we have booted on the target release.
  const prior = readReloadState(storage);
  if (prior && currentRelease && prior.target === currentRelease) {
    writeReloadState(storage, null);
  }

  let channel = null;
  if (typeof BroadcastChannelImpl === 'function') {
    try {
      channel = new BroadcastChannelImpl(CHANNEL_NAME);
      channel.onmessage = event => {
        const data = event?.data;
        if (data?.type === 'release-changed' && data.releaseId && data.releaseId !== currentRelease) {
          void enforceReload(data.releaseId, {broadcast: false});
        }
      };
    } catch {
      channel = null;
    }
  }

  async function enforceReload(targetRelease, {broadcast = true} = {}) {
    if (reloading) return;
    reloading = true;
    if (broadcast && channel && targetRelease) {
      try {
        channel.postMessage({type: 'release-changed', releaseId: targetRelease});
      } catch {
        // Ignore channel errors.
      }
    }
    const timestamp = now();
    const state = readReloadState(storage);
    const sameTarget = state && state.target === targetRelease && (timestamp - Number(state.at || 0)) < LOOP_WINDOW_MS;
    const count = sameTarget ? Number(state.count || 0) : 0;
    if (count >= MAX_AUTO_RELOADS) {
      showReloadBanner(doc, win);
      return;
    }
    writeReloadState(storage, {target: targetRelease, count: count + 1, at: timestamp});
    await activateWaitingServiceWorkers(nav);
    if (count > 0 && retryDelayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, retryDelayMs));
    }
    win.location.reload();
  }

  function observeReleaseHeader(serverRelease, status, isApi) {
    if (serverRelease) {
      if (!currentRelease) {
        currentRelease = serverRelease;
      } else if (serverRelease !== currentRelease) {
        void enforceReload(serverRelease);
        return;
      }
    }
    if (isApi && status === 426) {
      void enforceReload(serverRelease || 'upgrade');
    }
  }

  const nativeFetch = win.fetch.bind(win);

  win.fetch = async function guardedFetch(input, init) {
    let url = null;
    try {
      const rawUrl = typeof input === 'string' ? input : (input instanceof URL ? input.href : input?.url);
      if (rawUrl) url = new URL(rawUrl, origin || 'http://localhost');
    } catch {
      url = null;
    }
    const isSameOrigin = Boolean(url && origin && url.origin === origin);
    const isApi = Boolean(isSameOrigin && url.pathname.startsWith('/api/'));

    let nextInput = input;
    let nextInit = init;
    if (isApi && currentRelease) {
      if (typeof Request === 'function' && input instanceof Request) {
        const headers = new Headers(input.headers);
        if (init?.headers) {
          new Headers(init.headers).forEach((value, key) => headers.set(key, value));
        }
        if (!headers.has(RELEASE_HEADER)) headers.set(RELEASE_HEADER, currentRelease);
        nextInit = {...init, headers};
      } else {
        const headers = new Headers(init?.headers || undefined);
        if (!headers.has(RELEASE_HEADER)) headers.set(RELEASE_HEADER, currentRelease);
        nextInit = {...init, headers};
      }
    }

    const response = await nativeFetch(nextInput, nextInit);
    if (isSameOrigin && response) {
      const serverRelease = response.headers?.get?.(RELEASE_HEADER) || null;
      observeReleaseHeader(serverRelease, response.status, isApi);
    }
    return response;
  };

  async function checkRelease({force = false} = {}) {
    if (reloading) return;
    if (nav && nav.onLine === false) return;
    const timestamp = now();
    if (!force && timestamp - lastCheckAt < focusThrottleMs) return;
    lastCheckAt = timestamp;
    try {
      const response = await boundedFetch(nativeFetch,'/api/release', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!response || !response.ok) return;
      const headerRelease = response.headers?.get?.(RELEASE_HEADER) || null;
      if (headerRelease) {
        observeReleaseHeader(headerRelease, response.status, true);
        return;
      }
      const data = await response.json().catch(() => null);
      if (data?.release_id) observeReleaseHeader(data.release_id, response.status, true);
    } catch {
      // Offline or transient network error; retry on next trigger.
    }
  }

  const onFocus = () => { void checkRelease(); };
  const onVisibility = () => {
    if (doc?.visibilityState === 'visible') void checkRelease();
  };
  const onOnline = () => { void checkRelease({force: true}); };
  const onPageShow = event => {
    if (event?.persisted) void checkRelease({force: true});
  };

  win.addEventListener?.('focus', onFocus);
  doc?.addEventListener?.('visibilitychange', onVisibility);
  win.addEventListener?.('online', onOnline);
  win.addEventListener?.('pageshow', onPageShow);

  // On built releases, verify immediately on load so stale Service Worker shells
  // (e.g. /classes) detect a newer deployment right away when online.
  if (currentRelease && (!nav || nav.onLine !== false)) {
    void checkRelease({force: true});
  }

  const api = {
    getReleaseId: () => currentRelease,
    didReleaseChange: () => releaseChanged,
    isReloading: () => reloading,
    checkRelease,
    dispose() {
      win.removeEventListener?.('focus', onFocus);
      doc?.removeEventListener?.('visibilitychange', onVisibility);
      win.removeEventListener?.('online', onOnline);
      win.removeEventListener?.('pageshow', onPageShow);
      try { channel?.close?.(); } catch {}
      win.fetch = nativeFetch;
      delete win.__clipresponseReleaseGuard;
    },
  };

  win.__clipresponseReleaseGuard = api;
  return api;
}

// All user-invoked application refresh actions bypass the focus throttle and defer data sync when
// the shared guard has detected a release change and is arranging a reload.
export async function refreshWithReleaseCheck(refresh, guard = globalThis.window?.__clipresponseReleaseGuard) {
  if (guard) {
    await guard.checkRelease({force: true});
    if (guard.isReloading()) return;
  }
  return refresh();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  installReleaseGuard();
}
