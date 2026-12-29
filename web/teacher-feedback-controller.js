// Per-student assignment teacher feedback draft controller over canonical
// generalFeedback Comments and timedFeedback Annotations.
import {
  RECORD_SCHEMA_VERSION,
  hasMeaningfulAnnotation,
  hasPublicAnnotationContent
} from '../shared/classes-data/studio-records.js';

const copy = value => structuredClone(value);
const isValidRevision = value => Number.isSafeInteger(value) && value >= 0;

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
  'clipresponse:review-draft:v2:' + JSON.stringify([
    String(accountId),
    String(classId),
    String(assignmentId),
    String(studentId)
  ]);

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
        // Conservative handling: never invent a base revision for untrustworthy local records.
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
        // Reliable server receipt confirms our exact pending request was already committed.
        baselineRevision = serverRev;
        draft = copy(baseline);
        dirty = false;
        pendingRequest = null;
        conflict = false;
        store.remove(identity);
      } else {
        // Server advanced independently; preserve both versions and block save/publish.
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
    const nextRev = rev !== undefined && isValidRevision(Number(rev)) ? Number(rev) : undefined;
    return nextRev;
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
