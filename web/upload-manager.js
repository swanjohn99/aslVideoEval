// Durable, account-scoped media scheduler. All byte-transfer HTTP stays in the transport.
// "media_committed" is not a student's final Submit; submitIntent has its own lifecycle.
const randomId = () => globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2);
const errorMessage = error => error instanceof Error ? error.message : String(error);
const committed = response => response?.committed === true || response?.media_committed === true ||
  ['committed', 'synced', 'media_committed'].includes(response?.status) ||
  ['committed', 'media_committed'].includes(response?.state) ||
  response?.workflow?.status === 'committed';
const field = (object, snake, camel) => object?.[snake] ?? object?.[camel];
const validMetadata = value => ['duration', 'width', 'height'].every(key =>
  Number.isFinite(value?.[key]) && value[key] > 0 && value[key] <= (key === 'duration' ? 86400 : 16384));
const sha256 = async blob => [...new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))]
  .map(byte => byte.toString(16).padStart(2, '0')).join('');
const retryable = error => {
  if (['FORBIDDEN', 'SUPERSEDED', 'STALE_DESTINATION', 'CONTENT_MISMATCH',
    'INVALID_MEDIA', 'INVALID_MANIFEST', 'BAD_REQUEST', 'ALREADY_SUBMITTED'].includes(error?.code)) return false;
  return error?.code === 'WORKFLOW_BUSY' || !error?.status ||
    [408, 425, 429].includes(error.status) || error.status >= 500;
};
const retryAfterMs = (value, now) => {
  if (value == null) return null;
  const raw = String(value).trim();
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? Math.max(0, parsed - now()) : null;
};
const permanent = job => job?.stage === 'terminal_failure' || job?.stage === 'authentication_required';
const finished = job => job?.status === 'synced' || job?.stage === 'media_committed';
const recoverable = job => !finished(job) && !permanent(job) &&
  ['queued', 'uploading', 'failed'].includes(job?.status);
const acknowledged = (result, manifest) => {
  const list = field(result, 'verified_parts', 'verifiedParts') ??
    field(result, 'uploaded_parts', 'uploadedParts') ?? [];
  const known = new Map((manifest?.parts || []).map(part => [part.part_number, part]));
  const verified = [];
  for (const value of Array.isArray(list) ? list : []) {
    const number = Number(typeof value === 'number' ? value : value?.part_number ?? value?.number);
    const expected = known.get(number);
    if (!expected) continue;
    const digest = typeof value === 'object' ? value.sha256 ?? value.digest ?? value.checksum : null;
    const size = typeof value === 'object' ? value.size : null;
    if (digest && digest !== expected.sha256) continue;
    if (size != null && Number(size) !== expected.size) continue;
    verified.push({ number, size: expected.size, sha256: expected.sha256,
      etag: typeof value === 'object' ? value.etag ?? value.ETag ?? null : null });
  }
  return verified.sort((a, b) => a.number - b.number);
};

export function createUploadManager({ store, transport, accountId, ownerId = randomId(),
  inspectMetadata, leaseMs = 30000, renewalMs = 10000, partSize = 8 * 1024 * 1024,
  now = Date.now, random = Math.random, timers = globalThis, environment = globalThis,
  autoStart = true, onChange = () => {} } = {}) {
  if (!store || !transport) throw new TypeError('Upload manager requires a store and transport.');
  if (!accountId) throw new TypeError('An authenticated account ID is required.');
  let account = String(accountId), generation = 0, running = null, active = null;
  let activeJob = null, retryTimer = null, renewalTimer = null, currentLease = null;
  let stopped = false, waitingForLease = false, pendingWake = false;
  let retryEpoch = 0;
  const abandoned = new Set();
  const registration = new Map();
  const registerFlights = new Map();
  const progressActivity = new Map();
  const publish = job => { try { onChange(job); } catch (error) { console.error(error); } };
  const online = () => environment?.navigator?.onLine !== false;
  const alive = (generationAtStart, owner, signal) => {
    if (generationAtStart !== generation || owner !== account || signal?.aborted) {
      const error = new Error('Upload stopped because ownership or account changed.');
      error.leaseLost = true; throw error;
    }
  };
  const clearRetryTimer = () => {
    retryEpoch++;
    if (retryTimer != null) timers.clearTimeout(retryTimer);
    retryTimer = null;
  };
  const clearRenewal = () => {
    if (renewalTimer != null) timers.clearInterval(renewalTimer);
    renewalTimer = null;
  };
  const sleep = (ms, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('Aborted'));
    const done = () => { timers.clearTimeout(timer); signal?.removeEventListener?.('abort', abort); resolve(); };
    const abort = () => { timers.clearTimeout(timer); reject(signal.reason || new Error('Aborted')); };
    const timer = timers.setTimeout(done, ms);
    timer?.unref?.();
    signal?.addEventListener('abort', abort, { once: true });
  });
  function noteProgress(id, bytes) {
    const previous = progressActivity.get(id);
    if (!previous || bytes > previous.bytes) progressActivity.set(id, { bytes, at: now() });
  }
  async function acquire(owner = account) {
    if (store.claimQueueLease) return store.claimQueueLease(owner, ownerId, leaseMs);
    return await store.acquireQueueLease(owner, ownerId, leaseMs) ? { holder: ownerId, token: ownerId } : null;
  }
  async function ensureLease(lease, owner, token, signal) {
    alive(token, owner, signal);
    if (!lease) { const error = new Error('Upload lease was lost.'); error.leaseLost = true; throw error; }
    const ok = store.renewQueueLease
      ? await store.renewQueueLease(owner, lease.holder, lease.token, leaseMs)
      : await store.acquireQueueLease(owner, ownerId, leaseMs);
    if (!ok) {
      const error = new Error('Another tab now owns the upload queue.');
      error.leaseLost = true; active?.abort(error); throw error;
    }
    alive(token, owner, signal);
  }
  const save = async (job, patch, lease, owner, token, signal) => {
    await ensureLease(lease, owner, token, signal);
    const next = await store.updateJob(job.id, patch, owner, lease);
    alive(token, owner, signal);
    publish(next); return next;
  };
  const complete = async (job, result, lease, owner, token, signal) => {
    if (!committed(result)) throw new Error('Server has not confirmed media commit.');
    await ensureLease(lease, owner, token, signal);
    const next = await store.completeJob(job.id, result, owner, lease);
    alive(token, owner, signal);
    noteProgress(job.id, Number.MAX_SAFE_INTEGER);
    publish(next); return next;
  };

  async function enqueue({ blob, mediaId = randomId(), clientRequestId = randomId(), destination,
    workflowId = null, filename, metadata = {}, commitWorkflow = true, attemptMetadata = null,
    recordingSource = null, submitIntent = null, pins = [] } = {}) {
    if (!destination) throw new TypeError('Upload destination is required.');
    if (!(blob instanceof Blob) || !blob.size) throw new TypeError('A nonempty Blob is required.');
    const owner = account, id = String(clientRequestId);
    const prior = await store.getJob(id, owner);
    if (prior) return prior;
    const job = { id, clientRequestId: id, destination, workflowId, filename,
      metadata, attemptMetadata, recordingSource, submitIntent, commitWorkflow,
      stage: 'local_persisted', status: 'queued', attempts: 0, nextAttemptAt: 0,
      uploadId: null, partSize: null, manifest: null, acknowledgedParts: [], bytesSent: 0 };
    let saved;
    try {
      saved = await store.saveLocal({ id: mediaId, owner, blob, kind: destination.kind || 'upload',
        job, pins, attemptMetadata, recordingSource, submitIntent });
    } catch (error) {
      const duplicate = await store.getJob(id, owner);
      if (duplicate) return duplicate;
      throw error;
    }
    abandoned.delete(id);
    noteProgress(id, 0);
    publish(saved.job);
    wake();
    return saved.job;
  }

  // Acceptance after Use/Save/Post is separate from recording persistence.
  // The store creates the upload job, attachment journal, and recovery pins
  // atomically, with no Blob rewrite. Wake the single upload pump afterward.
  async function acceptMedia(args) {
    if (!store.acceptMedia) throw new Error('Atomic media acceptance is unavailable.');
    const receipt = await store.acceptMedia({...args,owner:account});
    const job = await store.getJob(receipt.jobId,account);
    if (!job) throw new Error('Accepted media has no durable upload job.');
    abandoned.delete(job.id);
    noteProgress(job.id,0);publish(job);wake();
    return receipt;
  }

  // Incremental hashing: only one part is ever materialized in memory at a time,
  // and every completed digest is durably journaled before the next digest.
  async function prepareManifest(job, blob, lease, owner, token, signal, size = partSize) {
    const old = job.manifest?.part_size === size ? job.manifest.parts || [] : [];
    const parts = [...old];
    job = await save(job, { stage: 'manifest_preparing', status: 'queued' }, lease, owner, token, signal);
    const total = Math.ceil(blob.size / size);
    for (let number = parts.length + 1; number <= total; number++) {
      alive(token, owner, signal);
      const part = blob.slice((number - 1) * size, Math.min(number * size, blob.size));
      const hash = await sha256(part);
      job = await save(job, { manifest: { part_size: size, parts: [...parts,
        { part_number: number, size: part.size, sha256: hash }] } }, lease, owner, token, signal);
      parts.push({ part_number: number, size: part.size, sha256: hash });
    }
    if (parts.length !== total) throw new Error('Local upload manifest is incomplete.');
    return save(job, { manifest: { part_size: size, parts }, stage: 'manifest_ready' },
      lease, owner, token, signal);
  }

  async function registerJob(start, blob, lease, owner, token, signal) {
    let job = await store.getJob(start.id, owner);
    if (job.workflowId || job.uploadId) return job;
    if (!validMetadata(job.metadata) && inspectMetadata) {
      let metadata;
      try { metadata = await inspectMetadata(blob); }
      catch (error) {
        throw Object.assign(new Error(errorMessage(error)), { code: 'INVALID_MEDIA' });
      }
      if (!validMetadata(metadata)) throw Object.assign(
        new Error('The video has invalid duration or dimensions.'), { code: 'INVALID_MEDIA' });
      job = await save(job, { metadata }, lease, owner, token, signal);
    }
    if (!job.manifest?.parts?.length) job = await prepareManifest(job, blob, lease, owner, token, signal);
    job = await save(job, { stage: 'workflow_registering' }, lease, owner, token, signal);
    const args = { clientRequestId: job.clientRequestId, destination: job.destination,
      filename: job.filename || job.destination?.filename || 'submission.webm',
      mime: blob.type, size: blob.size, metadata: job.metadata,
      manifest: job.manifest, attemptMetadata: job.attemptMetadata,
      recordingSource: job.recordingSource, signal };
    const registered = transport.beginMediaWorkflow
      ? await transport.beginMediaWorkflow(args)
      : await transport.reserveDeferredUpload(args);
    alive(token, owner, signal);
    if (committed(registered)) return complete(job, registered, lease, owner, token, signal);
    const workflowId = field(registered, 'workflow_id', 'workflowId') || registered?.workflow?.id || null;
    const uploadId = field(registered, 'upload_id', 'uploadId') || null;
    job = await save(job, { workflowId, uploadId, partSize: field(registered, 'part_size', 'partSize') || null,
      acknowledgedParts: [], stage: 'workflow_registered' }, lease, owner, token, signal);
    return job;
  }

  // A pump and an explicit Done/Submit may race to register the same request.
  // Share that flight, so neither creates an independent workflow/session.
  async function registerOnce(job, blob, lease, owner, token, signal) {
    const key = owner + ':' + job.id;
    if (registerFlights.has(key)) return registerFlights.get(key);
    const flight = registerJob(job, blob, lease, owner, token, signal);
    registerFlights.set(key, flight);
    try { return await flight; }
    finally { if (registerFlights.get(key) === flight) registerFlights.delete(key); }
  }

  // Done/Submit can register the durable workflow without sending any media bytes.
  async function ensureWorkflow(id) {
    const owner = account, token = generation;
    const key = owner + ':' + id;
    if (registration.has(key)) return registration.get(key);
    const action = (async () => {
      const existing = await store.getJob(id, owner);
      if (!existing) throw new Error('Upload job not found.');
      if (finished(existing) || existing.workflowId) return existing;
      const lease = currentLease || await acquire(owner);
      if (!lease) throw Object.assign(new Error('Another tab is uploading this account.'), { code: 'WORKFLOW_BUSY' });
      const independent = !currentLease;
      const controller = new AbortController();
      try {
        await ensureLease(lease, owner, token, controller.signal);
        const blob = await store.readBlob(existing.mediaId, owner);
        if (!blob) throw new Error('Local media is unavailable.');
        return await registerOnce(existing, blob, lease, owner, token, controller.signal);
      } finally {
        if (independent) await store.releaseQueueLease(owner, lease.holder, lease.token);
      }
    })();
    registration.set(key, action);
    try { return await action; }
    finally { registration.delete(key); }
  }

  async function reconcileJob(jobOrId, { token = generation, signal, lease = currentLease } = {}) {
    const owner = account, id = typeof jobOrId === 'string' ? jobOrId : jobOrId.id;
    let job = await store.getJob(id, owner);
    if (!job || finished(job)) return job;
    await ensureLease(lease, owner, token, signal);
    const result = await transport.findUploadByClientRequest({
      clientRequestId: job.clientRequestId, workflowId: job.workflowId,
      destination: job.destination, signal });
    alive(token, owner, signal);
    if (committed(result)) return complete(job, result, lease, owner, token, signal);
    if (result?.status === 'ready' && (field(result, 'workflow_id', 'workflowId') || job.workflowId) &&
        job.commitWorkflow) {
      const workflowId = field(result, 'workflow_id', 'workflowId') || job.workflowId;
      await ensureLease(lease, owner, token, signal);
      const outcome = await transport.commitMediaWorkflow({
        workflowId, clientRequestId: job.clientRequestId,
        uploadId: field(result, 'upload_id', 'uploadId') || job.uploadId, signal });
      alive(token, owner, signal);
      if (committed(outcome)) return complete(job, outcome, lease, owner, token, signal);
    }
    // After UPLOAD_EXPIRED, never revive the old R2 upload handle returned by a
    // stale by-request lookup. Reserve a fresh session under the SAME workflow.
    if (job.renewUpload) return save(job, {
      uploadId: null, acknowledgedParts: [], bytesSent: 0, nextPart: 1,
      stage: 'workflow_registered', status: 'queued'
    }, lease, owner, token, signal);
    const remoteId = field(result, 'upload_id', 'uploadId') || null;
    let remoteSize = field(result, 'part_size', 'partSize') || job.partSize;
    const workflowId = field(result, 'workflow_id', 'workflowId') || job.workflowId;
    if (remoteId && !remoteSize && workflowId) {
      await ensureLease(lease, owner, token, signal);
      const ticket = await transport.reserveDeferredUpload({
        workflowId, clientRequestId: job.clientRequestId, signal });
      alive(token, owner, signal);
      remoteSize = field(ticket, 'part_size', 'partSize');
    }
    const sameSession = !!remoteId && remoteId === job.uploadId;
    const verified = result && remoteId && remoteSize === job.manifest?.part_size
      ? acknowledged(result, job.manifest) : [];
    job = await save(job, {
      workflowId, uploadId: remoteId, partSize: remoteSize,
      acknowledgedParts: verified, nextPart: 1,
      bytesSent: verified.reduce((total, p) => total + p.size, 0),
      stage: workflowId ? 'workflow_registered' : 'local_persisted',
      status: 'queued',
    }, lease, owner, token, signal);
    if (!sameSession) noteProgress(id, 0);
    return job;
  }

  async function reserveSession(job, blob, lease, owner, token, signal) {
    await ensureLease(lease, owner, token, signal);
    const ticket = await transport.reserveDeferredUpload({
      clientRequestId: job.clientRequestId, workflowId: job.workflowId,
      destination: job.destination, filename: job.filename || job.destination?.filename,
      mime: blob.type, size: blob.size, metadata: job.metadata, manifest: job.manifest,
      signal,
    });
    alive(token, owner, signal);
    if (committed(ticket)) return complete(job, ticket, lease, owner, token, signal);
    const uploadId = field(ticket, 'upload_id', 'uploadId');
    const size = Number(field(ticket, 'part_size', 'partSize') || job.partSize);
    if (!uploadId || !Number.isSafeInteger(size) || size <= 0) {
      throw new Error('The server did not provide a valid upload session and part size.');
    }
    if (job.manifest?.part_size !== size) job = await prepareManifest(job, blob, lease, owner, token, signal, size);
    return save(job, { uploadId, partSize: size,
      workflowId: field(ticket, 'workflow_id', 'workflowId') || job.workflowId,
      acknowledgedParts: uploadId === job.uploadId && job.partSize === size ? job.acknowledgedParts : [],
      bytesSent: uploadId === job.uploadId && job.partSize === size ? job.bytesSent : 0,
      renewUpload: false, errorCode: null,
      stage: 'uploading', status: 'queued' }, lease, owner, token, signal);
  }

  async function processJob(start, token, owner, signal, lease) {
    let job = await reconcileJob(start, { token, signal, lease });
    if (!job || finished(job) || abandoned.has(job.id)) return;
    const blob = await store.readBlob(job.mediaId, owner);
    if (!blob) throw Object.assign(new Error('Local media is missing; restore the recording.'), { code: 'CONTENT_MISMATCH' });
    if (!job.workflowId && !job.uploadId) job = await registerOnce(job, blob, lease, owner, token, signal);
    if (finished(job)) return;
    if (!job.manifest?.parts?.length) job = await prepareManifest(job, blob, lease, owner, token, signal);
    if (!job.uploadId || !job.partSize) job = await reserveSession(job, blob, lease, owner, token, signal);
    if (finished(job)) return;
    if (job.manifest.part_size !== job.partSize) job = await prepareManifest(job, blob, lease, owner, token, signal, job.partSize);
    job = await save(job, { status: 'uploading', stage: 'uploading', lastError: null },
      lease, owner, token, signal);
    const verified = new Set((job.acknowledgedParts || []).map(part => part.number));
    for (const item of job.manifest.parts) {
      if (verified.has(item.part_number)) continue;
      await ensureLease(lease, owner, token, signal);
      if (abandoned.has(job.id)) throw new Error('Upload discarded.');
      const bytes = blob.slice((item.part_number - 1) * job.partSize,
        Math.min(item.part_number * job.partSize, blob.size));
      // Never use an unverified part or infer a complete upload from an asset ID.
      if (bytes.size !== item.size || await sha256(bytes) !== item.sha256) {
        throw Object.assign(new Error('Local bytes do not match the saved manifest.'), { code: 'CONTENT_MISMATCH' });
      }
      const baseProgress = job.bytesSent || 0;
      const response = await transport.uploadPart({
        uploadId: job.uploadId, partNumber: item.part_number, blob: bytes,
        size: item.size, sha256: item.sha256, workflowId: job.workflowId,
        clientRequestId: job.clientRequestId, signal,
        onProgress: loaded => noteProgress(job.id, baseProgress + Math.min(item.size, Number(loaded) || 0)),
      });
      alive(token, owner, signal);
      if (response?.verified === false) {
        throw Object.assign(new Error('Server rejected part verification.'), { code: 'CONTENT_MISMATCH' });
      }
      const receipt = { number: item.part_number, size: item.size, sha256: item.sha256,
        etag: response?.etag ?? response?.ETag ?? null };
      await ensureLease(lease, owner, token, signal);
      job = store.acknowledgePart
        ? await store.acknowledgePart(job.id, job.uploadId, receipt, owner, lease)
        : await save(job, { bytesSent: baseProgress + item.size }, lease, owner, token, signal);
      noteProgress(job.id, job.bytesSent || baseProgress + item.size);
      publish(job);
    }
    await ensureLease(lease, owner, token, signal);
    let outcome = await transport.completeUploadBytes({
      uploadId: job.uploadId, clientRequestId: job.clientRequestId, workflowId: job.workflowId,
      destination: job.destination, manifest: job.manifest, signal });
    alive(token, owner, signal);
    if (!committed(outcome) && job.commitWorkflow && job.workflowId) {
      await ensureLease(lease, owner, token, signal);
      outcome = await transport.commitMediaWorkflow({
        workflowId: job.workflowId, uploadId: job.uploadId,
        clientRequestId: job.clientRequestId, destination: job.destination, signal });
      alive(token, owner, signal);
    }
    if (!committed(outcome)) {
      await ensureLease(lease, owner, token, signal);
      outcome = await transport.findUploadByClientRequest({
        clientRequestId: job.clientRequestId, workflowId: job.workflowId, signal });
      alive(token, owner, signal);
    }
    if (!committed(outcome)) throw Object.assign(
      new Error('Media bytes finished but commit acknowledgement is pending.'), { code: 'WORKFLOW_BUSY' });
    if (!abandoned.has(job.id)) await complete(job, outcome, lease, owner, token, signal);
  }

  async function recordFailure(job, error, owner, token, lease) {
    if (generation !== token || owner !== account || error?.leaseLost || abandoned.has(job.id)) return;
    const latest = await store.getJob(job.id, owner);
    if (!latest || finished(latest)) return;
    const attempts = (latest.attempts || 0) + 1;
    if (error?.code === 'UPLOAD_EXPIRED') {
      const updated = await save(latest, { uploadId: null, acknowledgedParts: [],
        bytesSent: 0, nextPart: 1, stage: 'workflow_registered', status: 'queued',
        renewUpload: true, errorCode: 'UPLOAD_EXPIRED',
        attempts, nextAttemptAt: now(), lastError: errorMessage(error) },
      lease, owner, token);
      noteProgress(job.id, 0);
      return updated;
    }
    const auth = error?.status === 401;
    const again = !auth && retryable(error);
    const backoff = Math.min(60000, 2000 * 2 ** Math.min(attempts - 1, 10));
    const jittered = Math.min(60000, Math.round(backoff * (0.8 + random() * 0.4)));
    const retryDelay = retryAfterMs(error?.retryAfter, now);
    const nextAttemptAt = again ? now() + (retryDelay == null ? jittered : Math.max(jittered, retryDelay))
      : Number.MAX_SAFE_INTEGER;
    return save(latest, { status: 'failed', stage: auth ? 'authentication_required' :
      again ? 'retry_wait' : 'terminal_failure', attempts, nextAttemptAt,
      lastError: errorMessage(error), errorCode: error?.code || null },
    lease, owner, token);
  }

  async function scheduleRetry(owner = account) {
    clearRetryTimer();
    const expectedEpoch = retryEpoch;
    if (!autoStart || stopped || !online() || owner !== account) return;
    const jobs = await store.listJobs(owner);
    if (owner !== account || stopped || !online() || expectedEpoch !== retryEpoch) return;
    const available = jobs.filter(job => recoverable(job));
    if (!available.length) { waitingForLease = false; return; }
    const due = available.some(job => (job.nextAttemptAt || 0) <= now());
    const future = available.filter(job => (job.nextAttemptAt || 0) > now())
      .reduce((min, job) => Math.min(min, job.nextAttemptAt), Infinity);
    // A successful pump that leaves immediately runnable work (notably renewal)
    // needs another turn. If a competing tab has the lease, periodically check
    // availability; never spin or allocate more than one timer.
    const next = due ? now() + (waitingForLease ? renewalMs : 0) : future;
    if (next !== Infinity) {
      retryTimer = timers.setTimeout(() => { retryTimer = null; wake(); }, Math.max(0, next - now()));
      retryTimer?.unref?.();
    }
  }

  async function pumpQueue() {
    if (running) return running;
    if (stopped || !online()) return false;
    const owner = account, token = generation;
    const operation = (async () => {
      const lease = await acquire(owner);
      if (!lease || owner !== account || token !== generation) {
        waitingForLease = !lease; return false;
      }
      waitingForLease = false; currentLease = lease;
      const controller = new AbortController();
      active = controller;
      renewalTimer = timers.setInterval(() => {
        void store.renewQueueLease(owner, lease.holder, lease.token, leaseMs).then(ok => {
          if (!ok) controller.abort(Object.assign(new Error('Upload lease lost'), { leaseLost: true }));
        }).catch(error => controller.abort(error));
      }, renewalMs);
      renewalTimer?.unref?.();
      const seen = new Set();
      try {
        // Fresh scan after EACH job, not a snapshot taken when the pump began.
        for (;;) {
          alive(token, owner, controller.signal);
          if (!online()) break;
          const jobs = await store.listJobs(owner);
          const next = jobs.filter(job => recoverable(job) &&
            (job.nextAttemptAt || 0) <= now() && !seen.has(job.id))
            .sort((a, b) => a.createdAt - b.createdAt)[0];
          if (!next) break;
          seen.add(next.id);
          activeJob = next.id;
          try { await processJob(next, token, owner, controller.signal, lease); }
          catch (error) {
            if (error?.leaseLost || controller.signal.aborted || token !== generation) break;
            await recordFailure(next, error, owner, token, lease);
          } finally { activeJob = null; }
        }
        return true;
      } finally {
        clearRenewal(); active = null; currentLease = null;
        await store.releaseQueueLease(owner, lease.holder, lease.token);
      }
    })();
    running = operation;
    try { return await operation; }
    finally {
      if (running === operation) running = null;
      if (owner === account) await scheduleRetry(owner);
      // A visibility/online/enqueue wake that arrived during the previous pump
      // must not disappear in the narrow gap before it settles.
      if (pendingWake) { pendingWake = false; wake(); }
    }
  }

  function wake() {
    clearRetryTimer();
    if (!autoStart || stopped || !online()) return;
    if (running) { pendingWake = true; return; }
    void pumpQueue().catch(error => console.warn('Upload queue paused:', errorMessage(error)));
  }
  const onlineListener = () => wake();
  const offlineListener = () => { clearRetryTimer(); active?.abort(new Error('Network is offline')); };
  const visibilityListener = () => {
    if (environment.document?.visibilityState !== 'hidden') wake();
  };
  environment.addEventListener?.('online', onlineListener);
  environment.addEventListener?.('offline', offlineListener);
  environment.document?.addEventListener?.('visibilitychange', visibilityListener);
  if (autoStart) queueMicrotask(wake);

  async function retry(id) {
    const owner = account, job = await store.getJob(id, owner);
    if (!job) throw new Error('Upload job not found for this account.');
    if (finished(job)) return job;
    const updated = await store.updateJob(id, {
      status: 'queued', stage: job.workflowId ? 'workflow_registered' : 'local_persisted',
      nextAttemptAt: 0, lastError: null, errorCode: null }, owner);
    publish(updated); wake(); return updated;
  }

  async function discard(id) {
    const owner = account, job = await store.getJob(id, owner);
    if (!job) return false;
    if (job.submitIntent?.accepted) throw new Error('An accepted final submission cannot be discarded.');
    abandoned.add(id);
    if (activeJob === id) active?.abort(new Error('Upload discarded.'));
    if (job.workflowId && transport.discardMediaWorkflow) {
      await transport.discardMediaWorkflow({
        workflowId: job.workflowId, clientRequestId: job.clientRequestId,
        uploadId: job.uploadId });
    }
    const removed = await store.discardJob(id, owner);
    publish({ ...job, status: 'discarded' });
    return removed;
  }

  // The 120-second limit measures inactivity, not total transfer duration.
  // XHR byte progress and acknowledged parts both reset it.
  async function awaitSynced(id, { signal, timeoutMs = 120000, pollMs = 400 } = {}) {
    const owner = account;
    let lastBytes = -1, activeSince = now();
    for (;;) {
      if (account !== owner) throw new Error('Account changed while awaiting synchronization.');
      const job = await store.getJob(id, owner);
      if (!job) throw new Error('Upload was discarded or does not exist.');
      if (finished(job)) return job.outcome;
      if (job.stage === 'terminal_failure' || job.stage === 'authentication_required')
        throw new Error(job.lastError || 'Upload needs attention.');
      if (signal?.aborted) throw signal.reason || new Error('Aborted');
      const activity = progressActivity.get(id);
      const bytes = Math.max(job.bytesSent || 0, activity?.bytes || 0);
      if (bytes > lastBytes) { activeSince = now(); lastBytes = bytes; }
      if (activity?.at > activeSince) activeSince = activity.at;
      if (!online()) activeSince = now();
      if (now() - activeSince >= timeoutMs) throw new Error('Upload stalled: no byte progress for 120 seconds.');
      await sleep(pollMs, signal);
    }
  }

  async function handleAccountChange(nextAccountId) {
    if (!nextAccountId) throw new TypeError('A valid next account ID is required.');
    if (String(nextAccountId) === account) return;
    generation++;
    active?.abort(new Error('Account changed'));
    clearRetryTimer();
    account = String(nextAccountId);
    abandoned.clear(); progressActivity.clear();
    if (autoStart) void Promise.resolve(running).catch(() => {}).then(wake);
  }

  function stop() {
    stopped = true; generation++; active?.abort(new Error('Scheduler stopped'));
    clearRetryTimer(); clearRenewal();
    environment.removeEventListener?.('online', onlineListener);
    environment.removeEventListener?.('offline', offlineListener);
    environment.document?.removeEventListener?.('visibilitychange', visibilityListener);
  }
  const acquireQueueLease = () => store.acquireQueueLease(account, ownerId, leaseMs);
  return { enqueue, acceptMedia, retry, discard, awaitSynced, pumpQueue, reconcileJob, ensureWorkflow,
    acquireQueueLease, handleAccountChange, stop, wake,
    get accountId() { return account; } };
}
