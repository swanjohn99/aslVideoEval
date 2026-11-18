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

  async function saveLocal({ id = uuid(), blob, owner, kind = 'upload', pins = [], job = null, disposable = false, metadata = {} } = {}) {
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
          status: previous?.status || 'local', disposable: previous?.disposable || disposable });
        record.pins = [...new Set([...(previous?.pins || []), ...pins, ...(jobKey ? ['upload:' + jobKey] : [])])];
        media.put(record);
        if (job) {
          const entry = { ...job, key: jobKey, id: job.id, owner: account, mediaId: id,
            createdAt: job.createdAt || now(), updatedAt: now() };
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

  function updateJob(id, patch, owner) {
    const key = makeKey(ownerOf(owner), id);
    return transact(['jobs'], 'readwrite', (tx, set) => {
      const store = tx.objectStore('jobs');
      const request = store.get(key);
      request.onsuccess = () => {
        if (!request.result) { tx.abort(); return; }
        const next = { ...request.result, ...patch, key, owner: ownerOf(owner), updatedAt: now() };
        store.put(next); set(next);
      };
    });
  }

  function completeJob(id, outcome, owner) {
    const key = makeKey(ownerOf(owner), id);
    return transact(['jobs', 'media'], 'readwrite', (tx, set) => {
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
          job.status = 'synced'; job.outcome = outcome; job.nextAttemptAt = null; job.updatedAt = now();
          media.status = 'synced'; media.disposable = true; media.updatedAt = now();
          media.pins = (media.pins || []).filter(pin => pin !== 'upload:' + key);
          jobs.put(job); mediaStore.put(media); set(job);
        };
      };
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

  // A lease is per account and is acquired atomically across all tabs. Expired leases
  // can be taken over; callers must renew/re-check before every remote operation.
  function acquireQueueLease(ownerId, holder, ttlMs = 15000) {
    const key = makeKey(ownerOf(ownerId), 'upload-queue');
    return transact(['leases'], 'readwrite', (tx, set) => {
      const store = tx.objectStore('leases');
      const request = store.get(key);
      request.onsuccess = () => {
        const lease = request.result;
        if (lease && lease.expiresAt > now() && lease.holder !== holder) { set(false); return; }
        store.put({ key, holder, expiresAt: now() + ttlMs });
        set(true);
      };
    });
  }
  function releaseQueueLease(ownerId, holder) {
    const key = makeKey(ownerOf(ownerId), 'upload-queue');
    return transact(['leases'], 'readwrite', (tx, set) => {
      const store = tx.objectStore('leases');
      const request = store.get(key);
      request.onsuccess = () => {
        if (request.result?.holder === holder) { store.delete(key); set(true); }
        else set(false);
      };
    });
  }

  async function evictDisposableMedia({ owner, targetBytes = Infinity, olderThan = Infinity } = {}) {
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
          if (!current || !current.disposable || (current.pins || []).length ||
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
        const job = { id: clientRequestId, clientRequestId, destination: { kind: 'submission', assignment_id: assignmentId,
          filename, recording_source: response.headers.get('X-Recording-Source') || 'uploaded',
          evaluation_attempt_id: response.headers.get('X-Evaluation-Attempt-Id') || undefined },
          status: 'queued', attempts: 0, nextPart: 1, createdAt: now() };
        try { await saveLocal({ id, blob, owner: account, kind: 'submission', job }); imported++; }
        catch (error) { if (!(await getJob(clientRequestId, account))) throw error; }
      }
      // Delete only after a committed replacement exists, never before.
      if (await getJob(clientRequestId, account)) await cache.delete(request);
    }
    return imported;
  }

  return { open, saveLocal, readBlob, getMedia, getJob, listJobs, listMedia, addPin, removePin,
    updateJob, completeJob, discardJob, acquireQueueLease, releaseQueueLease,
    importLegacyPending, evictDisposableMedia, close: async () => (await open()).close() };
}
