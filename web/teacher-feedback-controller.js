// PR6: per-review draft state, independent of workspace autosave and media availability.
// PR9 owns DOM integration and transport; never send feedback via workspace saves.
const copy = value => structuredClone(value);
const keyOf = ({accountId, reviewId, sourceAssetId}) =>
  'clipresponse:review-draft:v1:' + JSON.stringify([String(accountId), String(reviewId), String(sourceAssetId)]);
const fields = (row, keys) => Object.fromEntries(keys.filter(k => row?.[k] !== undefined).map(k => [k, copy(row[k])]));
const sectionFields = ['id','start','end','purpose','category','label','note','private_note','clip_subtitle','buffer_seconds','clips'];
const clipFields = ['id','asset_id','workflow_id','workflow_generation','attachment_token','job_id','title','subtitle','note','overlay','library_id','start','end','deleted'];
const correctionFields = ['id','asset_id','workflow_id','workflow_generation','attachment_token','job_id','title','subtitle','note','overlay','library_id','deleted'];

export function reviewDocument(input = {}) {
  const document = {
    feedback:(input.feedback || []).filter(row => {
      // A draft-only empty timestamp is not a persisted feedback entry.
      return String(row?.note || '').trim() || String(row?.private_note || '').trim()
        || String(row?.clip_subtitle || '').trim() || (row?.clips || []).length;
    }).map(row => {
      const section = fields(row, sectionFields);
      section.clips = (row.clips || []).map(clip => fields(clip, clipFields));
      return section;
    })
  };
  if (input.correction !== undefined)
    document.correction = input.correction && fields(input.correction, correctionFields);
  if (input.whole_video_correction !== undefined)
    document.whole_video_correction = input.whole_video_correction && fields(input.whole_video_correction, correctionFields);
  if (input.deleted_feedback_ids !== undefined)
    document.deleted_feedback_ids = copy(input.deleted_feedback_ids);
  for (const field of ['status','private_note','note'])
    if (input[field] !== undefined) document[field] = copy(input[field]);
  return document;
}
export function hasPublicFeedback(document) {
  return !!(document?.feedback || []).some(row => String(row.note || '').trim() ||
    String(row.clip_subtitle || '').trim() || (row.clips || []).some(clip => !clip.deleted)) ||
    !!document?.correction?.asset_id || !!document?.correction?.workflow_id ||
    !!document?.whole_video_correction?.asset_id || !!document?.whole_video_correction?.workflow_id;
}
export function reviewPendingWorkflowIds(document) {
  const jobs = new Set();
  const add = clip => {
    if (clip?.job_id) jobs.add(clip.job_id);
    // Already registered server workflow references require no local queue lookup.
  };
  for (const section of document?.feedback || [])
    for (const clip of section.clips || []) add(clip);
  add(document?.correction);
  add(document?.whole_video_correction);
  return [...jobs];
}

export function createReviewDraftStore({storage = globalThis.localStorage} = {}) {
  if (!storage) throw new Error('Local review persistence is unavailable.');
  return {
    load(identity) {
      const raw = storage.getItem(keyOf(identity));
      if (!raw) return null;
      try {return JSON.parse(raw);}
      catch {throw new Error('The locally saved review draft cannot be read. Do not overwrite it.');}
    },
    save(identity, value) {storage.setItem(keyOf(identity), JSON.stringify(value));},
    remove(identity) {storage.removeItem(keyOf(identity));}
  };
}

export function createTeacherFeedbackController({
  store, sendDone, ensureWorkflow = async () => {},
  captureEditor = doc => doc, onChange = () => {},
  onSaved = () => {}, performAction = async () => {},
  makeRequestId = () => crypto.randomUUID()
} = {}) {
  if (!store?.load || !store?.save || !sendDone) throw new Error('Review store and Done transport are required.');
  let identity = null, baseline = null, draft = null, editRevision = null;
  let dirty = false, conflict = false, sourceReplaced = false, frozen = false, locallyDone = false;
  let pendingDone = null, availability = null, publication = null;
  let flight = null, queuedAction = null, openedAt = 0, lastError = null;

  const emit = () => onChange(snapshot());
  function publishReason() {
    if (!identity) return 'Select a review.';
    if (publication?.published) return 'Already published.';
    if (publication?.pending || publication?.frozen || ['pending','blocked'].includes(publication?.status)) return 'Publication is already pending.';
    if (sourceReplaced) return 'This source video was replaced.';
    if (conflict) return 'Another device changed this review. Resolve the conflict.';
    if (frozen) return 'Done is saving.';
    if ((!locallyDone && editRevision < 1) || ((dirty || pendingDone) && !locallyDone)) return 'Press Done first.';
    if (!hasPublicFeedback(draft)) return 'Add public feedback before publishing.';
    return null;
  }
  function snapshot() {
    return {identity:identity && {...identity}, canonical:baseline && copy(baseline),
      draft:draft && copy(draft), editRevision, dirty, locallyDone, conflicted:conflict,
      sourceReplaced, saving:frozen, pendingDone:pendingDone && copy(pendingDone),
      mediaAvailability:availability && copy(availability),
      publication:publication && copy(publication), lastError,
      canDone:!!identity && !frozen && !conflict && !sourceReplaced && !publication?.frozen && !publication?.published,
      canPublish:publishReason() === null, publishDisabledReason:publishReason()};
  }
  function save() {
    if (!identity) throw new Error('No review is open.');
    store.save(identity, {baselineRevision:editRevision, document:copy(draft),
      dirty, locallyDone, pendingDone:pendingDone && copy(pendingDone)});
  }
  function open({accountId, reviewId, sourceAssetId, canonicalReview = {},
    editRevision:revision, mediaAvailability = null, publicationState = null}) {
    if (![accountId, reviewId, sourceAssetId].every(x => x !== undefined && x !== null && String(x))) {
      throw new Error('A review draft requires account, review, and source asset identities.');
    }
    identity = {accountId:String(accountId),reviewId:String(reviewId),sourceAssetId:String(sourceAssetId)};
    baseline = reviewDocument(canonicalReview);
    editRevision = revision;
    const saved = store.load(identity);
    draft = saved ? copy(saved.document) : copy(baseline);
    dirty = saved ? !!saved.dirty : false;
    pendingDone = saved?.pendingDone || null;
    locallyDone = !!saved?.locallyDone;
    // Whole-document timestamp comparison on tile selection replaces the
    // previous collaborative revision-conflict workflow.
    conflict = false;
    sourceReplaced = false; frozen = false; availability = mediaAvailability;
    publication = publicationState; lastError = null; queuedAction = null; openedAt++;
    // An old in-flight response must never block or update a newly opened video.
    flight = null;
    emit();
    return snapshot();
  }
  function localDone() {
    if (!identity || sourceReplaced || publication?.frozen || publication?.published)
      throw new Error('This review cannot be edited.');
    const captured=captureEditor(copy(draft));
    if(captured!==undefined)draft=copy(captured);
    locallyDone=true;
    dirty=true;
    pendingDone=null;
    save();emit();return snapshot();
  }
  function adoptWinner({document,editRevision:revision,local=false,firstDone=false}={}) {
    if(frozen)throw new Error('Wait for the cloud save to finish.');
    baseline=reviewDocument(document||{feedback:[]});
    draft=copy(baseline);
    editRevision=revision;
    locallyDone=!!firstDone||revision>0;
    dirty=!!local;pendingDone=null;conflict=false;sourceReplaced=false;lastError=null;
    save();emit();return snapshot();
  }
  function edit(mutator) {
    if (!identity || frozen || conflict || sourceReplaced || publication?.frozen || publication?.published)
      throw new Error('This review cannot be edited until saving or conflict resolution finishes.');
    const next = copy(draft);
    const changed = mutator(next);
    draft = changed === undefined ? next : copy(changed);
    dirty = true;
    pendingDone = null; // A changed payload needs a new idempotency request ID.
    save(); emit(); return snapshot();
  }
  function changeSection(id, patch) {
    return edit(document => {
      const section = (document.feedback || []).find(row => row.id === id);
      if (!section) throw new Error('The selected feedback section no longer exists.');
      Object.assign(section, copy(patch));
    });
  }
  function deleteSection(id) {return edit(doc => {doc.feedback = (doc.feedback || []).filter(row => row.id !== id);});}
  function setCorrection(value) {return edit(doc => {doc.correction = value ? copy(value) : null;});}
  function setMediaAvailability(next) {
    availability = copy(next);
    emit(); // Never replace the canonical review or acknowledge an unsaved draft.
  }
  function onWorkspaceUpdate({canonicalReview, editRevision:revision, sourceAssetId,
    mediaAvailability, publicationState} = {}) {
    if (!identity) return;
    if (mediaAvailability !== undefined) availability = copy(mediaAvailability);
    if (publicationState !== undefined) publication = copy(publicationState);
    if (sourceAssetId !== undefined && String(sourceAssetId) !== identity.sourceAssetId) {
      sourceReplaced = true; conflict = true; emit(); return;
    }
    if (revision !== undefined && revision !== editRevision) {
      if (dirty || pendingDone || frozen) {
        conflict = true; // Never acknowledge edits through workspace hydration.
      } else {
        editRevision = revision;
        baseline = reviewDocument(canonicalReview || {});
        draft = copy(baseline);
      }
    } else if(canonicalReview && !dirty && !pendingDone && !frozen) {
      baseline=reviewDocument(canonicalReview);draft=copy(baseline);
    }
    emit();
  }
  function reloadServer({canonicalReview, editRevision:revision}) {
    if (frozen) throw new Error('Wait for Done to finish before resolving this review.');
    baseline = reviewDocument(canonicalReview);
    draft = copy(baseline); editRevision = revision;
    dirty = false; locallyDone=revision>0; conflict = false; sourceReplaced = false; pendingDone = null;
    store.remove(identity); lastError = null; emit(); return snapshot();
  }
  function retainDraft({canonicalReview, editRevision:revision}) {
    if (frozen || sourceReplaced) throw new Error('A replaced source must be opened separately.');
    // An explicit retain-draft action rebases only the expected revision; the
    // caller must show the server review before offering this decision.
    baseline = reviewDocument(canonicalReview);
    editRevision = revision; conflict = false; pendingDone = null; dirty = true;
    save(); emit(); return snapshot();
  }
  // Queue Done without contacting D1. The same durable pending request is
  // replayed by the existing recovery path after connectivity returns.
  function preparePendingDone() {
    if (pendingDone) return;
    const captured = captureEditor(copy(draft));
    if (captured !== undefined) draft = copy(captured);
    const payload = {protocol_version:2, client_request_id:makeRequestId(),
      review_id:identity.reviewId, source_asset_id:identity.sourceAssetId,
      expected_review_edit_revision:editRevision, review:reviewDocument(draft)};
    pendingDone = {requestId:payload.client_request_id, payload};
    dirty = true;
    save();
  }
  function deferDone() {
    if (!identity || conflict || sourceReplaced || publication?.frozen || publication?.published)
      throw new Error('Resolve the review before pressing Done.');
    if (flight) throw new Error('The review is already saving.');
    preparePendingDone();
    emit();
    return snapshot();
  }
  async function done(action = null) {
    if (!identity || conflict || sourceReplaced || publication?.frozen || publication?.published)
      throw new Error('Resolve the review before pressing Done.');
    queuedAction = action;
    if (flight) return flight;
    const token = openedAt, original = {...identity};
    frozen = true; lastError = null; emit();
    flight = (async () => {
      try {
        preparePendingDone();
        const {payload} = pendingDone;
        const registered = new Map();
        for (const id of reviewPendingWorkflowIds(payload.review))
          registered.set(id, await ensureWorkflow(id));
        // A browser job ID is never a saved server media reference. Resolve
        // pending clips to the foundation's immutable workflow binding shape.
        const resolveClip = (clip, slot) => {
          if (!clip?.job_id) return;
          const registeredJob = registered.get(clip.job_id);
          const workflowId = registeredJob?.workflow_id || registeredJob?.workflowId ||
            registeredJob?.workflow?.id;
          const generation = registeredJob?.workflow_generation ??
            registeredJob?.workflowGeneration ?? registeredJob?.generation ??
            registeredJob?.workflow?.generation ?? registeredJob?.destination?.generation;
          if (!workflowId || !Number.isSafeInteger(Number(generation)) || Number(generation) < 1)
            throw new Error('The feedback clip workflow generation is not registered.');
          clip.workflow_id = workflowId;
          clip.workflow_generation = Number(generation);
          clip.attachment_token ||= slot + ':' + payload.client_request_id;
          delete clip.job_id; delete clip.asset_id;
        };
        payload.review.feedback.forEach(section => (section.clips || []).forEach((clip,index) =>
          resolveClip(clip,'feedback:' + section.id + ':' + index)));
        resolveClip(payload.review.correction,'correction');
        resolveClip(payload.review.whole_video_correction,'whole-video');
        // Persist the canonical request before sending bytes or Done. Lost
        // responses will replay exactly these immutable media references.
        save();
        const ack = await sendDone(copy(payload));
        const nextRevision = ack?.review_edit_revision ?? ack?.edit_revision ?? ack?.review?.edit_revision;
        if (nextRevision === undefined || nextRevision === null)
          throw new Error('Done did not return an authoritative edit revision.');
        const canonical = reviewDocument(ack.review || payload.review);
        // A late response for an old video may update only its own local record,
        // never the currently selected review.
        store.remove(original);
        onSaved({reviewId:original.reviewId, sourceAssetId:original.sourceAssetId,
          review:copy(canonical), editRevision:nextRevision, acknowledgement:ack});
        if (token !== openedAt) return false;
        baseline = canonical; draft = copy(canonical); editRevision = nextRevision;
        dirty = false; locallyDone=true; pendingDone = null; conflict = false; lastError = null;
        const nextAction = queuedAction; queuedAction = null;
        emit();
        if (nextAction) await performAction(nextAction);
        return true;
      } catch (error) {
        if (token === openedAt) {
          lastError = error?.message || String(error);
          if (['REVIEW_CONFLICT','SOURCE_CHANGED','STALE_REVIEW','REVIEW_FROZEN','EDIT_REVISION_CONFLICT'].includes(error?.code)) conflict = true;
          queuedAction = null; emit();
        }
        return false; // Failed implicit Done must not navigate or play.
      } finally {
        if (token === openedAt) {frozen = false; flight = null; emit();}
      }
    })();
    return flight;
  }

  return {open, edit, changeSection, deleteSection, setCorrection, setMediaAvailability,
    onWorkspaceUpdate, reloadServer, retainDraft, deferDone, localDone, adoptWinner, done, snapshot};
}
