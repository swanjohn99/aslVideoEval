// Student submission controller. Ordinary recordings are submitted as soon
// as Save durably pins their media and final intent. Timed takes may retain
// a private local candidate until the configured final attempt.
const clone = value => structuredClone(value);
const states = Object.freeze({
  NOT_SUBMITTED:'not-submitted', QUEUED:'submit-queued-local', SYNCING:'submitted-synchronizing',
  SUBMITTED:'submitted', IN_PROGRESS:'in-progress', PUBLISHED:'published'
});
const key = ({accountId, assignmentId}) => [String(accountId),String(assignmentId)].join(':');
const stableId = () => globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2);

export function studentSubmissionState({intent, server, error} = {}) {
  if (server?.published || server?.status === 'Published') return states.PUBLISHED;
  if (server?.in_progress_locked || server?.status === 'In progress') return states.IN_PROGRESS;
  if (server?.final_intent || intent?.acknowledged) {
    // A previous server video cannot make a newer, locally submitted take
    // appear ready before its own workflow and generation are acknowledged.
    const matches = !intent?.requestId || server?.final_intent?.client_request_id === intent.requestId;
    const ready = !!((matches && server?.media_ready) || intent?.mediaReady);
    return ready ? states.SUBMITTED : states.SYNCING;
  }
  if (intent) return states.QUEUED;
  return states.NOT_SUBMITTED;
}
export function studentSubmissionView({intent, server, error, timed=false, attemptsUsed=0, maxAttempts=1} = {}) {
  const state = studentSubmissionState({intent,server,error});
  const final = state !== states.NOT_SUBMITTED;
  const labels = {
    [states.NOT_SUBMITTED]:'Not submitted',
    [states.QUEUED]:'Submit queued on this device',
    [states.SYNCING]:'Submitted · video synchronizing',
    [states.SUBMITTED]:'Submitted',
    [states.IN_PROGRESS]:'In progress',
    [states.PUBLISHED]:'Published'
  };
  const teacherLocked = !!(server?.published || server?.locked || server?.submission_locked ||
    server?.in_progress_locked || server?.status === 'In progress' || server?.status === 'Published');
  return {state, label:labels[state], final, canReplace:server?.response_policy?.can_respond!==false && !teacherLocked && !(timed && final),
    canSubmit:false, canPlay:state === states.SUBMITTED ||
      state === states.IN_PROGRESS || state === states.PUBLISHED,
    attemptsUsed, maxAttempts, attemptsRemaining:Math.max(0,maxAttempts-attemptsUsed),
    error:error || null, selectedTakeId:intent?.takeId || null,
    uploadFailure:!!error && final};
}
export function teacherSubmissionTile({intent, server, error} = {}) {
  if (!server?.final_intent && !intent?.acknowledged) return null; // Local-only intents and private drafts are invisible.
  const state = studentSubmissionState({intent,server,error});
  const mediaReady = [states.SUBMITTED,states.IN_PROGRESS,states.PUBLISHED].includes(state);
  return {state, label:mediaReady ? state === states.PUBLISHED ? 'Published' :
    state === states.IN_PROGRESS ? 'In progress' : 'Submitted' :
    state === states.QUEUED ? 'Submit queued on this device' : 'Submitted · video synchronizing',
    mediaReady, showPlayer:mediaReady, allowDone:mediaReady && state !== states.PUBLISHED,
    allowPublish:mediaReady && state === states.IN_PROGRESS,
    error:error || null};
}

export function createStudentSubmissionController({
  journal, uploads, api, onChange = () => {}, recordTimed = null,
  queueRecording = null, makeRequestId = stableId
} = {}) {
  // stageFinalIntent must atomically write the intent AND pin the exact media
  // in PR5's IndexedDB transaction. Never emulate this with two storage APIs.
  if (!journal?.stageFinalIntent || !journal?.readFinalIntent || !journal?.markFinalAcknowledged ||
      !uploads?.ensureWorkflow || !api?.submitFinal)
    throw new Error('Durable atomic final-intent journal, workflow registry, and Submit API are required.');
  let context = null, draft = null, intent = null, server = null, error = null;
  let maxAttempts = 1, attemptsUsed = 0, timed = false, activeAttemptId = null;
  let flight = null, opened = 0;
  const announce = () => onChange(snapshot());
  const identity = () => ({accountId:context.accountId,assignmentId:context.assignmentId});
  function snapshot() {
    return {identity:context && {...context}, draft:draft && clone(draft),
      intent:intent && clone(intent), server:server && clone(server),
      timed, activeAttemptId, ...studentSubmissionView({intent,server,error,timed,attemptsUsed,maxAttempts})};
  }
  const locked = () => !snapshot().canReplace;
  function assertDraftAllowed() {
    if (!context) throw new Error('Select an assignment before recording.');
    if (locked()) throw new Error('The teacher has locked this review or the timed attempt is final.');
  }
  async function open({accountId,assignmentId,timed:timedAssignment=false,maxAttempts:allowed=1,
    attemptsUsed:used=0, serverSubmission=null} = {}) {
    if (!accountId || !assignmentId) throw new Error('Account and assignment IDs are required.');
    context = {accountId:String(accountId), assignmentId:String(assignmentId)};
    timed = !!timedAssignment; maxAttempts = Math.max(1,Number(allowed)||1);
    attemptsUsed = Math.max(0,Number(used)||0);
    server = serverSubmission ? clone(serverSubmission) : null;
    intent = await journal.readFinalIntent(identity());
    draft = timed ? await journal.readDraft?.(identity()) || null : null;
    activeAttemptId = draft?.attemptId || null;
    flight = null; error = null; opened++;
    announce(); return snapshot();
  }
  async function setDraft(take) {
    assertDraftAllowed();
    if (!timed) throw new Error('Ordinary Save submits its recording immediately.');
    if (!take?.takeId || !take?.jobId || !take?.mediaId)
      throw new Error('Timed take needs exact take, durable media and upload job IDs.');
    // Timed take candidates stay local until the configured final attempt.
    // The final intent alone selects the durable workflow and generation.
    const next = {takeId:String(take.takeId),jobId:String(take.jobId),
      mediaId:String(take.mediaId),attemptId:take.attemptId || null,
      workflowId:take.workflowId || null, generation:take.generation ?? null};
    await journal.saveDraft?.(identity(),next);
    draft = next; activeAttemptId = next.attemptId; error = null;
    announce(); return snapshot();
  }
  async function submit({expectedTakeId,automatic=false,queueOnly=false,take=null} = {}) {
    if (!context) throw new Error('No assignment is open.');
    const chosen = take || draft;
    if (intent && (!chosen || intent.takeId === chosen.takeId)) return resumeSubmit();
    assertDraftAllowed();
    if (!chosen || (expectedTakeId && String(expectedTakeId) !== String(chosen.takeId)))
      throw new Error('The selected recording changed; refusing to submit another take.');
    if (!chosen.takeId || !chosen.mediaId || !chosen.jobId)
      throw new Error('Submitting a take requires durable media and upload job IDs.');
    const requestId = makeRequestId();
    const selected = {...chosen, requestId, automatic, acknowledged:false, mediaReady:false,
      accountId:context.accountId, assignmentId:context.assignmentId};
    // journal must pin the blob, attempt, generation and local intent atomically
    // before any UI reports local Submit success, and before any HTTP request.
    const result = await journal.stageFinalIntent(clone(selected));
    if (!result || result.takeId !== selected.takeId || result.jobId !== selected.jobId)
      throw new Error('Could not durably pin the selected recording and final intent.');
    intent = clone(result); draft = null; error = null; announce();
    // The recorder's Save only waits for durable local pinning, never HTTP or R2.
    if (queueOnly) { void resumeSubmit(); return true; }
    return resumeSubmit();
  }
  // Ordinary Save pins the selected take directly, without creating a separate
  // draft record or exposing a transient Draft state in the student interface.
  async function saveAndSubmit(take,{queueOnly=true}={}) {
    if (timed) throw new Error('Timed attempts use their own controlled recording flow.');
    return submit({take,expectedTakeId:take?.takeId,queueOnly});
  }
  async function resumeSubmit() {
    if (!intent) return false;
    if (intent.acknowledged) {announce();return true;}
    if (flight) return flight;
    const generationToken = opened, target = {...context}, selected = clone(intent);
    flight = (async () => {
      try {
        // Registration can happen while bytes are still uploading; do not
        // await upload completion. Offline failure leaves a local-only intent.
        const workflow = await uploads.ensureWorkflow(selected.jobId);
        const workflowId = workflow?.workflow_id || workflow?.workflowId || workflow?.workflow?.id || selected.workflowId;
        const revision = workflow?.workflow_generation ?? workflow?.workflowGeneration ?? workflow?.generation ??
          workflow?.workflow?.generation ?? workflow?.destination?.generation ?? selected.generation;
        if (!workflowId || revision === null || revision === undefined)
          throw new Error('The selected workflow and generation are not registered.');
        const receipt = await api.submitFinal({
          protocol_version:2, client_request_id:selected.requestId,
          assignment_id:target.assignmentId, take_id:selected.takeId,
          attempt_id:selected.attemptId,
          workflow_id:workflowId, workflow_generation:revision
        });
        // PR2's service uses a flat receipt; the public v2 endpoint may
        // return a nested canonical intent. Both must identify the winner.
        const accepted = receipt?.intent || receipt?.final_intent ||
          (receipt?.intent_id || receipt?.submission_id ? {
            id:receipt.intent_id || receipt.submission_id,
            workflow_id:receipt.workflow_id, generation:receipt.workflow_generation ?? receipt.generation,
            media_ready:receipt.ready
          } : null);
        if (!accepted?.id || String(accepted.workflow_id || accepted.workflowId) !== String(workflowId) ||
            Number(accepted.generation) !== Number(revision))
          throw new Error('Final Submit did not acknowledge the selected workflow and generation.');
        const confirmed = {...selected, workflowId, generation:revision,
          acknowledgementId:accepted.id, acknowledged:true,
          mediaReady:receipt.media_ready === true || receipt.ready === true || receipt.status === 'ready' || accepted.media_ready === true};
        await journal.markFinalAcknowledged(target, confirmed);
        if (generationToken !== opened || key(target) !== key(context)) return true;
        intent = confirmed; error = null; announce();
        return true;
      } catch (cause) {
        if (generationToken === opened && key(target) === key(context)) {
          error = cause?.message || String(cause);
          announce();
        }
        return false;
      } finally {
        if (generationToken === opened && key(target) === key(context)) flight = null;
      }
    })();
    return flight;
  }
  async function recover() {
    if (!context) throw new Error('No assignment is open.');
    const saved = await journal.readFinalIntent(identity());
    if (saved) intent = clone(saved);
    if (!intent) {
      if(timed)draft = await journal.readDraft?.(identity()) || draft;
      announce(); return false;
    }
    announce();
    // Re-submit only the exact pinned take/generation after a reload.
    return intent.acknowledged ? true : resumeSubmit();
  }
  function applyServerUpdate(next) {
    if (!context) return;
    server = next ? clone(next) : null;
    // A remote final selection is authoritative even on a different device.
    // Never infer finalization from an asset_id without a final intent.
    if (next?.final_intent && !intent) {
      intent = {takeId:next.final_intent.take_id || null,
        acknowledgementId:next.final_intent.id,
        workflowId:next.final_intent.workflow_id, generation:next.final_intent.workflow_generation ?? next.final_intent.generation,
        acknowledged:true,mediaReady:next.media_ready === true};
    } else if (intent?.acknowledged && next?.final_intent &&
        next.final_intent.id === intent.acknowledgementId &&
        next.final_intent.workflow_id === intent.workflowId &&
        Number(next.final_intent.workflow_generation ?? next.final_intent.generation) === Number(intent.generation)) {
      intent.mediaReady = next.media_ready === true;
    }
    announce();
  }
  async function mediaCommitted({workflowId,generation} = {}) {
    if (!intent?.acknowledged || intent.workflowId !== workflowId ||
        Number(intent.generation) !== Number(generation)) return false;
    // Media readiness is confirmed by the server projection/receipt, not by
    // a raw R2 upload result or a returned asset_id.
    const remote = await api.getFinal?.(context.assignmentId);
    if (!remote?.media_ready || remote.final_intent?.id !== intent.acknowledgementId) return false;
    applyServerUpdate(remote);
    return true;
  }
  async function beginTimedAttempt({confirmReplace = async()=>true, assignment} = {}) {
    assertDraftAllowed();
    if (!timed || !recordTimed || !queueRecording || !api?.claimTimedAttempt)
      throw new Error('The shared timed-recording pipeline is not connected.');
    if (attemptsUsed >= maxAttempts) throw new Error('No timed attempts remain.');
    if (draft && !await confirmReplace(draft)) return false;
    // API claim is the authority for the attempt number and immutable ID.
    const claim = await api.claimTimedAttempt({assignment_id:context.assignmentId,
      request_id:makeRequestId()});
    const attempt = claim?.attempt || claim;
    const attemptNumber = Number(attempt?.attempt_count ?? attempt?.number ?? attempt?.attempt_number);
    if (!attempt?.id || !Number.isSafeInteger(attemptNumber) || attemptNumber < 1)
      throw new Error('The timed attempt was not acknowledged with its sequence number.');
    activeAttemptId = attempt.id;
    attemptsUsed = attemptNumber; announce();
    // All attempts, including retakes, use one injected teacher-video/camera/
    // countdown/timer/synchronized-playback recording callback.
    const file = await recordTimed({assignment,attempt});
    if (!file || activeAttemptId !== attempt.id || locked()) return false;
    const saved = await queueRecording({file,attempt,assignmentId:context.assignmentId});
    if (activeAttemptId !== attempt.id || locked()) return false;
    await setDraft({...saved,takeId:saved.takeId || attempt.id,attemptId:attempt.id});
    if (attemptsUsed >= maxAttempts) return submit({expectedTakeId:draft.takeId,automatic:true});
    return snapshot(); // Earlier attempts remain private replaceable drafts.
  }
  function invalidateAttempt(attemptId) {
    if (attemptId && activeAttemptId === attemptId) activeAttemptId = null;
  }
  async function discardDraft() {
    assertDraftAllowed();
    if(!timed)throw new Error('Ordinary recordings are submitted on Save.');
    await journal.discardDraft?.(identity(),draft);
    draft = null; activeAttemptId = null; announce();
  }
  return {open,setDraft,saveAndSubmit,submit,resumeSubmit,recover,applyServerUpdate,mediaCommitted,
    beginTimedAttempt,invalidateAttempt,discardDraft,snapshot};
}
