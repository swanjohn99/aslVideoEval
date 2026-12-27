// Resolves locally staged videos (local:<mediaId>) and queued rich-text
// attachments before a Library entry is committed to the server.

const ATTACHMENT_POLL_MS = 500;
const ATTACHMENT_WAIT_TIMEOUT_MS = 120_000;

export function isLocalMediaId(value) {
  return typeof value === 'string' && value.startsWith('local:') && value.length > 6;
}

function isAttachmentNode(node) {
  return Boolean(node && typeof node === 'object' && !Array.isArray(node) &&
    node.type === 'attachment' && typeof node.id === 'string' && node.id.startsWith('attachment:'));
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
  if (isLocalMediaId(value.asset_id)) {
    out.localVideos.add(value.asset_id);
  }
  for (const child of Object.values(value)) collectLocalMediaRefs(child, out);
  return out;
}

export function rewriteLocalVideoIds(value, replacements) {
  if (!replacements?.size || !value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => rewriteLocalVideoIds(item, replacements));
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === 'asset_id' && typeof child === 'string' && replacements.has(child)) {
      out[key] = replacements.get(child);
      continue;
    }
    out[key] = rewriteLocalVideoIds(child, replacements);
  }
  return out;
}

function extractCandidateId(value) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return null;
  const direct = value.asset_id ?? value.assetId;
  if (typeof direct === 'string' && direct) return direct;
  for (const source of [value.asset, value.receipt, value.receipt?.asset, value.result, value.result?.asset]) {
    if (!source || typeof source !== 'object') continue;
    const candidate = source.asset_id ?? source.assetId ?? source.id;
    if (typeof candidate === 'string' && candidate) return candidate;
  }
  return null;
}

function confirmedAssetId(value) {
  const id = extractCandidateId(value);
  return id && !id.startsWith('local:') ? id : null;
}

async function resolveVideoId(localId, {storage, session, owner, jobs, wait}) {
  const mediaId = localId.slice('local:'.length);
  const media = session.store?.getMedia ? await session.store.getMedia(mediaId, owner) : null;
  const fromMedia = confirmedAssetId(media);
  if (fromMedia) return fromMedia;
  const job = jobs.find(row => row?.mediaId === mediaId) || null;
  const fromJob = confirmedAssetId(job);
  if (fromJob) return fromJob;
  const jobId = job?.id || storage?.records?.get?.(localId)?.job_id || null;
  if (!wait) return null;
  if (!jobId) {
    throw Object.assign(new Error('Imported local video upload job is unavailable. Re-import the library archive.'), {status: 422});
  }
  if (job?.status === 'failed' && typeof session.retry === 'function') {
    await session.retry(jobId);
  }
  if (typeof session.awaitSynced !== 'function') return null;
  const synced = await session.awaitSynced(jobId);
  return confirmedAssetId(synced);
}

async function waitForAttachmentSync(attId, {storage, session, owner}) {
  const deadline = Date.now() + ATTACHMENT_WAIT_TIMEOUT_MS;
  storage?.attachmentUploads?.wake?.();
  for (;;) {
    if (String(storage?.user?.id || '') !== String(owner)) return false;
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
        globalThis.window?.removeEventListener?.('still-media-cache-changed', done);
        resolve();
      };
      const timer = setTimeout(done, ATTACHMENT_POLL_MS);
      if (typeof timer === 'object' && typeof timer?.unref === 'function') timer.unref();
      globalThis.window?.addEventListener?.('still-media-cache-changed', done, {once: true});
    });
  }
}

async function resolveLocalVideos(localVideos, ctx) {
  const replacements = new Map();
  if (!localVideos.size) return replacements;
  const jobs = ctx.session.store?.listJobs && ctx.owner ? await ctx.session.store.listJobs(ctx.owner) : [];
  for (const localId of localVideos) {
    const serverAssetId = await resolveVideoId(localId, {...ctx, jobs});
    if (!serverAssetId) return null;
    replacements.set(localId, serverAssetId);
  }
  return replacements;
}

async function resolvePendingAttachments(attachments, ctx) {
  if (!attachments.size || !ctx.session.store?.getMedia || !ctx.owner) return true;
  for (const attId of attachments) {
    const rec = await ctx.session.store.getMedia(attId, ctx.owner);
    if (rec?.kind !== 'attachment-upload' || rec.status === 'synced') continue;
    if (rec.metadata?.attachmentFailure) {
      throw Object.assign(new Error(rec.metadata.attachmentFailure.message || 'Attachment upload failed.'), {status: 422});
    }
    if (!ctx.wait) return false;
    const synced = await waitForAttachmentSync(attId, ctx);
    if (!synced) return false;
  }
  return true;
}

export function createLibraryMediaResolver({storage} = {}) {
  return async function resolveMedia(entry, {wait = false} = {}) {
    const {localVideos, attachments} = collectLocalMediaRefs(entry);
    if (!localVideos.size && !attachments.size) return {ready: true, changed: false, entry};
    const session = storage?.mediaSession || null;
    const owner = storage?.user?.id ?? null;
    if (!session) return {ready: localVideos.size === 0, changed: false, entry};
    await session.ready;
    const ctx = {storage, session, owner, wait};
    const replacements = await resolveLocalVideos(localVideos, ctx);
    if (!replacements) return {ready: false, changed: false, entry};
    if (!await resolvePendingAttachments(attachments, ctx)) return {ready: false, changed: false, entry};
    if (!replacements.size) return {ready: true, changed: false, entry};
    return {ready: true, changed: true, entry: rewriteLocalVideoIds(entry, replacements)};
  };
}
