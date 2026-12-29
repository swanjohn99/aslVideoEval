// Per-student assignment teacher feedback persistence owner & controller over
// canonical generalFeedback Comments and timedFeedback Annotations.
import {
  RECORD_SCHEMA_VERSION,
  hasMeaningfulAnnotation,
  hasPublicAnnotationContent
} from '../shared/classes-data/studio-records.js';
import {
  createPendingMediaResolver,
  subscribePendingMediaSync
} from './local-media.js';
import {reportActivity} from './background-activity.js';
import {
  createStableOperationId,
  createLocalFirstDomainStorage,
  classSyncChannelName,
  isValidRevision,
  extractReviewContent,
  computeQueuedRevisionLink,
  advanceRevisionedQueue,
  detectLostAcknowledgement,
  resolveReplayBaseline,
  partitionConflictedChain,
  resolveQueuedEntryMedia,
  releaseMediaAttachmentIfUnused,
  recoverStudioMediaIntents
} from './classes-data/local-first-sync.js';

const copy = value => structuredClone(value);
const LEGACY_DRAFT_PREFIX = 'clipresponse:review-draft:v2:';

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

function normalizePublishIds(publishIds) {
  if (!Array.isArray(publishIds)) return null;
  return publishIds.map(id => String(id));
}

function buildRequestSignature({expected_teacher_revision, teacher_feedback, publish, publish_all, publish_ids}) {
  return canonicalJson({
    expected_teacher_revision,
    teacher_feedback,
    publish: Boolean(publish),
    publish_all: Boolean(publish_all),
    publish_ids: Array.isArray(publish_ids) ? [...publish_ids] : null
  });
}

const keyOf = ({accountId, classId, assignmentId, studentId}) =>
  LEGACY_DRAFT_PREFIX + JSON.stringify([
    String(accountId),
    String(classId),
    String(assignmentId),
    String(studentId)
  ]);

export function feedbackScopeKey(assignmentId, studentId) {
  return JSON.stringify([String(assignmentId), String(studentId)]);
}

export function feedbackDocument(input = {}) {
  const comments = Array.isArray(input?.comments)
    ? input.comments.filter(c => c && c.purpose === 'generalFeedback').map(copy)
    : [];
  const annotations = Array.isArray(input?.annotations)
    ? input.annotations
      .filter(a => a && a.purpose === 'timedFeedback' && hasMeaningfulAnnotation(a, {includePrivate: true}))
      .map(copy)
    : [];
  return {schemaVersion: RECORD_SCHEMA_VERSION, comments, annotations};
}

export function hasPublicFeedback(document) {
  if (!document || typeof document !== 'object') return false;
  const hasComment = Array.isArray(document.comments) && document.comments.length > 0;
  const hasAnnotation = Array.isArray(document.annotations) &&
    document.annotations.some(a => hasPublicAnnotationContent(a));
  return hasComment || hasAnnotation;
}

function applyPublishToDoc(doc, {publishAll = false, publishIds = null}) {
  const idSet = Array.isArray(publishIds) && publishIds.length ? new Set(publishIds.map(String)) : null;
  if (!publishAll && !idSet) return;
  for (const c of doc.comments) {
    if (publishAll || idSet.has(String(c.id))) c.status = 'published';
  }
  for (const a of doc.annotations) {
    if ((publishAll || idSet.has(String(a.id))) && hasPublicAnnotationContent(a)) {
      a.status = 'published';
    }
  }
}

function upsertById(list, item) {
  const next = copy(item);
  const idx = list.findIndex(entry => entry.id === next.id);
  if (idx >= 0) list[idx] = next;
  else list.push(next);
}

function applySingleFeedbackOp(doc, entry) {
  const op = entry?.operation || entry;
  if (!op || typeof op !== 'object') return doc;
  const nextDoc = op.replaceDocument ? feedbackDocument(op.replaceDocument) : doc;
  if (op.upsertComment) upsertById(nextDoc.comments, op.upsertComment);
  if (op.deleteCommentId) nextDoc.comments = nextDoc.comments.filter(c => c.id !== op.deleteCommentId);
  if (op.upsertAnnotation) upsertById(nextDoc.annotations, op.upsertAnnotation);
  if (op.deleteAnnotationId) nextDoc.annotations = nextDoc.annotations.filter(a => a.id !== op.deleteAnnotationId);
  if (op.publishAll || entry?.publish_all) {
    applyPublishToDoc(nextDoc, {publishAll: true});
  } else if (Array.isArray(op.publishIds) || Array.isArray(entry?.publish_ids)) {
    applyPublishToDoc(nextDoc, {publishIds: op.publishIds || entry.publish_ids});
  }
  return nextDoc;
}

/**
 * Purely applies a list of atomic teacher feedback operations onto a base
 * canonical feedback document. Used for optimistic local UI projection and
 * revision-verified reconstruction before server saves.
 */
export function applyFeedbackOperations(baseDoc, operations) {
  let doc = feedbackDocument(baseDoc);
  for (const entry of operations || []) {
    doc = applySingleFeedbackOp(doc, entry);
  }
  return feedbackDocument(doc);
}

function opAffectsRecord(item, recordId) {
  const op = item?.operation || item;
  if (!op || !recordId) return false;
  if (op.replaceDocument) return true;
  if (op.upsertComment?.id === recordId || op.deleteCommentId === recordId) return true;
  if (op.upsertAnnotation?.id === recordId || op.deleteAnnotationId === recordId) return true;
  if (op.publishAll || item?.publish_all) return true;
  const ids = op.publishIds || item?.publish_ids;
  return Array.isArray(ids) && ids.includes(recordId);
}

function resolvePendingDelivery(matchingPending, online) {
  const failed = matchingPending.find(item => item.sync_state === 'failed');
  if (failed) {
    return {
      state: 'failed',
      label: 'Synchronization failed',
      detail: failed.sync_error?.message || 'Could not synchronize feedback.',
      jobId: failed.media_job_id || failed.sync_error?.jobId || null,
      clientRequestId: failed.client_request_id || null,
      serverConfirmedPublished: false
    };
  }
  const pendingPublish = matchingPending.some(item => item.publish);
  const syncing = matchingPending.find(item => item.sync_state === 'synchronizing');
  if (syncing) {
    return {
      state: 'synchronizing',
      label: pendingPublish ? 'Publishing…' : 'Synchronizing…',
      detail: pendingPublish
        ? 'Saved on this device. Waiting for server publication confirmation.'
        : 'Saved on this device. Synchronizing in the background.',
      jobId: syncing.media_job_id || null,
      clientRequestId: syncing.client_request_id || null,
      serverConfirmedPublished: false
    };
  }
  return {
    state: 'local_saved',
    label: pendingPublish ? 'Saved on this device · Pending publish' : 'Saved on this device',
    detail: online ? 'Waiting to synchronize with the server.' : 'Offline — will synchronize when reconnected.',
    jobId: matchingPending[0].media_job_id || null,
    clientRequestId: matchingPending[0].client_request_id || null,
    serverConfirmedPublished: false
  };
}

function findServerFeedbackRecord(serverDoc, id) {
  if (!id || !serverDoc) return null;
  return (serverDoc.comments || []).find(c => c.id === id) ||
    (serverDoc.annotations || []).find(a => a.id === id) ||
    null;
}

function resolveConfirmedDelivery(record, serverDoc) {
  const serverRecord = findServerFeedbackRecord(serverDoc, record?.id || null);
  const confirmedStatus = serverRecord ? serverRecord.status : (record?.status || 'draft');
  if (confirmedStatus === 'published') {
    return {
      state: 'published',
      label: 'Published',
      detail: 'Confirmed on server and visible to student.',
      jobId: null,
      clientRequestId: null,
      serverConfirmedPublished: true
    };
  }
  return {
    state: 'saved_draft',
    label: 'Draft · Saved',
    detail: 'Saved privately on server.',
    jobId: null,
    clientRequestId: null,
    serverConfirmedPublished: false
  };
}

/**
 * Resolves truthful delivery and publication state for a teacher feedback
 * record (generalFeedback Comment or timedFeedback Annotation).
 * Clearly distinguishes locally saved / synchronizing / failed / review work
 * from server-confirmed draft or server-confirmed published state.
 */
export function resolveTeacherFeedbackDeliveryState(record, {
  pendingOps = [],
  review = [],
  serverDoc = null,
  online = globalThis.navigator?.onLine !== false
} = {}) {
  const id = record?.id || null;
  if (id) {
    const matchingPending = pendingOps.filter(item => opAffectsRecord(item, id));
    if (matchingPending.length) return resolvePendingDelivery(matchingPending, online);
    const preserved = review.find(item => opAffectsRecord(item, id));
    if (preserved) {
      return {
        state: 'review',
        label: 'Preserved for review',
        detail: preserved.error?.message || 'Open Saved work to compare or discard.',
        jobId: preserved.jobId || null,
        clientRequestId: preserved.client_request_id || null,
        serverConfirmedPublished: false
      };
    }
  }
  return resolveConfirmedDelivery(record, serverDoc);
}

function matchesAcceptedReceipt(savedPending, savedBase, lastTeacherRequestId) {
  if (!savedPending || typeof savedPending.client_request_id !== 'string' || !savedPending.client_request_id) {
    return false;
  }
  if (typeof lastTeacherRequestId !== 'string' || !lastTeacherRequestId) {
    return false;
  }
  if (savedPending.client_request_id !== lastTeacherRequestId) {
    return false;
  }
  if (savedPending.expected_teacher_revision !== undefined && savedPending.expected_teacher_revision !== savedBase) {
    return false;
  }
  return true;
}

function extractFeedbackReviewMeta(item) {
  const op = item?.operation || {};
  const record = op.upsertComment || op.upsertAnnotation || null;
  if (!record) {
    return {kind: item?.publish ? 'Feedback publication' : 'Feedback edit'};
  }
  const extracted = extractReviewContent(record, op.upsertAnnotation ? 'Timed feedback' : 'General feedback');
  const out = {kind: extracted.kind};
  if (extracted.body) out.body = extracted.body;
  if (extracted.privateNote) out.privateNote = extracted.privateNote;
  if (extracted.assetId) out.assetId = extracted.assetId;
  if (extracted.localAssetId) out.localAssetId = extracted.localAssetId;
  return out;
}

function buildFeedbackReviewItem(item, error) {
  const op = item?.operation || {};
  const meta = extractFeedbackReviewMeta(item);
  return {
    type: 'feedback_rejected',
    ...meta,
    ...(item?.media_job_id ? {jobId: item.media_job_id} : {}),
    ...(item?.media_attachment ? {media_attachment: copy(item.media_attachment)} : {}),
    client_request_id: item.client_request_id,
    class_id: item.class_id,
    assignment_id: item.assignment_id,
    student_id: item.student_id,
    expected_teacher_revision: isValidRevision(item.expected_teacher_revision) ? item.expected_teacher_revision : null,
    depends_on_request_id: item.depends_on_request_id || null,
    operation: copy(op),
    publish: Boolean(item.publish),
    publish_all: Boolean(item.publish_all),
    publish_ids: Array.isArray(item.publish_ids) ? [...item.publish_ids] : null,
    error: {
      code: error?.code || null,
      status: error?.status || 409,
      message: error?.message || 'Feedback could not be synchronized.'
    },
    failed_at: Date.now()
  };
}

function feedbackActivityTitle(item) {
  const op = item?.operation || {};
  if (op.upsertAnnotation || op.deleteAnnotationId) return 'Timed feedback';
  if (op.upsertComment || op.deleteCommentId) return 'General feedback';
  if (item?.publish) return 'Feedback publication';
  return 'Teacher feedback';
}

function defaultLegacyStorage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function defaultFeedbackStorage(namespace) {
  return createLocalFirstDomainStorage(namespace);
}

function createTransportSendFeedback(request) {
  return (identity, payload) => request(
    `/api/classes-data/teacher/responses/${encodeURIComponent(identity.assignmentId)}/${encodeURIComponent(identity.studentId)}/feedback`,
    {method: 'POST', body: JSON.stringify(payload)}
  );
}

function createTransportReadFeedback(request) {
  return async identity => {
    const data = await request(
      `/api/classes-data/teacher/responses/${encodeURIComponent(identity.assignmentId)}/${encodeURIComponent(identity.studentId)}`,
      {method: 'GET'}
    );
    return data?.response || data || null;
  };
}

function buildStudentStateSnapshot(record, assignmentId, studentId) {
  const server = record?.server || null;
  const serverDoc = feedbackDocument(server?.teacher_feedback_data || {});
  const pendingOps = Array.isArray(record?.pending_ops) ? copy(record.pending_ops) : [];
  const review = Array.isArray(record?.review) ? copy(record.review) : [];
  const projected = applyFeedbackOperations(serverDoc, pendingOps);
  const teacherRevision = isValidRevision(server?.teacher_revision) ? server.teacher_revision : 0;
  return {
    assignmentId: String(assignmentId),
    studentId: String(studentId),
    classId: record?.class_id ? String(record.class_id) : null,
    server: server ? copy(server) : null,
    serverDoc,
    projected,
    pending_ops: pendingOps,
    review,
    teacherRevision,
    publishedAt: server?.published_at ?? null,
    locked: Boolean(server?.locked),
    conflicted: review.length > 0,
    hasPending: pendingOps.length > 0
  };
}

function resolveStoreMediaResolver({resolveMedia, mediaStorage, mediaSession, ownerId, eventTarget}) {
  if (typeof resolveMedia === 'function') return resolveMedia;
  if (!mediaSession && !mediaStorage) return null;
  return createPendingMediaResolver({
    storage: mediaStorage,
    session: mediaSession,
    owner: ownerId,
    eventTarget,
    missingJobMessage: 'Local feedback video upload job is unavailable. Re-record or re-upload the video.'
  });
}

function openFeedbackChannel(channelFactory, namespace, onMessage) {
  try {
    const channel = channelFactory?.(classSyncChannelName(namespace)) || null;
    channel?.unref?.();
    if (channel) channel.onmessage = onMessage;
    return channel;
  } catch {
    return null;
  }
}

function parseLegacyDraft(legacyStorage, legacyKey) {
  if (!legacyStorage?.getItem) return {exists: false, saved: null};
  let raw;
  try { raw = legacyStorage.getItem(legacyKey); } catch { return {exists: false, saved: null}; }
  if (!raw) return {exists: false, saved: null};
  try { return {exists: true, saved: JSON.parse(raw)}; } catch { return {exists: true, saved: null, malformed: true}; }
}

function removeLegacyKeyQuietly(legacyStorage, legacyKey) {
  try { legacyStorage?.removeItem?.(legacyKey); } catch { /* ignore */ }
}

function buildLegacyDraftSignature({savedBase, savedDoc, savedPending}) {
  return canonicalJson({
    baselineRevision: isValidRevision(savedBase) ? savedBase : null,
    document: savedDoc,
    publish: Boolean(savedPending?.publish),
    publish_all: Boolean(savedPending?.publish_all),
    publish_ids: Array.isArray(savedPending?.publish_ids) ? [...savedPending.publish_ids] : null
  });
}

function isLegacyDraftAlreadyMigrated(prev, {clientRequestId, legacySignature}) {
  if (!prev) return false;
  if (Array.isArray(prev.migrated_legacy_signatures) && prev.migrated_legacy_signatures.includes(legacySignature)) {
    return true;
  }
  const matches = item =>
    (clientRequestId && item?.client_request_id === clientRequestId) ||
    (legacySignature && item?.legacy_signature === legacySignature);
  return (prev.pending_ops || []).some(matches) || (prev.review || []).some(matches);
}

function buildLegacyOpItem({classId, assignmentId, studentId, savedDoc, savedBase, savedPending, clientRequestId, legacySignature}) {
  return {
    client_request_id: clientRequestId,
    class_id: String(classId),
    assignment_id: String(assignmentId),
    student_id: String(studentId),
    expected_teacher_revision: isValidRevision(savedBase) ? savedBase : null,
    depends_on_request_id: null,
    attempted: Boolean(savedPending),
    sync_state: 'local_saved',
    sync_error: null,
    operation: {replaceDocument: savedDoc},
    publish: Boolean(savedPending?.publish),
    publish_all: Boolean(savedPending?.publish_all),
    publish_ids: Array.isArray(savedPending?.publish_ids) ? [...savedPending.publish_ids] : null,
    media_job_id: null,
    legacy_signature: legacySignature,
    queued_at: Date.now()
  };
}

function emptyScopeRecord(assignmentId, studentId, classId) {
  return {
    assignment_id: String(assignmentId),
    student_id: String(studentId),
    class_id: classId ? String(classId) : '',
    server: null,
    pending_ops: [],
    review: []
  };
}

function mergeMonotonicServerSnapshot(prevServer, incoming) {
  const prevRev = isValidRevision(prevServer?.teacher_revision) ? prevServer.teacher_revision : -1;
  if (incoming.teacherRevision < prevRev) return prevServer;
  const sameRev = incoming.teacherRevision === prevRev;
  const pubData = incoming.publishedFeedbackDoc !== null
    ? {published_feedback_data: feedbackDocument(incoming.publishedFeedbackDoc)}
    : (prevServer?.published_feedback_data ? {published_feedback_data: prevServer.published_feedback_data} : {});
  return {
    teacher_revision: incoming.teacherRevision,
    last_teacher_request_id: incoming.lastTeacherRequestId ?? (sameRev ? prevServer?.last_teacher_request_id ?? null : null),
    published_at: incoming.publishedAt ?? (sameRev ? prevServer?.published_at ?? null : null),
    locked: Boolean(incoming.locked || prevServer?.locked),
    teacher_feedback_data: feedbackDocument(incoming.canonicalFeedback),
    ...pubData
  };
}

function mergeFeedbackServerReceipt(prev, receipt, authoritativeDoc, requestId) {
  const prevServer = prev?.server || {};
  const prevRev = isValidRevision(prevServer.teacher_revision) ? prevServer.teacher_revision : -1;
  const nextRev = isValidRevision(receipt?.teacher_revision) ? receipt.teacher_revision : (prevRev >= 0 ? prevRev + 1 : 1);
  if (prevRev > nextRev) return prev;
  const nextServer = {
    ...prevServer,
    teacher_revision: nextRev,
    last_teacher_request_id: receipt?.last_teacher_request_id || requestId || prevServer.last_teacher_request_id || null,
    published_at: receipt?.published_at ?? prevServer.published_at ?? null,
    locked: Boolean(receipt?.locked || prevServer.locked),
    teacher_feedback_data: feedbackDocument(authoritativeDoc)
  };
  if (receipt?.published_feedback_data) {
    nextServer.published_feedback_data = feedbackDocument(receipt.published_feedback_data);
  }
  return {...(prev || {}), server: nextServer};
}

function defaultChannelFactory() {
  return typeof globalThis.BroadcastChannel === 'function'
    ? name => new globalThis.BroadcastChannel(name)
    : null;
}

function normalizeStoreOptions(options) {
  const accountId = options.accountId;
  if (accountId === undefined || accountId === null || !String(accountId)) {
    throw new Error('Teacher feedback store requires an accountId.');
  }
  const hasReq = typeof options.request === 'function';
  return {
    ownerId: String(accountId),
    origin: options.origin || globalThis.location?.origin || 'http://localhost',
    storage: options.storage,
    legacyStorage: options.legacyStorage !== undefined ? options.legacyStorage : defaultLegacyStorage(),
    sendFeedback: options.sendFeedback !== undefined ? options.sendFeedback : (hasReq ? createTransportSendFeedback(options.request) : null),
    readFeedback: options.readFeedback !== undefined ? options.readFeedback : (hasReq ? createTransportReadFeedback(options.request) : null),
    mediaStorage: options.mediaStorage || null,
    mediaSession: options.mediaSession || null,
    resolveMedia: options.resolveMedia || null,
    eventTarget: options.eventTarget !== undefined ? options.eventTarget : globalThis.window,
    online: options.online || (() => globalThis.navigator?.onLine !== false),
    autoFlush: options.autoFlush !== undefined ? options.autoFlush : true,
    makeRequestId: options.makeRequestId || createStableOperationId,
    channelFactory: options.channelFactory !== undefined ? options.channelFactory : defaultChannelFactory()
  };
}

/**
 * Account-scoped IndexedDB persistence and local-first background sync owner
 * for teacher general and timed assignment feedback.
 * @param {any} [options]
 */
export function createTeacherFeedbackStore(options = {}) {
  const cfg = normalizeStoreOptions(options);
  const {ownerId, origin, storage, legacyStorage, sendFeedback, readFeedback, mediaStorage, mediaSession, resolveMedia, eventTarget, online, autoFlush, makeRequestId, channelFactory} = cfg;
  const namespace = {environment: 'teacher-feedback', origin, accountId: ownerId, fixture: 'feedback-blobs', schema: 1};
  const db = storage || defaultFeedbackStorage(namespace);
  const listeners = new Set();
  const inFlightFlushes = new Map();
  const rescheduleFlushes = new Set();
  let closed = false;
  let mediaSyncSub = null;

  const activeMediaSession = () => mediaSession || mediaStorage?.mediaSession || null;
  const activeMediaResolver = resolveStoreMediaResolver({resolveMedia, mediaStorage, mediaSession, ownerId, eventTarget});

  const emitLocal = detail => {
    for (const listener of [...listeners]) {
      try { listener(detail); } catch (error) { console.warn('Teacher feedback sync listener:', error?.message || error); }
    }
  };
  let channel = openFeedbackChannel(channelFactory, namespace, event => {
    if (closed || event?.data?.type !== 'teacher-feedback-changed') return;
    emitLocal({...event.data, source: 'broadcast'});
  });
  const emitChange = detail => {
    if (closed) return;
    const payload = {type: 'teacher-feedback-changed', ...detail};
    emitLocal({...payload, source: 'local'});
    try { channel?.postMessage?.(payload); } catch { /* ignore broadcast errors */ }
  };

  const reportFeedbackActivity = (requestId, status, title, message) => {
    if (!requestId || !globalThis.indexedDB) return;
    void reportActivity(ownerId, {
      id: 'teacher-feedback:' + String(requestId),
      status,
      title: title || 'Teacher feedback',
      message
    });
  };

  async function readScope(scopeKey) {
    if(db.readClass)return db.readClass(scopeKey);
    const all = await db.readAll();
    return all.classes?.[scopeKey] || null;
  }

  async function writeScope(scopeKey, updater) {
    return db.updateClass(scopeKey, updater);
  }

  function attachmentStillReferenced(record, attachmentToken, excludeRequestId = null) {
    if (!attachmentToken || !record) return false;
    const inPending = (record.pending_ops || []).some(item =>
      item?.client_request_id !== excludeRequestId &&
      item?.media_attachment?.attachmentToken === attachmentToken
    );
    if (inPending) return true;
    return (record.review || []).some(item =>
      item?.client_request_id !== excludeRequestId &&
      item?.media_attachment?.attachmentToken === attachmentToken
    );
  }

  async function releaseFeedbackAttachment(scopeKey, attachment, excludeRequestId = null) {
    await releaseMediaAttachmentIfUnused({
      session: activeMediaSession(),
      ownerId,
      attachment,
      defaultTarget: {accountId: ownerId, kind: 'teacher-feedback', id: scopeKey},
      isStillReferenced: async token => {
        const all = (await db.readAll()).classes || {};
        return Object.values(all).some(rec => attachmentStillReferenced(rec, token, excludeRequestId));
      }
    });
  }

  function advanceHead(prev, acknowledgedRequestId, nextBaseRevision) {
    const {changed, queue} = advanceRevisionedQueue(
      prev?.pending_ops,
      acknowledgedRequestId,
      nextBaseRevision,
      {revisionField: 'expected_teacher_revision'}
    );
    return changed ? {...(prev || {}), pending_ops: queue} : prev;
  }

  function isRequestTracked(existing, clientRequestId) {
    return Boolean(
      (existing?.pending_ops || []).some(p => p?.client_request_id === clientRequestId) ||
      (existing?.review || []).some(r => r?.client_request_id === clientRequestId)
    );
  }

  function buildMigratedScopeState(base, {classId, opItem, savedBase, legacySignature, hasServer, serverRev}) {
    const isConflict = !isValidRevision(savedBase) || (hasServer && savedBase !== serverRev);
    const migratedSigs = [...new Set([...(base.migrated_legacy_signatures || []), legacySignature])];
    const nextClassId = base.class_id || String(classId);
    if (isConflict) {
      const msg = !isValidRevision(savedBase)
        ? 'Saved local feedback draft is missing revision metadata. Review and resolve before saving.'
        : 'Another device changed this feedback. Review both versions before saving or publishing.';
      const reviewItem = {...buildFeedbackReviewItem(opItem, {code: 'REVISION_CONFLICT', status: 409, message: msg}), legacy_signature: legacySignature};
      return {...base, class_id: nextClassId, migrated_legacy_signatures: migratedSigs, review: [...(base.review || []), reviewItem]};
    }
    const prevQueue = Array.isArray(base.pending_ops) ? base.pending_ops : [];
    const linked = computeQueuedRevisionLink({queue: prevQueue, expectedRevision: savedBase, serverRevision: hasServer ? serverRev : savedBase});
    return {
      ...base,
      class_id: nextClassId,
      migrated_legacy_signatures: migratedSigs,
      pending_ops: [...prevQueue, {...opItem, expected_teacher_revision: linked.expectedRevision, depends_on_request_id: linked.dependsOnRequestId}]
    };
  }

  function applyLegacyMigrationInScope(prev, params) {
    const {classId, assignmentId, studentId, savedBase, savedPending, clientRequestId, legacySignature} = params;
    const base = prev || emptyScopeRecord(assignmentId, studentId, classId);
    const hasServer = Boolean(base.server && isValidRevision(base.server.teacher_revision));
    const serverRev = hasServer ? base.server.teacher_revision : null;
    const serverLastReq = base.server?.last_teacher_request_id || null;
    if (hasServer && isValidRevision(savedBase) && savedBase !== serverRev &&
        matchesAcceptedReceipt(savedPending, savedBase, serverLastReq)) {
      return {migrated: false, next: prev};
    }
    if (serverLastReq === clientRequestId ||
        isLegacyDraftAlreadyMigrated(base, {clientRequestId: savedPending?.client_request_id || clientRequestId, legacySignature})) {
      return {migrated: false, next: prev};
    }
    const opItem = buildLegacyOpItem(params);
    return {
      migrated: true,
      next: buildMigratedScopeState(base, {classId, opItem, savedBase, legacySignature, hasServer, serverRev})
    };
  }

  async function migrateLegacyDraftForIdentity({classId, assignmentId, studentId}) {
    const legacyKey = keyOf({accountId: ownerId, classId, assignmentId, studentId});
    const {exists, saved, malformed} = parseLegacyDraft(legacyStorage, legacyKey);
    if (!exists || malformed) return false;
    if (!saved || (!saved.dirty && !saved.pendingRequest)) {
      removeLegacyKeyQuietly(legacyStorage, legacyKey);
      return false;
    }
    const scopeKey = feedbackScopeKey(assignmentId, studentId);
    const savedBase = saved.baselineRevision;
    const savedPending = saved.pendingRequest || null;
    const savedDoc = feedbackDocument(saved.document);
    const clientRequestId = String(savedPending?.client_request_id || makeRequestId());
    const legacySignature = buildLegacyDraftSignature({savedBase, savedDoc, savedPending});
    let migrated = false;
    await writeScope(scopeKey, prev => {
      const res = applyLegacyMigrationInScope(prev, {classId, assignmentId, studentId, savedDoc, savedBase, savedPending, clientRequestId, legacySignature});
      migrated = res.migrated;
      return res.next;
    });
    removeLegacyKeyQuietly(legacyStorage, legacyKey);
    if (migrated) {
      emitChange({assignmentId: String(assignmentId), studentId: String(studentId), reason: 'legacy-migrated'});
    }
    return migrated;
  }

  async function migrateAllLegacyDrafts() {
    if (!legacyStorage || typeof legacyStorage.length !== 'number' || typeof legacyStorage.key !== 'function') return 0;
    const keys = [];
    for (let i = 0; i < legacyStorage.length; i++) {
      const k = legacyStorage.key(i);
      if (k && k.startsWith(LEGACY_DRAFT_PREFIX)) keys.push(k);
    }
    let count = 0;
    for (const k of keys) {
      try {
        const parsed = JSON.parse(k.slice(LEGACY_DRAFT_PREFIX.length));
        if (!Array.isArray(parsed) || parsed.length !== 4) continue;
        const [acc, classId, assignmentId, studentId] = parsed;
        if (String(acc) !== ownerId) continue;
        if (await migrateLegacyDraftForIdentity({classId, assignmentId, studentId})) count++;
      } catch { /* ignore malformed key */ }
    }
    return count;
  }

  async function updateHeadSyncState(scopeKey, requestId, syncState, syncError = null) {
    let changed = false;
    await writeScope(scopeKey, prev => {
      const list = Array.isArray(prev?.pending_ops) ? [...prev.pending_ops] : [];
      if (!list.length || list[0]?.client_request_id !== requestId) return prev;
      const cur = list[0];
      if (cur.sync_state === syncState && JSON.stringify(cur.sync_error || null) === JSON.stringify(syncError || null)) {
        return prev;
      }
      changed = true;
      list[0] = {...cur, sync_state: syncState, sync_error: syncError};
      return {...(prev || {}), pending_ops: list};
    });
    if (changed) emitChange({scopeKey, reason: 'status'});
  }

  async function markHeadAttempted(scopeKey, requestId) {
    await writeScope(scopeKey, prev => {
      const list = Array.isArray(prev?.pending_ops) ? [...prev.pending_ops] : [];
      if (!list.length || list[0]?.client_request_id !== requestId || list[0].attempted) return prev;
      list[0] = {...list[0], attempted: true};
      return {...(prev || {}), pending_ops: list};
    });
  }

  async function pauseRejectedChain(scopeKey, headItem, headOperation, error) {
    const newlyPreserved = [];
    await writeScope(scopeKey, prev => {
      const {preserved, remaining} = partitionConflictedChain(
        prev?.pending_ops,
        headItem.client_request_id,
        error,
        (item, itemErr, isHead) => buildFeedbackReviewItem(
          isHead ? {...item, operation: headOperation} : item,
          itemErr
        )
      );
      if (!preserved.length) return prev;
      newlyPreserved.push(...preserved);
      return {
        ...(prev || {}),
        pending_ops: remaining,
        review: [...(prev?.review || []), ...preserved]
      };
    });
    for (const preserved of newlyPreserved) {
      reportFeedbackActivity(
        preserved.client_request_id,
        'warning',
        preserved.kind || 'Teacher feedback',
        'Preserved for review: ' + (preserved.error?.message || 'Could not synchronize.')
      );
    }
    return newlyPreserved.map((preserved, idx) => ({
      assignment_id: headItem.assignment_id,
      student_id: headItem.student_id,
      error: idx === 0 ? error : Object.assign(new Error(preserved.error.message), preserved.error),
      preserved
    }));
  }

  async function resolveOpMedia(scopeKey, next) {
    if (!activeMediaResolver) return {ready: true, status: 'ready', operation: next.operation, failure: null};
    const resolved = await resolveQueuedEntryMedia({
      resolver: activeMediaResolver,
      entry: next.operation,
      onResolved: async nextOp => {
        await writeScope(scopeKey, prev => {
          const list = Array.isArray(prev?.pending_ops) ? [...prev.pending_ops] : [];
          if (list[0]?.client_request_id === next.client_request_id) {
            list[0] = {...list[0], operation: nextOp};
          }
          return {...(prev || {}), pending_ops: list};
        });
      }
    });
    return {ready: resolved.ready, status: resolved.status, operation: resolved.entry, failure: resolved.failure};
  }

  async function resolveAuthoritativeDocAfterReceipt({identity, record, next, receipt, reconstructed}) {
    if (receipt?.teacher_feedback_data) {
      return {ready: true, doc: feedbackDocument(receipt.teacher_feedback_data)};
    }
    const nextRev = isValidRevision(receipt?.teacher_revision)
      ? receipt.teacher_revision
      : next.expected_teacher_revision + 1;
    const replayCheck = resolveReplayBaseline({
      ack: receipt,
      ackItems: null,
      reconstructedItems: reconstructed.comments,
      hasCachedBaseline: Boolean(record?.server),
      cachedRevision: record?.server?.teacher_revision ?? null,
      expectedRevision: next.expected_teacher_revision,
      nextRevision: nextRev
    });
    if (replayCheck.status === 'ready') return {ready: true, doc: reconstructed};
    if (typeof readFeedback === 'function') {
      try {
        const fetched = await readFeedback(identity);
        if (fetched?.teacher_feedback_data) {
          return {ready: true, doc: feedbackDocument(fetched.teacher_feedback_data), fetched};
        }
      } catch { /* leave head queued until authoritative state can be fetched */ }
    }
    return {ready: false, doc: null};
  }

  async function handlePendingMediaWait(scopeKey, next, mediaResult) {
    if (mediaResult.status === 'failed' || mediaResult.status === 'unavailable') {
      const errInfo = mediaResult.failure || {code: 'MEDIA_UPLOAD_FAILED', message: 'Feedback video upload failed.', recoverable: true};
      await updateHeadSyncState(scopeKey, next.client_request_id, 'failed', errInfo);
      reportFeedbackActivity(
        next.client_request_id,
        'error',
        feedbackActivityTitle(next),
        errInfo.message || 'Feedback video upload failed. Your local recording is preserved.'
      );
      return;
    }
    await updateHeadSyncState(scopeKey, next.client_request_id, online() ? 'synchronizing' : 'local_saved', null);
  }

  async function dispatchHeadOp(scopeKey, record, next, resolvedOp) {
    const baseDoc = feedbackDocument(record?.server?.teacher_feedback_data || {});
    const teacherFeedback = applyFeedbackOperations(baseDoc, [{...next, operation: resolvedOp}]);
    const identity = {
      accountId: ownerId,
      classId: next.class_id || record?.class_id || '',
      assignmentId: next.assignment_id,
      studentId: next.student_id
    };
    await updateHeadSyncState(scopeKey, next.client_request_id, 'synchronizing', null);
    await markHeadAttempted(scopeKey, next.client_request_id);
    try {
      const receipt = await sendFeedback(identity, {
        expected_teacher_revision: next.expected_teacher_revision,
        client_request_id: next.client_request_id,
        teacher_feedback: teacherFeedback,
        publish: Boolean(next.publish),
        publish_all: Boolean(next.publish_all),
        publish_ids: Array.isArray(next.publish_ids) ? [...next.publish_ids] : null
      });
      const authResult = await resolveAuthoritativeDocAfterReceipt({identity, record, next, receipt, reconstructed: teacherFeedback});
      if (!authResult.ready) {
        await updateHeadSyncState(scopeKey, next.client_request_id, 'local_saved', null);
        return {outcome: 'stop'};
      }
      const effectiveReceipt = authResult.fetched ? {...authResult.fetched, ...receipt} : receipt;
      const nextRev = isValidRevision(effectiveReceipt?.teacher_revision)
        ? effectiveReceipt.teacher_revision
        : next.expected_teacher_revision + 1;
      await writeScope(scopeKey, prev => advanceHead(
        mergeFeedbackServerReceipt(prev, effectiveReceipt, authResult.doc, next.client_request_id),
        next.client_request_id,
        nextRev
      ));
      if (next.media_attachment) {
        await releaseFeedbackAttachment(scopeKey, next.media_attachment, next.client_request_id);
      }
      reportFeedbackActivity(
        next.client_request_id,
        'success',
        feedbackActivityTitle(next),
        next.publish ? 'Feedback published.' : 'Feedback draft saved.'
      );
      return {outcome: 'flushed'};
    } catch (error) {
      if (error?.code === 'ATTACHMENT_NOT_READY') {
        await updateHeadSyncState(scopeKey, next.client_request_id, 'synchronizing', null);
        return {outcome: 'stop'};
      }
      if (error?.status && error.status < 500) {
        return {outcome: 'rejected', rejected: await pauseRejectedChain(scopeKey, next, resolvedOp, error)};
      }
      await updateHeadSyncState(scopeKey, next.client_request_id, 'local_saved', null);
      return {outcome: 'stop'};
    }
  }

  async function precheckHeadOp(scopeKey, record, next) {
    if (next.depends_on_request_id || !isValidRevision(next.expected_teacher_revision)) {
      const err = Object.assign(
        new Error('Offline feedback is missing its base revision and was preserved for manual review.'),
        {code: 'MISSING_BASE_REVISION', status: 409}
      );
      return {outcome: 'rejected', rejected: await pauseRejectedChain(scopeKey, next, next.operation, err)};
    }
    const hasServerBaseline = Boolean(record?.server && isValidRevision(record.server.teacher_revision));
    if (!hasServerBaseline) {
      if (next.expected_teacher_revision === 0 || next.operation?.replaceDocument) {
        return {outcome: 'proceed'};
      }
      return {outcome: 'stop'};
    }
    const serverRev = record.server.teacher_revision;
    const serverLastReq = record.server.last_teacher_request_id || null;
    const ackCheck = detectLostAcknowledgement({
      serverLastRequestId: serverLastReq,
      clientRequestId: next.client_request_id,
      serverRevision: serverRev,
      expectedRevision: next.expected_teacher_revision,
      attempted: next.attempted
    });
    if (ackCheck.alreadyCommitted) {
      await writeScope(scopeKey, prev => advanceHead(prev, next.client_request_id, serverRev));
      if (next.media_attachment) await releaseFeedbackAttachment(scopeKey, next.media_attachment, next.client_request_id);
      reportFeedbackActivity(next.client_request_id, 'success', feedbackActivityTitle(next), 'Feedback synchronized.');
      return {outcome: 'flushed'};
    }
    if (ackCheck.revisionMismatch) {
      const err = Object.assign(
        new Error('Another device changed this feedback. Your local draft is preserved for review.'),
        {code: 'REVISION_CONFLICT', status: 409, teacher_revision: serverRev}
      );
      return {outcome: 'rejected', rejected: await pauseRejectedChain(scopeKey, next, next.operation, err)};
    }
    return {outcome: 'proceed'};
  }

  async function flushPendingOps(scopeKey) {
    let flushed = false;
    const rejected = [];
    while (!closed) {
      const record = await readScope(scopeKey);
      const queue = Array.isArray(record?.pending_ops) ? record.pending_ops : [];
      if (!queue.length) return {flushed, rejected};
      const next = queue[0];
      const pre = await precheckHeadOp(scopeKey, record, next);
      if (pre.outcome === 'flushed') { flushed = true; continue; }
      if (pre.outcome === 'rejected') { rejected.push(...pre.rejected); continue; }
      const mediaResult = await resolveOpMedia(scopeKey, next);
      if (!mediaResult.ready) {
        await handlePendingMediaWait(scopeKey, next, mediaResult);
        return {flushed, rejected};
      }
      if (!online() || typeof sendFeedback !== 'function') {
        await updateHeadSyncState(scopeKey, next.client_request_id, 'local_saved', null);
        return {flushed, rejected};
      }
      const res = await dispatchHeadOp(scopeKey, record, next, mediaResult.operation);
      if (res.outcome === 'flushed') { flushed = true; continue; }
      if (res.outcome === 'rejected') { rejected.push(...res.rejected); continue; }
      return {flushed, rejected};
    }
    return {flushed, rejected};
  }

  function flushScope(assignmentId, studentId) {
    if (closed || !assignmentId || !studentId) return Promise.resolve({flushed: false, rejected: []});
    const scopeKey = feedbackScopeKey(assignmentId, studentId);
    const existing = inFlightFlushes.get(scopeKey);
    if (existing) {
      rescheduleFlushes.add(scopeKey);
      return existing;
    }
    const run = (async () => {
      try {
        const res = await flushPendingOps(scopeKey);
        if (res.flushed || res.rejected.length) {
          emitChange({assignmentId: String(assignmentId), studentId: String(studentId), reason: 'sync'});
        }
        return res;
      } finally {
        inFlightFlushes.delete(scopeKey);
        if (!closed && rescheduleFlushes.delete(scopeKey)) {
          void flushScope(assignmentId, studentId).catch(() => {});
        }
      }
    })();
    inFlightFlushes.set(scopeKey, run);
    return run;
  }

  async function flushAllPending() {
    if (closed) return {changed: false, scopes: [], rejected: []};
    const all = (await db.readAll()).classes || {};
    const targets = [];
    for (const [scopeKey, rec] of Object.entries(all)) {
      if (Array.isArray(rec?.pending_ops) && rec.pending_ops.length > 0 && rec.assignment_id && rec.student_id) {
        targets.push({scopeKey, assignmentId: rec.assignment_id, studentId: rec.student_id});
      }
    }
    const results = await Promise.allSettled(targets.map(t => flushScope(t.assignmentId, t.studentId)));
    const changedScopes = [];
    const rejected = [];
    results.forEach((settled, idx) => {
      if (settled.status !== 'fulfilled') return;
      const res = settled.value;
      if (res.flushed || res.rejected.length) changedScopes.push(targets[idx].scopeKey);
      if (res.rejected.length) rejected.push(...res.rejected);
    });
    return {changed: changedScopes.length > 0, scopes: changedScopes, rejected};
  }

  function buildQueuedOpRecord(base, params) {
    const prevQueue = Array.isArray(base.pending_ops) ? base.pending_ops : [];
    const linked = computeQueuedRevisionLink({
      queue: prevQueue,
      expectedRevision: params.expectedRevision,
      serverRevision: base.server?.teacher_revision,
      dependsOnRequestId: params.dependsOnRequestId
    });
    const normalizedPublish = Boolean(params.publish);
    const normalizedPublishIds = normalizedPublish ? normalizePublishIds(params.publishIds) : null;
    const normalizedPublishAll = Boolean(normalizedPublish && params.publishAll && !normalizedPublishIds);
    return {
      client_request_id: params.reqId,
      class_id: params.classId ? String(params.classId) : (base.class_id || ''),
      assignment_id: String(params.assignmentId),
      student_id: String(params.studentId),
      expected_teacher_revision: linked.expectedRevision,
      depends_on_request_id: linked.dependsOnRequestId,
      attempted: false,
      sync_state: 'local_saved',
      sync_error: null,
      operation: copy(params.operation),
      publish: normalizedPublish,
      publish_all: normalizedPublishAll,
      publish_ids: normalizedPublishIds,
      media_job_id: params.mediaJobId || null,
      ...(params.mediaAttachment ? {media_attachment: copy(params.mediaAttachment)} : {}),
      queued_at: Date.now()
    };
  }

  async function enqueueOperation(params) {
    const {classId, assignmentId, studentId, clientRequestId = null, mediaAttachment = null} = params;
    if (!assignmentId || !studentId) {
      throw new Error('Teacher feedback operation requires assignmentId and studentId.');
    }
    const scopeKey = feedbackScopeKey(assignmentId, studentId);
    const reqId = String(clientRequestId || makeRequestId());
    let status = 'queued';
    let queuedItem = null;

    await writeScope(scopeKey, prev => {
      const base = prev || emptyScopeRecord(assignmentId, studentId, classId);
      const prevQueue = Array.isArray(base.pending_ops) ? base.pending_ops : [];
      if (base.server?.last_teacher_request_id === reqId) { status = 'committed'; return base; }
      if (prevQueue.some(i => i?.client_request_id === reqId) || (base.review || []).some(r => r?.client_request_id === reqId)) {
        status = 'deduped';
        return base;
      }
      queuedItem = buildQueuedOpRecord(base, {...params, reqId});
      return {
        ...base,
        class_id: base.class_id || (classId ? String(classId) : ''),
        pending_ops: [...prevQueue, queuedItem]
      };
    });

    if (status === 'committed') {
      if (mediaAttachment) await releaseFeedbackAttachment(scopeKey, mediaAttachment, reqId);
      return {queued: false, already_committed: true, client_request_id: reqId, state: buildStudentStateSnapshot(await readScope(scopeKey), assignmentId, studentId)};
    }
    if (status === 'deduped') {
      return {queued: true, local_saved: true, deduped: true, client_request_id: reqId, state: buildStudentStateSnapshot(await readScope(scopeKey), assignmentId, studentId)};
    }
    reportFeedbackActivity(
      reqId,
      online() ? 'queued' : 'waiting',
      feedbackActivityTitle(queuedItem),
      online() ? 'Saved on this device. Synchronizing…' : 'Saved on this device. Will synchronize when online.'
    );
    emitChange({assignmentId: String(assignmentId), studentId: String(studentId), reason: 'queued'});
    if (autoFlush && online() && typeof sendFeedback === 'function') {
      void flushScope(assignmentId, studentId).catch(() => {});
    }
    return {
      queued: true,
      local_saved: true,
      client_request_id: reqId,
      expected_teacher_revision: queuedItem.expected_teacher_revision,
      depends_on_request_id: queuedItem.depends_on_request_id,
      state: buildStudentStateSnapshot(await readScope(scopeKey), assignmentId, studentId)
    };
  }

  function isIntentAlreadyOnServer(existing, intent, record, clientRequestId) {
    if (existing?.server?.last_teacher_request_id === clientRequestId) return true;
    if (intent.mode === 'update') return false;
    const serverDoc = feedbackDocument(existing?.server?.teacher_feedback_data || {});
    return intent.annotation
      ? serverDoc.annotations.some(a => a.id === record.id)
      : serverDoc.comments.some(c => c.id === record.id);
  }

  async function recoverSingleMediaIntent({attachmentToken, entry, intent}, recoveredScopes) {
    const record = intent.comment || intent.annotation || null;
    if (!intent.assignment_id || !intent.student_id || !record) return false;
    const assignmentId = String(intent.assignment_id);
    const studentId = String(intent.student_id);
    const scopeKey = feedbackScopeKey(assignmentId, studentId);
    const clientRequestId = String(intent.client_request_id || entry.jobId || attachmentToken);
    const existing = await readScope(scopeKey);
    const mediaAttachment = {
      target: {accountId: ownerId, kind: 'teacher-feedback', id: scopeKey},
      attachmentToken,
      mediaId: entry.mediaId,
      pin: entry.pin || null
    };
    if (isIntentAlreadyOnServer(existing, intent, record, clientRequestId)) {
      await releaseFeedbackAttachment(scopeKey, mediaAttachment, clientRequestId);
      return false;
    }
    if (isRequestTracked(existing, clientRequestId)) return false;
    await enqueueOperation({
      classId: intent.class_id || existing?.class_id || '',
      assignmentId,
      studentId,
      operation: intent.annotation ? {upsertAnnotation: record} : {upsertComment: record},
      publish: Boolean(intent.publish),
      publishAll: Boolean(intent.publish_all),
      publishIds: Array.isArray(intent.publish_ids) ? intent.publish_ids : null,
      expectedRevision: isValidRevision(intent.expected_teacher_revision) ? intent.expected_teacher_revision : null,
      clientRequestId,
      mediaJobId: entry.jobId || clientRequestId,
      mediaAttachment
    });
    recoveredScopes.add(scopeKey);
    return true;
  }

  async function recoverAcceptedMediaIntents() {
    if (closed) return {recovered: 0, scopes: []};
    const recoveredScopes = new Set();
    const recovered = await recoverStudioMediaIntents({
      session: activeMediaSession(),
      ownerId,
      intentType: 'teacher-feedback',
      onIntent: item => recoverSingleMediaIntent(item, recoveredScopes)
    });
    return {recovered, scopes: [...recoveredScopes]};
  }

  if (mediaSession || mediaStorage) {
    mediaSyncSub = subscribePendingMediaSync({
      storage: mediaStorage,
      session: mediaSession,
      owner: ownerId,
      eventTarget,
      onEvent: () => {
        if (!closed) void flushAllPending().catch(() => {});
      }
    });
  }

  return {
    accountId: ownerId,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async hydrate() {
      const raw = await db.readAll();
      return raw.classes || {};
    },

    // Keep accepted student content beside its feedback scope. Never project
    // this teacher-only record into the participating response store.
    async cachedResponses(classId,assignmentId){
      const result=new Map();
      for(const row of Object.values((await db.readAll()).classes||{})){
        if(row.class_id!==String(classId)||row.assignment_id!==String(assignmentId)||!row.submission)continue;
        const state=buildStudentStateSnapshot(row,assignmentId,row.student_id);
        result.set(row.student_id,{server:{...row.submission,...state.server},
          submittedComments:row.submission.submitted_data?.comments||[],
          teacherFeedbackDoc:state.projected,feedbackServerDoc:state.serverDoc,
          feedbackPendingOps:state.pending_ops,feedbackReview:state.review,
          publishedFeedbackDoc:state.server?.published_feedback_data});
      }
      return result;
    },
    async pruneResponses(classId,assignmentId,visible){
      const rows=(await db.readAll()).classes||{};
      for(const [key,row] of Object.entries(rows)){
        if(row.class_id!==String(classId)||row.assignment_id!==String(assignmentId)||!row.submission||visible.has(row.student_id))continue;
        await writeScope(key,current=>current?{...current,submission:null}:null);
      }
    },

    async getStudentState(assignmentId, studentId) {
      const scopeKey = feedbackScopeKey(assignmentId, studentId);
      const record = await readScope(scopeKey);
      return buildStudentStateSnapshot(record, assignmentId, studentId);
    },

    async syncServerState({
      classId,
      assignmentId,
      studentId,
      submission = null,
      canonicalFeedback = {},
      publishedFeedbackDoc = null,
      teacherRevision = 0,
      lastTeacherRequestId = null,
      publishedAt = null,
      locked = false
    }) {
      const scopeKey = feedbackScopeKey(assignmentId, studentId);
      const incRev = isValidRevision(Number(teacherRevision)) ? Number(teacherRevision) : 0;
      const releasedAttachments = [];

      await writeScope(scopeKey, prev => {
        const base = prev || emptyScopeRecord(assignmentId, studentId, classId);
        const nextServer = mergeMonotonicServerSnapshot(base.server, {
          teacherRevision: incRev,
          lastTeacherRequestId,
          publishedAt,
          locked,
          canonicalFeedback,
          publishedFeedbackDoc
        });
        let nextState = {...base, class_id: base.class_id || (classId ? String(classId) : ''), server: nextServer};
        if(submission&&Number(submission.student_revision)>=Number(base.submission?.student_revision??0)){
          const {teacher_feedback_data,published_feedback_data,...accepted}=submission;
          nextState.submission=accepted;
        }
        const head = Array.isArray(nextState.pending_ops) ? nextState.pending_ops[0] : null;
        if (head && nextServer?.last_teacher_request_id === head.client_request_id) {
          nextState = advanceHead(nextState, head.client_request_id, nextServer.teacher_revision);
          if (head.media_attachment) {
            releasedAttachments.push({attachment: head.media_attachment, requestId: head.client_request_id});
          }
        }
        return nextState;
      });

      for (const rel of releasedAttachments) {
        await releaseFeedbackAttachment(scopeKey, rel.attachment, rel.requestId);
        reportFeedbackActivity(rel.requestId, 'success', 'Teacher feedback', 'Feedback synchronized.');
      }

      if (classId) {
        await migrateLegacyDraftForIdentity({classId, assignmentId, studentId});
      }

      const latest = await readScope(scopeKey);
      return buildStudentStateSnapshot(latest, assignmentId, studentId);
    },

    async upsertGeneralFeedback({
      classId,
      assignmentId,
      studentId,
      comment,
      publish = false,
      expectedRevision = null,
      clientRequestId = null,
      mediaJobId = null,
      mediaAttachment = null
    }) {
      if (!comment || comment.purpose !== 'generalFeedback') {
        throw new Error('A canonical generalFeedback comment is required.');
      }
      const shouldPublish = Boolean(publish);
      const nextComment = copy(comment);
      if (shouldPublish) nextComment.status = 'published';
      return enqueueOperation({
        classId,
        assignmentId,
        studentId,
        operation: {upsertComment: nextComment},
        publish: shouldPublish,
        publishAll: false,
        publishIds: shouldPublish ? [nextComment.id] : null,
        expectedRevision,
        clientRequestId,
        mediaJobId,
        mediaAttachment
      });
    },

    async deleteGeneralFeedback({
      classId,
      assignmentId,
      studentId,
      commentId,
      expectedRevision = null,
      clientRequestId = null
    }) {
      if (!commentId) throw new Error('commentId is required to delete general feedback.');
      return enqueueOperation({
        classId,
        assignmentId,
        studentId,
        operation: {deleteCommentId: String(commentId)},
        publish: false,
        expectedRevision,
        clientRequestId
      });
    },

    async upsertTimedFeedback({
      classId,
      assignmentId,
      studentId,
      annotation,
      publish = false,
      expectedRevision = null,
      clientRequestId = null,
      mediaJobId = null,
      mediaAttachment = null
    }) {
      if (!annotation || annotation.purpose !== 'timedFeedback' || !hasMeaningfulAnnotation(annotation, {includePrivate: true})) {
        throw new Error('A meaningful timedFeedback annotation is required.');
      }
      const shouldPublish = Boolean(publish);
      if (shouldPublish && !hasPublicAnnotationContent(annotation)) {
        throw new Error('Add public text or a video before publishing.');
      }
      const nextAnnotation = copy(annotation);
      if (shouldPublish) nextAnnotation.status = 'published';
      return enqueueOperation({
        classId,
        assignmentId,
        studentId,
        operation: {upsertAnnotation: nextAnnotation},
        publish: shouldPublish,
        publishAll: false,
        publishIds: shouldPublish ? [nextAnnotation.id] : null,
        expectedRevision,
        clientRequestId,
        mediaJobId,
        mediaAttachment
      });
    },

    async deleteTimedFeedback({
      classId,
      assignmentId,
      studentId,
      annotationId,
      expectedRevision = null,
      clientRequestId = null
    }) {
      if (!annotationId) throw new Error('annotationId is required to delete timed feedback.');
      return enqueueOperation({
        classId,
        assignmentId,
        studentId,
        operation: {deleteAnnotationId: String(annotationId)},
        publish: false,
        expectedRevision,
        clientRequestId
      });
    },

    async publishFeedback({
      classId,
      assignmentId,
      studentId,
      publishAll = false,
      publishIds = null,
      expectedRevision = null,
      clientRequestId = null
    }) {
      const state = await this.getStudentState(assignmentId, studentId);
      const ids = normalizePublishIds(publishIds);
      if (ids && ids.length) {
        const hasPublicTarget = ids.some(id => {
          if (state.projected.comments.some(c => c.id === id)) return true;
          const ann = state.projected.annotations.find(a => a.id === id);
          return Boolean(ann && hasPublicAnnotationContent(ann));
        });
        if (!hasPublicTarget) {
          throw new Error('Add public feedback before publishing.');
        }
      } else if (!hasPublicFeedback(state.projected)) {
        throw new Error('Add public feedback before publishing.');
      }
      return enqueueOperation({
        classId: classId || state.classId || '',
        assignmentId,
        studentId,
        operation: ids && ids.length ? {publishIds: ids} : {publishAll: Boolean(publishAll)},
        publish: true,
        publishAll: ids && ids.length ? false : Boolean(publishAll),
        publishIds: ids && ids.length ? ids : null,
        expectedRevision,
        clientRequestId
      });
    },

    flushPending(assignmentId = null, studentId = null) {
      if (assignmentId && studentId) return flushScope(assignmentId, studentId);
      return flushAllPending();
    },

    async recover() {
      const migrated = await migrateAllLegacyDrafts().catch(() => 0);
      const recovered = await recoverAcceptedMediaIntents().catch(() => ({recovered: 0, scopes: []}));
      const flushed = online() && typeof sendFeedback === 'function'
        ? await flushAllPending()
        : {changed: false, scopes: [], rejected: []};
      return {migrated, recovered, flushed};
    },

    async listReviewItems() {
      const all = (await db.readAll()).classes || {};
      const items = [];
      for (const rec of Object.values(all)) {
        for (const item of rec?.review || []) {
          items.push(copy(item));
        }
      }
      return items;
    },

    async discardReviewItem(assignmentId, studentId, clientRequestId) {
      const scopeKey = feedbackScopeKey(assignmentId, studentId);
      let removed = null;
      await writeScope(scopeKey, prev => {
        const list = Array.isArray(prev?.review) ? prev.review : [];
        const next = list.filter(item => {
          if (item?.client_request_id === clientRequestId && !removed) {
            removed = item;
            return false;
          }
          return true;
        });
        return removed ? {...(prev || {}), review: next} : prev;
      });
      if (removed?.media_attachment) {
        await releaseFeedbackAttachment(scopeKey, removed.media_attachment, clientRequestId);
      }
      if (removed) {
        emitChange({assignmentId: String(assignmentId), studentId: String(studentId), reason: 'review'});
      }
      return Boolean(removed);
    },

    async discardStudentReview(assignmentId, studentId) {
      const scopeKey = feedbackScopeKey(assignmentId, studentId);
      let removedItems = [];
      await writeScope(scopeKey, prev => {
        const list = Array.isArray(prev?.review) ? prev.review : [];
        if (!list.length) return prev;
        removedItems = list;
        return {...(prev || {}), review: []};
      });
      for (const item of removedItems) {
        if (item?.media_attachment) {
          await releaseFeedbackAttachment(scopeKey, item.media_attachment, item.client_request_id);
        }
      }
      if (removedItems.length) {
        emitChange({assignmentId: String(assignmentId), studentId: String(studentId), reason: 'review'});
      }
      return removedItems.length;
    },

    close() {
      closed = true;
      mediaSyncSub?.unsubscribe?.();
      mediaSyncSub = null;
      listeners.clear();
      try { channel?.close?.(); } catch { /* ignore */ }
      channel = null;
      db.close?.();
    }
  };
}

/** @param {{storage?: {getItem(k: string): string|null, setItem(k: string, v: string): void, removeItem(k: string): void}}} [options] */
export function createReviewDraftStore({storage = globalThis.localStorage} = {}) {
  if (!storage) throw new Error('Local review persistence is unavailable.');
  return {
    load(identity) {
      const raw = storage.getItem(keyOf(identity));
      if (!raw) return null;
      try {
        return JSON.parse(raw);
      } catch {
        throw new Error('The locally saved feedback draft cannot be read. Do not overwrite it.');
      }
    },
    save(identity, value) {
      storage.setItem(keyOf(identity), JSON.stringify(value));
    },
    remove(identity) {
      storage.removeItem(keyOf(identity));
    }
  };
}

/**
 * Per-student synchronous session controller preserved for direct callers.
 * @param {{
 *   store?: any,
 *   sendFeedback?: (identity: any, payload: any) => Promise<any>,
 *   captureEditor?: (doc: any) => any,
 *   onChange?: (snap: any) => void,
 *   onSaved?: (receipt: any, snap: any) => void,
 *   makeRequestId?: () => string
 * }} [options]
 */
export function createTeacherFeedbackController({
  store,
  sendFeedback,
  captureEditor = doc => doc,
  onChange = () => {},
  onSaved = () => {},
  makeRequestId = () => crypto.randomUUID()
} = {}) {
  if (!store?.load || !store?.save || !sendFeedback) {
    throw new Error('Feedback draft store and transport are required.');
  }
  let identity = null;
  let baseline = null;
  let draft = null;
  let teacherRevision = 0;
  let baselineRevision = 0;
  let dirty = false;
  let conflict = false;
  let saving = false;
  let pendingRequest = null;
  let publishedAt = null;
  let locked = false;
  let openedAt = 0;
  let lastError = null;

  const emit = () => onChange(snapshot());

  function publishReason() {
    if (!identity) return 'Select a student submission.';
    if (conflict) return 'Another device changed this feedback. Resolve the conflict.';
    if (saving) return 'Feedback is saving.';
    if (!hasPublicFeedback(draft)) return 'Add public feedback before publishing.';
    return null;
  }

  function snapshot() {
    return {
      identity: identity && {...identity},
      canonical: baseline && copy(baseline),
      draft: draft && copy(draft),
      teacherRevision,
      baselineRevision,
      dirty,
      conflicted: conflict,
      saving,
      publishedAt,
      locked,
      pendingRequest: pendingRequest && copy(pendingRequest),
      lastError,
      canSave: Boolean(identity && !saving && !conflict),
      canPublish: publishReason() === null,
      publishDisabledReason: publishReason()
    };
  }

  function persistLocal() {
    if (!identity) throw new Error('No feedback session is open.');
    store.save(identity, {
      baselineRevision,
      document: copy(draft),
      dirty,
      pendingRequest: pendingRequest && copy(pendingRequest)
    });
  }

  function open({
    accountId,
    classId,
    assignmentId,
    studentId,
    canonicalFeedback = {},
    teacherRevision: rev = 0,
    lastTeacherRequestId = null,
    publishedAt: pubAt = null,
    locked: isLocked = false
  }) {
    if (![accountId, classId, assignmentId, studentId].every(x => x !== undefined && x !== null && String(x))) {
      throw new Error('A feedback session requires account, class, assignment, and student identities.');
    }
    identity = {
      accountId: String(accountId),
      classId: String(classId),
      assignmentId: String(assignmentId),
      studentId: String(studentId)
    };
    const serverRev = isValidRevision(Number(rev)) ? Number(rev) : 0;
    baseline = feedbackDocument(canonicalFeedback);
    teacherRevision = serverRev;
    baselineRevision = serverRev;
    publishedAt = pubAt ?? null;
    locked = Boolean(isLocked);
    const saved = store.load(identity);
    saving = false;
    lastError = null;
    conflict = false;
    pendingRequest = null;
    dirty = false;
    draft = copy(baseline);

    if (saved && (saved.dirty || saved.pendingRequest)) {
      const savedBase = saved.baselineRevision;
      const savedDoc = feedbackDocument(saved.document);
      const savedPending = saved.pendingRequest ? copy(saved.pendingRequest) : null;
      if (!isValidRevision(savedBase)) {
        baselineRevision = null;
        draft = savedDoc;
        dirty = true;
        pendingRequest = savedPending;
        conflict = true;
        lastError = 'Saved local feedback draft is missing revision metadata. Review and resolve before saving.';
      } else if (savedBase === serverRev) {
        baselineRevision = savedBase;
        draft = savedDoc;
        dirty = true;
        pendingRequest = savedPending;
        conflict = false;
      } else if (matchesAcceptedReceipt(savedPending, savedBase, lastTeacherRequestId)) {
        baselineRevision = serverRev;
        draft = copy(baseline);
        dirty = false;
        pendingRequest = null;
        conflict = false;
        store.remove(identity);
      } else {
        baselineRevision = savedBase;
        draft = savedDoc;
        dirty = true;
        pendingRequest = savedPending;
        conflict = true;
        lastError = 'Another device changed this feedback. Review both versions before saving or publishing.';
      }
    }

    openedAt++;
    emit();
    return snapshot();
  }

  function edit(mutator) {
    if (!identity || saving || conflict) {
      throw new Error('Feedback cannot be edited until saving or conflict resolution finishes.');
    }
    const next = copy(draft);
    const result = mutator(next);
    draft = feedbackDocument(result === undefined ? next : result);
    dirty = true;
    pendingRequest = null;
    persistLocal();
    emit();
    return snapshot();
  }

  function upsertGeneralFeedback(comment) {
    return edit(doc => {
      const idx = doc.comments.findIndex(c => c.id === comment.id);
      if (idx >= 0) doc.comments[idx] = copy(comment);
      else doc.comments.push(copy(comment));
    });
  }

  function deleteGeneralFeedback(commentId) {
    return edit(doc => {
      doc.comments = doc.comments.filter(c => c.id !== commentId);
    });
  }

  function upsertTimedFeedback(annotation) {
    return edit(doc => {
      const idx = doc.annotations.findIndex(a => a.id === annotation.id);
      if (idx >= 0) doc.annotations[idx] = copy(annotation);
      else doc.annotations.push(copy(annotation));
    });
  }

  function deleteTimedFeedback(annotationId) {
    return edit(doc => {
      doc.annotations = doc.annotations.filter(a => a.id !== annotationId);
    });
  }

  function prepareFeedbackDraft(publish) {
    if (!identity || saving || conflict) {
      throw new Error('Feedback is busy or has an unresolved conflict.');
    }
    if (!isValidRevision(baselineRevision)) {
      conflict = true;
      lastError = 'Saved local feedback draft is missing revision metadata. Review and resolve before saving.';
      emit();
      throw new Error(lastError);
    }
    const captured = captureEditor(copy(draft));
    if (captured !== undefined) draft = feedbackDocument(captured);
    if (publish && !hasPublicFeedback(draft)) {
      throw new Error('Add public feedback before publishing.');
    }
  }

  function prepareFeedbackRequest(publish, publishAll, publishIds) {
    const normalizedPublish = Boolean(publish);
    const normalizedPublishIds = normalizedPublish ? normalizePublishIds(publishIds) : null;
    const normalizedPublishAll = Boolean(normalizedPublish && publishAll && !normalizedPublishIds);
    const expectedRevision = baselineRevision;
    const feedbackCopy = copy(draft);
    const signature = buildRequestSignature({
      expected_teacher_revision: expectedRevision,
      teacher_feedback: feedbackCopy,
      publish: normalizedPublish,
      publish_all: normalizedPublishAll,
      publish_ids: normalizedPublishIds
    });
    const canReuseRequest = Boolean(
      pendingRequest?.client_request_id &&
      typeof pendingRequest.payload_signature === 'string' &&
      pendingRequest.payload_signature === signature
    );
    const requestId = canReuseRequest ? pendingRequest.client_request_id : makeRequestId();
    const payload = {
      expected_teacher_revision: expectedRevision,
      client_request_id: requestId,
      teacher_feedback: feedbackCopy,
      publish: normalizedPublish,
      publish_all: normalizedPublishAll,
      publish_ids: normalizedPublishIds
    };
    pendingRequest = {
      client_request_id: requestId,
      expected_teacher_revision: expectedRevision,
      publish: normalizedPublish,
      publish_all: normalizedPublishAll,
      publish_ids: normalizedPublishIds,
      payload_signature: signature
    };
    return {payload, expectedRevision};
  }

  function acceptFeedbackReceipt(receipt, expectedRevision) {
    teacherRevision = isValidRevision(receipt?.teacher_revision) ? receipt.teacher_revision : expectedRevision + 1;
    baselineRevision = teacherRevision;
    publishedAt = receipt?.published_at ?? publishedAt;
    locked = Boolean(receipt?.locked || locked);
    baseline = feedbackDocument(receipt?.teacher_feedback_data || draft);
    draft = copy(baseline);
    dirty = false;
    pendingRequest = null;
    saving = false;
    store.remove(identity);
    emit();
    onSaved(receipt, snapshot());
  }

  async function commit({publish = false, publishAll = false, publishIds = null} = {}) {
    prepareFeedbackDraft(publish);
    const {payload, expectedRevision} = prepareFeedbackRequest(publish, publishAll, publishIds);
    dirty = true;
    saving = true;
    lastError = null;
    persistLocal();
    emit();

    const token = openedAt;
    try {
      const receipt = await sendFeedback(identity, payload);
      if (token !== openedAt) return snapshot();
      acceptFeedbackReceipt(receipt, expectedRevision);
      return snapshot();
    } catch (error) {
      if (token !== openedAt) return snapshot();
      saving = false;
      lastError = error?.message || 'Feedback save failed.';
      if (error?.status === 409) {
        conflict = true;
        if (isValidRevision(error?.teacher_revision)) {
          teacherRevision = error.teacher_revision;
        }
      }
      persistLocal();
      emit();
      throw error;
    }
  }

  function workspaceRevision(rev) {
    return rev !== undefined && isValidRevision(Number(rev)) ? Number(rev) : undefined;
  }

  function hasLocalFeedback() {
    return dirty || pendingRequest || saving;
  }

  function onWorkspaceUpdate({canonicalFeedback, teacherRevision: rev, lastTeacherRequestId = null, publishedAt: pubAt, locked: isLocked} = {}) {
    if (!identity) return;
    if (pubAt !== undefined) publishedAt = pubAt;
    if (isLocked !== undefined) locked = Boolean(isLocked);
    const nextRev = workspaceRevision(rev);
    if (nextRev !== undefined && nextRev !== teacherRevision) {
      if (hasLocalFeedback()) {
        if (!saving && isValidRevision(baselineRevision) && matchesAcceptedReceipt(pendingRequest, baselineRevision, lastTeacherRequestId)) {
          teacherRevision = nextRev;
          baselineRevision = nextRev;
          if (canonicalFeedback) baseline = feedbackDocument(canonicalFeedback);
          draft = copy(baseline);
          dirty = false;
          pendingRequest = null;
          conflict = false;
          lastError = null;
          store.remove(identity);
        } else {
          teacherRevision = nextRev;
          if (canonicalFeedback) baseline = feedbackDocument(canonicalFeedback);
          conflict = true;
          lastError = 'Another device changed this feedback. Review both versions before saving or publishing.';
        }
      } else {
        teacherRevision = nextRev;
        baselineRevision = nextRev;
        baseline = feedbackDocument(canonicalFeedback || {});
        draft = copy(baseline);
      }
    } else if (canonicalFeedback && !dirty && !pendingRequest && !saving) {
      baseline = feedbackDocument(canonicalFeedback);
      draft = copy(baseline);
    }
    emit();
  }

  function reloadServer({
    canonicalFeedback = baseline,
    teacherRevision: rev = teacherRevision,
    publishedAt: pubAt,
    locked: isLocked
  } = {}) {
    if (saving) throw new Error('Wait for save to finish before reloading.');
    baseline = feedbackDocument(canonicalFeedback || {});
    draft = copy(baseline);
    teacherRevision = isValidRevision(Number(rev)) ? Number(rev) : 0;
    baselineRevision = teacherRevision;
    if (pubAt !== undefined) publishedAt = pubAt;
    if (isLocked !== undefined) locked = Boolean(isLocked);
    dirty = false;
    conflict = false;
    pendingRequest = null;
    lastError = null;
    store.remove(identity);
    emit();
    return snapshot();
  }

  return {
    open,
    snapshot,
    edit,
    upsertGeneralFeedback,
    deleteGeneralFeedback,
    upsertTimedFeedback,
    deleteTimedFeedback,
    saveDraft: () => commit({publish: false}),
    publish: ({publishAll = true, publishIds = null} = {}) =>
      commit({publish: true, publishAll: publishIds ? false : publishAll, publishIds}),
    onWorkspaceUpdate,
    reloadServer
  };
}
