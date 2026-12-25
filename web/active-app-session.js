// One active ClipResponse Studio per authenticated account, origin and browser profile.
// Studio acquires this gate before controller or media-session initialization.
// Web Locks, not timestamps, decide ownership; a hidden tab keeps its lock.
export function isClipResponseAppPath(pathname = '') {
  return /^\/(?:studio|student|library|quiz|lms)(?:\/|$)/.test(pathname);
}

// /student serves the same Studio interface and shares its account lock.
export function isClipResponseStudioPath(pathname = '') {
  return /^\/(?:studio|student)(?:\/|$)/.test(pathname);
}

export function createActiveAppSession({
  locks = globalThis.navigator?.locks,
  onChange = () => {},
  prefix = 'clipresponse:active-app:v1:'
} = {}) {
  let state = 'idle', accountId = null, releaseHold = null, pending = null;
  let requestTask = null, generation = 0;
  const snapshot = () => ({state, accountId, active: state === 'active', blocked: state === 'blocked'});
  const setState = next => {state = next; onChange(snapshot());};

  function release() {
    ++generation;
    const releaseCurrent = releaseHold;
    releaseHold = null;
    pending?.settle(false);
    pending = null;
    accountId = null;
    releaseCurrent?.();
    setState('idle');
    // Do not await a background tab's lock request: the generation fence
    // makes any late callback relinquish ownership without initializing.
  }

  async function acquire(rawAccountId) {
    const id = String(rawAccountId ?? '').trim();
    if (!id) throw new Error('Authenticate before acquiring the ClipResponse tab lock.');
    if (!locks?.request) {
      release();
      accountId = id;
      setState('unsupported');
      return false; // Fail closed; no localStorage heartbeat fallback.
    }
    if (accountId === id && state === 'active') return true;
    if (accountId === id && pending) return pending.promise;
    if (accountId !== null) release();

    const thisGeneration = ++generation;
    accountId = id;
    let settle;
    const result = new Promise(resolve => {
      let done = false;
      settle = value => {if (!done) {done = true; resolve(value);}};
    });
    const current = {promise:result, settle};
    pending = current;
    setState('acquiring');
    // Keep a *separate* unsettled promise inside the callback. The request
    // promise itself settles only after the active tab releases ownership.
    requestTask = Promise.resolve().then(() => locks.request(prefix + encodeURIComponent(id),
      {mode:'exclusive', ifAvailable:true}, async lock => {
        if (thisGeneration !== generation || !lock) {
          if (thisGeneration === generation) setState('blocked');
          settle(false);
          return;
        }
        let wake;
        const hold = new Promise(resolve => {wake = resolve;});
        releaseHold = wake;
        setState('active');
        settle(true);
        await hold;
      })).catch(error => {
        if (thisGeneration === generation) setState('error');
        settle(false);
        return error;
      }).finally(() => {
        if (thisGeneration === generation && state === 'active') {
          // Unexpected lock loss must not leave a usable application behind.
          releaseHold = null;
          setState('lost');
        }
      });
    try {return await result;}
    finally {if (pending === current) pending = null;}
  }

  async function switchAccount(id) {
    if (accountId === String(id) && state === 'active') return true;
    release();
    return acquire(id);
  }

  async function run(accountIdToOpen, initialize) {
    if (!await acquire(accountIdToOpen)) return false;
    try {await initialize(); return true;}
    catch (error) {release(); throw error;}
  }

  return {acquire, retry: () => accountId ? acquire(accountId) : Promise.resolve(false),
    switchAccount, release, close:release, run, snapshot};
}

// Optional UI used by PR9; the blocked page intentionally never starts a
// recorder, upload scheduler, media recovery, or an application controller.
export function mountActiveAppNotice({host, session, accountId, onReady, surface='Studio'} = {}) {
  if (!host || !session) throw new Error('A notice host and active session are required.');
  host.replaceChildren();
  const doc = host.ownerDocument;
  const panel = doc.createElement('section');
  panel.setAttribute('role', 'alert');
  panel.className = 'clipresponse-single-tab-notice';
  const message = doc.createElement('p'), retry = doc.createElement('button');
  retry.type = 'button';
  retry.textContent = 'Retry';
  retry.setAttribute('data-testid', 'retry-session-lock');
  panel.append(message, retry); host.append(panel);
  let cancelled = false, starting = false;
  const tryAcquire = async () => {
    if (cancelled || starting) return false;
    starting = true; retry.disabled = true;
    const ok = await session.acquire(accountId);
    if (cancelled) {if (ok) session.release(); return false;}
    if (ok) {
      host.replaceChildren();
      await onReady?.();
    } else {
      const state = session.snapshot().state;
      message.textContent = state === 'unsupported'
        ? 'This browser does not support Web Locks. Use a current Chrome or Edge browser.'
        : state === 'error' || state === 'lost'
          ? `The active-tab lock could not be held. Retry before opening ${surface}.`
          : `${surface} is already open in another tab. Close the other ${surface} tab, then select Retry.`;
      retry.disabled = false;
    }
    starting = false;
    return ok;
  };
  retry.onclick = () => void tryAcquire();
  return {start:tryAcquire, dispose() {cancelled = true; retry.onclick = null; host.replaceChildren();}};
}
