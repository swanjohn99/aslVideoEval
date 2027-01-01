// Shared local-first instructional media acceptance, interrupted acceptance recovery,
// domain pin lifecycle, and truthful sync status mapping across Classes
// and all four instructional Libraries.
//
// Reuses web/local-media.js and web/classes-data/local-first-sync.js without
// introducing a second media queue, parallel journal, or extra database.
import {
  collectLocalMediaRefs,
  extractConfirmedAssetId,
  isLocalMediaId,
  parseLocalMediaId,
  toLocalMediaRef
} from '../local-media.js';
import {reportActivity} from '../background-activity.js';
import {
  buildAddInstructionPatch,
  buildReplaceVideoPatch
} from '../studio-authoring-mutations.js';
import {nextRecordUpdatedAt, validateAnnotation, validateComment} from '../../shared/classes-data/studio-records.js';
import {
  acceptStudioVideoMedia,
  buildStudioRecordOwner,
  createStableOperationId,
  releaseMediaAttachmentIfUnused
} from './local-first-sync.js';

export const INSTRUCTION_MEDIA_KIND = 'instruction-media';

export const INSTRUCTION_INTENT_TYPES = Object.freeze({
  ADD: 'instruction-video',
  REPLACE: 'instruction-video-replace',
  TIMED: 'timed-instruction-video'
});

const inFlightRecovery = new Map();

export function buildInstructionMediaTarget(source) {
  return {
    accountId: String(source?.accountId ?? ''),
    kind: INSTRUCTION_MEDIA_KIND,
    id: JSON.stringify([source?.workspace, source?.documentId, source?.nodeId])
  };
}

export function buildInstructionOpKey(source, commentId) {
  return `instruction:${source?.workspace}:${source?.documentId}:${source?.nodeId}:${commentId}`;
}

export function buildInstructionOwner(source, item = null) {
  if (source?.workspace === 'classes') {
    return {
      scope: 'class',
      classId: String(source.documentId),
      itemId: String(source.nodeId || item?.id)
    };
  }
  if (source?.workspace && source?.documentId) {
    return {
      scope: 'library',
      libraryType: source.workspace,
      entryId: String(source.documentId),
      itemId: String(source.nodeId || item?.id)
    };
  }
  return buildStudioRecordOwner(item);
}

function reportInstructionMediaActivity(accountId, jobId, title, status, message) {
  if (!accountId || !jobId) return;
  void reportActivity(accountId, {
    id: 'instruction-media:' + jobId,
    title: title || 'Instruction video',
    status,
    message
  });
}

function normalizeInstructionTimestamp(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : Date.now();
}

export async function acceptInstructionVideo({
  file,
  storage,
  source,
  item = null,
  owner = null,
  commentId = null,
  videoInstanceId = null,
  createdAt = Date.now(),
  status = 'published'
}) {
  const resolvedCommentId = String(commentId || createStableOperationId());
  const resolvedVideoInstanceId = String(videoInstanceId || createStableOperationId());
  const resolvedOwner = owner || buildInstructionOwner(source, item);
  const resolvedCreatedAt = normalizeInstructionTimestamp(createdAt);
  const target = buildInstructionMediaTarget(source);
  const opKey = buildInstructionOpKey(source, resolvedCommentId);
  const authorId = String(source?.accountId || 'teacher');
  const title = item?.title || 'Instruction video';

  const accepted = await acceptStudioVideoMedia({
    file,
    storage,
    userId: String(source.accountId),
    target,
    destination: {kind: 'reference', filename: file?.name || 'instruction.webm'},
    opKey,
    intentType: INSTRUCTION_INTENT_TYPES.ADD,
    ids: {commentId: resolvedCommentId, videoInstanceId: resolvedVideoInstanceId},
    saveLocalContext: {source: structuredClone(source), purpose: 'instruction'},
    buildComment: ({commentId: cId, videoInstanceId: vId, assetRef}) => validateComment({
      id: cId,
      owner: resolvedOwner,
      authorId,
      authorRole: 'teacher',
      purpose: 'instruction',
      content: {
        richText: [],
        videos: [{instanceId: vId, assetId: assetRef}]
      },
      status: status === 'draft' ? 'draft' : 'published',
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: resolvedCreatedAt,
      updatedAt: resolvedCreatedAt
    }, {allowedPurposes: ['instruction']}),
    buildStudioIntent: ({clientRequestId, comment, recordingSource}) => ({
      type: INSTRUCTION_INTENT_TYPES.ADD,
      client_request_id: clientRequestId,
      source: structuredClone(source),
      title,
      recordingSource,
      comment: structuredClone(comment),
      createdAt: resolvedCreatedAt
    })
  });

  reportInstructionMediaActivity(
    source.accountId,
    accepted.jobId,
    title,
    'waiting',
    'Saved on this device. Synchronizing in the background.'
  );
  return accepted;
}

export async function acceptInstructionVideoReplacement({
  file,
  storage,
  source,
  item,
  rowId,
  oldVideoInstanceId = null,
  newVideoInstanceId = null,
  detachAnnotations = false
}) {
  const targetComment = (Array.isArray(item?.comments) ? item.comments : []).find(c => c?.id === rowId);
  if (!targetComment) {
    throw Object.assign(new Error('Instruction video not found.'), {code: 'NOT_FOUND'});
  }
  const placement = oldVideoInstanceId
    ? targetComment.content?.videos?.find(v => v?.instanceId === oldVideoInstanceId)
    : targetComment.content?.videos?.[0];
  if (!placement) {
    throw Object.assign(new Error('Video placement not found.'), {code: 'NOT_FOUND'});
  }
  const resolvedNewInstanceId = String(newVideoInstanceId || createStableOperationId());
  const target = buildInstructionMediaTarget(source);
  const opKey = buildInstructionOpKey(source, `${rowId}:replace:${resolvedNewInstanceId}`);
  const title = item?.title || 'Instruction video';
  const now = Date.now();

  const accepted = await acceptStudioVideoMedia({
    file,
    storage,
    userId: String(source.accountId),
    target,
    destination: {kind: 'reference', filename: file?.name || 'instruction.webm'},
    opKey,
    intentType: INSTRUCTION_INTENT_TYPES.REPLACE,
    editingRecord: targetComment,
    ids: {commentId: rowId, videoInstanceId: resolvedNewInstanceId},
    saveLocalContext: {source: structuredClone(source), purpose: 'instruction-replace'},
    buildComment: ({videoInstanceId: vId, assetRef}) => validateComment({
      ...structuredClone(targetComment),
      content: {
        richText: structuredClone(targetComment.content?.richText || []),
        videos: targetComment.content.videos.map(v =>
          v.instanceId === placement.instanceId ? {instanceId: vId, assetId: assetRef} : structuredClone(v)
        )
      },
      updatedAt: nextRecordUpdatedAt(targetComment, now)
    }, {allowedPurposes: ['instruction']}),
    buildStudioIntent: ({clientRequestId, comment, recordingSource}) => ({
      type: INSTRUCTION_INTENT_TYPES.REPLACE,
      client_request_id: clientRequestId,
      source: structuredClone(source),
      title,
      targetCommentId: rowId,
      replacedVideoInstanceId: placement.instanceId,
      newVideoInstanceId: resolvedNewInstanceId,
      detachAnnotations: Boolean(detachAnnotations),
      recordingSource,
      comment: structuredClone(comment),
      createdAt: now
    })
  });

  reportInstructionMediaActivity(
    source.accountId,
    accepted.jobId,
    title,
    'waiting',
    'Replacement saved on this device. Synchronizing in the background.'
  );
  return accepted;
}

export async function acceptTimedInstructionVideo({
  file,
  storage,
  source,
  item = null,
  annotation
}) {
  if (!annotation?.id) {
    throw Object.assign(new Error('Timed instruction annotation is required.'), {code: 'INVALID_REQUEST'});
  }
  const target = buildInstructionMediaTarget(source);
  const opKey = buildInstructionOpKey(source, `timed:${annotation.id}`);
  const title = item?.title || 'Timed instruction video';
  const resolvedVideoInstanceId = createStableOperationId();
  const now = Date.now();

  const accepted = await acceptStudioVideoMedia({
    file,
    storage,
    userId: String(source.accountId),
    target,
    destination: {kind: 'reference', filename: file?.name || 'timed-instruction.webm'},
    opKey,
    intentType: INSTRUCTION_INTENT_TYPES.TIMED,
    editingRecord: annotation,
    ids: {commentId: annotation.id, videoInstanceId: resolvedVideoInstanceId},
    saveLocalContext: {source: structuredClone(source), purpose: 'timedInstruction'},
    buildComment: ({videoInstanceId: vId, assetRef}) => validateAnnotation({
      ...structuredClone(annotation),
      purpose: 'timedInstruction',
      content: {
        richText: structuredClone(annotation.content?.richText || []),
        videos: [{instanceId: vId, assetId: assetRef, title: file?.name || 'Timed instruction'}]
      },
      updatedAt: nextRecordUpdatedAt(annotation, now)
    }, {allowedPurposes: ['timedInstruction']}),
    buildStudioIntent: ({clientRequestId, comment, recordingSource}) => ({
      type: INSTRUCTION_INTENT_TYPES.TIMED,
      client_request_id: clientRequestId,
      source: structuredClone(source),
      title,
      recordingSource,
      annotation: structuredClone(comment),
      createdAt: now
    })
  });

  reportInstructionMediaActivity(
    source.accountId,
    accepted.jobId,
    title,
    'waiting',
    'Timed instruction saved on this device. Synchronizing in the background.'
  );
  return accepted;
}

async function resolveBestAssetRef({session, ownerId, entry, jobs, aliases}) {
  const mediaId = entry?.mediaId;
  if (!mediaId) return null;
  const media = session.store?.getMedia ? await session.store.getMedia(mediaId, ownerId) : null;
  const fromMedia = extractConfirmedAssetId(media);
  if (fromMedia) return fromMedia;
  const job = jobs.find(j => j?.mediaId === mediaId || (entry.jobId && j?.id === entry.jobId)) || null;
  const fromJob = extractConfirmedAssetId(job);
  if (fromJob) return fromJob;
  const alias = aliases.find(a => a?.mediaId === mediaId) || null;
  const fromAlias = extractConfirmedAssetId(alias);
  if (fromAlias) return fromAlias;
  return toLocalMediaRef(mediaId);
}

function sourceMatches(a, b) {
  return Boolean(
    a && b &&
    String(a.accountId ?? '') === String(b.accountId ?? '') &&
    a.workspace === b.workspace &&
    a.documentId === b.documentId &&
    a.nodeId === b.nodeId
  );
}

function hasVideoPlacement(comment, assetRef, instanceId = null) {
  const videos = comment?.content?.videos;
  if (!Array.isArray(videos)) return false;
  return videos.some(v => (instanceId && v?.instanceId === instanceId) || v?.assetId === assetRef);
}

function buildRecoveredAddPatch(latest, intent, assetRef, source) {
  const comment = intent.comment;
  const commentId = comment?.id;
  if (!commentId) return null;
  if ((latest.comments || []).some(c => c?.id === commentId)) return null;
  const built = buildAddInstructionPatch(latest, {
    id: commentId,
    videoInstanceId: comment?.content?.videos?.[0]?.instanceId || null,
    richText: [],
    body: '',
    assetId: assetRef,
    status: comment?.status || 'published',
    createdAt: comment?.createdAt || intent.createdAt || Date.now()
  }, {
    owner: comment?.owner || buildInstructionOwner(source, latest),
    authorId: comment?.authorId || String(source.accountId || 'teacher')
  });
  return built.patch;
}

function buildRecoveredReplacePatch(latest, intent, assetRef) {
  const targetId = intent.targetCommentId;
  if (!targetId) return null;
  const existing = (latest.comments || []).find(c => c?.id === targetId);
  if (!existing) return null;
  const newInstanceId = intent.newVideoInstanceId || null;
  if (hasVideoPlacement(existing, assetRef, newInstanceId)) return null;
  const oldInstanceId = intent.replacedVideoInstanceId || null;
  if (oldInstanceId && !existing.content?.videos?.some(v => v?.instanceId === oldInstanceId)) {
    // Original video placement was already replaced by a newer video; do not overwrite.
    return null;
  }
  const built = buildReplaceVideoPatch(latest, targetId, {
    assetId: assetRef,
    videoInstanceId: oldInstanceId,
    newVideoInstanceId: newInstanceId,
    detachAnnotations: Boolean(intent.detachAnnotations)
  });
  return built.patch;
}

function buildRecoveredTimedPatch(latest, intent, assetRef) {
  const annotation = intent.annotation;
  if (!annotation?.id) return null;
  const existingAnnotations = Array.isArray(latest.annotations) ? latest.annotations : [];
  const existing = existingAnnotations.find(a => a?.id === annotation.id);
  if (existing && hasVideoPlacement(existing, assetRef, annotation.content?.videos?.[0]?.instanceId)) {
    return null;
  }
  const oldVideo = annotation.content?.videos?.[0] || {};
  const nextAnnotation = validateAnnotation({
    ...structuredClone(annotation),
    content: {
      richText: structuredClone(annotation.content?.richText || []),
      videos: [{
        instanceId: oldVideo.instanceId || createStableOperationId(),
        assetId: assetRef,
        ...(oldVideo.title ? {title: oldVideo.title} : {})
      }]
    }
  }, {allowedPurposes: ['timedInstruction']});
  const nextAnnotations = existingAnnotations.filter(a => a?.id !== nextAnnotation.id);
  nextAnnotations.push(nextAnnotation);
  return {comments: latest.comments || [], annotations: nextAnnotations};
}

function draftTarget(draft, fallbackOwnerId = null) {
  const raw = draft?.target;
  if (typeof raw === 'string') {
    const colon = raw.indexOf(':');
    return {
      accountId: String(draft?.owner ?? fallbackOwnerId ?? ''),
      kind: colon > 0 ? raw.slice(0, colon) : raw,
      id: colon > 0 ? raw.slice(colon + 1) : ''
    };
  }
  const t = raw || draft || {};
  return {
    accountId: String(t.accountId ?? draft?.owner ?? fallbackOwnerId ?? ''),
    kind: t.kind,
    id: t.id
  };
}

function isIntentForSource(draft, intent, source, expectedTargetId) {
  if (!intent) return false;
  const target = draftTarget(draft);
  if (target.kind === INSTRUCTION_MEDIA_KIND && target.id === expectedTargetId) {
    return Object.values(INSTRUCTION_INTENT_TYPES).includes(intent.type) &&
      (!intent.source || sourceMatches(intent.source, source));
  }
  return false;
}

export async function markInstructionIntentPersisted({
  session,
  ownerId,
  source,
  attachmentToken
}) {
  if (!session || !ownerId || !source || !attachmentToken) return false;
  try {
    await session.ready;
  } catch {
    return false;
  }
  const store = session.submissionJournal || session.store;
  if (!store?.getDraft || !store?.saveDraft) return false;
  const target = buildInstructionMediaTarget({...source, accountId: String(ownerId)});
  const existing = await store.getDraft(target, String(ownerId));
  const previous = existing?.studentDraft || {};
  const persistedTokens = [...new Set([...(previous.persistedTokens || []), String(attachmentToken)])];
  await store.saveDraft(target, {...previous, persistedTokens});
  return true;
}

async function recoverSingleDraftEntry({
  draft,
  attachmentToken,
  entry,
  session,
  ownerId,
  source,
  jobs,
  aliases,
  getItem,
  applyPatch,
  isActive
}) {
  if (!isActive()) return {applied: false, skipped: false};
  const intent = entry.studioIntent;
  const assetRef = await resolveBestAssetRef({session, ownerId, entry, jobs, aliases});
  if (!assetRef || !isActive()) return {applied: false, skipped: true};

  const latest = getItem();
  if (!latest) return {applied: false, skipped: true};

  const patch = intent.type === INSTRUCTION_INTENT_TYPES.REPLACE
    ? buildRecoveredReplacePatch(latest, intent, assetRef)
    : intent.type === INSTRUCTION_INTENT_TYPES.TIMED
      ? buildRecoveredTimedPatch(latest, intent, assetRef)
      : buildRecoveredAddPatch(latest, intent, assetRef, source);

  if (patch) {
    await applyPatch(patch, {intent, assetRef, entry, attachmentToken, draft});
    await markInstructionIntentPersisted({session, ownerId, source, attachmentToken});
    return {applied: true, skipped: false};
  }
  return {applied: false, skipped: true};
}

// Discover only interrupted acceptances. Persisted tokens must never replay
// an instruction the author subsequently removed.
function collectDraftPendingSources(draft,owner,workspace,sources){
  const target=draftTarget(draft,owner);
  if(target.accountId!==owner||target.kind!==INSTRUCTION_MEDIA_KIND)return;
  const studentDraft=draft.studentDraft;
  const persisted=new Set((studentDraft&&studentDraft.persistedTokens)||[]);
  for(const [token,entry] of Object.entries(draft.attachments||{})){
    const intent=entry&&entry.studioIntent;
    const source=intent&&intent.source;
    if(persisted.has(token)||!source||source.workspace!==workspace||String(source.accountId)!==owner)continue;
    if(target.id===buildInstructionMediaTarget(source).id)sources.set(target.id,source);
  }
}

export async function pendingInstructionSources(storage,workspace){
  const session=storage&&storage.mediaSession;
  if(session&&session.ready)await session.ready;
  const user=storage&&storage.user;
  const owner=String((user&&user.id)||'');
  const store=session&&session.store;
  if(!owner||!store||!store.listDrafts)return [];
  const sources=new Map();
  for(const draft of await store.listDrafts(owner)){
    collectDraftPendingSources(draft,owner,workspace,sources);
  }
  return [...sources.values()];
}

async function recoverDraftAttachmentIntents({
  draft, session, ownerId, source, expectedTargetId, jobs, aliases, getItem, applyPatch, isActive
}) {
  let recovered = 0;
  let skipped = 0;
  const target = draftTarget(draft, ownerId);
  if (target.accountId && target.accountId !== ownerId) return {recovered, skipped};
  const persistedTokens = (draft.studentDraft && draft.studentDraft.persistedTokens) || [];
  for (const [attachmentToken, entry] of Object.entries((draft && draft.attachments) || {})) {
    const intent = entry && entry.studioIntent;
    if (persistedTokens.includes(attachmentToken)) continue;
    if (!isIntentForSource(draft, intent, source, expectedTargetId)) continue;
    const outcome = await recoverSingleDraftEntry({
      draft, attachmentToken, entry, session, ownerId, source, jobs, aliases, getItem, applyPatch, isActive
    });
    if (outcome.applied) recovered++;
    else skipped++;
  }
  return {recovered, skipped};
}

export async function recoverInstructionMediaIntents({
  storage,
  source,
  getItem,
  applyPatch,
  isActive = () => true,
  onStatus = () => {}
}) {
  const session = (storage && storage.mediaSession) || null;
  const ownerId = source && source.accountId != null ? String(source.accountId) : null;
  if (!session || !ownerId || !source || !source.workspace || !source.documentId) {
    return {recovered: 0, skipped: 0};
  }
  const key = JSON.stringify([ownerId, source.workspace, source.documentId, source.nodeId]);
  const existing = inFlightRecovery.get(key);
  if (existing) return existing;

  const task = (async () => {
    try { await session.ready; } catch { return {recovered: 0, skipped: 0}; }
    if (!session.store || !session.store.listDrafts || !isActive()) return {recovered: 0, skipped: 0};
    const expectedTargetId = buildInstructionMediaTarget(source).id;
    const [drafts, jobs, aliases] = await Promise.all([
      session.store.listDrafts(ownerId),
      session.store.listJobs ? session.store.listJobs(ownerId) : [],
      session.store.listAssetAliases ? session.store.listAssetAliases(ownerId) : []
    ]);
    let recovered = 0;
    let skipped = 0;
    for (const draft of drafts || []) {
      if (!isActive()) break;
      const counts = await recoverDraftAttachmentIntents({
        draft, session, ownerId, source, expectedTargetId, jobs, aliases, getItem, applyPatch, isActive
      });
      recovered += counts.recovered;
      skipped += counts.skipped;
    }
    if (recovered > 0 && isActive()) onStatus({recovered, skipped});
    return {recovered, skipped};
  })().finally(() => {
    if (inFlightRecovery.get(key) === task) inFlightRecovery.delete(key);
  });

  inFlightRecovery.set(key, task);
  return task;
}

function collectReferencedMediaIds(docs) {
  const mediaIds = new Set();
  for (const doc of docs || []) {
    if (!doc) continue;
    const refs = collectLocalMediaRefs(doc);
    for (const localRef of refs.localVideos) {
      const id = parseLocalMediaId(localRef);
      if (id) mediaIds.add(id);
    }
  }
  return mediaIds;
}

function collectConfirmedRecordIds(docs) {
  const confirmedById = new Map();
  const visitRecord = rec => {
    if (!rec?.id || !Array.isArray(rec?.content?.videos)) return;
    const hasConfirmedVideo = rec.content.videos.some(v => v?.assetId && !isLocalMediaId(v.assetId));
    if (!hasConfirmedVideo) return;
    let instances = confirmedById.get(rec.id);
    if (!instances) {
      instances = new Set();
      confirmedById.set(rec.id, instances);
    }
    for (const v of rec.content.videos) {
      if (v?.instanceId && v.assetId && !isLocalMediaId(v.assetId)) instances.add(v.instanceId);
    }
  };
  const walk = value => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (Array.isArray(value.comments)) {
      for (const c of value.comments) visitRecord(c);
    }
    if (Array.isArray(value.annotations)) {
      for (const a of value.annotations) visitRecord(a);
    }
    for (const key of ['units', 'items']) {
      if (Array.isArray(value[key])) walk(value[key]);
    }
  };
  for (const doc of docs || []) walk(doc);
  return confirmedById;
}

function isIntentConfirmedInDocs(intent, confirmedById) {
  if (!intent || !confirmedById.size) return false;
  if (intent.type === INSTRUCTION_INTENT_TYPES.REPLACE) {
    const targetId = intent.targetCommentId;
    const instances = targetId ? confirmedById.get(targetId) : null;
    if (!instances) return false;
    return !intent.newVideoInstanceId || instances.has(intent.newVideoInstanceId);
  }
  const recId = intent.comment?.id || intent.annotation?.id;
  return Boolean(recId && confirmedById.has(recId));
}

function draftBelongsToScope(draft, workspace, documentId, nodeId = null) {
  const target = draftTarget(draft);
  if (!target.id) return false;
  let parsed;
  try {
    parsed = JSON.parse(target.id);
  } catch {
    return false;
  }
  if (target.kind === INSTRUCTION_MEDIA_KIND && Array.isArray(parsed)) {
    if (parsed[0] !== workspace || parsed[1] !== documentId) return false;
    return nodeId == null || parsed[2] === nodeId;
  }
  return false;
}

function reportAcknowledgedPlacement({ownerId, entry, intent, acknowledgedById}) {
  if (!intent) return;
  const record = intent.comment || intent.annotation;
  const content = record && record.content;
  const videos = content && content.videos;
  const instanceId = intent.newVideoInstanceId || (videos && videos[0] && videos[0].instanceId);
  const acknowledged = record && acknowledgedById.get(record.id);
  if (instanceId && acknowledged && acknowledged.has(instanceId)) {
    reportInstructionMediaActivity(
      ownerId,
      entry.jobId || intent.client_request_id,
      intent.title,
      'success',
      'Instruction synchronized.'
    );
  }
}

function canReleaseDraftEntry({entry, attachmentToken, stillReferenced, persistedTokens, confirmedById, includeUnpersisted}) {
  if (!entry || !entry.mediaId || stillReferenced.has(entry.mediaId)) return false;
  if (includeUnpersisted || persistedTokens.has(attachmentToken)) return true;
  return isIntentConfirmedInDocs(entry.studioIntent, confirmedById);
}

async function releaseDraftUnusedPins({
  draft, session, ownerId, stillReferenced, confirmedById, acknowledgedById, includeUnpersisted
}) {
  const target = draftTarget(draft, ownerId);
  const studentDraft = draft.studentDraft;
  const persistedTokens = new Set((studentDraft && studentDraft.persistedTokens) || []);
  let released = 0;
  for (const [attachmentToken, entry] of Object.entries(draft.attachments || {})) {
    reportAcknowledgedPlacement({ownerId, entry, intent: entry && entry.studioIntent, acknowledgedById});
    if (!canReleaseDraftEntry({entry, attachmentToken, stillReferenced, persistedTokens, confirmedById, includeUnpersisted})) {
      continue;
    }
    const didRelease = await releaseMediaAttachmentIfUnused({
      session,
      ownerId: String(ownerId),
      attachment: {target, attachmentToken, mediaId: entry.mediaId, pin: entry.pin || null},
      isStillReferenced: () => stillReferenced.has(entry.mediaId),
      defaultTarget: target
    });
    if (didRelease) released++;
  }
  return released;
}

async function resolvePinCleanupRefs({readDocs, activeDocs, preservedDocs, confirmedDoc}) {
  const resolved = typeof readDocs === 'function' ? await readDocs() : null;
  const resolvedActive = (resolved && resolved.activeDocs) || activeDocs || [];
  const resolvedPreserved = (resolved && resolved.preservedDocs) || preservedDocs || [];
  return {
    stillReferenced: collectReferencedMediaIds([...resolvedActive, ...resolvedPreserved]),
    confirmedById: collectConfirmedRecordIds(resolvedActive),
    acknowledgedById: collectConfirmedRecordIds([confirmedDoc ?? null])
  };
}

export async function releaseUnusedInstructionMediaPins(options = {}) {
  const session = options.session;
  const ownerId = options.ownerId;
  const workspace = options.workspace;
  const documentId = options.documentId;
  if (!session || !ownerId || !workspace || !documentId) return 0;
  try { await session.ready; } catch { return 0; }
  const store = session.store;
  if (!store || !store.listDrafts) return 0;
  // Snapshot persistedTokens BEFORE reading durable workspace docs so a concurrent
  // write(doc) -> markInstructionIntentPersisted() cannot expose a persisted token
  // against a stale pre-write document snapshot.
  const drafts = await store.listDrafts(String(ownerId));
  const {stillReferenced, confirmedById, acknowledgedById} = await resolvePinCleanupRefs(options);
  const nodeId = options.nodeId ?? null;
  const includeUnpersisted = Boolean(options.includeUnpersisted);
  let released = 0;
  for (const draft of drafts || []) {
    if (!draftBelongsToScope(draft, workspace, documentId, nodeId)) continue;
    released += await releaseDraftUnusedPins({
      draft, session, ownerId, stillReferenced, confirmedById, acknowledgedById, includeUnpersisted
    });
  }
  return released;
}

export function resolveInstructionSyncStatus(options = {}) {
  const dirty = Boolean(options.dirty);
  const pending = Boolean(options.pending);
  const sending = Boolean(options.sending);
  const conflict = Boolean(options.conflict);
  const rejected = Boolean(options.rejected);
  const mediaStatus = options.mediaStatus ?? null;
  const awaitingVerification = Boolean(options.awaitingVerification);
  const online = options.online === undefined ? true : Boolean(options.online);
  if (conflict || rejected) return {state: 'review', label: 'Preserved for review'};
  if (mediaStatus === 'failed') return {state: 'failed', label: 'Synchronization failed'};
  if (awaitingVerification) return {state: 'awaiting_verification', label: 'Awaiting assignment participation verification'};
  if (sending || (online && (pending || mediaStatus === 'uploading'))) return {state: 'synchronizing', label: 'Synchronizing…'};
  if (dirty || pending || mediaStatus === 'uploading' || mediaStatus === 'unavailable') return {state: 'local_saved', label: 'Saved on this device'};
  return {state: 'synced', label: 'Synchronized successfully'};
}
