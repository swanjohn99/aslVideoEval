// Playback-only cache coordinator. Store, transport, authorization, and grant
// verification are injected so this module works without the upload queue.
const DAY_MS = 24 * 60 * 60 * 1000;

function failure(message, code) {
  const error = new Error(message);
  error.code = code;
  if (code === 'ABORTED') error.name = 'AbortError';
  return error;
}

function timestamp(value) {
  if (typeof value === 'number') return value < 1e11 ? value * 1000 : value;
  if (typeof value === 'string' && /^\d+$/.test(value)) return timestamp(Number(value));
  return typeof value === 'string' ? Date.parse(value) : NaN;
}

function descriptor(asset, accountId) {
  const assetId = String(asset?.assetId ?? asset?.id ?? '');
  const version = String(asset?.sourceKey ?? asset?.version ?? asset?.revision ?? asset?.etag ?? '');
  if (!assetId || !version || !accountId) {
    throw new TypeError('Playback requires an asset id, immutable source version, and account id.');
  }
  return {assetId, version, accountId, key: JSON.stringify([accountId, assetId, version]), identity: JSON.stringify([accountId, assetId])};
}

function completeBlob(value) {
  if (value instanceof Blob) return value.size > 0 ? value : null;
  if (value?.blob instanceof Blob && value.complete !== false && (value.complete === true || value.state === 'ready' || value.status === 'ready')) {
    return value.blob.size > 0 ? value.blob : null;
  }
  return null;
}

/**
 * Contract: store.readBlob({assetId, version, accountId}) returns a complete
 * Blob or {blob, complete:true}; store.saveLocal({...key, blob, complete:true})
 * must resolve only after an atomic durable write. Neither is imported here.
 * authorize(asset,{signal}) must reject denied access, and optionally return
 * {allowed:true,grant}. Offline grants must be verified independently.
 */
function validatePlaybackManagerOptions({store, authorize, download, getAccountId, maxConcurrent}) {
  if (!store || typeof store.readBlob !== 'function' || typeof store.saveLocal !== 'function' ||
      typeof authorize !== 'function' || typeof download !== 'function' || typeof getAccountId !== 'function') {
    throw new TypeError('Playback needs store.readBlob/saveLocal, authorize, download, and getAccountId.');
  }
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) throw new RangeError('maxConcurrent must be positive.');
}

function grantMetadataMatchesJob(grant, job, issued, expires, currentNow) {
  if (!grant) return false;
  const assetMatch = String(grant.assetId ?? grant.asset_id) === job.info.assetId;
  const accountMatch = String(grant.accountId ?? grant.account_id) === job.info.accountId;
  const versionMatch = String(grant.version ?? grant.sourceKey) === job.info.version;
  const expiry = Math.min(expires, issued + DAY_MS);
  return assetMatch && accountMatch && versionMatch &&
    Number.isFinite(issued) && Number.isFinite(expires) &&
    issued <= currentNow && expiry > currentNow && expires > issued;
}

function extractAuthorizedFingerprint(result, job) {
  if (!result || result.asset_id !== job.info.assetId || result.digestAlg !== 'sha256-chunks-10m-v1') return null;
  if (typeof result.digest !== 'string' || !/^[0-9a-f]{64}$/.test(result.digest)) return null;
  if (!Number.isSafeInteger(result.size) || result.size <= 0) return null;
  return {digestAlg: result.digestAlg, digest: result.digest, size: result.size, mime: result.mime || ''};
}

async function downloadAndStorePlaybackBlob({job, key, notify, download, assertCurrent, store}) {
  notify(job, {phase: 'downloading', loaded: 0, total: job.asset.size ?? null});
  const response = await download(job.asset, {
    signal: job.controller.signal,
    onProgress: progress => notify(job, {phase: 'downloading', ...progress})
  });
  assertCurrent(job);
  if (response instanceof Response && !response.ok) {
    if (response.status === 404 || response.status === 410) throw failure('Video no longer available.', 'VIDEO_EXPIRED');
    throw failure('Video download failed (' + response.status + ').', 'DOWNLOAD_FAILED');
  }
  const blob = response instanceof Blob ? response : response instanceof Response ? await response.blob() : null;
  if (!blob || !blob.size) throw failure('The downloaded video was empty or incomplete.', 'INCOMPLETE_MEDIA');
  const expected = Number((job.fingerprint && job.fingerprint.size) || job.asset.expectedSize || job.asset.size);
  if (Number.isFinite(expected) && expected > 0 && blob.size !== expected) {
    throw failure('The downloaded video size does not match the source.', 'INCOMPLETE_MEDIA');
  }
  assertCurrent(job);
  notify(job, {phase: 'saving', loaded: blob.size, total: blob.size});
  await store.saveLocal({
    assetId: key.assetId, version: key.version, accountId: key.accountId,
    blob, complete: true, state: 'ready', fingerprint: job.fingerprint
  });
  assertCurrent(job);
  notify(job, {phase: 'cached', loaded: blob.size, total: blob.size});
  return blob;
}

export function createPlaybackManager({
  store, authorize, download, getAccountId, loadGrant = async () => null,
  saveGrant = async () => {}, verifyOfflineGrant = async () => false,
  isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false,
  now = () => Date.now(), maxConcurrent = 2,
  createObjectURL = blob => URL.createObjectURL(blob),
  revokeObjectURL = url => URL.revokeObjectURL(url),
  subscribeRevocations, subscribeAccountChanges,
  setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout,
} = {}) {
  validatePlaybackManagerOptions({store, authorize, download, getAccountId, maxConcurrent});

  let account = String(getAccountId() ?? '');
  const activeSources = new Map(), jobs = new Map(), leases = new Map();
  const revoked = new Set(), listeners = new Set(), expiryTimers = new Map();
  const waiting = [];
  let active = 0, destroyed = false;

  function emit(event) {
    for (const listener of [...listeners]) {
      try { listener(event); } catch (error) { console.error('Playback listener failed:', error); }
    }
  }
  function stopExpiry(key) {
    const timer = expiryTimers.get(key);
    if (timer !== undefined) clearTimeoutFn(timer);
    expiryTimers.delete(key);
  }
  function retireLease(key, force = false) {
    const lease = leases.get(key);
    if (!lease) return;
    lease.retired = true;
    if (force || lease.count === 0) {
      leases.delete(key);
      revokeObjectURL(lease.url);
    }
  }
  function cancelJob(job) {
    if (jobs.get(job.key) !== job) return;
    jobs.delete(job.key);
    job.controller.abort();
    job.reject(failure('Playback request cancelled.', 'ABORTED'));
  }
  function invalidateAsset(assetId, {accountId = account, reason = 'source-changed'} = {}) {
    const id = String(assetId);
    const owner = String(accountId);
    const identity = JSON.stringify([owner, id]);
    if (reason === 'revoked') revoked.add(identity);
    activeSources.delete(identity);
    for (const job of [...jobs.values()]) if (job.info.identity === identity) cancelJob(job);
    // Notify players first so they immediately pause and release their leases.
    emit({assetId: id, accountId: owner, reason});
    const force = reason === 'revoked' || reason === 'account-changed' || reason === 'grant-expired';
    for (const [key, lease] of [...leases]) if (lease.info.identity === identity) retireLease(key, force);
    for (const [key] of [...expiryTimers]) {
      try { if (JSON.parse(key)[0] === owner && JSON.parse(key)[1] === id) stopExpiry(key); } catch { stopExpiry(key); }
    }
  }
  function handleAccountChange(nextAccountId = getAccountId()) {
    const next = String(nextAccountId ?? '');
    if (next === account) return;
    for (const identity of new Set([
      ...activeSources.keys(), ...[...jobs.values()].map(job => job.info.identity),
      ...[...leases.values()].map(lease => lease.info.identity),
    ])) {
      const [owner, id] = JSON.parse(identity);
      invalidateAsset(id, {accountId: owner, reason: 'account-changed'});
    }
    account = next;
    emit({assetId: null, accountId: next, reason: 'account-changed'});
  }
  function currentInfo(asset) {
    if (destroyed) throw failure('Playback manager has been destroyed.', 'DESTROYED');
    handleAccountChange();
    const info = descriptor(asset, account);
    if (revoked.has(info.identity)) throw failure('Access to this video was revoked.', 'REVOKED');
    const previous = activeSources.get(info.identity);
    if (previous && previous !== info.key) invalidateAsset(info.assetId, {accountId: info.accountId});
    activeSources.set(info.identity, info.key);
    return info;
  }
  function assertCurrent(job) {
    if (job.controller.signal.aborted) throw failure('Playback request cancelled.', 'ABORTED');
    if (destroyed || account !== job.info.accountId || String(getAccountId() ?? '') !== job.info.accountId ||
        activeSources.get(job.info.identity) !== job.key || revoked.has(job.info.identity) ||
        jobs.get(job.key) !== job) throw failure('The video source changed during download.', 'STALE_SOURCE');
  }
  function notify(job, update) {
    job.progress = update;
    for (const listener of job.waiters) {
      try { listener.onProgress?.(update); } catch { /* UI callbacks are advisory. */ }
    }
  }
  async function offlineAuthorization(job) {
    const grant = await loadGrant({...job.info});
    assertCurrent(job);
    const issued = timestamp(grant && (grant.issuedAt ?? grant.issued_at));
    const expires = timestamp(grant && (grant.expiresAt ?? grant.expires_at));
    const expiry = Math.min(expires, issued + DAY_MS);
    if (!grantMetadataMatchesJob(grant, job, issued, expires, now()) || !(await verifyOfflineGrant(grant, job.asset))) {
      throw failure('Offline permission has expired or cannot be verified. Connect to the internet.', 'OFFLINE_GRANT_EXPIRED');
    }
    assertCurrent(job);
    // Existing offline playback must stop at the deadline, not only on reload.
    stopExpiry(job.key);
    const timer = setTimeoutFn(() => invalidateAsset(job.info.assetId, {
      accountId: job.info.accountId, reason: 'grant-expired',
    }), Math.max(0, expiry - now()));
    if (timer && timer.unref) timer.unref();
    expiryTimers.set(job.key, timer);
    return true;
  }
  async function authorization(job) {
    if (isOffline()) return offlineAuthorization(job);
    let result;
    try { result = await authorize(job.asset, {signal: job.controller.signal}); }
    catch (error) {
      if ((error && (error.status === 401 || error.status === 403 || error.code === 'REVOKED'))) {
        invalidateAsset(job.info.assetId, {accountId: job.info.accountId, reason: 'revoked'});
        throw failure('Access to this video was revoked.', 'REVOKED');
      }
      if (isOffline()) return offlineAuthorization(job);
      throw error;
    }
    assertCurrent(job);
    if (result === false || (result && result.allowed === false)) {
      invalidateAsset(job.info.assetId, {accountId: job.info.accountId, reason: 'revoked'});
      throw failure('Access to this video was revoked.', 'REVOKED');
    }
    // Server retention only governs new downloads. Cached bytes remain
    // authorized while the user retains class access.
    job.downloadAvailable = !result || result.download_available !== false;
    // Only the fresh, successful permission response is trusted for cross-ID reuse.
    const fp = extractAuthorizedFingerprint(result, job);
    if (fp) job.fingerprint = fp;
    stopExpiry(job.key); // A fresh online authorization supersedes any offline deadline.
    if (result && result.grant) {
      // A failed grant write must not interfere with online playback.
      await saveGrant({...job.info, grant: result.grant}).catch(() => {});
      assertCurrent(job);
    }
    return false;
  }
  async function revalidateGrant({asset,info}){
    const current=()=>!destroyed&&account===info.accountId&&activeSources.get(info.identity)===info.key;
    try{
      const result=await authorize(asset,{});
      if(!current())return;
      if(result===false||result?.allowed===false)invalidateAsset(info.assetId,{reason:'revoked'});
      else if(result?.grant)await saveGrant({...info,grant:result.grant});
    }catch(error){
      if(current()&&([401,403].includes(error?.status)||error?.code==='REVOKED'))
        invalidateAsset(info.assetId,{reason:'revoked'});
    }
  }
  async function runJob(job) {
    notify(job, {phase: 'checking'});
    const key = job.info;
    let granted=false;
    try{granted=await offlineAuthorization(job);}
    catch(error){
      if(isOffline()||error.code!=='OFFLINE_GRANT_EXPIRED')throw error;
    }
    if(!granted)await authorization(job);
    assertCurrent(job);
    const cached = completeBlob(await store.readBlob({assetId: key.assetId, version: key.version, accountId: key.accountId}));
    assertCurrent(job);
    if(cached){
      // The signed lease already authorizes these exact bytes. A subsequent
      // denial still stops active players via the existing invalidation path.
      if(granted&&!isOffline())void revalidateGrant(job);
      notify(job,{phase:'cached',loaded:cached.size,total:cached.size});
      return cached;
    }
    if(granted&&!isOffline())await authorization(job);
    assertCurrent(job);
    const offline=isOffline();
    if(!offline && job.fingerprint && store.attachCachedFingerprint){
      const reused=completeBlob(await store.attachCachedFingerprint({...key,...job.fingerprint}));
      assertCurrent(job);
      if(reused){notify(job,{phase:'cached',loaded:reused.size,total:reused.size});return reused;}
    }
    if (offline || isOffline()) throw failure('This video is not saved on this device.', 'OFFLINE_NOT_CACHED');
    if (job.downloadAvailable === false) throw failure('Video no longer available.', 'VIDEO_EXPIRED');
    return downloadAndStorePlaybackBlob({job, key, notify, download, assertCurrent, store});
  }
  function pump() {
    while (!destroyed && active < maxConcurrent && waiting.length) {
      const job = waiting.shift();
      if (jobs.get(job.key) !== job) continue;
      active++;
      job.started = true;
      void runJob(job).then(job.resolve, job.reject).finally(() => {
        active--;
        if (jobs.get(job.key) === job) jobs.delete(job.key);
        pump();
      });
    }
  }
  function attach(job, {signal, onProgress} = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { if (!job.waiters.size) cancelJob(job); reject(failure('Playback request cancelled.', 'ABORTED')); return; }
      const waiter = {onProgress};
      let settled = false;
      function finish(error, blob) {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', abort);
        job.waiters.delete(waiter);
        if (error) reject(error); else resolve(blob);
      }
      function abort() {
        finish(failure('Playback request cancelled.', 'ABORTED'));
        if (!job.waiters.size) cancelJob(job);
      }
      job.waiters.add(waiter);
      signal?.addEventListener('abort', abort, {once: true});
      if (job.progress) { try { onProgress?.(job.progress); } catch {} }
      job.promise.then(blob => finish(null, blob), error => finish(error));
    });
  }
  function resolveBlob(asset, options = {}) {
    let info;
    try { info = currentInfo(asset); }
    catch (error) { return Promise.reject(error); }
    let job = jobs.get(info.key);
    if (!job) {
      const controller = new AbortController();
      let resolve, reject;
      const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      promise.catch(() => {}); // Cancellation may remove all consumers.
      job = {asset: {...asset}, info, key: info.key, controller, resolve, reject, promise,
        waiters: new Set(), started: false, progress: null};
      jobs.set(info.key, job);
      waiting.push(job);
    }
    const promise = attach(job, options);
    pump();
    return promise;
  }
  async function acquireUrl(asset, options = {}) {
    const info = currentInfo(asset);
    const blob = await resolveBlob(asset, options);
    // resolveBlob can finish just before a revocation or a source switch.
    if (destroyed || revoked.has(info.identity) || activeSources.get(info.identity) !== info.key || account !== info.accountId) {
      throw failure('The video source is no longer available.', 'STALE_SOURCE');
    }
    let lease = leases.get(info.key);
    if (!lease || lease.retired) {
      lease = {info, url: createObjectURL(blob), count: 0, retired: false};
      leases.set(info.key, lease);
    }
    lease.count++;
    let released = false;
    return {url: lease.url, assetId: info.assetId, version: info.version,
      release() {
        if (released) return;
        released = true;
        lease.count--;
        if (lease.count === 0 && leases.get(info.key) === lease) retireLease(info.key);
      }};
  }
  function onInvalidate(listener) {
    if (typeof listener !== 'function') throw new TypeError('Listener must be a function.');
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  const unsubRevocations = subscribeRevocations?.(event => {
    const assetId = typeof event === 'string' ? event : event?.assetId;
    if (assetId) invalidateAsset(assetId, {accountId: event?.accountId ?? account, reason: 'revoked'});
  });
  const unsubAccounts = subscribeAccountChanges?.(handleAccountChange);
  function destroy() {
    if (destroyed) return;
    for (const identity of [...activeSources.keys()]) {
      const [owner, id] = JSON.parse(identity);
      invalidateAsset(id, {accountId: owner, reason: 'account-changed'});
    }
    destroyed = true;
    for (const job of [...jobs.values()]) cancelJob(job);
    for (const key of [...leases.keys()]) retireLease(key, true);
    for (const key of [...expiryTimers.keys()]) stopExpiry(key);
    unsubRevocations?.(); unsubAccounts?.(); listeners.clear();
  }
  return {resolveBlob, acquireUrl, invalidateAsset, handleAccountChange, onInvalidate, destroy};
}
