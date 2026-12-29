// Per-student assignment teacher feedback draft controller over canonical
// generalFeedback Comments and timedFeedback Annotations.
import {
  RECORD_SCHEMA_VERSION,
  hasMeaningfulAnnotation,
  hasPublicAnnotationContent
} from '../shared/classes-data/studio-records.js';

const copy = value => structuredClone(value);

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

export function hasMeaningfulFeedback(document) {
  if (!document || typeof document !== 'object') return false;
  const hasComment = Array.isArray(document.comments) && document.comments.length > 0;
  const hasAnnotation = Array.isArray(document.annotations) &&
    document.annotations.some(a => hasMeaningfulAnnotation(a, {includePrivate: true}));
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
      baselineRevision: teacherRevision,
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
    baseline = feedbackDocument(canonicalFeedback);
    teacherRevision = Number(rev) || 0;
    publishedAt = pubAt ?? null;
    locked = Boolean(isLocked);
    const saved = store.load(identity);
    draft = saved ? feedbackDocument(saved.document) : copy(baseline);
    dirty = Boolean(saved?.dirty);
    pendingRequest = saved?.pendingRequest || null;
    conflict = false;
    saving = false;
    lastError = null;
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

  async function commit({publish = false, publishAll = false, publishIds = null} = {}) {
    if (!identity || saving || conflict) {
      throw new Error('Feedback is busy or has an unresolved conflict.');
    }
    const captured = captureEditor(copy(draft));
    if (captured !== undefined) draft = feedbackDocument(captured);
    if (publish && !hasPublicFeedback(draft)) {
      throw new Error('Add public feedback before publishing.');
    }
    const requestId = pendingRequest?.publish === publish && pendingRequest?.client_request_id
      ? pendingRequest.client_request_id
      : makeRequestId();
    const payload = {
      expected_teacher_revision: teacherRevision,
      client_request_id: requestId,
      teacher_feedback: copy(draft),
      publish: Boolean(publish),
      publish_all: Boolean(publish && publishAll),
      publish_ids: Array.isArray(publishIds) ? publishIds : null
    };
    pendingRequest = {client_request_id: requestId, publish: Boolean(publish)};
    dirty = true;
    saving = true;
    lastError = null;
    persistLocal();
    emit();

    const token = openedAt;
    try {
      const receipt = await sendFeedback(identity, payload);
      if (token !== openedAt) return snapshot();
      teacherRevision = receipt.teacher_revision ?? teacherRevision + 1;
      publishedAt = receipt.published_at ?? publishedAt;
      locked = Boolean(receipt.locked || locked);
      baseline = feedbackDocument(receipt.teacher_feedback_data || draft);
      draft = copy(baseline);
      dirty = false;
      pendingRequest = null;
      saving = false;
      store.remove(identity);
      emit();
      onSaved(receipt, snapshot());
      return snapshot();
    } catch (error) {
      if (token !== openedAt) return snapshot();
      saving = false;
      lastError = error?.message || 'Feedback save failed.';
      if (error?.status === 409) conflict = true;
      persistLocal();
      emit();
      throw error;
    }
  }

  function onWorkspaceUpdate({canonicalFeedback, teacherRevision: rev, publishedAt: pubAt, locked: isLocked} = {}) {
    if (!identity) return;
    if (pubAt !== undefined) publishedAt = pubAt;
    if (isLocked !== undefined) locked = Boolean(isLocked);
    if (rev !== undefined && rev !== teacherRevision) {
      if (dirty || pendingRequest || saving) {
        conflict = true;
      } else {
        teacherRevision = rev;
        baseline = feedbackDocument(canonicalFeedback || {});
        draft = copy(baseline);
      }
    } else if (canonicalFeedback && !dirty && !pendingRequest && !saving) {
      baseline = feedbackDocument(canonicalFeedback);
      draft = copy(baseline);
    }
    emit();
  }

  function reloadServer({canonicalFeedback, teacherRevision: rev, publishedAt: pubAt, locked: isLocked}) {
    if (saving) throw new Error('Wait for save to finish before reloading.');
    baseline = feedbackDocument(canonicalFeedback || {});
    draft = copy(baseline);
    teacherRevision = Number(rev) || 0;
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
