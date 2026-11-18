// Durable upload scheduler; HTTP protocol lives exclusively in cloudflare-media-transport.js.
// No DOM dependencies. Every server request carries a stable clientRequestId.
const randomId = () => globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2);
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason || new Error('Aborted'));
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason || new Error('Aborted')); }, { once: true });
});
const isCompleted = result => !!result && (result.committed === true || result.published === true ||
  result.status === 'committed' || result.status === 'synced' || result.state === 'committed' ||
  result.workflow?.status === 'committed' ||
  result.asset?.id || result.receipt?.id);
const errorMessage = error => error instanceof Error ? error.message : String(error);
const retryable = error => !error?.status || error.status === 408 || error.status === 409 ||
  error.status === 425 || error.status === 429 || error.status >= 500;

export function createUploadManager({ store, transport, accountId, ownerId = randomId(),
  inspectMetadata, leaseMs = 30000, now = Date.now, autoStart = true, onChange = () => {} } = {}) {
  if (!store || !transport) throw new TypeError('Upload manager requires a store and transport.');
  if (!accountId) throw new TypeError('An authenticated account ID is required.');
  let account = String(accountId);
  let generation = 0;
  let running = null;
  let active = null;
  let activeJob = null;
  const abandoned = new Set();
  const publish = job => { try { onChange(job); } catch (error) { console.error(error); } };
  const alive = (token, owner = account) => {
    if (token !== generation || account !== owner) throw new Error('Upload stopped because the account changed.');
  };
  const acquireQueueLease = () => store.acquireQueueLease(account, ownerId, leaseMs);

  async function enqueue({ blob, mediaId = randomId(), clientRequestId = randomId(), destination,
    workflowId = null, filename, metadata = {}, commitWorkflow = true } = {}) {
    if (!destination) throw new TypeError('Upload destination is required.');
    const owner = account;
    const id = String(clientRequestId);
    const existing = await store.getJob(id, owner);
    if (existing) return existing; // caller retries an existing canonical operation
    const job = { id, clientRequestId: id, destination, workflowId, filename,
      metadata, commitWorkflow, status: 'queued', attempts: 0, nextAttemptAt: 0,
      nextPart: 1, uploadId: null, partSize: null };
    if (!(blob instanceof Blob)) throw new TypeError('A Blob is required for a new upload.');
    let saved;
    try { saved = await store.saveLocal({ id: mediaId, owner, blob, kind: destination.kind || 'upload', job }); }
    catch (error) {
      const duplicate = await store.getJob(id, owner);
      if (duplicate) return duplicate;
      throw error;
    }
    abandoned.delete(id);
    publish(saved.job);
    if (autoStart) void pumpQueue().catch(error => console.warn('Upload queue paused:', errorMessage(error)));
    return saved.job;
  }

  async function ensureLease(token, owner, signal) {
    alive(token, owner);
    if (signal?.aborted) throw signal.reason || new Error('Upload canceled');
    if (!(await store.acquireQueueLease(owner, ownerId, leaseMs))) {
      const lost = new Error('Another tab owns the upload queue.');
      lost.leaseLost = true;
      throw lost;
    }
    alive(token, owner);
  }

  async function reconcileJob(jobOrId, { token = generation, signal } = {}) {
    const owner = account;
    const id = typeof jobOrId === 'string' ? jobOrId : jobOrId.id;
    const job = await store.getJob(id, owner);
    if (!job || job.status === 'synced') return job;
    await ensureLease(token, owner, signal);
    const result = await transport.findUploadByClientRequest({
      clientRequestId: job.clientRequestId, workflowId: job.workflowId, destination: job.destination, signal,
    });
    alive(token, owner);
    if (isCompleted(result)) {
      const done = await store.completeJob(id, result, owner);
      publish(done); return done;
    }
    // A lost byte-completion or commit response can leave a ready workflow.
    // PR1 allows a canonical idempotent commit without resending any bytes.
    if (result?.status === 'ready' && result.workflow_id && job.commitWorkflow) {
      await ensureLease(token, owner, signal);
      const committed = await transport.commitMediaWorkflow({ workflowId: result.workflow_id,
        clientRequestId: job.clientRequestId, uploadId: result.upload_id, signal });
      alive(token, owner);
      if (isCompleted(committed)) {
        const done = await store.completeJob(id, committed, owner);
        publish(done); return done;
      }
    }
    if (result?.upload_id || result?.id || result?.uploadId) {
      let details = result;
      // PR1's by-request lookup returns an upload ID, not its part size.
      // Re-reserve a live workflow rather than guessing the R2 chunk length.
      if (!(result.part_size || result.partSize || job.partSize) && result.workflow_id) {
        await ensureLease(token, owner, signal);
        const reserved = await transport.reserveDeferredUpload({ workflowId: result.workflow_id,
          clientRequestId: job.clientRequestId, signal });
        alive(token, owner);
        details = { ...result, ...reserved };
      }
      const partSize = details.part_size || details.partSize || job.partSize;
      const uploadedParts = details.uploaded_parts || details.uploadedParts || [];
      const nextPart = uploadedParts.length ? Math.max(...uploadedParts.map(part => Number(part.part_number || part.number || part))) + 1 : job.nextPart;
      const updated = await store.updateJob(id, { uploadId: details.upload_id || details.uploadId || details.id,
        workflowId: details.workflow_id || details.workflowId || job.workflowId,
        partSize, nextPart, status: 'queued' }, owner);
      publish(updated);
      return updated;
    }
    if (job.status === 'uploading') {
      const updated = await store.updateJob(id, { status: 'queued' }, owner);
      publish(updated); return updated;
    }
    return job;
  }

  async function processJob(start, token, owner, signal) {
    let job = await reconcileJob(start, { token, signal });
    if (!job || job.status === 'synced' || abandoned.has(job.id)) return;
    const blob = await store.readBlob(job.mediaId, owner);
    if (!blob) throw new Error('Local media is missing. Restore the recording before retrying.');
    await ensureLease(token, owner, signal);
    job = await store.updateJob(job.id, { status: 'uploading', lastError: null }, owner);
    publish(job);
    let uploadId = job.uploadId, partSize = job.partSize, ticket = null;
    let workflowId = job.workflowId;
    if (!uploadId && !workflowId && inspectMetadata) {
      const valid = value => ['duration', 'width', 'height'].every(key =>
        Number.isFinite(value?.[key]) && value[key] > 0 && value[key] <= (key === 'duration' ? 86400 : 16384));
      const metadata = valid(job.metadata) ? job.metadata : await inspectMetadata(blob);
      if (!valid(metadata)) throw new Error('The video has invalid duration or dimensions.');
      await ensureLease(token, owner, signal);
      job = await store.updateJob(job.id, {metadata,
        filename: job.filename || job.destination?.filename || 'submission.webm'}, owner);
    }
    if (!uploadId) {
      await ensureLease(token, owner, signal);
      ticket = await transport.reserveDeferredUpload({ clientRequestId: job.clientRequestId,
        workflowId, destination: job.destination, filename: job.filename,
        mime: blob.type, size: blob.size, metadata: job.metadata, signal });
      alive(token, owner);
      workflowId = ticket?.workflow_id || ticket?.workflow?.id || workflowId;
      if (isCompleted(ticket)) {
        const done = await store.completeJob(job.id, ticket, owner); publish(done); return;
      }
      uploadId = ticket?.upload_id || ticket?.uploadId || ticket?.id;
      partSize = ticket?.part_size || ticket?.partSize;
      if (!uploadId && transport.initializeMultipartUpload) {
        await ensureLease(token, owner, signal);
        ticket = await transport.initializeMultipartUpload({ clientRequestId: job.clientRequestId,
          workflowId, reservationId: ticket?.reservation_id || ticket?.reservationId,
          destination: job.destination, filename: job.filename, mime: blob.type, size: blob.size, signal });
        alive(token, owner);
        uploadId = ticket?.upload_id || ticket?.uploadId || ticket?.id;
        partSize = ticket?.part_size || ticket?.partSize;
        workflowId = ticket?.workflow_id || ticket?.workflow?.id || workflowId;
      }
      if (!uploadId) throw new Error('The server did not issue a resumable upload ID.');
      if (!Number.isSafeInteger(partSize) || partSize <= 0) throw new Error('Upload reservation has no valid part size.');
      job = await store.updateJob(job.id, { uploadId, partSize, workflowId, nextPart: 1 }, owner);
      publish(job);
    }
    if (!Number.isSafeInteger(partSize) || partSize <= 0) throw new Error('Cannot resume without the server part size.');
    const parts = Math.ceil(blob.size / partSize);
    for (let number = Math.max(1, job.nextPart || 1); number <= parts; number++) {
      await ensureLease(token, owner, signal);
      if (abandoned.has(job.id)) throw new Error('Upload discarded');
      const bytes = blob.slice((number - 1) * partSize, Math.min(number * partSize, blob.size));
      await transport.uploadPart({ uploadId, partNumber: number, blob: bytes,
        clientRequestId: job.clientRequestId, workflowId, signal });
      alive(token, owner);
      job = await store.updateJob(job.id, { nextPart: number + 1, bytesSent: Math.min(number * partSize, blob.size) }, owner);
      publish(job);
    }
    await ensureLease(token, owner, signal);
    let outcome = await transport.completeUploadBytes({ uploadId, clientRequestId: job.clientRequestId,
      workflowId, destination: job.destination, signal });
    alive(token, owner);
    if (workflowId && job.commitWorkflow) {
      await ensureLease(token, owner, signal);
      outcome = await transport.commitMediaWorkflow({ workflowId,
        clientRequestId: job.clientRequestId, uploadId, destination: job.destination, signal });
      alive(token, owner);
    }
    if (!isCompleted(outcome)) {
      // Completed bytes are not a published/committed destination. Reconcile instead
      // of treating a network success as durable server confirmation.
      await ensureLease(token, owner, signal);
      const canonical = await transport.findUploadByClientRequest({
        clientRequestId: job.clientRequestId, workflowId, destination: job.destination, signal,
      });
      alive(token, owner);
      if (!isCompleted(canonical)) throw new Error('Upload bytes were received but server confirmation is pending.');
      outcome = canonical;
    }
    if (abandoned.has(job.id)) return;
    const synced = await store.completeJob(job.id, outcome, owner);
    publish(synced);
  }

  async function pumpQueue() {
    if (running) return running;
    const owner = account, token = generation;
    running = (async () => {
      if (!(await acquireQueueLease())) return false;
      try {
        const jobs = await store.listJobs(owner);
        const candidates = jobs.filter(job => ['queued', 'uploading', 'failed'].includes(job.status) &&
          (job.nextAttemptAt || 0) <= now()).sort((a, b) => a.createdAt - b.createdAt);
        for (const job of candidates) {
          if (owner !== account || token !== generation) break;
          if (!(await store.acquireQueueLease(owner, ownerId, leaseMs))) break;
          const controller = new AbortController();
          active = controller; activeJob = job.id;
          try { await processJob(job, token, owner, controller.signal); }
          catch (error) {
            if (token !== generation || abandoned.has(job.id)) break;
            if (error.leaseLost) break;
            const attempts = (job.attempts || 0) + 1;
            const nextAttemptAt = retryable(error) ? now() + Math.min(60000, 1000 * 2 ** Math.min(attempts, 6)) : Number.MAX_SAFE_INTEGER;
            const failed = await store.updateJob(job.id, { status: 'failed', attempts,
              nextAttemptAt, lastError: errorMessage(error) }, owner);
            publish(failed);
          } finally { if (active === controller) { active = null; activeJob = null; } }
        }
        return true;
      } finally { await store.releaseQueueLease(owner, ownerId); }
    })();
    try { return await running; }
    finally { running = null; }
  }

  async function retry(id) {
    const owner = account;
    const job = await store.getJob(id, owner);
    if (!job) throw new Error('Upload job was not found for this account.');
    if (job.status === 'synced') return job;
    const updated = await store.updateJob(id, { status: 'queued', nextAttemptAt: 0, lastError: null }, owner);
    publish(updated);
    if (autoStart) void pumpQueue().catch(error => console.warn(error));
    return updated;
  }

  async function discard(id) {
    const owner = account;
    const job = await store.getJob(id, owner);
    if (!job) return false;
    abandoned.add(id);
    if (activeJob === id) active?.abort();
    // Keep local recovery data if server-side discard fails.
    if (job.workflowId && transport.discardMediaWorkflow) {
      await transport.discardMediaWorkflow({ workflowId: job.workflowId,
        clientRequestId: job.clientRequestId, uploadId: job.uploadId });
    }
    const removed = await store.discardJob(id, owner);
    publish({ ...job, status: 'discarded' });
    return removed;
  }

  async function awaitSynced(id, { signal, timeoutMs = 120000, pollMs = 400 } = {}) {
    const owner = account, start = now();
    for (;;) {
      if (account !== owner) throw new Error('Account changed while awaiting synchronization.');
      const job = await store.getJob(id, owner);
      if (!job) throw new Error('Upload was discarded or does not exist.');
      if (job.status === 'synced') return job.outcome;
      if (job.status === 'failed' && job.nextAttemptAt === Number.MAX_SAFE_INTEGER) throw new Error(job.lastError || 'Upload failed.');
      if (signal?.aborted) throw signal.reason || new Error('Aborted');
      if (now() - start >= timeoutMs) throw new Error('Timed out waiting for server synchronization.');
      await sleep(pollMs, signal);
    }
  }

  async function handleAccountChange(nextAccountId) {
    if (!nextAccountId) throw new TypeError('A valid next account ID is required.');
    if (String(nextAccountId) === account) return;
    generation++;
    active?.abort();
    account = String(nextAccountId);
    abandoned.clear();
    // Never discard another account's cached media or queued uploads.
    if (autoStart) {
      const previous = running;
      void Promise.resolve(previous).catch(() => undefined).then(() => pumpQueue())
        .catch(error => console.warn(error));
    }
  }

  return { enqueue, retry, discard, awaitSynced, pumpQueue, reconcileJob,
    acquireQueueLease, handleAccountChange, get accountId() { return account; } };
}
