/*
 * Student submission lifecycle (PR 2).
 *
 * The routes, legacy upload behavior and migrations are intentionally not changed here.
 * PR 1 must provide submission_intents with:
 *   id, assignment_id, participant_id, workflow_id, generation,
 *   evaluation_attempt_id, request_id, status, asset_id,
 *   accepted_at, attached_at
 * and a UNIQUE active (assignment_id, participant_id) index excluding invalidated
 * rows, plus UNIQUE(participant_id,request_id). These database constraints are
 * essential: an application-level lock cannot make Submit/retake races safe.
 *
 * PR 9 must route *all* student begin/supersede/discard/commit, timed Start/reset,
 * review projections, and media authorization through these operations; leaving
 * the legacy endpoints active would bypass the final-intent fence.
 */

export class StudentSubmissionError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.name = 'StudentSubmissionError';
    this.code = code;
    this.status = status;
  }
}
const fail = (code, message, status) => { throw new StudentSubmissionError(code, message, status); };
const query = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);
const first = (env, sql, ...args) => query(env, sql, ...args).first();
const all = async (env, sql, ...args) => (await query(env, sql, ...args).all()).results;
const run = (env, sql, ...args) => query(env, sql, ...args).run();
const batch = (env, statements) => env.DB.batch(statements);
const changed = result => Number(result?.meta?.changes || 0);
const nowId = () => crypto.randomUUID();
const destination = (assignmentId, participantId) => 'submission:' + assignmentId + ':' + participantId;
const active = "status IN ('accepted','attached')";
const stateText = state => state === 'attached' ? 'submitted' : 'pending_media';

function required(value, field) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 100)
    fail('BAD_REQUEST', field + ' is required.', 400);
  return value;
}
async function assignmentFor(env, user, assignmentId, role) {
  const row = await first(env, [
    'SELECT a.*,c.owner_id AS teacher_id FROM assignments a',
    'JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id',
    'WHERE a.id=? AND (c.owner_id=? OR',
    'EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?))'
  ].join(' '), assignmentId, user.id, user.id);
  if (!row || (role === 'teacher' && row.teacher_id !== user.id) ||
      (role === 'student' && row.teacher_id === user.id))
    fail('FORBIDDEN', 'Assignment access is unavailable.', 403);
  return row;
}
async function currentIntent(env, assignmentId, participantId) {
  return first(env, 'SELECT * FROM submission_intents WHERE assignment_id=? AND participant_id=? AND ' + active,
    assignmentId, participantId);
}
async function selectedWorkflow(env, user, assignmentId, workflowId) {
  const row = await first(env, [
    'SELECT w.* FROM media_workflows w',
    'JOIN media_destination_heads h ON h.destination_key=w.destination_key',
    'AND h.latest_workflow_id=w.id AND h.generation=w.generation',
    "WHERE w.id=? AND w.owner_id=? AND w.assignment_id=? AND w.kind='submission'",
    "AND w.status IN ('reserved','uploading','ready','committed')"
  ].join(' '), workflowId, user.id, assignmentId);
  if (!row) fail('STALE_DESTINATION', 'The selected recording is no longer current.');
  return row;
}
async function attachSelected(env, intentId) {
  const stamp = Date.now();
  const inserted = await batch(env, [
    query(env, [
      'INSERT OR IGNORE INTO submissions',
      '(id,assignment_id,participant_id,asset_id,render_key,created_at,recording_source,timed_playback_json)',
      "SELECT i.id,i.assignment_id,i.participant_id,w.asset_id,'initial',?,up.recording_source,up.evaluation_manifest_json",
      'FROM submission_intents i JOIN media_workflows w ON w.id=i.workflow_id AND w.generation=i.generation',
      'JOIN uploads up ON up.id=w.current_upload_id AND up.asset_id=w.asset_id',
      'JOIN assets v ON v.id=w.asset_id',
      "WHERE i.id=? AND i.status='accepted' AND w.status='committed' AND up.state='attached'",
      'AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id=i.assignment_id AND s.participant_id=i.participant_id)'
    ].join(' '), stamp, intentId),
    // changes() must immediately follow the INSERT so repeated attach is inert.
    query(env, [
      'UPDATE workspace_states SET revision=revision+1 WHERE changes()=1',
      'AND user_id=(SELECT c.owner_id FROM submission_intents i',
      'JOIN assignments a ON a.id=i.assignment_id JOIN units u ON u.id=a.unit_id',
      'JOIN classes c ON c.id=u.class_id WHERE i.id=?)'
    ].join(' '), intentId),
    query(env, [
      "UPDATE submission_intents SET status='attached',asset_id=(",
      'SELECT s.asset_id FROM submissions s WHERE s.id=submission_intents.id),attached_at=?',
      "WHERE id=? AND status='accepted'",
      'AND EXISTS (SELECT 1 FROM submissions s WHERE s.id=submission_intents.id)'
    ].join(' '), stamp, intentId)
  ]);
  return changed(inserted[0]) > 0;
}

export async function finalizeStudentSubmission(env, user, body) {
  const assignmentId = required(body?.assignment_id, 'assignment_id');
  const assignment = await assignmentFor(env, user, assignmentId, 'student');
  const existing = await currentIntent(env, assignmentId, user.id);
  if (existing) {
    if (body.workflow_id && body.workflow_id !== existing.workflow_id)
      fail('FINALIZED', 'A different recording has already been submitted.');
    if (body.request_id && body.request_id !== existing.request_id)
      fail('FINALIZED', 'This assignment is already finalized.');
    await attachSelected(env, existing.id);
    return intentReceipt(env, existing.id);
  }
  const key = destination(assignmentId, user.id);
  const head = await first(env, 'SELECT * FROM media_destination_heads WHERE destination_key=?', key);
  const workflowId = required(body.workflow_id || head?.latest_workflow_id, 'workflow_id');
  const workflow = await selectedWorkflow(env, user, assignmentId, workflowId);
  const request = JSON.parse(workflow.request_json || '{}');
  const attemptId = request.evaluation_attempt_id || null;
  const timed = assignment.extra_time_seconds !== null;
  if (timed !== Boolean(attemptId))
    fail('ATTEMPT_CHANGED', 'Start the timed attempt before recording.');
  const requestId = required(body.request_id || workflowId, 'request_id');
  const stamp = Date.now(), intentId = nowId();
  // This single INSERT is the serialization point for Submit vs retake/replacement.
  // The foundation's active-intent unique index ensures only one wins.
  const result = await batch(env, [
    query(env, [
      'INSERT OR IGNORE INTO submission_intents',
      '(id,assignment_id,participant_id,workflow_id,generation,evaluation_attempt_id,request_id,status,accepted_at)',
      "SELECT ?,w.assignment_id,w.owner_id,w.id,w.generation,?,?,'accepted',?",
      'FROM media_workflows w JOIN media_destination_heads h',
      'ON h.destination_key=w.destination_key AND h.latest_workflow_id=w.id AND h.generation=w.generation',
      'JOIN assignments a ON a.id=w.assignment_id',
      'JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id',
      "WHERE w.id=? AND w.owner_id=? AND w.kind='submission'",
      "AND w.status IN ('reserved','uploading','ready','committed')",
      'AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?)',
      'AND NOT EXISTS(SELECT 1 FROM submission_intents i WHERE i.assignment_id=w.assignment_id',
      'AND i.participant_id=w.owner_id AND ' + active + ')',
      'AND ((a.extra_time_seconds IS NULL AND ? IS NULL) OR',
      '(a.extra_time_seconds IS NOT NULL AND EXISTS(SELECT 1 FROM evaluation_attempts e',
      "WHERE e.id=? AND e.assignment_id=w.assignment_id AND e.participant_id=w.owner_id AND e.status='started')))"
    ].join(' '), intentId, attemptId, requestId, stamp, workflowId, user.id, user.id, attemptId, attemptId),
    query(env, [
      'UPDATE workspace_states SET revision=revision+1 WHERE changes()=1',
      'AND user_id=(SELECT c.owner_id FROM assignments a JOIN units u ON u.id=a.unit_id',
      'JOIN classes c ON c.id=u.class_id WHERE a.id=?)'
    ].join(' '), assignmentId),
    query(env, [
      'UPDATE assignments SET has_submissions=1 WHERE id=?',
      "AND EXISTS(SELECT 1 FROM submission_intents WHERE id=? AND status='accepted')"
    ].join(' '), assignmentId, intentId),
    query(env, [
      "UPDATE evaluation_attempts SET status='submitted',submitted_at=?",
      "WHERE id=? AND assignment_id=? AND participant_id=? AND status='started'",
      "AND EXISTS(SELECT 1 FROM submission_intents WHERE id=? AND status='accepted')"
    ].join(' '), stamp, attemptId, assignmentId, user.id, intentId)
  ]);
  // The SQL unique index protects races even if both callers pass preflight checks.
  const winner = await currentIntent(env, assignmentId, user.id);
  if (!winner || (winner.id !== intentId && (winner.workflow_id !== workflowId ||
      winner.request_id !== requestId)))
    fail('FINALIZED', 'The recording or attempt changed while submitting.');
  // A simultaneous identical Submit may have inserted the same winner first.
  // Return its canonical receipt rather than treating that replay as a conflict.
  await attachSelected(env, winner.id);
  return intentReceipt(env, winner.id);
}

async function intentReceipt(env, id) {
  const intent = await first(env, 'SELECT * FROM submission_intents WHERE id=?', id);
  if (!intent || intent.status === 'invalidated')
    fail('STALE_ATTEMPT', 'The submission was reset.', 409);
  return {intent_id: intent.id, submission_id: intent.id, assignment_id: intent.assignment_id,
    workflow_id: intent.workflow_id, generation: intent.generation,
    asset_id: intent.status === 'attached' ? intent.asset_id : null,
    status: stateText(intent.status), ready: intent.status === 'attached'};
}

export async function commitStudentDraftMedia(env, user, body) {
  const workflowId = required(body?.workflow_id, 'workflow_id');
  const workflow = await first(env, "SELECT * FROM media_workflows WHERE id=? AND owner_id=? AND kind='submission'",
    workflowId, user.id);
  if (!workflow) fail('WORKFLOW_NOT_FOUND', 'Recording not found.', 404);
  const intent = await currentIntent(env, workflow.assignment_id, user.id);
  if (intent && (intent.workflow_id !== workflow.id || intent.generation !== workflow.generation))
    fail('FINALIZED', 'A different recording was finalized.');
  if (!['ready','committed'].includes(workflow.status))
    fail('WORKFLOW_NOT_READY', 'Media bytes are not ready.');
  if (workflow.status === 'ready') {
    const upload = await first(env, [
      'SELECT u.* FROM uploads u JOIN assets a ON a.id=u.asset_id',
      "WHERE u.id=? AND u.state='complete' AND u.asset_id=?"
    ].join(' '), workflow.current_upload_id, workflow.asset_id);
    if (!upload) fail('WORKFLOW_NOT_READY', 'Verified media is not committed.');
    await batch(env, [
      query(env, [
        "UPDATE media_workflows SET status='committed',updated_at=?",
        "WHERE id=? AND owner_id=? AND status='ready' AND generation=? AND asset_id=?",
        'AND EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=media_workflows.destination_key',
        'AND h.latest_workflow_id=media_workflows.id AND h.generation=media_workflows.generation)',
        'AND NOT EXISTS(SELECT 1 FROM submission_intents i WHERE i.assignment_id=media_workflows.assignment_id',
        'AND i.participant_id=media_workflows.owner_id AND ' + active,
        'AND (i.workflow_id<>media_workflows.id OR i.generation<>media_workflows.generation))'
      ].join(' '), Date.now(), workflow.id, user.id, workflow.generation, workflow.asset_id),
      query(env, [
        "UPDATE uploads SET state='attached' WHERE id=? AND state='complete'",
        "AND EXISTS(SELECT 1 FROM media_workflows w WHERE w.id=? AND w.status='committed'",
        'AND w.current_upload_id=uploads.id AND w.asset_id=uploads.asset_id)'
      ].join(' '), upload.id, workflow.id),
      query(env, [
        'UPDATE media_destination_heads SET committed_workflow_id=?,committed_asset_id=?,updated_at=?',
        'WHERE destination_key=? AND latest_workflow_id=? AND generation=?',
        "AND EXISTS(SELECT 1 FROM media_workflows WHERE id=? AND status='committed')"
      ].join(' '), workflow.id, workflow.asset_id, Date.now(), workflow.destination_key,
      workflow.id, workflow.generation, workflow.id)
    ]);
  }
  const committed = await first(env, 'SELECT status,asset_id FROM media_workflows WHERE id=?', workflow.id);
  if (committed?.status !== 'committed' || committed.asset_id !== workflow.asset_id)
    fail('STALE_DESTINATION', 'This upload lost to a newer recording.');
  if (intent) await attachSelected(env, intent.id);
  return {workflow_id: workflow.id, status: 'committed', asset_id: workflow.asset_id,
    attached: Boolean(intent && (await intentReceipt(env, intent.id)).ready)};
}

// The validated student-upload begin path for PR 9. Unlike the old generic
// beginMediaWorkflow, the INSERT and destination-head UPSERT both fence the
// final intent *inside the same atomic D1 transaction*. Caller validates video
// metadata and R2 availability before calling; this method owns allocation.
export async function reserveStudentDraftWorkflow(env, user, body) {
  const assignmentId = required(body?.assignment_id, 'assignment_id');
  const requestId = required(body?.client_request_id, 'client_request_id');
  const assignment = await assignmentFor(env, user, assignmentId, 'student');
  const requestJson = typeof body.request_json === 'string'
    ? body.request_json : JSON.stringify(body.request || {});
  let request;
  try { request = JSON.parse(requestJson); }
  catch { fail('BAD_REQUEST', 'Invalid recording intent.', 400); }
  if (!request || typeof request !== 'object' || Array.isArray(request))
    fail('BAD_REQUEST', 'Invalid recording intent.', 400);
  if (assignment.extra_time_seconds !== null && !request.evaluation_attempt_id)
    fail('ATTEMPT_CHANGED', 'Start a timed attempt first.');
  if (assignment.extra_time_seconds === null && request.evaluation_attempt_id)
    fail('ATTEMPT_CHANGED', 'This assignment is not timed.');
  const prior = await first(env,
    'SELECT * FROM media_workflows WHERE owner_id=? AND client_request_id=?',user.id,requestId);
  if (prior) {
    if (prior.request_fingerprint !== requestJson || prior.assignment_id !== assignmentId)
      fail('IDEMPOTENCY_CONFLICT', 'This recording request ID already belongs to a different recording.');
    return {workflow: prior, created: false};
  }
  const id = nowId(), stamp = Date.now(), key = destination(assignmentId, user.id);
  const noFinal = 'NOT EXISTS(SELECT 1 FROM submission_intents i WHERE i.assignment_id=? AND i.participant_id=? AND ' + active + ')';
  const attempt = request.evaluation_attempt_id || null;
  const statements = [
    query(env, [
      'INSERT OR IGNORE INTO media_workflows',
      '(id,owner_id,client_request_id,kind,assignment_id,destination_key,request_json,request_fingerprint,',
      'status,generation,expected_asset_id,expires_at,created_at,updated_at)',
      "SELECT ?,?,?,'submission',?,?,?,?,'reserved',0,NULL,?,?,?",
      'WHERE ' + noFinal,
      'AND EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id',
      'JOIN class_memberships m ON m.class_id=u.class_id AND m.user_id=? WHERE a.id=?)',
      'AND (? IS NULL OR EXISTS(SELECT 1 FROM evaluation_attempts e',
      "WHERE e.id=? AND e.assignment_id=? AND e.participant_id=? AND e.status='started'))"
    ].join(' '), id,user.id,requestId,assignmentId,key,requestJson,requestJson,
      stamp+30*86400000,stamp,stamp,assignmentId,user.id,user.id,assignmentId,
      attempt,attempt,assignmentId,user.id),
    query(env, [
      'INSERT INTO media_destination_heads(destination_key,generation,latest_workflow_id,updated_at)',
      'SELECT destination_key,1,id,? FROM media_workflows WHERE id=? AND generation=0 AND ' + noFinal,
      'ON CONFLICT(destination_key) DO UPDATE SET generation=generation+1,',
      'latest_workflow_id=excluded.latest_workflow_id,updated_at=excluded.updated_at',
      'WHERE ' + noFinal
    ].join(' '),stamp,id,assignmentId,user.id,assignmentId,user.id),
    query(env, [
      'UPDATE media_workflows SET generation=(SELECT h.generation FROM media_destination_heads h',
      'WHERE h.destination_key=media_workflows.destination_key AND h.latest_workflow_id=media_workflows.id)',
      'WHERE id=? AND generation=0 AND EXISTS(SELECT 1 FROM media_destination_heads h',
      'WHERE h.destination_key=media_workflows.destination_key AND h.latest_workflow_id=media_workflows.id)'
    ].join(' '),id),
    query(env, [
      "UPDATE media_workflows SET status='superseded',updated_at=?",
      "WHERE destination_key=? AND id<>? AND status IN ('reserved','uploading','ready')",
      'AND EXISTS(SELECT 1 FROM media_destination_heads h',
      'WHERE h.destination_key=? AND h.latest_workflow_id=?)'
    ].join(' '),stamp,key,id,key,id),
    query(env, [
      "INSERT OR IGNORE INTO media_workflow_grants(workflow_id,grantee_id,relationship,created_at)",
      "SELECT id,owner_id,'owner',? FROM media_workflows WHERE id=? AND generation>0"
    ].join(' '),stamp,id)
  ];
  await batch(env,statements);
  const row = await first(env,
    'SELECT * FROM media_workflows WHERE owner_id=? AND client_request_id=?',user.id,requestId);
  if (!row || row.generation === 0)
    fail('FINALIZED', 'A final intent or competing recording prevented a new draft.');
  if (row.request_fingerprint !== requestJson)
    fail('IDEMPOTENCY_CONFLICT', 'This request ID belongs to different media.');
  return {workflow: row, created: row.id === id};
}

// Called for a content-bound workflow only after its owner/assignment/attempt
// validations. The PR 9 caller must fence the preceding *begin* mutation too.
export async function registerStudentDraftWorkflow(env, user, body) {
  const workflow = await first(env, "SELECT * FROM media_workflows WHERE id=? AND owner_id=? AND kind='submission'",
    required(body?.workflow_id, 'workflow_id'), user.id);
  if (!workflow) fail('WORKFLOW_NOT_FOUND', 'Recording not found.', 404);
  const assignment = await assignmentFor(env, user, workflow.assignment_id, 'student');
  const intent = await currentIntent(env, assignment.id, user.id);
  if (intent && (intent.workflow_id !== workflow.id || intent.generation !== workflow.generation))
    fail('FINALIZED', 'This assignment already has a final submission.');
  // A draft never has a teacher grant. Do not add that grant on begin.
  await run(env, "DELETE FROM media_workflow_grants WHERE workflow_id=? AND relationship='teacher'", workflow.id);
  const request = JSON.parse(workflow.request_json || '{}');
  if (assignment.extra_time_seconds === null) return {workflow_id: workflow.id, final: Boolean(intent)};
  const attempt = await first(env, [
    'SELECT * FROM evaluation_attempts WHERE id=? AND assignment_id=? AND participant_id=?'
  ].join(' '), request.evaluation_attempt_id || '', assignment.id, user.id);
  if (!attempt || (attempt.status !== 'started' && (!intent || intent.workflow_id !== workflow.id)))
    fail('ATTEMPT_CHANGED', 'The selected timed attempt changed.');
  if (Number(attempt.attempt_count) >= (Number(assignment.max_attempts) || 1))
    return finalizeStudentSubmission(env, user, {assignment_id: assignment.id, workflow_id: workflow.id,
      request_id: 'auto:' + workflow.id});
  return {workflow_id: workflow.id, final: Boolean(intent), attempt_count: attempt.attempt_count};
}

export async function startStudentTimedAttempt(env, user, body) {
  const assignmentId = required(body?.assignment_id, 'assignment_id');
  const requestId = required(body?.request_id, 'request_id');
  const assignment = await assignmentFor(env, user, assignmentId, 'student');
  if (assignment.extra_time_seconds === null || !assignment.video_asset_id)
    fail('NOT_TIMED', 'This is not an available timed assignment.');
  const asset = await first(env, 'SELECT metadata_json FROM assets WHERE id=?', assignment.video_asset_id);
  const duration = Number(JSON.parse(asset?.metadata_json || '{}').duration);
  if (!(duration > 0)) fail('NOT_READY', 'The teacher prompt is not ready.');
  const prior = await first(env, 'SELECT * FROM evaluation_attempts WHERE assignment_id=? AND participant_id=?',
    assignmentId, user.id);
  if (prior?.request_id === requestId) return attemptView(prior, assignment);
  if (await currentIntent(env, assignmentId, user.id))
    fail('FINALIZED', 'Final Submit has forfeited further attempts.');
  const stamp = Date.now(), nextId = nowId(), limit = Number(assignment.max_attempts) || 1;
  if (prior && (Number(prior.attempt_count) >= limit || prior.status !== 'started'))
    fail('ATTEMPTS_EXHAUSTED', 'No timed attempts remain.');
  const claim = 'NOT EXISTS(SELECT 1 FROM submission_intents i WHERE i.assignment_id=? AND i.participant_id=? AND ' + active + ')';
  const statements = prior ? [
    query(env, [
      'UPDATE evaluation_attempts SET id=?,request_id=?,teacher_asset_id=?,teacher_duration=?,extra_time_seconds=?,',
      "status='started',started_at=?,submitted_at=NULL,attempt_count=attempt_count+1",
      'WHERE id=? AND request_id=? AND participant_id=? AND assignment_id=? AND status=\'started\'',
      'AND attempt_count<? AND ' + claim
    ].join(' '), nextId, requestId, assignment.video_asset_id, duration,
    assignment.extra_time_seconds, stamp, prior.id, prior.request_id, user.id, assignmentId, limit, assignmentId, user.id),
    // Correct the owner revision (legacy code incorrectly increments the student's revision).
    query(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND changes()=1',
      assignment.teacher_id)
  ] : [
    query(env, [
      'INSERT OR IGNORE INTO evaluation_attempts',
      '(id,request_id,assignment_id,participant_id,teacher_asset_id,teacher_duration,extra_time_seconds,started_at,attempt_count)',
      'SELECT ?,?,?,?,?,?,?,?,1 WHERE ' + claim
    ].join(' '), nextId, requestId, assignmentId, user.id, assignment.video_asset_id,
      duration, assignment.extra_time_seconds, stamp, assignmentId, user.id)
  ];
  await batch(env, statements);
  const current = await first(env, 'SELECT * FROM evaluation_attempts WHERE assignment_id=? AND participant_id=?',
    assignmentId, user.id);
  if (!current || current.request_id !== requestId)
    fail('ATTEMPT_CHANGED', 'Submit or another retake won the race.');
  // Deliberately keep earlier draft bytes and workflows: cleanup must never
  // enqueue deletion of the winning recording.
  return attemptView(current, assignment);
}
function attemptView(row, assignment) {
  return {id: row.id, request_id: row.request_id, attempt_count: row.attempt_count,
    max_attempts: Number(assignment.max_attempts) || 1, status: row.status,
    teacher_asset_id: row.teacher_asset_id, teacher_duration: row.teacher_duration,
    extra_time_seconds: row.extra_time_seconds, started_at: row.started_at};
}

// Used by begin/destination-head/discard paths in PR 9. These are guarded
// mutations, not a preflight boolean; no competing finalization can bypass them.
export async function supersedeStudentDraftHead(env, user, body) {
  const key = destination(required(body.assignment_id, 'assignment_id'), user.id);
  const id = required(body.workflow_id, 'workflow_id');
  const stamp = Date.now();
  const claim = await run(env, [
    'UPDATE media_destination_heads SET latest_workflow_id=?,generation=generation+1,updated_at=?',
    'WHERE destination_key=? AND NOT EXISTS(SELECT 1 FROM submission_intents i',
    'WHERE i.assignment_id=? AND i.participant_id=? AND ' + active + ')'
  ].join(' '), id, stamp, key, body.assignment_id, user.id);
  if (!changed(claim)) fail('FINALIZED', 'The assignment is finalized or the destination was not reserved.');
  return {workflow_id: id};
}
export async function discardStudentDraftWorkflow(env, user, workflowId) {
  const id = required(workflowId, 'workflow_id');
  const result = await run(env, [
    "UPDATE media_workflows SET status='discarded',updated_at=?",
    "WHERE id=? AND owner_id=? AND kind='submission'",
    "AND status IN ('reserved','uploading','ready','superseded')",
    'AND NOT EXISTS(SELECT 1 FROM submission_intents i WHERE i.assignment_id=media_workflows.assignment_id',
    'AND i.participant_id=media_workflows.owner_id AND ' + active,
    ' )'
  ].join(' '), Date.now(), id, user.id);
  if (!changed(result)) fail('FINALIZED', 'This recording cannot be discarded.');
  // Do not delete media here. Reference-aware cleanup runs separately.
  return {workflow_id: id, status: 'discarded'};
}

export async function resetStudentTimedAttempt(env, teacher, body, options = {}) {
  const assignmentId = required(body?.assignment_id, 'assignment_id');
  const attemptId = required(body?.attempt_id, 'attempt_id');
  const assignment = await assignmentFor(env, teacher, assignmentId, 'teacher');
  const attempt = await first(env, 'SELECT * FROM evaluation_attempts WHERE id=? AND assignment_id=?',
    attemptId, assignmentId);
  if (!attempt) fail('STALE_ATTEMPT', 'The attempt has changed.', 409);
  const key = destination(assignmentId, attempt.participant_id);
  const stamp = Date.now();
  const token = 'reset:' + nowId();
  // A CAS claim fences the *whole* reset, not just the final DELETE. If a
  // retake/Submit wins between preflight and this transaction, no invalidation
  // can touch its recording, intent, workflow or destination head.
  const claim = 'EXISTS(SELECT 1 FROM evaluation_attempts e WHERE e.id=? AND e.request_id=? AND e.assignment_id=? AND e.participant_id=?)';
  const args = [attemptId, token, assignmentId, attempt.participant_id];
  // Review PR 3 supplies its publication-request invalidations; those must
  // be in this SAME D1 batch and include the passed claim fence.
  const publication = typeof options.publicationStatements === 'function'
    ? options.publicationStatements({env, assignmentId, participantId: attempt.participant_id,
      claimSql: claim, claimArgs: args}) : [];
  if (!Array.isArray(publication)) fail('BAD_REQUEST', 'Invalid reset integration.', 400);
  const results = await batch(env, [
    query(env, 'UPDATE evaluation_attempts SET request_id=? WHERE id=? AND assignment_id=? AND participant_id=? AND request_id=?',
      token, attemptId, assignmentId, attempt.participant_id, attempt.request_id),
    query(env, "UPDATE submission_intents SET status='invalidated',asset_id=NULL,attached_at=NULL WHERE assignment_id=? AND participant_id=? AND " + active + ' AND ' + claim,
      assignmentId, attempt.participant_id, ...args),
    query(env, 'DELETE FROM submissions WHERE assignment_id=? AND participant_id=? AND ' + claim,
      assignmentId, attempt.participant_id, ...args),
    query(env, "UPDATE media_workflows SET status='superseded',updated_at=? WHERE destination_key=? AND status IN ('reserved','uploading','ready') AND " + claim,
      stamp, key, ...args),
    query(env, "UPDATE uploads SET state='aborted' WHERE evaluation_attempt_id=? AND state='pending' AND " + claim,
      attemptId, ...args),
    query(env, 'DELETE FROM media_destination_heads WHERE destination_key=? AND ' + claim,
      key, ...args),
    ...publication,
    query(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND ' + claim,
      assignment.teacher_id, ...args),
    query(env, 'DELETE FROM evaluation_attempts WHERE id=? AND assignment_id=? AND participant_id=? AND request_id=?',
      attemptId, assignmentId, attempt.participant_id, token)
  ]);
  if (!changed(results[0])) fail('STALE_ATTEMPT', 'A newer attempt won the reset race.');
  // No asset is queued for deletion: reference-aware cleanup owns object life.
  return {ok: true, participant_id: attempt.participant_id, invalidated_at: stamp};
}

export async function projectFinalSubmissionTiles(env, user, view = 'teaching') {
  const teacher = view === 'teaching';
  const data = await all(env, [
    'SELECT i.id,i.assignment_id,i.participant_id,i.workflow_id,i.generation,i.status,',
    'i.accepted_at,s.asset_id,v.id AS verified_asset_id,s.published,s.in_progress_locked,s.submission_locked,',
    'usr.display_name AS participant_name,a.title AS assignment_title',
    'FROM submission_intents i JOIN assignments a ON a.id=i.assignment_id',
    'JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id',
    'JOIN users usr ON usr.id=i.participant_id',
    'LEFT JOIN submissions s ON s.id=i.id',
    'LEFT JOIN assets v ON v.id=s.asset_id',
    'WHERE i.status IN (\'accepted\',\'attached\') AND ' + (teacher
      ? 'c.owner_id=?' : 'i.participant_id=? AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=i.participant_id)'),
    'ORDER BY i.accepted_at DESC,i.id'
  ].join(' '), user.id);
  return data.map(row => ({
    id: row.id, assignment_id: row.assignment_id, student_id: row.participant_id,
    name: teacher ? row.participant_name : 'Your upload',
    assignment_title: row.assignment_title, workflow_id: row.workflow_id,
    asset_id: row.status === 'attached' && row.verified_asset_id ? row.asset_id : null,
    media_ready: row.status === 'attached' && Boolean(row.asset_id),
    status: row.status === 'attached' ? (row.published ? 'Published' :
      row.in_progress_locked ? 'In progress' : 'Unreviewed') : 'Pending upload',
    published: Boolean(row.published), locked: Boolean(row.submission_locked),
    accepted_at: row.accepted_at
  }));
}

export async function teacherCanPlayFinalMedia(env, teacher, assetId) {
  const row = await first(env, [
    'SELECT 1 FROM submission_intents i',
    'JOIN submissions s ON s.id=i.id AND s.asset_id=? JOIN assets v ON v.id=s.asset_id',
    'JOIN assignments a ON a.id=i.assignment_id',
    'JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id',
    "WHERE i.status='attached' AND c.owner_id=? LIMIT 1"
  ].join(' '), assetId, teacher.id);
  return Boolean(row);
}
