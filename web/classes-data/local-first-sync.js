// Shared local-first synchronization primitives reused across Studio domains
// (student assignment responses and lesson discussions).
// Pure helpers + durable media acceptance/journal recovery over browser-media-store.
import {uid} from '../core.js';
import {isLocalMediaId, toLocalMediaRef} from '../local-media.js';
import {
  createIndexedClassStorage,
  createMemoryClassStorage,
  classSyncChannelName
} from './workspace-store.js';

export {classSyncChannelName};

export function createLocalFirstDomainStorage(namespace, indexedDB = globalThis.indexedDB) {
  if (indexedDB) return createIndexedClassStorage(namespace, indexedDB);
  return createMemoryClassStorage();
}

export const createStableOperationId = () =>
  globalThis.crypto?.randomUUID?.() || uid();

// A request preserved for review is durable, but it is no longer queued.
export function preservedReviewError(item) {
  return Object.assign(
    new Error('Preserved for review: ' + (item?.error?.message || 'Open Saved work to compare.')),
    {code: 'PRESERVED_FOR_REVIEW'}
  );
}

export const isValidRevision = value =>
  Number.isSafeInteger(value) && value >= 0;

export function buildStudioRecordOwner(selected, studentId = null) {
  if (selected?.owner) {
    return selected.owner.scope === 'class' && studentId != null && studentId !== '' && !selected.owner.studentId
      ? {...selected.owner, studentId: String(studentId)}
      : structuredClone(selected.owner);
  }
  return {
    scope: 'class',
    classId: String(selected?.class_id || 'unknown'),
    itemId: String(selected?.id || 'unknown'),
    ...(studentId != null && studentId !== '' ? {studentId: String(studentId)} : {})
  };
}

export function richTextToPlainText(nodes) {
  if (!Array.isArray(nodes)) return '';
  const parts = [];
  const visit = node => {
    if (!node) return;
    if (typeof node === 'string') { parts.push(node); return; }
    if (typeof node.text === 'string') parts.push(node.text);
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child);
      if (node.type === 'paragraph') parts.push('\n');
    }
  };
  for (const node of nodes) visit(node);
  return parts.join('').trim();
}

function reviewKindForRecord(comment, hasVideo) {
  const purpose = comment?.purpose;
  if (purpose === 'videoSubmission') return 'Video submission';
  if (purpose === 'writtenSubmission') return 'Written submission';
  if (purpose === 'timedFeedback') return 'Timed feedback';
  if (purpose === 'discussion') return hasVideo ? 'Video reply' : 'Written reply';
  return null;
}

export function extractReviewContent(comment, fallbackKind = 'Comment') {
  const video = Array.isArray(comment?.content?.videos) ? comment.content.videos[0] : null;
  const body = richTextToPlainText(comment?.content?.richText) || '';
  const kind = reviewKindForRecord(comment, Boolean(video)) || fallbackKind;
  const rawAssetId = typeof video?.assetId === 'string' ? video.assetId : null;
  const isLocal = Boolean(rawAssetId && isLocalMediaId(rawAssetId));
  return {
    kind,
    body,
    assetId: isLocal ? null : rawAssetId,
    localAssetId: isLocal ? rawAssetId : null
  };
}

/**
 * Purely applies a list of atomic comment operations (`appendComment`,
 * `updateComment`, `deleteCommentId`) onto a base comment array.
 * Used both for optimistic local UI projection and for revision-verified
 * array reconstruction before sending full-array server saves.
 */
export function applyCommentOperations(baseComments, operations) {
  const merged = Array.isArray(baseComments) ? [...baseComments] : [];
  for (const op of operations || []) {
    const patch = op?.patch || op;
    if (!patch || typeof patch !== 'object') continue;
    const appended = patch.appendComment;
    if (appended && !merged.some(c => c?.id === appended.id)) {
      merged.push(appended);
    }
    const updated = patch.updateComment;
    if (updated) {
      const idx = merged.findIndex(c => c?.id === updated.id);
      if (idx >= 0) merged[idx] = updated;
      else merged.push(updated);
    }
    const deletedId = patch.deleteCommentId;
    if (deletedId) {
      const idx = merged.findIndex(c => c?.id === deletedId);
      if (idx >= 0) merged.splice(idx, 1);
    }
  }
  return merged;
}

/**
 * Computes revision and causal-dependency fields when enqueueing a new
 * revisioned operation at the tail of a per-scope queue.
 */
export function computeQueuedRevisionLink({
  queue,
  expectedRevision = null,
  serverRevision = 0,
  dependsOnRequestId = null
}) {
  const prevTail = Array.isArray(queue) && queue.length ? queue[queue.length - 1] : null;
  const resolvedDependsOn = dependsOnRequestId || (prevTail ? prevTail.client_request_id : null);
  const resolvedExpected = resolvedDependsOn
    ? null
    : (isValidRevision(expectedRevision)
        ? expectedRevision
        : (isValidRevision(serverRevision) ? serverRevision : 0));
  return {
    expectedRevision: resolvedExpected,
    dependsOnRequestId: resolvedDependsOn
  };
}

/**
 * Pops the acknowledged head item from a revisioned queue and unlocks its
 * direct causal successor with `nextBaseRevision`.
 */
export function advanceRevisionedQueue(
  queue,
  acknowledgedRequestId,
  nextBaseRevision,
  {revisionField = 'expected_revision'} = {}
) {
  const list = Array.isArray(queue) ? [...queue] : [];
  if (!list.length || list[0]?.client_request_id !== acknowledgedRequestId) {
    return {changed: false, queue: list};
  }
  const remaining = list.slice(1);
  if (remaining.length && remaining[0]?.depends_on_request_id === acknowledgedRequestId && isValidRevision(nextBaseRevision)) {
    remaining[0] = {
      ...remaining[0],
      [revisionField]: nextBaseRevision,
      depends_on_request_id: null
    };
  }
  return {changed: true, queue: remaining};
}

/**
 * Evaluates whether the head queued operation was already committed on the
 * server (lost acknowledgement) or conflicts with a newer server revision.
 */
export function detectLostAcknowledgement({
  serverLastRequestId = null,
  clientRequestId = null,
  serverRevision = 0,
  expectedRevision = null,
  attempted = false
}) {
  const hasServerReceipt = typeof serverLastRequestId === 'string' && Boolean(serverLastRequestId);
  if (hasServerReceipt && clientRequestId && serverLastRequestId === clientRequestId) {
    return {alreadyCommitted: true, revisionMismatch: false, canCheckLostAck: false};
  }
  if (expectedRevision !== serverRevision) {
    const canCheckLostAck = Boolean(attempted) && !hasServerReceipt;
    return {
      alreadyCommitted: false,
      revisionMismatch: !canCheckLostAck,
      canCheckLostAck
    };
  }
  return {alreadyCommitted: false, revisionMismatch: false, canCheckLostAck: false};
}

/**
 * Determines whether a mutation acknowledgement (including a `replayed: true`
 * lost-acknowledgement response that omits the full collection) has a safe
 * authoritative collection to advance the cached baseline, or whether the
 * caller must fetch authoritative server state first.
 */
export function resolveReplayBaseline({
  ack,
  ackItems = null,
  reconstructedItems = null,
  hasCachedBaseline = false,
  cachedRevision = null,
  expectedRevision = null,
  nextRevision = null
}) {
  if (Array.isArray(ackItems)) {
    return {status: 'ready', items: ackItems};
  }
  if (!ack?.replayed) {
    return {status: 'ready', items: Array.isArray(reconstructedItems) ? reconstructedItems : []};
  }
  if (
    hasCachedBaseline &&
    isValidRevision(cachedRevision) &&
    isValidRevision(expectedRevision) &&
    isValidRevision(nextRevision) &&
    cachedRevision === expectedRevision &&
    nextRevision === expectedRevision + 1 &&
    Array.isArray(reconstructedItems)
  ) {
    return {status: 'ready', items: reconstructedItems};
  }
  return {status: 'fetch_required', items: null};
}

/**
 * Picks the monotonically newer revisioned scope state so a late refresh or
 * delayed acknowledgement never rolls back a newer cached revision or
 * overwrites newer accepted content.
 */
export function selectMonotonicScopeBaseline(current, incoming) {
  const curValid = Boolean(current && isValidRevision(current.revision) && Array.isArray(current.items));
  const incValid = Boolean(incoming && isValidRevision(incoming.revision) && Array.isArray(incoming.items));
  if (!curValid) return incValid ? incoming : null;
  if (!incValid) return current;
  if (current.revision > incoming.revision) {
    return current;
  }
  if (incoming.revision > current.revision) {
    return incoming;
  }
  return {
    revision: incoming.revision,
    items: incoming.items,
    lastRequestId: incoming.lastRequestId || current.lastRequestId || null
  };
}

/**
 * Separates a rejected head item and all of its transitively dependent
 * successors (`depends_on_request_id`) into `preserved`, leaving any
 * independent items in `remaining`.
 */
export function partitionConflictedChain(queue, headRequestId, headError, buildReviewItem) {
  const list = Array.isArray(queue) ? queue : [];
  if (!list.length || list[0]?.client_request_id !== headRequestId) {
    return {preserved: [], remaining: list};
  }
  const blockedIds = new Set([headRequestId]);
  const preserved = [buildReviewItem(list[0], headError, true)];
  const remaining = [];
  for (let i = 1; i < list.length; i++) {
    const item = list[i];
    if (item?.depends_on_request_id && blockedIds.has(item.depends_on_request_id)) {
      blockedIds.add(item.client_request_id);
      preserved.push(buildReviewItem(item, {
        code: 'PREDECESSOR_CONFLICT',
        status: headError?.status || 409,
        message: 'Paused because an earlier offline change conflicted with newer server changes.'
      }, false));
    } else {
      remaining.push(item);
    }
  }
  return {preserved, remaining};
}

/**
 * Resolves pending local media references on a queued entry without blocking
 * on network completion. Calls `onResolved(entry)` if local video IDs were
 * rewritten to confirmed server asset IDs.
 */
export async function resolveQueuedEntryMedia({
  resolver,
  entry,
  onResolved = null
}) {
  if (typeof resolver !== 'function') {
    return {ready: true, status: 'ready', entry, failure: null};
  }
  const resolved = await resolver(entry, {wait: false});
  if (resolved?.ready) {
    const nextEntry = resolved.changed ? resolved.entry : entry;
    if (resolved.changed && typeof onResolved === 'function') {
      await onResolved(nextEntry);
    }
    return {ready: true, status: 'ready', entry: nextEntry, failure: null};
  }
  const failure = resolved?.failedVideos?.[0] || resolved?.failedAttachments?.[0] || null;
  return {
    ready: false,
    status: resolved?.status || 'uploading',
    entry,
    failure: failure || (resolved?.status === 'unavailable'
      ? {code: 'MEDIA_UNAVAILABLE', message: 'Local media storage is unavailable.', recoverable: true}
      : null)
  };
}

/**
 * Releases a media attachment draft entry and its domain pin only if no
 * other pending or preserved-review record still references the token.
 */
export async function releaseMediaAttachmentIfUnused({
  session,
  ownerId,
  attachment,
  isStillReferenced,
  defaultTarget
}) {
  if (!attachment?.attachmentToken || !session) return false;
  try {
    await session.ready;
    const store = session.store;
    if (!store) return false;
    if (typeof isStillReferenced === 'function' && await isStillReferenced(attachment.attachmentToken)) {
      return false;
    }
    const target = attachment.target || defaultTarget;
    if (typeof store.releaseDraftAttachment === 'function') {
      await store.releaseDraftAttachment({
        target,
        attachmentToken: attachment.attachmentToken,
        mediaId: attachment.mediaId || null,
        owner: ownerId
      });
      return true;
    }
    if (attachment.mediaId && attachment.pin && typeof store.removePin === 'function') {
      await store.removePin(attachment.mediaId, attachment.pin, ownerId);
      return true;
    }
  } catch (error) {
    console.warn('Could not release domain media pin:', error?.message || error);
  }
  return false;
}

/**
 * Scans browser-media-store drafts for persisted `studioIntent` entries of a
 * given `intentType` and invokes `onIntent` for each match.
 */
export async function recoverStudioMediaIntents({
  session,
  ownerId,
  intentType,
  onIntent
}) {
  if (!session) return 0;
  try {
    await session.ready;
  } catch {
    return 0;
  }
  const store = session.store;
  if (!store?.listDrafts) return 0;
  const drafts = await store.listDrafts(ownerId);
  let count = 0;
  for (const draft of drafts || []) {
    for (const [attachmentToken, entry] of Object.entries(draft?.attachments || {})) {
      const intent = entry?.studioIntent;
      if (!intent || intent.type !== intentType) continue;
      const handled = await onIntent({draft, attachmentToken, entry, intent});
      if (handled) count++;
    }
  }
  return count;
}

// Per-File retry identity map so retrying a failed domain-store write reuses
// the exact same clientRequestId, commentId, videoInstanceId, mediaId, and jobId.
const pendingVideoAcceptances = new WeakMap();

export function getPendingVideoAcceptance(file, opKey, requestedClientId = null) {
  if (!file || typeof file !== 'object') return null;
  const entry = pendingVideoAcceptances.get(file)?.get(opKey) || null;
  if (!entry) return null;
  if (requestedClientId && String(requestedClientId) !== entry.clientRequestId) return null;
  return entry;
}

export function rememberPendingVideoAcceptance(file, opKey, state) {
  if (!file || typeof file !== 'object') return;
  let byOp = pendingVideoAcceptances.get(file);
  if (!byOp) {
    byOp = new Map();
    pendingVideoAcceptances.set(file, byOp);
  }
  byOp.set(opKey, state);
}

export function forgetPendingVideoAcceptance(file, opKey) {
  if (!file || typeof file !== 'object') return;
  const byOp = pendingVideoAcceptances.get(file);
  if (!byOp) return;
  byOp.delete(opKey);
  if (!byOp.size) pendingVideoAcceptances.delete(file);
}

function buildAcceptedJournalOp(entry, studioIntent, record, {target, requestedClientId}) {
  const clientRequestId = String(studioIntent.client_request_id || requestedClientId);
  const mediaId = entry.mediaId;
  const videos = record?.content?.videos;
  const expectedRevision = studioIntent.expected_revision ??
    studioIntent.expected_teacher_revision ??
    studioIntent.expected_student_revision ?? 0;
  return {
    clientRequestId,
    commentId: String(record.id),
    videoInstanceId: String(videos?.[0]?.instanceId || ''),
    mediaId,
    localRef: toLocalMediaRef(mediaId),
    jobId: entry.jobId || clientRequestId,
    mediaAttachment: {target, attachmentToken: clientRequestId, mediaId, pin: entry.pin || null},
    comment: structuredClone(record),
    recordingSource: studioIntent.recordingSource || 'uploaded',
    attemptId: studioIntent.attemptId ?? null,
    expectedRevision,
    studioIntent: structuredClone(studioIntent)
  };
}

export async function findJournalAcceptedIntent({
  session,
  target,
  userId,
  requestedClientId,
  intentType
}) {
  if (!requestedClientId || !session?.store?.getDraft) return null;
  try {
    const draft = await session.store.getDraft(target, userId);
    const entry = draft?.attachments?.[String(requestedClientId)] || null;
    const studioIntent = entry?.studioIntent;
    const record = studioIntent?.comment || studioIntent?.annotation || null;
    if (!entry || studioIntent?.type !== intentType || !record || !entry.mediaId) {
      return null;
    }
    return buildAcceptedJournalOp(entry, studioIntent, record, {target, requestedClientId});
  } catch {
    return null;
  }
}

function recordLocalMediaSummary(storage, localRef, jobId, file, kind = 'submission') {
  storage.records?.set?.(localRef, {
    id: localRef,
    job_id: jobId,
    kind,
    filename: file.name || 'video.webm',
    mime: file.type,
    size: file.size
  });
}

/**
 * Shared durable local video acceptance used by both student assignment
 * submissions and lesson discussion video comments.
 *
 * Atomically persists media bytes, upload job, domain pin, and `studioIntent`
 * via `browser-media-store.acceptMedia()`, preserving exact operation identity
 * across retries if the subsequent domain-store write fails or is interrupted.
 */
function resolveStudioIds({ids, editingRecord, file}) {
  const recId = editingRecord && editingRecord.id;
  const reqId = ids && ids.clientRequestId;
  const commentIdOpt = ids && ids.commentId;
  const videoInstOpt = ids && ids.videoInstanceId;
  const src = file && file.recordingSource;
  return {
    clientRequestId: String(reqId || createStableOperationId()),
    commentId: String(recId || commentIdOpt || createStableOperationId()),
    videoInstanceId: String(videoInstOpt || createStableOperationId()),
    recordingSource: src === 'camera' || src === 'recorded' ? 'camera' : 'uploaded'
  };
}

async function reacceptPendingStudioVideo({acceptedOp, session, userId, destination, target, defaultFilename, storage, file, opKey, summaryKind}) {
  const existingJob = acceptedOp.jobId && session.store && session.store.getJob
    ? await session.store.getJob(acceptedOp.jobId, userId)
    : null;
  let nextOp = acceptedOp;
  if (!existingJob) {
    const reaccepted = await session.acceptMedia({
      mediaId: acceptedOp.mediaId,
      destination,
      target,
      mutation: {
        client_request_id: acceptedOp.clientRequestId,
        attachment_token: acceptedOp.clientRequestId,
        filename: defaultFilename,
        recordingSource: acceptedOp.recordingSource,
        domainPin: true,
        studioIntent: acceptedOp.studioIntent
      }
    });
    const prevPin = acceptedOp.mediaAttachment && acceptedOp.mediaAttachment.pin;
    nextOp = {
      ...acceptedOp,
      jobId: (reaccepted && reaccepted.jobId) || acceptedOp.clientRequestId,
      mediaAttachment: {
        target,
        attachmentToken: acceptedOp.clientRequestId,
        mediaId: acceptedOp.mediaId,
        pin: (reaccepted && reaccepted.pin) || prevPin || null
      }
    };
  }
  rememberPendingVideoAcceptance(file, opKey, nextOp);
  recordLocalMediaSummary(storage, nextOp.localRef, nextOp.jobId, file, summaryKind);
  return nextOp;
}

async function acceptNewSessionStudioVideo({
  file, storage, session, target, destination, opKey, editingRecord, expectedRevision,
  ids, buildComment, buildStudioIntent, saveLocalContext, defaultFilename, summaryKind
}) {
  const {clientRequestId, commentId, videoInstanceId, recordingSource} = resolveStudioIds({ids, editingRecord, file});
  const saved = await session.saveLocal({
    blob: file,
    kind: recordingSource === 'camera' ? 'recording' : 'upload',
    context: {...saveLocalContext, client_request_id: clientRequestId}
  });
  const mediaId = (saved && saved.media && saved.media.id) || (saved && saved.id);
  if (!mediaId) throw new Error('Local media storage did not return a media ID.');
  const localRef = toLocalMediaRef(mediaId);
  const comment = buildComment({commentId, videoInstanceId, assetRef: localRef});
  const studioIntent = buildStudioIntent({clientRequestId, comment, recordingSource, expectedRevision});
  const accepted = await session.acceptMedia({
    mediaId,
    destination,
    target,
    mutation: {
      client_request_id: clientRequestId,
      attachment_token: clientRequestId,
      filename: defaultFilename,
      recordingSource,
      domainPin: true,
      studioIntent
    }
  });
  const jobId = (accepted && accepted.jobId) || clientRequestId;
  const acceptedOp = {
    clientRequestId,
    commentId,
    videoInstanceId,
    mediaId,
    localRef,
    jobId,
    mediaAttachment: {target, attachmentToken: clientRequestId, mediaId, pin: (accepted && accepted.pin) || null},
    comment,
    recordingSource,
    attemptId: (file && file.evaluationAttemptId) ?? null,
    expectedRevision,
    studioIntent
  };
  rememberPendingVideoAcceptance(file, opKey, acceptedOp);
  if (storage.queueThumbnailsForJob) storage.queueThumbnailsForJob(jobId, file);
  recordLocalMediaSummary(storage, localRef, jobId, file, summaryKind);
  return acceptedOp;
}

async function acceptLegacyStudioVideo({file, storage, destination, opKey, editingRecord, expectedRevision, ids, buildComment}) {
  const {clientRequestId, commentId, videoInstanceId, recordingSource} = resolveStudioIds({ids, editingRecord, file});
  const saved = await storage.saveVideo(file, destination);
  const acceptedOp = {
    clientRequestId,
    commentId,
    videoInstanceId,
    mediaId: null,
    localRef: saved.id,
    jobId: saved.job_id || null,
    mediaAttachment: null,
    comment: buildComment({commentId, videoInstanceId, assetRef: saved.id}),
    recordingSource,
    attemptId: (file && file.evaluationAttemptId) ?? null,
    expectedRevision,
    studioIntent: null
  };
  rememberPendingVideoAcceptance(file, opKey, acceptedOp);
  return acceptedOp;
}

async function acceptSessionStudioVideo({
  file, storage, session, userId, target, destination, opKey, intentType,
  editingRecord, expectedRevision, ids, buildComment, buildStudioIntent,
  saveLocalContext, defaultFilename, summaryKind, acceptedOp
}) {
  try {
    if (typeof storage.waitForMediaQueue === 'function') await storage.waitForMediaQueue();
    else await session.ready;
    const reqId = ids && ids.clientRequestId;
    let nextOp = acceptedOp;
    if (!nextOp && reqId) {
      nextOp = await findJournalAcceptedIntent({session, target, userId, requestedClientId: reqId, intentType});
    }
    if (nextOp) {
      return await reacceptPendingStudioVideo({
        acceptedOp: nextOp, session, userId, destination, target, defaultFilename, storage, file, opKey, summaryKind
      });
    }
    return await acceptNewSessionStudioVideo({
      file, storage, session, target, destination, opKey, editingRecord, expectedRevision,
      ids, buildComment, buildStudioIntent, saveLocalContext, defaultFilename, summaryKind
    });
  } catch (error) {
    throw new Error(
      `Could not save video on this device (${(error && error.message) || 'storage error'}). Your recording is still preserved; try again before closing.`,
      {cause: error}
    );
  }
}

export async function acceptStudioVideoMedia({
  file,
  storage,
  userId,
  target,
  destination,
  opKey,
  intentType,
  editingRecord = null,
  expectedRevision = 0,
  ids = null,
  buildComment,
  buildStudioIntent,
  saveLocalContext = {}
}) {
  const session = (storage && storage.mediaSession) || null;
  const acceptedOp = getPendingVideoAcceptance(file, opKey, ids && ids.clientRequestId);
  const defaultFilename = (destination && destination.filename) || file.name || 'video.webm';
  const summaryKind = (destination && destination.kind) || 'submission';

  if (session && session.saveLocal && session.acceptMedia) {
    return acceptSessionStudioVideo({
      file, storage, session, userId, target, destination, opKey, intentType,
      editingRecord, expectedRevision, ids, buildComment, buildStudioIntent,
      saveLocalContext, defaultFilename, summaryKind, acceptedOp
    });
  }
  if (storage && typeof storage.saveVideo === 'function') {
    if (acceptedOp) return acceptedOp;
    return acceptLegacyStudioVideo({file, storage, destination, opKey, editingRecord, expectedRevision, ids, buildComment});
  }
  throw new Error('Local video storage is unavailable. Your recording is still preserved; reload and try again.');
}

/**
 * Shared truthful delivery-state resolver for both student assignment
 * submissions and lesson discussion comments.
 */
function findCommentQueueItem(items, recordId) {
  return (items || []).find(item => {
    const patch = item && item.patch;
    const op = item && item.operation;
    const comment = (patch && (patch.appendComment || patch.updateComment)) ||
      (op && (op.appendComment || op.updateComment)) || null;
    return Boolean(comment && comment.id === recordId);
  });
}

function formatPendingCommentDelivery(pending, online, failedDetail) {
  if (pending.sync_state === 'failed') {
    const err = pending.sync_error;
    return {
      state: 'failed',
      label: 'Synchronization failed',
      detail: (err && err.message) || failedDetail,
      jobId: pending.media_job_id || (err && err.jobId) || null,
      clientRequestId: pending.client_request_id || null
    };
  }
  if (pending.sync_state === 'synchronizing') {
    return {
      state: 'synchronizing',
      label: 'Synchronizing…',
      detail: 'Uploading and synchronizing in the background.',
      jobId: pending.media_job_id || null,
      clientRequestId: pending.client_request_id || null
    };
  }
  return {
    state: 'local_saved',
    label: 'Saved on this device',
    detail: online ? 'Waiting to synchronize.' : 'Offline — will synchronize when reconnected.',
    jobId: pending.media_job_id || null,
    clientRequestId: pending.client_request_id || null
  };
}

export function resolveCommentDeliveryState(record, {
  pendingItems = [],
  reviewItems = [],
  online = globalThis.navigator?.onLine !== false,
  confirmedState = 'submitted',
  confirmedLabel = 'Submitted successfully',
  failedDetail = 'Could not synchronize this item.',
  reviewDetail = 'Open Saved work to compare or retry.'
} = {}) {
  if (!record || !record.id) {
    return {state: confirmedState, label: confirmedLabel, detail: '', jobId: null, clientRequestId: null};
  }
  const pending = findCommentQueueItem(pendingItems, record.id);
  if (pending) return formatPendingCommentDelivery(pending, online, failedDetail);
  const preserved = findCommentQueueItem(reviewItems, record.id);
  if (preserved) {
    return {
      state: 'review',
      label: 'Preserved for review',
      detail: (preserved.error && preserved.error.message) || reviewDetail,
      jobId: preserved.jobId || null,
      clientRequestId: preserved.client_request_id || null
    };
  }
  return {state: confirmedState, label: confirmedLabel, detail: '', jobId: null, clientRequestId: null};
}
