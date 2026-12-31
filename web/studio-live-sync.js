export function workspaceSyncMaxAge(reason,cooldown) {
  return reason==='focus'||reason==='visibility'?cooldown:0;
}

export const DEFAULT_POLL_SECONDS = 30;
export const MAX_POLL_SECONDS = 240;
export const DEFAULT_IDLE_MS = 10 * 60 * 1000;
export const DEFAULT_FOCUS_COOLDOWN_MS = 5_000;
export const BACKOFF_JITTER_RATIO = 0.15;

export function createStudioLiveSync({
  getTarget = null,
  onSync = null,
  fetchImpl = globalThis.fetch,
  listenOnline = true,
  win = globalThis.window,
  doc = globalThis.document,
  nav = /** @type {{onLine:boolean}} */ (globalThis.navigator),
  now = () => Date.now(),
  random = Math.random,
  setTimeoutImpl = globalThis.setTimeout,
  clearTimeoutImpl = globalThis.clearTimeout,
  idleMs = DEFAULT_IDLE_MS,
  focusCooldownMs = DEFAULT_FOCUS_COOLDOWN_MS,
  maxPollSeconds = MAX_POLL_SECONDS,
  defaultPollSeconds = DEFAULT_POLL_SECONDS
} = {}) {
  const clampPollSeconds = value => {
    const n = Number(value);
    if (!Number.isFinite(n)) return defaultPollSeconds;
    if (n <= 0) return 0;
    return Math.max(10, Math.min(3600, Math.floor(n)));
  };

  let serverPollSeconds = clampPollSeconds(defaultPollSeconds);
  let unchangedStreak = 0;
  let timer = null;
  let nextScheduledAt = 0;
  let stopped = false;
  let started = false;
  let authPaused = false;
  let lastActivityAt = now();
  let lastCheckAt = 0;
  let lastCheckedKey = null;
  let inFlight = null, pendingReason=null;
  const etagByKey = new Map();

  const isTabFocused = () => {
    if (!doc) return true;
    if (doc.visibilityState !== undefined && doc.visibilityState !== 'visible') return false;
    if (typeof doc.hasFocus === 'function' && !doc.hasFocus()) return false;
    return true;
  };
  const isOnline = () => !nav || nav.onLine !== false;
  const isIdle = () => idleMs > 0 && (now() - lastActivityAt) >= idleMs;

  function buildTargetUrl(target) {
    if (!target || (target.role !== 'student' && target.role !== 'teacher')) return null;
    const params = new URLSearchParams({role: target.role});
    if (target.classId && target.itemId) {
      params.set('class_id', String(target.classId));
      params.set('item_id', String(target.itemId));
      if (target.isPrivate) params.set('private', '1');
    }
    if (target.role === 'teacher' && target.activeOnly) {
      params.set('active', '1');
    }
    return '/api/classes-data/studio/sync?' + params.toString();
  }

  function rememberEtag(key, etag) {
    if (!key || !etag) return;
    if (etagByKey.has(key)) etagByKey.delete(key);
    else if (etagByKey.size >= 50) {
      const oldest = etagByKey.keys().next().value;
      if (oldest !== undefined) etagByKey.delete(oldest);
    }
    etagByKey.set(key, etag);
  }

  function clearTimer() {
    if (timer !== null) {
      clearTimeoutImpl(timer);
      timer = null;
    }
    nextScheduledAt = 0;
  }

  function nextDelayMs() {
    if (serverPollSeconds <= 0) return null;
    const baseSeconds = Math.min(maxPollSeconds, serverPollSeconds * Math.pow(2, Math.min(unchangedStreak, 3)));
    const factor = 1 + (random() * 2 - 1) * BACKOFF_JITTER_RATIO;
    return Math.max(1000, Math.round(baseSeconds * 1000 * factor));
  }

  function canRunNow(target = getTarget?.()) {
    return Boolean(target && started && !stopped && !authPaused && isTabFocused() && isOnline() && !isIdle() && !target.isRecording);
  }

  function canPoll(target = getTarget?.()) {
    return canRunNow(target) && target.mode === 'active' && serverPollSeconds > 0;
  }

  function schedule() {
    clearTimer();
    if (!canPoll()) return;
    const delay = nextDelayMs();
    if (delay === null) return;
    nextScheduledAt = now() + delay;
    timer = setTimeoutImpl(() => {
      timer = null;
      nextScheduledAt = 0;
      void runCheck('poll');
    }, delay);
  }

  function updatePollHeader(res) {
    const pollHeader = res.headers?.get?.('X-Poll-Interval');
    if (pollHeader !== null && pollHeader !== undefined && String(pollHeader).trim() !== '') {
      serverPollSeconds = clampPollSeconds(pollHeader);
    }
  }

  async function processLiveResponse(res, url, target, reason) {
    if (res.status === 401 || res.status === 403) {
      authPaused = true;
      clearTimer();
      return {status: res.status, authPaused: true};
    }
    if (res.status === 304) {
      unchangedStreak = Math.min(unchangedStreak + 1, 8);
      return {status: 304, changed: false};
    }
    if (!res.ok) {
      unchangedStreak = Math.min(unchangedStreak + 1, 8);
      return {status: res.status, error: true};
    }
    const nextEtag = res.headers?.get?.('ETag');
    if (nextEtag) rememberEtag(url, nextEtag);
    const data = await res.json();
    if (stopped) return {status: 200, changed: false};
    const result = await onSync?.({data, target, reason});
    unchangedStreak = result?.changed ? 0 : Math.min(unchangedStreak + 1, 8);
    return {status: 200, changed: Boolean(result?.changed)};
  }

  async function executeLiveCheck(url, target, reason) {
    try {
      const etag = etagByKey.get(url);
      const res = await fetchImpl(url, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: etag ? {'If-None-Match': etag} : {}
      });
      updatePollHeader(res);
      lastCheckAt = now();
      lastCheckedKey = url;
      return await processLiveResponse(res, url, target, reason);
    } catch (error) {
      unchangedStreak = Math.min(unchangedStreak + 1, 8);
      return {error: error?.message || 'Sync check failed'};
    }
  }

  async function runCheck(reason = 'manual') {
    const target = getTarget?.();
    if (!canRunNow(target)) {
      clearTimer();
      return {skipped: true};
    }
    const url = buildTargetUrl(target);
    if (!url) {
      clearTimer();
      return {skipped: true};
    }
    const passiveReasons = reason === 'focus' || reason === 'visibility' || reason === 'wake';
    if (passiveReasons && url === lastCheckedKey && lastCheckAt > 0 && (now() - lastCheckAt) < focusCooldownMs) {
      schedule();
      return {deduped: true};
    }
    if (inFlight) {
      if(!passiveReasons&&reason!=='poll')pendingReason=reason;
      return inFlight;
    }

    clearTimer();
    const task = executeLiveCheck(url, target, reason).finally(() => {
      if (inFlight === task) inFlight = null;
      const next=pendingReason;pendingReason=null;
      if(next&&!stopped)void runCheck(next);
      else schedule();
    });
    inFlight = task;
    return task;
  }

  function handleActivity() {
    if (stopped || !started) return;
    const wasIdle = isIdle();
    lastActivityAt = now();
    authPaused = false;
    if (wasIdle && canRunNow()) {
      unchangedStreak = 0;
      void runCheck('wake');
    } else if (canPoll()) {
      const needsReschedule = timer === null || (unchangedStreak > 0 && (nextScheduledAt - now()) > serverPollSeconds * 1000);
      unchangedStreak = 0;
      if (needsReschedule) schedule();
    }
  }

  function onFocus() {
    if (stopped || !started) return;
    lastActivityAt = now();
    authPaused = false;
    unchangedStreak = 0;
    if (isTabFocused()) void runCheck('focus');
    else clearTimer();
  }

  function onBlur() {
    clearTimer();
  }

  function onVisibilityChange() {
    if (stopped || !started) return;
    if (doc?.visibilityState === 'hidden') {
      clearTimer();
      return;
    }
    lastActivityAt = now();
    authPaused = false;
    unchangedStreak = 0;
    if (isTabFocused()) void runCheck('visibility');
  }

  function onOnline() {
    if (stopped || !started) return;
    lastActivityAt = now();
    authPaused = false;
    unchangedStreak = 0;
    void runCheck('online');
  }

  function onOffline() {
    clearTimer();
  }

  const activityEvents = ['pointerdown', 'keydown', 'input', 'scroll'];

  return {
    start() {
      if (stopped || started) return;
      started = true;
      lastActivityAt = now();
      win?.addEventListener?.('focus', onFocus);
      win?.addEventListener?.('blur', onBlur);
      if(listenOnline)win?.addEventListener?.('online', onOnline);
      win?.addEventListener?.('offline', onOffline);
      doc?.addEventListener?.('visibilitychange', onVisibilityChange);
      for (const evt of activityEvents) {
        win?.addEventListener?.(evt, handleActivity, {passive: true, capture: true});
      }
      schedule();
    },
    trigger(reason = 'manual') {
      if (stopped || !started) return Promise.resolve({skipped: true});
      lastActivityAt = now();
      authPaused = false;
      if (reason === 'reexpand' || reason === 'online' || reason === 'manual') {
        unchangedStreak = 0;
      }
      return runCheck(reason);
    },
    targetChanged() {
      if (stopped || !started) return;
      clearTimer();
      unchangedStreak = 0;
      lastCheckedKey = null;
      schedule();
    },
    noteManualRefresh() {
      if (stopped || !started) return;
      lastActivityAt = now();
      authPaused = false;
      unchangedStreak = 0;
      lastCheckAt = now();
      const target = getTarget?.();
      const url = buildTargetUrl(target);
      if (url) {
        etagByKey.delete(url);
        lastCheckedKey = url;
      }
      schedule();
    },
    handlesPassiveSync() {
      return Boolean(started && !stopped && getTarget?.() !== null);
    },
    stop() {
      stopped = true;
      started = false;
      clearTimer();
      win?.removeEventListener?.('focus', onFocus);
      win?.removeEventListener?.('blur', onBlur);
      if(listenOnline)win?.removeEventListener?.('online', onOnline);
      win?.removeEventListener?.('offline', onOffline);
      doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
      for (const evt of activityEvents) {
        win?.removeEventListener?.(evt, handleActivity, {passive: true, capture: true});
      }
    },
    state() {
      return {
        started,
        stopped,
        authPaused,
        serverPollSeconds,
        unchangedStreak,
        timerActive: timer !== null,
        lastCheckAt,
        lastCheckedKey
      };
    }
  };
}
