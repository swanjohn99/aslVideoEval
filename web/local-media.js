// Shared local-media reference contract, immediate local:<mediaId> playback,
// non-blocking pending-media resolution, and sync notification recovery.

export const LOCAL_MEDIA_PREFIX = 'local:';
export const ATTACHMENT_ID_PREFIX = 'attachment:';

export const MEDIA_SYNC_EVENTS = Object.freeze({
  VIDEO_SYNCED: 'still-media-synced',
  VIDEO_SAVED: 'still-video-saved',
  CACHE_CHANGED: 'still-media-cache-changed'
});

const ATTACHMENT_POLL_MS = 500;
const ATTACHMENT_WAIT_TIMEOUT_MS = 120_000;

export function isLocalMediaId(value) {
  return typeof value === 'string' &&
    value.startsWith(LOCAL_MEDIA_PREFIX) &&
    value.length > LOCAL_MEDIA_PREFIX.length;
}

export function toLocalMediaRef(mediaId) {
  if (isLocalMediaId(mediaId)) return mediaId;
  const id = String(mediaId || '').trim();
  if (!id) throw new TypeError('A nonempty local media ID is required.');
  return `${LOCAL_MEDIA_PREFIX}${id}`;
}

export function parseLocalMediaId(value) {
  return isLocalMediaId(value) ? value.slice(LOCAL_MEDIA_PREFIX.length) : null;
}

export function isAttachmentNode(node) {
  return Boolean(
    node &&
    typeof node === 'object' &&
    !Array.isArray(node) &&
    node.type === 'attachment' &&
    typeof node.id === 'string' &&
    node.id.startsWith(ATTACHMENT_ID_PREFIX)
  );
}

export function collectLocalMediaRefs(value, out = {localVideos: new Set(), attachments: new Set()}) {
  if (!value || typeof value !== 'object') return out;
  if (Array.isArray(value)) {
    for (const item of value) collectLocalMediaRefs(item, out);
    return out;
  }
  if (isAttachmentNode(value)) {
    out.attachments.add(value.id);
    return out;
  }
  if (isLocalMediaId(value.asset_id)) out.localVideos.add(value.asset_id);
  if (isLocalMediaId(value.assetId)) out.localVideos.add(value.assetId);
  for (const child of Object.values(value)) collectLocalMediaRefs(child, out);
  return out;
}

export function rewriteLocalVideoIds(value, replacements) {
  if (!replacements?.size || !value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => rewriteLocalVideoIds(item, replacements));
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if ((key === 'asset_id' || key === 'assetId') && typeof child === 'string' && replacements.has(child)) {
      out[key] = replacements.get(child);
      continue;
    }
    out[key] = rewriteLocalVideoIds(child, replacements);
  }
  return out;
}

function pickNested(obj, key1, key2) {
  const first = obj[key1];
  if (!first || typeof first !== 'object') return null;
  return key2 ? first[key2] : first;
}

function extractCandidateId(value) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return null;
  const direct = value.asset_id ?? value.assetId;
  if (typeof direct === 'string' && direct) return direct;
  const workflow = pickNested(value, 'outcome', 'workflow');
  const sources = [
    value.asset,
    value.receipt,
    pickNested(value, 'receipt', 'asset'),
    value.result,
    pickNested(value, 'result', 'asset'),
    value.outcome,
    pickNested(value, 'outcome', 'asset'),
    pickNested(value, 'outcome', 'committed_receipt'),
    pickNested(value, 'outcome', 'committedReceipt'),
    pickNested(value, 'outcome', 'canonical_receipt'),
    workflow ? workflow.committed_receipt : null,
    value.committed_receipt,
    value.committedReceipt,
    value.canonical_receipt
  ];
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    const candidate = source.asset_id ?? source.assetId ?? source.id;
    if (typeof candidate === 'string' && candidate) return candidate;
  }
  return null;
}

export function extractConfirmedAssetId(value) {
  const id = extractCandidateId(value);
  return id && !isLocalMediaId(id) ? id : null;
}

export function dispatchMediaSyncEvent(name, detail = null, eventTarget = globalThis.window) {
  if (!eventTarget?.dispatchEvent || !name) return;
  try {
    const event = detail && typeof CustomEvent === 'function'
      ? new CustomEvent(name, {detail})
      : new Event(name);
    eventTarget.dispatchEvent(event);
  } catch {
    // Advisory notification; durable state in IndexedDB remains authoritative.
  }
}

export async function readLocalMediaBlob(localRef, {session, owner, expectedOwner} = {}) {
  const mediaId = parseLocalMediaId(localRef);
  if (!mediaId) throw new TypeError('A local:<mediaId> reference is required.');
  if (!session) throw new Error('Local media storage is unavailable.');
  await session.ready;
  const account = String(owner ?? session.userId ?? '');
  if (!account) throw new Error('An authenticated account is required for local playback.');
  if (typeof expectedOwner === 'function' && String(expectedOwner() ?? '') !== account) {
    throw new Error('Local recording is unavailable for this account.');
  }
  if (!session.store?.readBlob) throw new Error('Local media store is unavailable.');
  const blob = await session.store.readBlob(mediaId, account);
  if (typeof expectedOwner === 'function' && String(expectedOwner() ?? '') !== account) {
    throw new Error('Local recording is unavailable for this account.');
  }
  if (!blob) throw new Error('Local recording is unavailable for this account.');
  return blob;
}

export async function acquireLocalMediaUrl(localRef, {
  session,
  owner,
  expectedOwner,
  createObjectURL = blob => URL.createObjectURL(blob),
  revokeObjectURL = url => URL.revokeObjectURL(url)
} = {}) {
  const mediaId = parseLocalMediaId(localRef);
  const blob = await readLocalMediaBlob(localRef, {session, owner, expectedOwner});
  const url = createObjectURL(blob);
  let released = false;
  return {
    url,
    local: true,
    mediaId,
    release() {
      if (released) return;
      released = true;
      try { revokeObjectURL(url); } catch { /* ignore revoke errors */ }
    }
  };
}

function isTerminalVideoJob(job) {
  if (!job) return false;
  return job.stage === 'terminal_failure' ||
    job.stage === 'authentication_required' ||
    (job.status === 'failed' && job.stage !== 'retry_wait');
}

function resolveNonWaitingVideoState(localId, mediaId, {media, job, storedJobId, missingJobMessage}) {
  if (isTerminalVideoJob(job)) {
    return {
      status: 'failed',
      assetId: null,
      failure: {
        id: localId,
        mediaId,
        jobId: job.id || storedJobId || null,
        stage: job.stage || 'terminal_failure',
        code: job.stage === 'authentication_required' ? 'AUTH_REQUIRED' : 'MEDIA_UPLOAD_FAILED',
        message: job.lastError || 'Video upload failed.',
        recoverable: Boolean(media)
      }
    };
  }
  if (!job && !storedJobId && !media) {
    return {
      status: 'unavailable',
      assetId: null,
      failure: {
        id: localId,
        mediaId,
        jobId: null,
        stage: 'missing',
        code: 'MEDIA_UNAVAILABLE',
        message: missingJobMessage,
        recoverable: false
      }
    };
  }
  return {status: 'uploading', assetId: null};
}

async function awaitVideoUploadJob({session, job, jobId, missingJobMessage}) {
  if (!jobId) throw Object.assign(new Error(missingJobMessage), {status: 422});
  if (job && job.status === 'failed' && typeof session.retry === 'function') await session.retry(jobId);
  if (typeof session.awaitSynced !== 'function') return {status: 'uploading', assetId: null};
  const synced = await session.awaitSynced(jobId);
  const syncedAssetId = extractConfirmedAssetId(synced);
  return {status: syncedAssetId ? 'ready' : 'uploading', assetId: syncedAssetId};
}

async function resolveVideoId(localId, {storage, session, owner, jobs, aliases, wait, missingJobMessage}) {
  const mediaId = parseLocalMediaId(localId);
  if (!mediaId) return {status: 'uploading', assetId: null};
  const media = session.store && session.store.getMedia ? await session.store.getMedia(mediaId, owner) : null;
  const fromMedia = extractConfirmedAssetId(media);
  if (fromMedia) return {status: 'ready', assetId: fromMedia};
  const storedRec = storage && storage.records && storage.records.get ? storage.records.get(localId) : null;
  const storedJobId = (storedRec && storedRec.job_id) || null;
  const job = jobs.find(row => row && (row.mediaId === mediaId || (storedJobId && row.id === storedJobId))) || null;
  const fromJob = extractConfirmedAssetId(job);
  if (fromJob) return {status: 'ready', assetId: fromJob};
  const alias = aliases.find(row => row && row.mediaId === mediaId) || null;
  const fromAlias = extractConfirmedAssetId(alias);
  if (fromAlias) return {status: 'ready', assetId: fromAlias};
  if (!wait) return resolveNonWaitingVideoState(localId, mediaId, {media, job, storedJobId, missingJobMessage});
  return awaitVideoUploadJob({session, job, jobId: (job && job.id) || storedJobId || null, missingJobMessage});
}

async function waitForAttachmentSync(attId, {storage, session, owner, eventTarget = globalThis.window}) {
  const deadline = Date.now() + ATTACHMENT_WAIT_TIMEOUT_MS;
  storage?.attachmentUploads?.wake?.();
  for (;;) {
    if (storage?.user?.id != null && String(storage.user.id) !== String(owner)) return false;
    const rec = await session.store.getMedia(attId, owner);
    if (!rec || rec.kind !== 'attachment-upload' || rec.status === 'synced') return true;
    if (rec.metadata?.attachmentFailure) {
      throw Object.assign(new Error(rec.metadata.attachmentFailure.message || 'Attachment upload failed.'), {status: 422});
    }
    if (Date.now() >= deadline) return false;
    await new Promise(resolve => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        eventTarget?.removeEventListener?.(MEDIA_SYNC_EVENTS.CACHE_CHANGED, done);
        resolve();
      };
      const timer = setTimeout(done, ATTACHMENT_POLL_MS);
      if (typeof timer === 'object' && typeof timer?.unref === 'function') timer.unref();
      eventTarget?.addEventListener?.(MEDIA_SYNC_EVENTS.CACHE_CHANGED, done, {once: true});
    });
  }
}

async function resolveLocalVideos(localVideos, ctx) {
  const replacements = new Map();
  const pendingVideos = [];
  const failedVideos = [];
  const unavailableVideos = [];
  if (!localVideos.size) return {replacements, pendingVideos, failedVideos, unavailableVideos};
  const jobs = ctx.session.store?.listJobs && ctx.owner ? await ctx.session.store.listJobs(ctx.owner) : [];
  const aliases = ctx.session.store?.listAssetAliases && ctx.owner ? await ctx.session.store.listAssetAliases(ctx.owner) : [];
  for (const localId of localVideos) {
    const resolved = await resolveVideoId(localId, {...ctx, jobs, aliases});
    if (resolved.assetId) {
      replacements.set(localId, resolved.assetId);
      continue;
    }
    if (resolved.status === 'failed') {
      failedVideos.push(resolved.failure);
      continue;
    }
    if (resolved.status === 'unavailable') {
      unavailableVideos.push(resolved.failure);
      continue;
    }
    pendingVideos.push(localId);
    if (ctx.wait) return {replacements: null, pendingVideos, failedVideos, unavailableVideos};
  }
  const allResolved = pendingVideos.length === 0 && failedVideos.length === 0 && unavailableVideos.length === 0;
  return {replacements: allResolved ? replacements : null, pendingVideos, failedVideos, unavailableVideos};
}

async function resolvePendingAttachments(attachments, ctx) {
  const pendingAttachments = [];
  const failedAttachments = [];
  if (!attachments.size || !ctx.session.store?.getMedia || !ctx.owner) {
    return {ready: true, pendingAttachments, failedAttachments};
  }
  for (const attId of attachments) {
    const rec = await ctx.session.store.getMedia(attId, ctx.owner);
    if (rec?.kind !== 'attachment-upload' || rec.status === 'synced') continue;
    if (rec.metadata?.attachmentFailure) {
      if (ctx.wait) {
        throw Object.assign(new Error(rec.metadata.attachmentFailure.message || 'Attachment upload failed.'), {status: 422});
      }
      failedAttachments.push({
        id: attId,
        code: rec.metadata.attachmentFailure.code || 'ATTACHMENT_UPLOAD_FAILED',
        message: rec.metadata.attachmentFailure.message || 'Attachment upload failed.',
        recoverable: true
      });
      continue;
    }
    if (!ctx.wait) {
      pendingAttachments.push(attId);
      continue;
    }
    const synced = await waitForAttachmentSync(attId, ctx);
    if (!synced) {
      pendingAttachments.push(attId);
      return {ready: false, pendingAttachments, failedAttachments};
    }
  }
  return {ready: pendingAttachments.length === 0 && failedAttachments.length === 0, pendingAttachments, failedAttachments};
}

function buildReadyMediaResult(entry, replacements) {
  if (!replacements.size) {
    return {
      ready: true,
      status: 'ready',
      changed: false,
      entry,
      pendingVideos: [],
      pendingAttachments: [],
      failedVideos: [],
      failedAttachments: [],
      replacements
    };
  }
  return {
    ready: true,
    status: 'ready',
    changed: true,
    entry: rewriteLocalVideoIds(entry, replacements),
    pendingVideos: [],
    pendingAttachments: [],
    failedVideos: [],
    failedAttachments: [],
    replacements
  };
}

function buildPendingMediaResult(entry, {status, pendingVideos, pendingAttachments, failedVideos, failedAttachments}) {
  return {
    ready: false,
    status,
    changed: false,
    entry,
    pendingVideos,
    pendingAttachments,
    failedVideos,
    failedAttachments,
    replacements: new Map()
  };
}

async function resolveReadySessionContext({explicitSession, explicitOwner, storage}) {
  const session = explicitSession || (storage && storage.mediaSession) || null;
  const storageUserId = storage && storage.user ? storage.user.id : null;
  const owner = explicitOwner ?? storageUserId ?? (session ? session.userId : null);
  if (!session || !owner) return null;
  try { await session.ready; } catch { return null; }
  return session.store ? {session, owner} : null;
}

export function createPendingMediaResolver({
  storage = null,
  session: explicitSession = null,
  owner: explicitOwner = null,
  eventTarget = globalThis.window,
  missingJobMessage = 'Local video upload job is unavailable.'
} = {}) {
  return async function resolveMedia(entry, {wait = false} = {}) {
    const {localVideos, attachments} = collectLocalMediaRefs(entry);
    if (!localVideos.size && !attachments.size) return buildReadyMediaResult(entry, new Map());
    const readyCtx = await resolveReadySessionContext({explicitSession, explicitOwner, storage});
    if (!readyCtx) {
      return buildPendingMediaResult(entry, {
        status: 'unavailable',
        pendingVideos: [...localVideos],
        pendingAttachments: [...attachments],
        failedVideos: [],
        failedAttachments: []
      });
    }
    const ctx = {storage, session: readyCtx.session, owner: readyCtx.owner, wait, eventTarget, missingJobMessage};
    const {replacements, pendingVideos, failedVideos, unavailableVideos} = await resolveLocalVideos(localVideos, ctx);
    if (wait && !replacements) {
      const status = failedVideos.length ? 'failed' : (unavailableVideos.length ? 'unavailable' : 'uploading');
      return buildPendingMediaResult(entry, {
        status,
        pendingVideos,
        pendingAttachments: [...attachments],
        failedVideos,
        failedAttachments: []
      });
    }
    const attachmentState = await resolvePendingAttachments(attachments, ctx);
    if (!replacements || !attachmentState.ready) {
      const status = failedVideos.length || attachmentState.failedAttachments.length
        ? 'failed'
        : (unavailableVideos.length ? 'unavailable' : 'uploading');
      return buildPendingMediaResult(entry, {
        status,
        pendingVideos,
        pendingAttachments: attachmentState.pendingAttachments,
        failedVideos: [...failedVideos, ...unavailableVideos],
        failedAttachments: attachmentState.failedAttachments
      });
    }
    return buildReadyMediaResult(entry, replacements);
  };
}

export function subscribePendingMediaSync({
  storage = null,
  session: explicitSession = null,
  owner: explicitOwner = null,
  onEvent = () => {},
  eventTarget = globalThis.window
} = {}) {
  const resolver = createPendingMediaResolver({storage, session: explicitSession, owner: explicitOwner, eventTarget});
  let disposed = false;
  const activeOwner = () => {
    const id = explicitOwner ?? storage?.user?.id ?? explicitSession?.userId ?? storage?.mediaSession?.userId ?? null;
    return id != null ? String(id) : null;
  };
  const notify = detail => {
    if (disposed) return;
    const expected = activeOwner();
    if (detail?.accountId != null && expected != null && String(detail.accountId) !== expected) return;
    try { onEvent(detail || {type: 'change'}); } catch (error) { console.error(error); }
  };
  const onVideoSynced = event => notify({type: MEDIA_SYNC_EVENTS.VIDEO_SYNCED, ...(event?.detail || {})});
  const onVideoSaved = event => notify({type: MEDIA_SYNC_EVENTS.VIDEO_SAVED, ...(event?.detail || {})});
  const onCacheChanged = event => notify({type: MEDIA_SYNC_EVENTS.CACHE_CHANGED, ...(event?.detail || {})});
  const onOnline = () => notify({type: 'online'});

  eventTarget?.addEventListener?.(MEDIA_SYNC_EVENTS.VIDEO_SYNCED, onVideoSynced);
  eventTarget?.addEventListener?.(MEDIA_SYNC_EVENTS.VIDEO_SAVED, onVideoSaved);
  eventTarget?.addEventListener?.(MEDIA_SYNC_EVENTS.CACHE_CHANGED, onCacheChanged);
  eventTarget?.addEventListener?.('online', onOnline);

  const session = explicitSession || storage?.mediaSession || null;
  const seenSynced = new Set();
  const unsubscribeSession = typeof session?.subscribe === 'function'
    ? session.subscribe(snapshot => {
        if (disposed || !Array.isArray(snapshot?.jobs)) return;
        for (const job of snapshot.jobs) {
          if (job?.status === 'synced' && !seenSynced.has(job.id)) {
            seenSynced.add(job.id);
            notify({
              type: 'session-job-synced',
              accountId: snapshot.userId,
              jobId: job.id,
              mediaId: job.mediaId || null,
              localId: job.mediaId ? toLocalMediaRef(job.mediaId) : null,
              assetId: extractConfirmedAssetId(job)
            });
          }
        }
      })
    : null;

  return {
    reconcile(entry) {
      return resolver(entry, {wait: false});
    },
    unsubscribe() {
      if (disposed) return;
      disposed = true;
      eventTarget?.removeEventListener?.(MEDIA_SYNC_EVENTS.VIDEO_SYNCED, onVideoSynced);
      eventTarget?.removeEventListener?.(MEDIA_SYNC_EVENTS.VIDEO_SAVED, onVideoSaved);
      eventTarget?.removeEventListener?.(MEDIA_SYNC_EVENTS.CACHE_CHANGED, onCacheChanged);
      eventTarget?.removeEventListener?.('online', onOnline);
      unsubscribeSession?.();
    }
  };
}
