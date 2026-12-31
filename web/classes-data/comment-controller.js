// Shared, account-scoped Studio discussion caching and local-first synchronization
// for tabs and media worker. Classes instructional content stays in the class store,
// never in this cache.
import {createIndexedClassStorage, createMemoryClassStorage, classSyncChannelName} from './workspace-store.js';
import {createPendingMediaResolver, subscribePendingMediaSync} from '../local-media.js';
import {reportActivity} from '../background-activity.js';
import {
  createStableOperationId,
  isValidRevision,
  extractReviewContent,
  applyCommentOperations,
  computeQueuedRevisionLink,
  advanceRevisionedQueue,
  detectLostAcknowledgement,
  resolveReplayBaseline,
  selectMonotonicScopeBaseline,
  partitionConflictedChain,
  preservedReviewError,
  resolveQueuedEntryMedia,
  releaseMediaAttachmentIfUnused,
  recoverStudioMediaIntents
} from './local-first-sync.js';

const targetOf = path => {
  const url = new URL(path, 'http://local');
  const match = /^\/api\/classes-data\/lessons\/([^/]+)\/(.+)$/.exec(url.pathname);
  if (!match) return null;
  return {
    lesson: decodeURIComponent(match[1]),
    suffix: match[2],
    classId: url.searchParams.get('class_id'),
    private: url.searchParams.get('private') === '1'
  };
};
const keyOf = (lesson, classId) => JSON.stringify([classId, lesson]);
const threadMap = state => new Map((state?.student_threads || []).map(t => [t.student_id, t]));
const sameThread = (a, b) => a && a.student_revision === b.student_revision && a.teacher_revision === b.teacher_revision;
const accessError = e => [401, 403, 404].includes(e?.status);
const offlineError = e => e instanceof TypeError && !e.status;
const stateMatches = (state, meta) => state && state.comments_private === meta.comments_private;
const validMeta = meta => Array.isArray(meta?.student_revisions) && Number.isSafeInteger(meta.teacher_revision) && typeof meta.comments_private === 'boolean';
const hasServerState = rec => Boolean(rec && typeof rec.teacher_revision === 'number' && !rec._serverCleared);

export function commentScopeKey(scope, studentId = null) {
  if (scope === 'teacher') return 'teacher';
  if (scope === 'student') {
    if (!studentId) throw new TypeError('Student comment scope requires a studentId.');
    return `student:${String(studentId)}`;
  }
  if (scope === 'replies') {
    if (!studentId) throw new TypeError('Teacher replies scope requires a studentId.');
    return `replies:${String(studentId)}`;
  }
  throw new TypeError(`Invalid comment scope: ${scope}`);
}

function hasScopeBaselines(rec) {
  return Boolean(rec?.scope_baselines && Object.keys(rec.scope_baselines).length > 0);
}

function hasLocalWork(rec) {
  if (!rec) return false;
  const scopes = rec.pending_scopes || {};
  for (const list of Object.values(scopes)) {
    if (Array.isArray(list) && list.length > 0) return true;
  }
  return Array.isArray(rec.review) && rec.review.length > 0;
}

function scopeBaselineFromServer(record, scope, studentId) {
  if (!hasServerState(record)) return null;
  if (scope === 'teacher') {
    return isValidRevision(record.teacher_revision) && Array.isArray(record.teacher_comments)
      ? {revision: record.teacher_revision, items: record.teacher_comments, lastRequestId: record.last_request_id || null}
      : null;
  }
  const thread = (record.student_threads || []).find(t => t.student_id === studentId);
  if (!thread) return null;
  if (scope === 'student') {
    return isValidRevision(thread.student_revision) && Array.isArray(thread.comments)
      ? {revision: thread.student_revision, items: thread.comments, lastRequestId: thread.last_student_request_id || null}
      : null;
  }
  return isValidRevision(thread.teacher_revision) && Array.isArray(thread.replies)
    ? {revision: thread.teacher_revision, items: thread.replies, lastRequestId: thread.last_teacher_request_id || null}
    : null;
}

function mergeMonotonicStudentThread({studentId, inc, prev, previous, prevBaselines}) {
  const prevStudent = selectMonotonicScopeBaseline(
    scopeBaselineFromServer(previous, 'student', studentId),
    prevBaselines[`student:${studentId}`] || null
  );
  const incStudent = inc && isValidRevision(inc.student_revision) && Array.isArray(inc.comments)
    ? {revision: inc.student_revision, items: inc.comments, lastRequestId: inc.last_student_request_id || null}
    : null;
  const winStudent = selectMonotonicScopeBaseline(prevStudent, incStudent);

  const prevReplies = selectMonotonicScopeBaseline(
    scopeBaselineFromServer(previous, 'replies', studentId),
    prevBaselines[`replies:${studentId}`] || null
  );
  const incReplies = inc && isValidRevision(inc.teacher_revision) && Array.isArray(inc.replies)
    ? {revision: inc.teacher_revision, items: inc.replies, lastRequestId: inc.last_teacher_request_id || null}
    : null;
  const winReplies = selectMonotonicScopeBaseline(prevReplies, incReplies);

  const thread = inc
    ? {...inc}
    : {
        student_id: studentId,
        student_name: prev?.student_name || 'Student',
        student_revision: 0,
        teacher_revision: 0,
        comments: [],
        replies: []
      };
  if (winStudent) {
    thread.student_revision = winStudent.revision;
    thread.comments = structuredClone(winStudent.items);
    if (winStudent.lastRequestId) thread.last_student_request_id = winStudent.lastRequestId;
  }
  if (winReplies) {
    thread.teacher_revision = winReplies.revision;
    thread.replies = structuredClone(winReplies.items);
    if (winReplies.lastRequestId) thread.last_teacher_request_id = winReplies.lastRequestId;
  }
  return thread;
}

function mergeMonotonicTeacherScope(merged, previous, prevBaselines) {
  const prevTeacher = selectMonotonicScopeBaseline(
    scopeBaselineFromServer(previous, 'teacher', null),
    prevBaselines.teacher || null
  );
  const incTeacher = {
    revision: isValidRevision(merged.teacher_revision) ? merged.teacher_revision : 0,
    items: Array.isArray(merged.teacher_comments) ? merged.teacher_comments : [],
    lastRequestId: merged.last_request_id || null
  };
  const winTeacher = selectMonotonicScopeBaseline(prevTeacher, incTeacher);
  if (!winTeacher) return;
  merged.teacher_revision = winTeacher.revision;
  merged.teacher_comments = structuredClone(winTeacher.items);
  if (winTeacher.lastRequestId) merged.last_request_id = winTeacher.lastRequestId;
}

function mergeMonotonicServerState(previous, nextServer, {preserveMissingThreads = null} = {}) {
  const merged = structuredClone(nextServer);
  delete merged._serverCleared;
  const privacyChanged = hasServerState(previous) && previous.comments_private !== merged.comments_private;
  if (privacyChanged) {
    // Privacy scope transition: never retain formerly public threads or baselines.
    delete merged.scope_baselines;
    return merged;
  }

  const prevBaselines = previous?.scope_baselines || {};
  mergeMonotonicTeacherScope(merged, previous, prevBaselines);

  const nextThreads = new Map((merged.student_threads || []).map(t => [t.student_id, t]));
  const prevThreads = hasServerState(previous)
    ? new Map((previous.student_threads || []).map(t => [t.student_id, t]))
    : new Map();
  const candidateIds = new Set([...nextThreads.keys()]);
  // Only retain a thread omitted from `nextServer` when a local commit for that
  // thread occurred concurrently after this refresh started. A historical
  // `last_*_request_id` on a cached thread must never override an authoritative
  // server thread removal.
  if (preserveMissingThreads?.size) {
    for (const studentId of preserveMissingThreads) {
      if (prevThreads.has(studentId) || prevBaselines[`student:${studentId}`] || prevBaselines[`replies:${studentId}`]) {
        candidateIds.add(studentId);
      }
    }
  }

  merged.student_threads = [...candidateIds].map(studentId => mergeMonotonicStudentThread({
    studentId,
    inc: nextThreads.get(studentId) || null,
    prev: prevThreads.get(studentId) || null,
    previous,
    prevBaselines
  }));
  delete merged.scope_baselines;
  return merged;
}

function preserveLocalWorkOnServerUpdate(previous, nextServer, options = {}) {
  if (!nextServer) {
    if (!hasLocalWork(previous)) return null;
    return {
      lesson_id: previous.lesson_id,
      class_id: previous.class_id,
      _serverCleared: true,
      pending_scopes: previous.pending_scopes || {},
      review: previous.review || []
    };
  }
  const merged = mergeMonotonicServerState(previous, nextServer, options);
  if (previous?.pending_scopes && Object.keys(previous.pending_scopes).length) {
    merged.pending_scopes = previous.pending_scopes;
  }
  if (Array.isArray(previous?.review) && previous.review.length) {
    merged.review = previous.review;
  }
  return merged;
}

function ensureProjectedStudentThread(threads, studentId) {
  let thread = threads.find(t => t.student_id === studentId);
  if (!thread) {
    thread = {student_id: studentId, student_name: 'Student', student_revision: 0, teacher_revision: 0, comments: [], replies: []};
    threads.push(thread);
  }
  return thread;
}

function applyScopeBaselinesToProjection(base, record, threads) {
  if (hasServerState(record)) return;
  const baselines = record.scope_baselines || {};
  if (baselines.teacher) {
    base.teacher_revision = baselines.teacher.revision;
    base.teacher_comments = structuredClone(baselines.teacher.items || []);
  }
  for (const [scopeKey, bl] of Object.entries(baselines)) {
    if (scopeKey.startsWith('student:')) {
      const thread = ensureProjectedStudentThread(threads, scopeKey.slice('student:'.length));
      thread.student_revision = bl.revision;
      thread.comments = structuredClone(bl.items || []);
    } else if (scopeKey.startsWith('replies:')) {
      const thread = ensureProjectedStudentThread(threads, scopeKey.slice('replies:'.length));
      thread.teacher_revision = bl.revision;
      thread.replies = structuredClone(bl.items || []);
    }
  }
}

function applyPendingScopesToProjection(base, threads) {
  const scopes = base.pending_scopes || {};
  if (Array.isArray(scopes.teacher) && scopes.teacher.length) {
    base.teacher_comments = applyCommentOperations(base.teacher_comments || [], scopes.teacher.map(i => i.operation));
  }
  for (const [scopeKey, queue] of Object.entries(scopes)) {
    if (!Array.isArray(queue) || !queue.length) continue;
    if (scopeKey.startsWith('student:')) {
      const thread = ensureProjectedStudentThread(threads, scopeKey.slice('student:'.length));
      thread.comments = applyCommentOperations(thread.comments || [], queue.map(i => i.operation));
    } else if (scopeKey.startsWith('replies:')) {
      const thread = ensureProjectedStudentThread(threads, scopeKey.slice('replies:'.length));
      thread.replies = applyCommentOperations(thread.replies || [], queue.map(i => i.operation));
    }
  }
}

function projectLessonState(record, {viewerId = null, isTeacher = false, commentsPrivate = false} = {}) {
  if (!record) return null;
  if (!hasServerState(record) && !hasLocalWork(record) && !hasScopeBaselines(record)) return null;
  const base = hasServerState(record)
    ? structuredClone(record)
    : {
        lesson_id: record.lesson_id,
        class_id: record.class_id,
        comments_private: Boolean(commentsPrivate),
        locked: false,
        teacher_id: null,
        teacher_name: 'Teacher',
        teacher_revision: 0,
        teacher_comments: [],
        student_threads: [],
        ...(record.pending_scopes ? {pending_scopes: structuredClone(record.pending_scopes)} : {}),
        ...(record.review ? {review: structuredClone(record.review)} : {})
      };
  delete base._serverCleared;
  delete base.scope_baselines;

  // Apply per-scope committed baselines when full server state was not yet hydrated.
  const threads = Array.isArray(base.student_threads) ? base.student_threads : (base.student_threads = []);
  applyScopeBaselinesToProjection(base, record, threads);
  applyPendingScopesToProjection(base, threads);
  // Defense-in-depth privacy guard: in private discussions, a student must never
  // see another student's thread in optimistic or cached projections.
  if ((commentsPrivate || base.comments_private) && !isTeacher && viewerId != null) {
    base.student_threads = threads.filter(t => t.student_id === String(viewerId));
  }
  return base;
}

function getScopeServerState(record, scope, studentId) {
  const scopeKey = commentScopeKey(scope, studentId);
  const fromFull = scopeBaselineFromServer(record, scope, studentId);
  const fromScope = record?.scope_baselines?.[scopeKey] || null;
  const best = selectMonotonicScopeBaseline(fromFull, fromScope);
  if (best) {
    return {
      hasBaseline: true,
      serverRev: best.revision,
      serverLastReq: best.lastRequestId || null,
      serverItems: Array.isArray(best.items) ? best.items : []
    };
  }
  return {
    hasBaseline: hasServerState(record),
    serverRev: 0,
    serverLastReq: null,
    serverItems: []
  };
}

function buildScopeRequest(item, reconstructedItems) {
  const lessonPath = `/api/classes-data/lessons/${encodeURIComponent(item.lesson_id)}`;
  if (item.scope === 'teacher') {
    return {
      path: `${lessonPath}/teacher-comments`,
      payload: {
        class_id: item.class_id,
        expected_revision: item.expected_revision,
        client_request_id: item.client_request_id,
        comments: reconstructedItems,
        ...(item.comments_private !== undefined ? {comments_private: item.comments_private} : {})
      }
    };
  }
  if (item.scope === 'student') {
    return {
      path: `${lessonPath}/student-comments`,
      payload: {
        class_id: item.class_id,
        expected_student_revision: item.expected_revision,
        client_request_id: item.client_request_id,
        comments: reconstructedItems
      }
    };
  }
  return {
    path: `${lessonPath}/student-comments/${encodeURIComponent(item.student_id)}/replies`,
    payload: {
      class_id: item.class_id,
      expected_teacher_revision: item.expected_revision,
      client_request_id: item.client_request_id,
      replies: reconstructedItems
    }
  };
}

function commentActivityTitle(operation) {
  const comment = operation?.appendComment || operation?.updateComment || null;
  if (comment?.content?.videos?.length) return 'Video comment';
  if (operation?.deleteCommentId) return 'Delete comment';
  return 'Lesson comment';
}

function resolveCommentControllerMediaResolver({resolveMedia, mediaSession, mediaStorage, ownerId, eventTarget}) {
  if (typeof resolveMedia === 'function') return resolveMedia;
  if (!mediaSession && !mediaStorage) return null;
  return createPendingMediaResolver({
    storage: mediaStorage,
    session: mediaSession,
    owner: ownerId,
    eventTarget,
    missingJobMessage: 'Local video upload job is unavailable. Re-record or re-upload the video.'
  });
}

function bindCommentControllerChannel(channel, {isClosed, verified, notifyLocal}) {
  if (!channel) return;
  channel.onmessage = ({data}) => {
    if (!isClosed() && typeof data?.key === 'string') {
      verified.delete(data.key);
      notifyLocal(data.key);
    }
  };
}

function resolveCommentControllerEnv(options) {
  return {
    origin: options.origin ?? (globalThis.location?.origin || 'http://localhost'),
    channelFactory: options.channelFactory !== undefined
      ? options.channelFactory
      : (typeof BroadcastChannel === 'function' ? name => new BroadcastChannel(name) : null),
    locks: options.locks !== undefined ? options.locks : globalThis.navigator?.locks,
    online: options.online ?? (() => globalThis.navigator?.onLine !== false),
    now: options.now ?? Date.now,
    eventTarget: options.eventTarget !== undefined ? options.eventTarget : globalThis.window
  };
}

function createReportCommentActivity(ownerId) {
  return (requestId, status, title, message) => {
    if (!requestId || !globalThis.indexedDB) return;
    void reportActivity(ownerId, {
      id: 'lesson-comment:' + String(requestId),
      status,
      title: title || 'Lesson comment',
      message
    });
  };
}

export function createCommentController(options) {
  const {
    accountId,
    isTeacher,
    request,
    storage = undefined,
    mediaStorage = null,
    mediaSession = null,
    resolveMedia = null,
    autoFlush = true
  } = options;
  const {origin, channelFactory, locks, online, now, eventTarget} = resolveCommentControllerEnv(options);
  if (!accountId) throw Error('Authenticated comment scope required');
  if (typeof request !== 'function') throw new TypeError('Comment controller requires a request function');
  const ownerId = String(accountId);
  const namespace = {environment: 'studio-comments', origin, accountId: ownerId, fixture: isTeacher ? 'teacher' : 'student', schema: 3};
  const db = storage || (globalThis.indexedDB ? createIndexedClassStorage(namespace) : createMemoryClassStorage());
  const channel = channelFactory?.(classSyncChannelName(namespace));
  const subscribers = new Set();
  const tails = new Map();
  const verified = new Map();
  const inFlight = new Map();
  const inFlightFlushes = new Map();
  const rescheduleFlushes = new Set();
  const localThreadCommits = new Map();
  let commitEpoch = 0;
  let closed = false;
  let mediaSyncSub = null;

  const markLocalThreadCommit = (key, studentId) => {
    commitEpoch++;
    if (studentId != null && studentId !== '') {
      localThreadCommits.set(`${key}::${String(studentId)}`, commitEpoch);
    }
  };
  const recentCommittedThreadsSince = (key, sinceEpoch) => {
    const prefix = `${key}::`;
    const recent = new Set();
    for (const [entryKey, epoch] of localThreadCommits) {
      if (entryKey.startsWith(prefix) && epoch > sinceEpoch) {
        recent.add(entryKey.slice(prefix.length));
      }
    }
    return recent;
  };

  const activeMediaSession = () => mediaSession || mediaStorage?.mediaSession || null;
  const activeMediaResolver = resolveCommentControllerMediaResolver({
    resolveMedia,
    mediaSession,
    mediaStorage,
    ownerId,
    eventTarget
  });

  const notifyLocal = key => {
    if (closed) return;
    for (const fn of [...subscribers]) {
      try { fn(key); } catch (error) { console.warn('Comment subscriber error:', error?.message || error); }
    }
  };
  const notify = key => {
    if (closed) return;
    notifyLocal(key);
    try { channel?.postMessage?.({key}); } catch { /* ignore broadcast errors */ }
  };
  bindCommentControllerChannel(channel, {isClosed: () => closed, verified, notifyLocal});

  const reportCommentActivity = createReportCommentActivity(ownerId);

  function serialized(key, fn) {
    const previous = tails.get(key) || Promise.resolve();
    const task = previous.catch(() => {}).then(() => {
      if (closed) throw Error('Comment controller closed');
      return locks?.request ? locks.request(classSyncChannelName(namespace) + ':' + key, fn) : fn();
    });
    tails.set(key, task);
    void task.finally(() => { if (tails.get(key) === task) tails.delete(key); }).catch(() => {});
    return task;
  }

  const read = key => db.readClass(key);
  const putServer = (key, state, options = {}) => db.updateClass(key, prev => preserveLocalWorkOnServerUpdate(prev, state, options));

  function attachmentStillReferenced(rec, token, excludeRequestId = null) {
    if (!token || !rec) return false;
    for (const list of Object.values(rec.pending_scopes || {})) {
      if ((list || []).some(item => item?.client_request_id !== excludeRequestId && item?.media_attachment?.attachmentToken === token)) {
        return true;
      }
    }
    return (rec.review || []).some(item => item?.client_request_id !== excludeRequestId && item?.media_attachment?.attachmentToken === token);
  }

  async function releaseCommentAttachment(lessonId, attachment, excludeRequestId = null) {
    await releaseMediaAttachmentIfUnused({
      session: activeMediaSession(),
      ownerId,
      attachment,
      defaultTarget: {accountId: ownerId, kind: 'lesson-comment', id: String(lessonId)},
      isStillReferenced: async token => {
        const all = (await db.readAll()).classes || {};
        return Object.values(all).some(rec => attachmentStillReferenced(rec, token, excludeRequestId));
      }
    });
  }

  function buildPreservedReviewError(error) {
    return {
      code: error?.code || null,
      status: error?.status || 409,
      message: error?.message || 'Comment could not be synchronized.'
    };
  }

  function buildPreservedReview(item, operationToPreserve, error) {
    const op = operationToPreserve || {};
    const comment = op.appendComment || op.updateComment || null;
    const {kind, body, assetId, localAssetId} = extractReviewContent(comment, op.deleteCommentId ? 'Comment deletion' : 'Comment edit');
    return {
      type: 'comment_rejected',
      kind,
      ...(body ? {body} : {}),
      ...(assetId ? {assetId} : {}),
      ...(localAssetId ? {localAssetId} : {}),
      ...(item.media_job_id ? {jobId: item.media_job_id} : {}),
      ...(item.media_attachment ? {media_attachment: structuredClone(item.media_attachment)} : {}),
      client_request_id: item.client_request_id,
      lesson_id: item.lesson_id,
      class_id: item.class_id,
      scope: item.scope,
      student_id: item.student_id || null,
      expected_revision: isValidRevision(item.expected_revision) ? item.expected_revision : null,
      depends_on_request_id: item.depends_on_request_id || null,
      operation: operationToPreserve,
      error: buildPreservedReviewError(error),
      failed_at: now()
    };
  }

  async function fetchAndStoreFullComments({path, key, projectOpts, putSyncedServer}) {
    const state = await request(path);
    const saved = await putSyncedServer(state);
    verified.set(key, now());
    return {state: projectLessonState(saved, projectOpts), changed: true};
  }

  async function applyPartialThreadSync({path, key, cached, meta, old, changedIds, teacherChanged, projectOpts, putSyncedServer}) {
    if (changedIds.length > 50) {
      return fetchAndStoreFullComments({path, key, projectOpts, putSyncedServer});
    }
    const partial = await request(path + '&teacher=' + (teacherChanged ? '1' : '0') + '&student_ids=' + encodeURIComponent(changedIds.join(',')));
    if (!stateMatches(partial, meta) || partial.teacher_revision !== meta.teacher_revision) {
      await putServer(key, null);
      return fetchAndStoreFullComments({path, key, projectOpts, putSyncedServer});
    }
    const downloaded = threadMap(partial);
    // A concurrent change may race the manifest. Never label stale data with
    // the new revision or silently retain a missing changed thread.
    if (changedIds.some(id => !downloaded.has(id)) ||
        meta.student_revisions.some(t => downloaded.has(t.student_id) && !sameThread(downloaded.get(t.student_id), t))) {
      return fetchAndStoreFullComments({path, key, projectOpts, putSyncedServer});
    }
    for (const [id, t] of downloaded) old.set(id, t);
    const state = {
      ...cached,
      teacher_revision: partial.teacher_revision,
      ...(teacherChanged ? {
        teacher_comments: partial.teacher_comments,
        teacher_id: partial.teacher_id,
        teacher_name: partial.teacher_name,
        ...(partial.last_request_id !== undefined ? {last_request_id: partial.last_request_id} : {})
      } : {})
    };
    return {state, fullResult: null};
  }

  async function syncWarmLessonWithMeta({path, key, cached, meta, projectOpts, putSyncedServer}) {
    if (!stateMatches(cached, meta)) {
      // Never render the formerly public dataset after a private scope change.
      await putServer(key, null);
      return fetchAndStoreFullComments({path, key, projectOpts, putSyncedServer});
    }
    const old = threadMap(cached);
    const changedIds = meta.student_revisions.filter(t => !sameThread(old.get(t.student_id), t)).map(t => t.student_id);
    const teacherChanged = cached.teacher_revision !== meta.teacher_revision;
    const lockChanged = Boolean(cached.locked) !== Boolean(meta.locked);
    const removedThreads = (cached.student_threads || []).length !== meta.student_revisions.length ||
      meta.student_revisions.some(t => !old.has(t.student_id));
    const reviewChanged = isTeacher && meta.student_revisions.some(t => {
      const prev = old.get(t.student_id);
      return prev && (prev.reviewed_at ?? null) !== (t.reviewed_at ?? null);
    });
    if (!lockChanged && !teacherChanged && !changedIds.length && !removedThreads && !reviewChanged) {
      verified.set(key, now());
      return {state: projectLessonState(await read(key), projectOpts), changed: false};
    }
    let state = cached;
    if (changedIds.length || teacherChanged) {
      const partialRes = await applyPartialThreadSync({
        path, key, cached, meta, old, changedIds, teacherChanged, projectOpts, putSyncedServer
      });
      if ('changed' in partialRes) return partialRes;
      state = partialRes.state;
    }
    state = {
      ...state,
      locked: Boolean(meta.locked),
      student_threads: meta.student_revisions.map(t => {
        const record = old.get(t.student_id);
        return {...record, ...(isTeacher ? {reviewed_at: t.reviewed_at ?? null} : {})};
      })
    };
    const saved = await putSyncedServer(state);
    verified.set(key, now());
    return {state: projectLessonState(saved, projectOpts), changed: true};
  }

  async function synchronize(path, key, {local = false, force = false, manifest = null} = {}) {
    let raw = await read(key);
    let cached = hasServerState(raw) ? raw : null;
    const target = targetOf(path);
    // A private assignment must never hydrate an older public scope.
    if (target.private && cached && !cached.comments_private) {
      await putServer(key, null);
      raw = await read(key);
      cached = null;
    }
    const projectOpts = {viewerId: ownerId, isTeacher: Boolean(isTeacher), commentsPrivate: Boolean(target.private)};
    if (local) {
      const projected = projectLessonState(raw, projectOpts);
      if (projected) return {state: projected, changed: false};
      if (cached) return {state: projectLessonState(cached, projectOpts), changed: false};
    }
    const hasManifest = Boolean(manifest && validMeta(manifest) && manifest.lesson_id === target.lesson && manifest.class_id === target.classId);
    const recentlyVerified = !force && !hasManifest && isTeacher && cached && now() - (verified.get(key) || 0) < 5000;
    if (recentlyVerified || (!online() && !hasManifest && cached)) {
      return {state: projectLessonState(raw, projectOpts), changed: false};
    }
    const query = path.indexOf('?');
    const revisionPath = path.slice(0, query) + '/revisions' + path.slice(query);
    const syncStartEpoch = commitEpoch;
    const putSyncedServer = state => putServer(key, state, {
      preserveMissingThreads: recentCommittedThreadsSince(key, syncStartEpoch)
    });
    // Cold load takes one request. Warm load reads metadata (or uses sync manifest) before any BLOB.
    try {
      if (!cached) return await fetchAndStoreFullComments({path, key, projectOpts, putSyncedServer});
      const meta = hasManifest ? manifest : await request(revisionPath);
      if (!validMeta(meta)) throw Error('Invalid comment revision metadata');
      return await syncWarmLessonWithMeta({path, key, cached, meta, projectOpts, putSyncedServer});
    } catch (e) {
      verified.delete(key);
      if (accessError(e)) {
        await putServer(key, null);
        if (cached) notify(key);
      }
      if (!cached) e.cacheInvalidated = true;
      // Only a network failure permits the existing offline-access behavior.
      else if (offlineError(e) && cached && hasServerState(await read(key))) {
        return {state: projectLessonState(await read(key), projectOpts), changed: false};
      }
      throw e;
    }
  }

  function runSync(path, options = {}) {
    const target = targetOf(path);
    if (!target?.classId || target.suffix !== 'comments') throw Error('Invalid comment destination');
    const key = keyOf(target.lesson, target.classId);
    const hasManifest = Boolean(options.manifest && validMeta(options.manifest));
    if (hasManifest) return serialized(key, () => synchronize(path, key, options));
    const flightKey = JSON.stringify([path, Boolean(options.local), Boolean(options.force)]);
    if (inFlight.has(flightKey)) return inFlight.get(flightKey);
    const task = serialized(key, () => synchronize(path, key, options));
    inFlight.set(flightKey, task);
    void task.finally(() => { if (inFlight.get(flightKey) === task) inFlight.delete(flightKey); }).catch(() => {});
    return task;
  }

  function load(path, options = {}) {
    return runSync(path, options).then(res => res.state);
  }

  function sync(path, options = {}) {
    return runSync(path, options);
  }

  async function applyAck(key, target, body, ack) {
    if (ack.replayed) { verified.delete(key); await putServer(key, null); return; }
    await db.updateClass(key, current => {
      if (!hasServerState(current)) return current;
      const next = structuredClone(current);
      if (target.suffix === 'teacher-comments') {
        if (next.teacher_revision !== body.expected_revision || !Array.isArray(ack.comments) || ack.comments_private !== next.comments_private) {
          return preserveLocalWorkOnServerUpdate(current, null);
        }
        next.teacher_comments = ack.comments;
        next.teacher_revision = ack.revision;
        if (body.client_request_id) next.last_request_id = body.client_request_id;
        return next;
      }
      const match = /^student-comments\/([^/]+)\/(replies|review)$/.exec(target.suffix);
      const studentId = match ? decodeURIComponent(match[1]) : ownerId;
      let thread = next.student_threads.find(t => t.student_id === studentId);
      if (target.suffix === 'student-comments') {
        if ((thread?.student_revision || 0) !== body.expected_student_revision || !Array.isArray(ack.comments)) {
          return preserveLocalWorkOnServerUpdate(current, null);
        }
        if (!thread) {
          thread = {student_id: studentId, student_revision: 0, teacher_revision: 0, comments: [], replies: []};
          next.student_threads.push(thread);
        }
        thread.comments = ack.comments;
        thread.student_revision = ack.student_revision;
        if (body.client_request_id) thread.last_student_request_id = body.client_request_id;
      } else if (match?.[2] === 'replies') {
        if (!thread || thread.teacher_revision !== body.expected_teacher_revision || !Array.isArray(ack.replies)) {
          return preserveLocalWorkOnServerUpdate(current, null);
        }
        thread.replies = ack.replies;
        thread.teacher_revision = ack.teacher_revision;
        if (body.client_request_id) thread.last_teacher_request_id = body.client_request_id;
      } else if (match?.[2] === 'review') {
        if (!thread || thread.student_revision !== body.expected_student_revision) {
          return preserveLocalWorkOnServerUpdate(current, null);
        }
        thread.reviewed_at = ack.reviewed_at;
      }
      return next;
    });
  }

  async function send(path, options = {}) {
    const target = targetOf(path);
    if (!target) return request(path, options);
    if (target.suffix === 'comments' && (!options.method || options.method === 'GET')) return load(path);
    if (options.method !== 'POST' || !(/^(teacher-comments|student-comments|student-comments\/[^/]+\/(replies|review))$/.test(target.suffix))) {
      return request(path, options);
    }
    const body = JSON.parse(options.body);
    const key = keyOf(target.lesson, body.class_id);
    return serialized(key, async () => {
      let ack;
      try { ack = await request(path, options); }
      catch (e) {
        if (accessError(e) || e.status === 409) {
          verified.delete(key);
          await putServer(key, null);
          notify(key);
        }
        throw e;
      }
      verified.delete(key);
      await applyAck(key, target, body, ack);
      notify(key);
      return ack;
    });
  }

  async function updateHeadSyncState(key, scopeKey, requestId, syncState, syncError = null) {
    let changed = false;
    await db.updateClass(key, prev => {
      if (!prev) return prev;
      const scopes = {...(prev.pending_scopes || {})};
      const list = Array.isArray(scopes[scopeKey]) ? [...scopes[scopeKey]] : [];
      if (!list.length || list[0]?.client_request_id !== requestId) return prev;
      const cur = list[0];
      const sameState = cur.sync_state === syncState;
      const sameErr = JSON.stringify(cur.sync_error || null) === JSON.stringify(syncError || null);
      if (sameState && sameErr) return prev;
      changed = true;
      list[0] = {...cur, sync_state: syncState, sync_error: syncError};
      scopes[scopeKey] = list;
      return {...prev, pending_scopes: scopes};
    });
    if (changed) notify(key);
  }

  async function markHeadAttempted(key, scopeKey, requestId) {
    await db.updateClass(key, prev => {
      if (!prev) return prev;
      const scopes = {...(prev.pending_scopes || {})};
      const list = Array.isArray(scopes[scopeKey]) ? [...scopes[scopeKey]] : [];
      if (!list.length || list[0]?.client_request_id !== requestId || list[0].attempted) return prev;
      list[0] = {...list[0], attempted: true};
      scopes[scopeKey] = list;
      return {...prev, pending_scopes: scopes};
    });
  }

  async function pauseRejectedChain(key, scopeKey, headItem, headOperation, error) {
    const newlyPreserved = [];
    await db.updateClass(key, prev => {
      if (!prev) return prev;
      const scopes = {...(prev.pending_scopes || {})};
      const {preserved, remaining} = partitionConflictedChain(
        scopes[scopeKey],
        headItem.client_request_id,
        error,
        (item, itemErr, isHead) => buildPreservedReview(item, isHead ? headOperation : item.operation, itemErr)
      );
      if (!preserved.length) return prev;
      newlyPreserved.push(...preserved);
      if (remaining.length) scopes[scopeKey] = remaining;
      else delete scopes[scopeKey];
      return {
        ...prev,
        pending_scopes: scopes,
        review: [...(prev.review || []), ...preserved]
      };
    });
    for (const preserved of newlyPreserved) {
      reportCommentActivity(
        preserved.client_request_id,
        'warning',
        preserved.kind || 'Lesson comment',
        'Preserved for review: ' + (preserved.error?.message || 'Could not synchronize.')
      );
    }
    if (newlyPreserved.length) notify(key);
    return newlyPreserved.map((preserved, idx) => ({
      lesson_id: headItem.lesson_id,
      class_id: headItem.class_id,
      scope: headItem.scope,
      student_id: headItem.student_id || null,
      error: idx === 0 ? error : Object.assign(new Error(preserved.error.message), preserved.error),
      preserved
    }));
  }

  function applyAckBaselineToRecord({next, item, ack, scopeKey, incomingBaseline}) {
    if (!incomingBaseline) return;
    if (!hasServerState(next)) {
      // Establish an authoritative per-scope baseline when the full lesson cache
      // is initially empty or invalidated so dependent queued operations can
      // reconstruct the exact comment array safely against nextQueueRev.
      const baselines = {...(next.scope_baselines || {})};
      baselines[scopeKey] = selectMonotonicScopeBaseline(baselines[scopeKey] || null, incomingBaseline);
      next.scope_baselines = baselines;
      return;
    }
    const currentBaseline = scopeBaselineFromServer(next, item.scope, item.student_id);
    const win = selectMonotonicScopeBaseline(currentBaseline, incomingBaseline);
    if (item.scope === 'teacher') {
      next.teacher_comments = structuredClone(win.items);
      next.teacher_revision = win.revision;
      if (typeof ack.comments_private === 'boolean') next.comments_private = ack.comments_private;
      if (win.lastRequestId) next.last_request_id = win.lastRequestId;
      return;
    }
    const threads = Array.isArray(next.student_threads) ? next.student_threads : (next.student_threads = []);
    let thread = threads.find(t => t.student_id === item.student_id);
    if (!thread) {
      thread = {student_id: item.student_id, student_name: 'Student', student_revision: 0, teacher_revision: 0, comments: [], replies: []};
      threads.push(thread);
    }
    if (item.scope === 'student') {
      thread.comments = structuredClone(win.items);
      thread.student_revision = win.revision;
      if (win.lastRequestId) thread.last_student_request_id = win.lastRequestId;
    } else {
      thread.replies = structuredClone(win.items);
      thread.teacher_revision = win.revision;
      if (win.lastRequestId) thread.last_teacher_request_id = win.lastRequestId;
    }
  }

  async function applyScopeAcknowledgement({
    key,
    scopeKey,
    item,
    ack,
    authoritativeItems,
    queueAdvanceRevision = null,
    baselineLastRequestId = item.client_request_id
  }) {
    const serverRevToStore = item.scope === 'teacher'
      ? ack.revision
      : item.scope === 'student'
        ? ack.student_revision
        : ack.teacher_revision;
    // Dependent queued mutations MUST advance strictly to the revision at which
    // `item` was accepted, never to an unrelated newer remote revision obtained
    // from a subsequent GET.
    const nextQueueRev = isValidRevision(queueAdvanceRevision) ? queueAdvanceRevision : serverRevToStore;
    const incomingBaseline = isValidRevision(serverRevToStore) && Array.isArray(authoritativeItems)
      ? {revision: serverRevToStore, items: structuredClone(authoritativeItems), lastRequestId: baselineLastRequestId || null}
      : null;
    markLocalThreadCommit(key, item.student_id);
    await db.updateClass(key, prev => {
      if (!prev) return prev;
      const next = structuredClone(prev);
      const scopes = {...(next.pending_scopes || {})};
      const {queue: remaining} = advanceRevisionedQueue(
        scopes[scopeKey],
        item.client_request_id,
        nextQueueRev,
        {revisionField: 'expected_revision'}
      );
      if (remaining.length) scopes[scopeKey] = remaining;
      else delete scopes[scopeKey];
      next.pending_scopes = scopes;
      applyAckBaselineToRecord({next, item, ack, scopeKey, incomingBaseline});
      return next;
    });
  }

  async function hydrateAuthoritativeScopeForReplay(key, item, acceptedRev, record) {
    const query = `?class_id=${encodeURIComponent(item.class_id)}${record?.comments_private ? '&private=1' : ''}`;
    const fullPath = `/api/classes-data/lessons/${encodeURIComponent(item.lesson_id)}/comments${query}`;
    const syncStartEpoch = commitEpoch;
    const fetched = await request(fullPath);
    if (!fetched || typeof fetched !== 'object') return null;
    const saved = await putServer(key, fetched, {
      preserveMissingThreads: recentCommittedThreadsSince(key, syncStartEpoch)
    });
    const scopeState = getScopeServerState(saved, item.scope, item.student_id);
    if (scopeState.serverLastReq === item.client_request_id || (isValidRevision(acceptedRev) && scopeState.serverRev >= acceptedRev)) {
      return {
        revision: scopeState.serverRev,
        acceptedRevision: isValidRevision(acceptedRev) ? acceptedRev : scopeState.serverRev,
        lastRequestId: scopeState.serverLastReq,
        items: scopeState.serverItems
      };
    }
    return null;
  }

  async function acknowledgeLostScopeHead({key, scopeKey, next, serverRev}) {
    await db.updateClass(key, prev => {
      if (!prev) return prev;
      const scopes = {...(prev.pending_scopes || {})};
      const {changed, queue: remaining} = advanceRevisionedQueue(
        scopes[scopeKey],
        next.client_request_id,
        serverRev,
        {revisionField: 'expected_revision'}
      );
      if (!changed) return prev;
      if (remaining.length) scopes[scopeKey] = remaining;
      else delete scopes[scopeKey];
      return {...prev, pending_scopes: scopes};
    });
    if (next.media_attachment) {
      await releaseCommentAttachment(next.lesson_id, next.media_attachment, next.client_request_id);
    }
    reportCommentActivity(next.client_request_id, 'success', commentActivityTitle(next.operation), 'Comment posted.');
    notify(key);
  }

  async function resolveScopeHeadMediaOrPause(key, scopeKey, next) {
    const mediaResult = await resolveQueuedEntryMedia({
      resolver: activeMediaResolver,
      entry: next.operation,
      onResolved: async resolvedOp => {
        await db.updateClass(key, prev => {
          if (!prev) return prev;
          const scopes = {...(prev.pending_scopes || {})};
          const list = Array.isArray(scopes[scopeKey]) ? [...scopes[scopeKey]] : [];
          if (list[0]?.client_request_id === next.client_request_id) {
            list[0] = {...list[0], operation: resolvedOp};
            scopes[scopeKey] = list;
            return {...prev, pending_scopes: scopes};
          }
          return prev;
        });
      }
    });
    if (mediaResult.ready) return mediaResult.entry;
    if (mediaResult.status === 'failed' || mediaResult.status === 'unavailable') {
      const errInfo = mediaResult.failure || {code: 'MEDIA_UPLOAD_FAILED', message: 'Media synchronization failed.', recoverable: true};
      await updateHeadSyncState(key, scopeKey, next.client_request_id, 'failed', errInfo);
      reportCommentActivity(
        next.client_request_id,
        'error',
        commentActivityTitle(next.operation),
        errInfo.message || 'Media upload failed. Your local recording is preserved.'
      );
    } else {
      await updateHeadSyncState(key, scopeKey, next.client_request_id, online() ? 'synchronizing' : 'local_saved', null);
    }
    return null;
  }

  async function hydrateAndAcknowledgePostedScope({
    key,
    scopeKey,
    next,
    opToSend,
    ack,
    serverRev,
    hasBaseline,
    reconstructedItems,
    record
  }) {
    const ackRev = next.scope === 'teacher'
      ? ack.revision
      : next.scope === 'student'
        ? ack.student_revision
        : ack.teacher_revision;
    const ackItems = next.scope === 'replies' ? ack.replies : ack.comments;
    const replayCheck = resolveReplayBaseline({
      ack,
      ackItems,
      reconstructedItems,
      hasCachedBaseline: hasBaseline,
      cachedRevision: serverRev,
      expectedRevision: next.expected_revision,
      nextRevision: ackRev
    });
    let finalAck = ack;
    let authoritativeItems = replayCheck.items;
    let queueAdvanceRevision = ackRev;
    let baselineLastRequestId = next.client_request_id;
    if (replayCheck.status === 'fetch_required') {
      let hydrated;
      try {
        hydrated = await hydrateAuthoritativeScopeForReplay(key, next, ackRev, record);
      } catch (hydrateErr) {
        if (accessError(hydrateErr)) {
          await putServer(key, null);
          return {status: 'rejected', items: await pauseRejectedChain(key, scopeKey, next, opToSend, hydrateErr)};
        }
        await updateHeadSyncState(key, scopeKey, next.client_request_id, 'local_saved', null);
        return {status: 'pause'};
      }
      if (!hydrated) {
        await updateHeadSyncState(key, scopeKey, next.client_request_id, 'local_saved', null);
        return {status: 'pause'};
      }
      authoritativeItems = hydrated.items;
      // Keep the revision at which `next` was accepted (`hydrated.acceptedRevision`)
      // separate from any newer remote revision (`hydrated.revision`) observed by GET.
      queueAdvanceRevision = hydrated.acceptedRevision;
      baselineLastRequestId = hydrated.revision === hydrated.acceptedRevision
        ? next.client_request_id
        : (hydrated.lastRequestId || null);
      finalAck = {
        ...ack,
        ...(next.scope === 'teacher'
          ? {revision: hydrated.revision}
          : next.scope === 'student'
            ? {student_revision: hydrated.revision}
            : {teacher_revision: hydrated.revision})
      };
    }
    await applyScopeAcknowledgement({
      key,
      scopeKey,
      item: next,
      ack: finalAck,
      authoritativeItems,
      queueAdvanceRevision,
      baselineLastRequestId
    });
    if (next.media_attachment) {
      await releaseCommentAttachment(next.lesson_id, next.media_attachment, next.client_request_id);
    }
    reportCommentActivity(next.client_request_id, 'success', commentActivityTitle(opToSend), 'Comment posted.');
    notify(key);
    return {status: 'ok'};
  }

  async function prepareScopeHeadExecution(key, scopeKey, next, rejected) {
    if (next.depends_on_request_id || !isValidRevision(next.expected_revision)) {
      const err = Object.assign(
        new Error('An offline comment is missing its base revision and was preserved for manual review.'),
        {code: 'MISSING_BASE_REVISION', status: 409}
      );
      rejected.push(...await pauseRejectedChain(key, scopeKey, next, next.operation, err));
      return {action: 'continue', flushed: false};
    }
    const record = await read(key);
    const {hasBaseline, serverRev, serverLastReq, serverItems} = getScopeServerState(record, next.scope, next.student_id);
    const ackCheck = detectLostAcknowledgement({
      serverLastRequestId: serverLastReq,
      clientRequestId: next.client_request_id,
      serverRevision: serverRev,
      expectedRevision: next.expected_revision,
      attempted: next.attempted
    });
    if (ackCheck.alreadyCommitted) {
      await acknowledgeLostScopeHead({key, scopeKey, next, serverRev});
      return {action: 'continue', flushed: true};
    }
    if (ackCheck.revisionMismatch) {
      const err = Object.assign(
        new Error('Newer comments were saved from another device or tab. Your local comment is preserved.'),
        {code: 'REVISION_CONFLICT', status: 409, server_revision: serverRev}
      );
      rejected.push(...await pauseRejectedChain(key, scopeKey, next, next.operation, err));
      return {action: 'continue', flushed: false};
    }
    return {action: 'send', record, hasBaseline, serverRev, serverItems};
  }

  async function sendAndAcknowledgeScopeHead({key, scopeKey, next, opToSend, prep, rejected}) {
    const reconstructedItems = applyCommentOperations(prep.serverItems, [opToSend]);
    const {path, payload} = buildScopeRequest(next, reconstructedItems);
    try {
      const ack = await request(path, {method: 'POST', body: JSON.stringify(payload)});
      verified.delete(key);
      const outcome = await hydrateAndAcknowledgePostedScope({
        key, scopeKey, next, opToSend, ack,
        serverRev: prep.serverRev,
        hasBaseline: prep.hasBaseline,
        reconstructedItems,
        record: prep.record
      });
      if (outcome.status === 'rejected') {
        rejected.push(...outcome.items);
        return 'continue';
      }
      return outcome.status === 'pause' ? 'pause' : 'flushed';
    } catch (error) {
      if (error?.code === 'ATTACHMENT_NOT_READY') {
        await updateHeadSyncState(key, scopeKey, next.client_request_id, 'synchronizing', null);
        return 'pause';
      }
      if (error?.status && error.status < 500) {
        if (accessError(error)) {
          verified.delete(key);
          await putServer(key, null);
        }
        rejected.push(...await pauseRejectedChain(key, scopeKey, next, opToSend, error));
        return 'continue';
      }
      await updateHeadSyncState(key, scopeKey, next.client_request_id, 'local_saved', null);
      return 'pause';
    }
  }

  async function flushScopeLoop(key, scopeKey) {
    let flushed = false;
    const rejected = [];
    while (!closed) {
      const record = await read(key);
      const queue = Array.isArray(record?.pending_scopes?.[scopeKey]) ? record.pending_scopes[scopeKey] : [];
      if (!queue.length) return {flushed, rejected};
      const next = queue[0];

      const prep = await prepareScopeHeadExecution(key, scopeKey, next, rejected);
      if (prep.action === 'continue') {
        if (prep.flushed) flushed = true;
        continue;
      }

      const opToSend = await resolveScopeHeadMediaOrPause(key, scopeKey, next);
      if (!opToSend) return {flushed, rejected};

      if (!online()) {
        await updateHeadSyncState(key, scopeKey, next.client_request_id, 'local_saved', null);
        return {flushed, rejected};
      }

      await updateHeadSyncState(key, scopeKey, next.client_request_id, 'synchronizing', null);
      await markHeadAttempted(key, scopeKey, next.client_request_id);

      const sendResult = await sendAndAcknowledgeScopeHead({key, scopeKey, next, opToSend, prep, rejected});
      if (sendResult === 'pause') return {flushed, rejected};
      if (sendResult === 'flushed') flushed = true;
    }
    return {flushed, rejected};
  }

  function flushScope(lessonId, classId, scope, studentId = null) {
    if (closed || !lessonId || !classId) return Promise.resolve({flushed: false, rejected: []});
    const key = keyOf(lessonId, classId);
    const scopeKey = commentScopeKey(scope, studentId);
    const flightId = `${key}::${scopeKey}`;
    const existing = inFlightFlushes.get(flightId);
    if (existing) {
      rescheduleFlushes.add(flightId);
      return existing;
    }
    const task = flushScopeLoop(key, scopeKey).finally(() => {
      inFlightFlushes.delete(flightId);
      if (!closed && rescheduleFlushes.delete(flightId)) {
        void flushScope(lessonId, classId, scope, studentId).catch(() => {});
      }
    });
    inFlightFlushes.set(flightId, task);
    return task;
  }

  function headMatchesFlushFilter(head, targetFilter) {
    if (!targetFilter) return true;
    if (targetFilter.lessonId && head.lesson_id !== targetFilter.lessonId) return false;
    if (targetFilter.classId && head.class_id !== targetFilter.classId) return false;
    if (targetFilter.scope && head.scope !== targetFilter.scope) return false;
    if (targetFilter.studentId && head.student_id !== targetFilter.studentId) return false;
    return true;
  }

  function collectFlushScopeTasks(all, targetFilter) {
    const tasks = [];
    for (const rec of Object.values(all)) {
      for (const list of Object.values(rec?.pending_scopes || {})) {
        if (!Array.isArray(list) || !list.length) continue;
        const head = list[0];
        if (headMatchesFlushFilter(head, targetFilter)) {
          tasks.push(flushScope(head.lesson_id, head.class_id, head.scope, head.student_id || null));
        }
      }
    }
    return tasks;
  }

  async function flushPending(targetFilter = null) {
    if (closed) return {flushed: false, rejected: []};
    const all = (await db.readAll()).classes || {};
    const settled = await Promise.allSettled(collectFlushScopeTasks(all, targetFilter));
    let flushed = false;
    const rejected = [];
    for (const res of settled) {
      if (res.status !== 'fulfilled') continue;
      if (res.value.flushed) flushed = true;
      if (res.value.rejected?.length) rejected.push(...res.value.rejected);
    }
    return {flushed, rejected};
  }

  function findExistingScopeMutation({base, prevQueue, scope, resolvedStudentId, clientRequestId, operation}) {
    const dupPending = prevQueue.find(i => i?.client_request_id === clientRequestId);
    if (dupPending) return {kind: 'existing', item: dupPending, serverRev: 0};
    const {serverRev, serverLastReq, serverItems} = getScopeServerState(base, scope, resolvedStudentId);
    const appendId = operation?.appendComment?.id || null;
    if (serverLastReq === clientRequestId || (appendId && serverItems.some(c => c?.id === appendId))) {
      return {kind: 'committed', serverRev};
    }
    const dupReview = (base.review || []).find(i => i?.client_request_id === clientRequestId);
    if (dupReview) return {kind: 'preserved', item: dupReview, serverRev};
    return {kind: 'new', serverRev};
  }

  function buildQueuedScopeEntry(input, linked) {
    return {
      client_request_id: String(input.clientRequestId),
      lesson_id: String(input.lessonId),
      class_id: String(input.classId),
      scope: input.scope,
      student_id: input.resolvedStudentId,
      expected_revision: linked.expectedRevision,
      depends_on_request_id: linked.dependsOnRequestId,
      attempted: Boolean(input.attempted),
      sync_state: 'local_saved',
      sync_error: null,
      operation: structuredClone(input.operation),
      ...(input.commentsPrivate !== undefined ? {comments_private: Boolean(input.commentsPrivate)} : {}),
      media_job_id: input.mediaJobId,
      ...(input.mediaAttachment ? {media_attachment: structuredClone(input.mediaAttachment)} : {}),
      queued_at: now()
    };
  }

  function applyScopeQueueUpdate(prev, scopeKey, input) {
    const base = prev || {
      lesson_id: String(input.lessonId),
      class_id: String(input.classId),
      _serverCleared: true,
      pending_scopes: {},
      review: []
    };
    const scopes = {...(base.pending_scopes || {})};
    const prevQueue = Array.isArray(scopes[scopeKey]) ? scopes[scopeKey] : [];
    const match = findExistingScopeMutation({
      base, prevQueue, scope: input.scope, resolvedStudentId: input.resolvedStudentId,
      clientRequestId: input.clientRequestId, operation: input.operation
    });
    if (match.kind !== 'new') return {next: prev, match};
    const linked = computeQueuedRevisionLink({
      queue: prevQueue,
      expectedRevision: input.expectedRevision ?? null,
      serverRevision: match.serverRev,
      dependsOnRequestId: input.dependsOnRequestId ?? null
    });
    scopes[scopeKey] = [...prevQueue, buildQueuedScopeEntry(input, linked)];
    return {next: {...base, pending_scopes: scopes}, match, linked};
  }

  async function queueMutation(options) {
    const {
      lessonId,
      classId,
      scope,
      operation,
      mediaJobId = null,
      mediaAttachment = null
    } = options;
    const input = {
      ...options,
      clientRequestId: options.clientRequestId ?? createStableOperationId(),
      resolvedStudentId: scope === 'teacher' ? null : String(options.studentId || ownerId)
    };
    const {clientRequestId, resolvedStudentId} = input;
    if (!lessonId || !classId || !operation) {
      throw new TypeError('queueMutation requires lessonId, classId, and operation.');
    }
    const scopeKey = commentScopeKey(input.scope, input.resolvedStudentId);
    const key = keyOf(input.lessonId, input.classId);
    let persistedExpected = null;
    let persistedDependsOn = null;
    let existingItem = null;
    let preservedItem = null;
    let alreadyCommitted = false;

    await db.updateClass(key, prev => {
      const outcome = applyScopeQueueUpdate(prev, scopeKey, input);
      if (outcome.match.kind === 'existing') { existingItem = outcome.match.item; return prev; }
      if (outcome.match.kind === 'committed') { alreadyCommitted = true; return prev; }
      if (outcome.match.kind === 'preserved') { preservedItem = outcome.match.item; return prev; }
      persistedExpected = outcome.linked.expectedRevision;
      persistedDependsOn = outcome.linked.dependsOnRequestId;
      return outcome.next;
    });

    if (alreadyCommitted) {
      if (mediaAttachment) {
        await releaseCommentAttachment(lessonId, mediaAttachment, clientRequestId);
      }
      return {queued: false, alreadyCommitted: true, client_request_id: String(clientRequestId)};
    }
  function formatQueuedMutationReceipt(input, {existingItem = null, expected = null, dependsOn = null} = {}) {
    const item = existingItem || {};
    return {
      queued: true,
      local_saved: true,
      ...(existingItem ? {deduped: true} : {}),
      lesson_id: String(input.lessonId),
      class_id: String(input.classId),
      scope: input.scope,
      student_id: input.resolvedStudentId,
      client_request_id: item.client_request_id || String(input.clientRequestId),
      expected_revision: existingItem ? (item.expected_revision ?? null) : expected,
      depends_on_request_id: existingItem ? (item.depends_on_request_id ?? null) : dependsOn,
      operation: item.operation || input.operation,
      media_job_id: item.media_job_id ?? input.mediaJobId
    };
  }

    if (preservedItem) throw preservedReviewError(preservedItem);
    if (existingItem) return formatQueuedMutationReceipt(input, {existingItem});

    const isOnline = online();
    reportCommentActivity(
      clientRequestId,
      isOnline ? 'queued' : 'waiting',
      commentActivityTitle(operation),
      isOnline ? 'Saved on this device. Synchronizing…' : 'Saved on this device. Will synchronize when online.'
    );
    notify(key);
    if (autoFlush && isOnline) {
      void flushScope(lessonId, classId, scope, resolvedStudentId).catch(() => {});
    }
    return formatQueuedMutationReceipt(input, {expected: persistedExpected, dependsOn: persistedDependsOn});
  }

  async function checkRecoveredCommentAlreadyHandled({rec, lessonId, scope, studentId, clientRequestId, intent, mediaAttachment}) {
    const {serverLastReq, serverItems} = getScopeServerState(rec, scope, studentId);
    const alreadyOnServer = serverLastReq === clientRequestId ||
      (intent.mode !== 'update' && serverItems.some(c => c?.id === intent.comment.id));
    if (alreadyOnServer) {
      await releaseCommentAttachment(lessonId, mediaAttachment, clientRequestId);
      return true;
    }
    const scopeKey = commentScopeKey(scope, studentId);
    const alreadyQueued = (rec?.pending_scopes?.[scopeKey] || []).some(p => p?.client_request_id === clientRequestId);
    const alreadyInReview = (rec?.review || []).some(r => r?.client_request_id === clientRequestId);
    return alreadyQueued || alreadyInReview;
  }

  async function recoverSingleCommentMediaIntent({attachmentToken, entry, intent, recoveredKeys}) {
    if (!intent.lesson_id || !intent.class_id || !intent.comment || !intent.scope) return false;
    if (Boolean(intent.isTeacher) !== Boolean(isTeacher)) return false;
    const lessonId = String(intent.lesson_id);
    const classId = String(intent.class_id);
    const scope = intent.scope;
    const studentId = scope === 'teacher' ? null : String(intent.student_id || ownerId);
    const clientRequestId = String(intent.client_request_id || entry.jobId || attachmentToken);
    const key = keyOf(lessonId, classId);
    const rec = await read(key);
    const target = {accountId: ownerId, kind: 'lesson-comment', id: lessonId};
    const mediaAttachment = {target, attachmentToken, mediaId: entry.mediaId, pin: entry.pin || null};
    if (await checkRecoveredCommentAlreadyHandled({rec, lessonId, scope, studentId, clientRequestId, intent, mediaAttachment})) {
      return false;
    }
    const operation = intent.mode === 'update'
      ? {updateComment: intent.comment}
      : {appendComment: intent.comment};
    await queueMutation({
      lessonId,
      classId,
      scope,
      studentId,
      operation,
      expectedRevision: isValidRevision(intent.expected_revision) ? intent.expected_revision : null,
      clientRequestId,
      mediaJobId: entry.jobId || clientRequestId,
      mediaAttachment,
      attempted: false
    });
    recoveredKeys.add(key);
    return true;
  }

  async function recoverAcceptedMediaIntents() {
    if (closed) return {recovered: 0, keys: []};
    const recoveredKeys = new Set();
    const recovered = await recoverStudioMediaIntents({
      session: activeMediaSession(),
      ownerId,
      intentType: 'lesson-comment',
      onIntent: item => recoverSingleCommentMediaIntent({...item, recoveredKeys})
    });
    return {recovered, keys: [...recoveredKeys]};
  }

  async function recover() {
    const recovered = await recoverAcceptedMediaIntents();
    const flushed = online() ? await flushPending() : {flushed: false, rejected: []};
    return {recovered, flushed};
  }

  async function getLocalState(lessonId, classId, {commentsPrivate = false} = {}) {
    const key = keyOf(lessonId, classId);
    let raw = await read(key);
    // Apply the same privacy safeguard as synchronize(): never hydrate or render
    // a formerly public server snapshot when the lesson is now private.
    if (commentsPrivate && hasServerState(raw) && !raw.comments_private) {
      await putServer(key, null);
      raw = await read(key);
    }
    const projected = projectLessonState(raw, {
      viewerId: ownerId,
      isTeacher: Boolean(isTeacher),
      commentsPrivate: Boolean(commentsPrivate)
    });
    const pendingItems = Object.values(raw?.pending_scopes || {}).flat();
    const reviewItems = Array.isArray(raw?.review) ? raw.review : [];
    return {state: projected, pendingItems, reviewItems};
  }

  async function listReviewItems() {
    const all = (await db.readAll()).classes || {};
    const items = [];
    for (const rec of Object.values(all)) {
      if (Array.isArray(rec?.review)) {
        for (const item of rec.review) items.push(item);
      }
    }
    return items;
  }

  async function discardReviewItem(lessonId, classId, clientRequestId) {
    const key = keyOf(lessonId, classId);
    let removed = null;
    await db.updateClass(key, prev => {
      if (!prev) return prev;
      const list = Array.isArray(prev.review) ? prev.review : [];
      const next = list.filter(item => {
        if (item?.client_request_id === clientRequestId && !removed) {
          removed = item;
          return false;
        }
        return true;
      });
      if (!removed) return prev;
      const updated = {...prev, review: next};
      if (!hasServerState(updated) && !hasLocalWork(updated)) return null;
      return updated;
    });
    if (removed?.media_attachment) {
      await releaseCommentAttachment(lessonId, removed.media_attachment, clientRequestId);
    }
    if (removed) notify(key);
    return Boolean(removed);
  }

  if (mediaSession || mediaStorage) {
    mediaSyncSub = subscribePendingMediaSync({
      storage: mediaStorage,
      session: mediaSession,
      owner: ownerId,
      eventTarget,
      onEvent: () => {
        if (!closed) void flushPending().catch(() => {});
      }
    });
  }

  return {
    load,
    sync,
    request: send,
    queueMutation,
    appendComment(args) {
      if (args?.scope === 'teacher') {
        return Promise.reject(Object.assign(
          new Error('Teachers cannot post standalone lesson comments. Reply to a student comment instead.'),
          {code: 'FORBIDDEN', status: 403}
        ));
      }
      if (args?.scope === 'replies' && (!args?.studentId || !args?.comment?.parentId)) {
        return Promise.reject(Object.assign(
          new Error('Teacher lesson replies must target a student comment.'),
          {code: 'INVALID_REQUEST', status: 400}
        ));
      }
      return queueMutation({...args, operation: {appendComment: args.comment}});
    },
    updateComment(args) {
      return queueMutation({...args, operation: {updateComment: args.comment}});
    },
    deleteComment(args) {
      return queueMutation({...args, operation: {deleteCommentId: args.commentId}});
    },
    flushPending,
    flushScope,
    recover,
    getLocalState,
    listReviewItems,
    discardReviewItem,
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
    matches(path, key) { const t = targetOf(path); return Boolean(t && keyOf(t.lesson, t.classId) === key); },
    invalidate(path) {
      const t = targetOf(path);
      if (!t?.classId) return Promise.resolve();
      const key = keyOf(t.lesson, t.classId);
      verified.delete(key);
      return serialized(key, () => putServer(key, null));
    },
    close() {
      if (closed) return;
      closed = true;
      mediaSyncSub?.unsubscribe?.();
      mediaSyncSub = null;
      subscribers.clear();
      inFlightFlushes.clear();
      rescheduleFlushes.clear();
      channel?.close?.();
      db.close();
    }
  };
}
