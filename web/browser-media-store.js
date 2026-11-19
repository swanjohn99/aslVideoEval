// Durable, account-scoped browser media and upload journal. No network or UI dependencies.
// PR4 owns wiring this module into the current page/storage facades.
const DATABASE_VERSION = 1;
const DB_NAME = 'clipresponse-media-v1';
const asPromise = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
});
const makeKey = (owner, id) => String(owner) + ':' + String(id);
const uuid = () => globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2) + Date.now().toString(36);

export function createBrowserMediaStore({ indexedDB = globalThis.indexedDB, dbName = DB_NAME, accountId = 'local', now = Date.now } = {}) {
  if (!indexedDB) throw new Error('Persistent browser storage (IndexedDB) is not available.');
  let dbPromise;
  const open = () => dbPromise ||= new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('media')) db.createObjectStore('media', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('jobs')) db.createObjectStore('jobs', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('leases')) db.createObjectStore('leases', { keyPath: 'key' });
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('Could not open persistent media store'));
    request.onblocked = () => reject(new Error('Close other tabs using the old media database, then retry.'));
  });

  async function transact(stores, mode, schedule) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(stores, mode);
      let value;
      let failed = false;
      const set = result => { value = result; };
      transaction.oncomplete = () => resolve(value);
      transaction.onabort = () => { failed = true; reject(transaction.error || new Error('Media transaction aborted')); };
      transaction.onerror = () => { /* onabort rejects the entire transaction */ };
      try { schedule(transaction, set); }
      catch (error) {
        if (!failed) { try { transaction.abort(); } catch {} reject(error); }
      }
    });
  }

  const ownerOf = owner => String(owner ?? accountId);
  const get = async (store, key) => {
    const db = await open();
    return asPromise(db.transaction(store, 'readonly').objectStore(store).get(key));
  };
  const all = async store => {
    const db = await open();
    return asPromise(db.transaction(store, 'readonly').objectStore(store).getAll());
  };

  async function saveLocal({ id = uuid(), blob, owner, kind = 'upload', pins = [], job = null, disposable = false, metadata = {},
    attemptMetadata = null, recordingSource = null, submitIntent = null } = {}) {
    if (!(blob instanceof Blob) || !blob.size) throw new TypeError('A nonempty Blob is required for a durable media save.');
    const account = ownerOf(owner);
    const key = makeKey(account, id);
    const jobKey = job ? makeKey(account, job.id) : null;
    return transact(job ? ['media', 'jobs'] : ['media'], 'readwrite', (tx, set) => {
      const media = tx.objectStore('media');
      const lookup = media.get(key);
      lookup.onsuccess = () => {
        const previous = lookup.result;
        if (previous && (previous.size !== blob.size || previous.blob.type !== blob.type)) {
          tx.abort(); return;
        }
        const record = previous || { key, id, owner: account, createdAt: now() };
        Object.assign(record, { blob, size: blob.size, kind, metadata, updatedAt: now(),
          status: previous?.status || (kind === 'download' ? 'downloaded' : 'local'),
          disposable: previous?.disposable || disposable });
        record.pins = [...new Set([...(previous?.pins || []), ...pins,
          ...(jobKey ? ['upload:' + jobKey] : []),
          ...(submitIntent ? ['final-submission:' + jobKey] : [])])];
        media.put(record);
        if (job) {
          const entry = { ...job, key: jobKey, id: job.id, owner: account, mediaId: id,
            createdAt: job.createdAt || now(), updatedAt: now(),
            attemptMetadata: attemptMetadata ?? job.attemptMetadata ?? null,
            recordingSource: recordingSource ?? job.recordingSource ?? job.destination?.recording_source ?? null,
            submitIntent: submitIntent ?? job.submitIntent ?? null,
            stage: job.stage || 'local_persisted', manifest: job.manifest || null,
            acknowledgedParts: job.acknowledgedParts || [] };
          // add() deliberately rejects duplicate job IDs and rolls back the blob write.
          tx.objectStore('jobs').add(entry);
          set({ media: record, job: entry });
        } else set({ media: record });
      };
    });
  }

  const readBlob = async (id, owner) => (await get('media', makeKey(ownerOf(owner), id)))?.blob || null;
  const getMedia = (id, owner) => get('media', makeKey(ownerOf(owner), id));
  const getJob = (id, owner) => get('jobs', makeKey(ownerOf(owner), id));
  const listJobs = async owner => (await all('jobs')).filter(job => job.owner === ownerOf(owner));
  const listMedia = async owner => (await all('media')).filter(media => media.owner === ownerOf(owner));

  function changePins(id, pin, add, owner) {
    if (!pin) throw new TypeError('A nonempty pin reason is required.');
    const key = makeKey(ownerOf(owner), id);
    return transact(['media'], 'readwrite', (tx, set) => {
      const store = tx.objectStore('media');
      const request = store.get(key);
      request.onsuccess = () => {
        const media = request.result;
        if (!media) { tx.abort(); return; }
        const pins = new Set(media.pins || []);
        if (add) pins.add(pin); else pins.delete(pin);
        media.pins = [...pins]; media.updatedAt = now();
        store.put(media); set(media);
      };
    });
  }
  const addPin = (id, pin, owner) => changePins(id, pin, true, owner);
  const removePin = (id, pin, owner) => changePins(id, pin, false, owner);

  // Fence every scheduler mutation inside the same IndexedDB transaction as the job.
  // A former tab cannot acknowledge bytes or mark a job committed after losing its lease.
  function withLease(tx, owner, lease, proceed) {
    if (!lease) return proceed();
    const check = tx.objectStore('leases').get(makeKey(owner, 'upload-queue'));
    check.onsuccess = () => {
      const current = check.result;
      if (!current || current.holder !== lease.holder || current.token !== lease.token ||
          current.expiresAt <= now()) { tx.abort(); return; }
      proceed();
    };
  }

  function updateJob(id, patch, owner, lease) {
    const account = ownerOf(owner), key = makeKey(account, id);
    return transact(lease ? ['jobs', 'leases'] : ['jobs'], 'readwrite', (tx, set) => {
      withLease(tx, account, lease, () => {
        const store = tx.objectStore('jobs');
        const request = store.get(key);
        request.onsuccess = () => {
          if (!request.result) { tx.abort(); return; }
          const next = { ...request.result, ...patch, key, owner: account, updatedAt: now() };
          store.put(next); set(next);
        };
      });
    });
  }

  function completeJob(id, outcome, owner, lease) {
    const account = ownerOf(owner), key = makeKey(account, id);
    return transact(lease ? ['jobs', 'media', 'leases'] : ['jobs', 'media'], 'readwrite', (tx, set) => {
      withLease(tx, account, lease, () => {
        const jobs = tx.objectStore('jobs');
        const request = jobs.get(key);
        request.onsuccess = () => {
          const job = request.result;
          if (!job) { tx.abort(); return; }
          const mediaStore = tx.objectStore('media');
          const mediaRequest = mediaStore.get(makeKey(job.owner, job.mediaId));
          mediaRequest.onsuccess = () => {
            const media = mediaRequest.result;
            if (!media) { tx.abort(); return; }
            job.status = 'synced'; job.stage = 'media_committed'; job.outcome = outcome;
            job.nextAttemptAt = null; job.updatedAt = now();
            media.status = 'synced'; media.disposable = media.kind !== 'recording'; media.updatedAt = now();
            media.pins = (media.pins || []).filter(pin => pin !== 'upload:' + key);
            jobs.put(job); mediaStore.put(media); set(job);
          };
        };
      });
    });
  }

  // Acknowledgements are session-scoped; a replacement upload ID invalidates all of them.
  function acknowledgePart(id, uploadId, part, owner, lease) {
    const account = ownerOf(owner), key = makeKey(account, id);
    return transact(lease ? ['jobs', 'leases'] : ['jobs'], 'readwrite', (tx, set) => {
      withLease(tx, account, lease, () => {
        const jobs = tx.objectStore('jobs'), request = jobs.get(key);
        request.onsuccess = () => {
          const job = request.result;
          if (!job || job.uploadId !== uploadId) { tx.abort(); return; }
          const acknowledgements = new Map((job.acknowledgedParts || []).map(x => [x.number, x]));
          acknowledgements.set(part.number, part);
          job.acknowledgedParts = [...acknowledgements.values()].sort((a, b) => a.number - b.number);
          job.bytesSent = job.acknowledgedParts.reduce((n, x) => n + x.size, 0);
          job.updatedAt = now();
          jobs.put(job); set(job);
        };
      });
    });
  }

  function discardJob(id, owner) {
    const key = makeKey(ownerOf(owner), id);
    return transact(['jobs', 'media'], 'readwrite', (tx, set) => {
      const jobs = tx.objectStore('jobs');
      const request = jobs.get(key);
      request.onsuccess = () => {
        const job = request.result;
        if (!job) { set(false); return; }
        const mediaStore = tx.objectStore('media');
        const mediaKey = makeKey(job.owner, job.mediaId);
        const mediaRequest = mediaStore.get(mediaKey);
        mediaRequest.onsuccess = () => {
          const media = mediaRequest.result;
          jobs.delete(key);
          if (media) {
            media.pins = (media.pins || []).filter(pin => pin !== 'upload:' + key);
            if (media.pins.length) mediaStore.put(media);
            else mediaStore.delete(mediaKey); // explicit discard, never quota eviction
          }
          set(true);
        };
      };
    });
  }

  // A lease is account-scoped. The random token changes on every takeover and is
  // checked in the same transaction as each scheduler write.
  function claimQueueLease(ownerId, holder, ttlMs = 30000) {
    const key = makeKey(ownerOf(ownerId), 'upload-queue');
    return transact(['leases'], 'readwrite', (tx, set) => {
      const leases = tx.objectStore('leases'), request = leases.get(key);
      request.onsuccess = () => {
        const prior = request.result;
        if (prior && prior.expiresAt > now() && prior.holder !== holder) { set(null); return; }
        const token = prior?.holder === holder && prior.expiresAt > now() ? prior.token : uuid();
        const lease = { key, holder, token, expiresAt: now() + ttlMs };
        leases.put(lease); set({ holder, token, expiresAt: lease.expiresAt });
      };
    });
  }
  async function acquireQueueLease(ownerId, holder, ttlMs = 30000) {
    return !!(await claimQueueLease(ownerId, holder, ttlMs));
  }
  function renewQueueLease(ownerId, holder, token, ttlMs = 30000) {
    const key = makeKey(ownerOf(ownerId), 'upload-queue');
    return transact(['leases'], 'readwrite', (tx, set) => {
      const leases = tx.objectStore('leases'), request = leases.get(key);
      request.onsuccess = () => {
        const prior = request.result;
        if (!prior || prior.holder !== holder || prior.token !== token || prior.expiresAt <= now()) {
          set(false); return;
        }
        leases.put({ ...prior, expiresAt: now() + ttlMs }); set(true);
      };
    });
  }
  function releaseQueueLease(ownerId, holder, token) {
    const key = makeKey(ownerOf(ownerId), 'upload-queue');
    return transact(['leases'], 'readwrite', (tx, set) => {
      const leases = tx.objectStore('leases'), request = leases.get(key);
      request.onsuccess = () => {
        if (request.result?.holder === holder &&
            (!token || request.result.token === token)) { leases.delete(key); set(true); }
        else set(false);
      };
    });
  }

  async function evictDisposableMedia({ owner, targetBytes = Infinity, olderThan = 0 } = {}) {
    const account = ownerOf(owner);
    const [media, jobs] = await Promise.all([listMedia(account), listJobs(account)]);
    const busy = new Set(jobs.filter(job => !['synced', 'discarded'].includes(job.status)).map(job => job.mediaId));
    const candidates = media.filter(item => item.disposable && ['downloaded', 'synced'].includes(item.status) &&
      !(item.pins || []).length && !busy.has(item.id) && now() - item.updatedAt >= olderThan)
      .sort((a, b) => a.updatedAt - b.updatedAt);
    let bytes = 0;
    for (const item of candidates) {
      if (bytes >= targetBytes) break;
      // Recheck inside the write transaction; another tab may have pinned it.
      await transact(['media', 'jobs'], 'readwrite', (tx, set) => {
        const store = tx.objectStore('media');
        const request = store.get(item.key);
        request.onsuccess = () => {
          const current = request.result;
          if (!current || current.owner !== account || !current.disposable ||
              (current.pins || []).length || now() - current.updatedAt < olderThan ||
              !['downloaded', 'synced'].includes(current.status)) { set(0); return; }
          const lookup = tx.objectStore('jobs').getAll();
          lookup.onsuccess = () => {
            if (lookup.result.some(job => job.owner === account && job.mediaId === current.id &&
              !['synced', 'discarded'].includes(job.status))) { set(0); return; }
            store.delete(current.key); set(current.size);
          };
        };
      }).then(deleted => { bytes += deleted || 0; });
    }
    return bytes;
  }

  async function importLegacyPending({ owner, cacheStorage = globalThis.caches, origin = globalThis.location?.origin || 'https://local.invalid' } = {}) {
    const account = ownerOf(owner);
    if (!cacheStorage) return 0;
    const name = 'still-cloud-pending-v1-' + account;
    if (!(await cacheStorage.keys()).includes(name)) return 0;
    const cache = await cacheStorage.open(name);
    let imported = 0;
    for (const request of await cache.keys()) {
      const url = new URL(request.url, origin);
      if (!url.pathname.startsWith('/pending-submissions/')) continue;
      const assignmentId = decodeURIComponent(url.pathname.slice('/pending-submissions/'.length));
      const clientRequestId = 'legacy-pending:' + assignmentId;
      const id = 'pending:' + assignmentId;
      const existing = await getJob(clientRequestId, account);
      if (!existing) {
        const response = await cache.match(request);
        if (!response) continue;
        const blob = await response.blob();
        const filename = decodeURIComponent(response.headers.get('X-Filename') || 'submission.mp4');
        const recordingSource = response.headers.get('X-Recording-Source') || 'uploaded';
        const attemptId = response.headers.get('X-Attempt-Id') ||
          response.headers.get('X-Evaluation-Attempt-Id') || null;
        const timedPlaybackManifest = response.headers.get('X-Timed-Playback-Manifest');
        let playbackManifest = null;
        if (timedPlaybackManifest) {
          try { playbackManifest = JSON.parse(decodeURIComponent(timedPlaybackManifest)); }
          catch { throw new Error('Legacy timed playback manifest is invalid; retaining the original cache entry.'); }
        }
        const submitIntentHeader = response.headers.get('X-Local-Submit-Intent');
        let submitIntent = null;
        if (submitIntentHeader) {
          try { submitIntent = JSON.parse(decodeURIComponent(submitIntentHeader)); }
          catch { throw new Error('Legacy submit intent is invalid; retaining the original cache entry.'); }
        }
        const job = { id: clientRequestId, clientRequestId,
          destination: { kind: 'submission', assignment_id: assignmentId, filename,
            recording_source: recordingSource, evaluation_attempt_id: attemptId || undefined },
          filename, recordingSource, attemptMetadata: { attemptId, timedPlaybackManifest: playbackManifest },
          submitIntent, stage: 'local_persisted', status: 'queued',
          attempts: 0, nextPart: 1, createdAt: now() };
        try { await saveLocal({ id, blob, owner: account, kind: 'submission', job,
          recordingSource, attemptMetadata: job.attemptMetadata, submitIntent }); imported++; }
        catch (error) { if (!(await getJob(clientRequestId, account))) throw error; }
      }
      // Delete only after a committed replacement exists, never before.
      if ((await getJob(clientRequestId, account)) && (await readBlob(id, account))) await cache.delete(request);
    }
    return imported;
  }

  return { open, saveLocal, readBlob, getMedia, getJob, listJobs, listMedia, addPin, removePin,
    updateJob, completeJob, acknowledgePart, discardJob, acquireQueueLease, claimQueueLease,
    renewQueueLease, releaseQueueLease,
    importLegacyPending, evictDisposableMedia, close: async () => (await open()).close() };
}
