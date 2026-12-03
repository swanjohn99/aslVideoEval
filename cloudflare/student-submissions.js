import {replacementPolicy} from './assignment-replacements.js';
import {sharedContentEnvironment,revisionFence,contentBatch,assertContentStatement} from './shared-content.js';
import {operation} from './assignment-operations.js';
import {databaseClock} from './accepted-bundles.js';
/*
 * Lifecycle v2 student backend (PR 2). This file is deliberately unmounted:
 * PR 9 must route EVERY student begin/complete/commit/discard, timed Start,
 * final Submit, reset, review projection and media grant through these fences.
 * Uses PR 1's real submission_intents/timed_attempt_takes schema unchanged.
 */
import {replacementDestination,replacementNotAllowed,replacementAllowedSQL} from './media-replacement-locks.js';
import {VIDEO_LIFECYCLE_EVENTS,createVideoLifecycleService} from './media-lifecycle-events.js';
import {
  validateLifecycleMutation, validateContentManifest, canonicalLifecycleJson,
  lifecycleRequestFingerprint
} from '../web/lifecycle-contracts.js';

export class StudentSubmissionError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.name = 'StudentSubmissionError';
    this.code = code;
    this.status = status;
  }
}
const fail = (code, message, status) => { throw new StudentSubmissionError(code, message, status); };
const st = (env, sql, ...params) => env.DB.prepare(sql).bind(...params);
const first = (env, sql, ...params) => st(env, sql, ...params).first();
const all = async (env, sql, ...params) => (await st(env, sql, ...params).all()).results;
const run = (env, sql, ...params) => st(env, sql, ...params).run();
const batch = async (env, statements) => env.contentAcceptance
 ? (await contentBatch(env,[revisionFence(env,env.contentAcceptance.id,env.contentAcceptance.revision),...statements])).slice(1)
 : env.DB.batch(statements);
const changes = result => Number(result?.meta?.changes || 0);
const id = () => crypto.randomUUID();
const keyFor = (assignmentId, studentId) => 'submission:' + assignmentId + ':' + studentId;
const requested = value => typeof value === 'string' && value.length > 0 && value.length <= 100;
const requireId = (value, name) => {
  if (!requested(value)) fail('MEDIA_REFERENCE_INVALID', name + ' is required.', 400);
  return value;
};
// Final acceptance is an event, not a student lock. A regular assignment can
// select a newer take until the teacher's first Done/start (or publication).
// All writes still carry their own atomic lock and workflow-generation fences.
async function canReplaceRegularIntent(env, assignment, intent) {
  if (!intent) return true;
  if (await replacementNotAllowed(env,replacementDestination('submission',assignment.id,intent.student_id))) return false;
  if (assignment.extra_time_seconds !== null) return false;
  const blocked=await first(env, [
    "SELECT 1 AS blocked FROM submissions s WHERE s.id=? AND",
    "(s.in_progress_locked=1 OR s.submission_locked=1 OR s.published=1 OR s.evaluated_asset_id IS NOT NULL)",
    "UNION ALL SELECT 1 AS blocked FROM review_publications p",
    "WHERE p.review_kind='submission' AND p.review_id=?",
    "AND p.status IN ('pending','blocked','published') LIMIT 1"
  ].join(' '),intent.id,intent.id);
  return !blocked;
}
const protocol = body => {
  validateLifecycleMutation(body);
  return body;
};
async function assignmentFor(env, actor, assignmentId, role) {
  const row = await first(env, [
    'SELECT a.*,c.owner_id AS teacher_id,c.starts_at AS class_starts_at,c.ends_at AS class_ends_at,u.starts_at AS unit_starts_at FROM assignments a',
    'JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id',
    'WHERE a.id=? AND (c.owner_id=? OR EXISTS(',
    'SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?))'
  ].join(' '), assignmentId, actor.id, actor.id);
  if (!row || (role === 'teacher' && row.teacher_id !== actor.id) ||
      (role === 'student' && row.teacher_id === actor.id))
    fail('FORBIDDEN', 'Assignment access is unavailable.', 403);
  if(role==='student'&&(row.release_at===null||Date.now()<Math.max(Number(row.release_at),Number(row.class_starts_at)||0,Number(row.unit_starts_at)||0)))
    fail('NOT_RELEASED','This assignment has not been released.',404);
  return row;
}
function ensureAccepting(assignment,now=Date.now()){
  if(assignment.closure_locked)fail('SUBMISSION_LOCKED','A prior closure froze this submission.',409);
  const ends=(assignment.content_lifecycle_active?[assignment.closes_at]:[assignment.closes_at,assignment.class_ends_at]).filter(value=>value!=null).map(Number);
  const close=ends.length?Math.min(...ends):null;
  if(close!==null&&close!==undefined&&now>=Number(close))
    fail('ASSIGNMENT_CLOSED','Submissions are closed for this assignment.',409);
}
const intentFor = (env, assignmentId, studentId) =>
  first(env, 'SELECT * FROM submission_intents WHERE assignment_id=? AND student_id=?',
    assignmentId, studentId);
async function workflowFor(env, actor, assignmentId, workflowId, generation) {
  const wf = await first(env, [
    'SELECT w.* FROM media_workflows w JOIN media_destination_heads h',
    'ON h.destination_key=w.destination_key AND h.latest_workflow_id=w.id AND h.generation=w.generation',
    "WHERE w.id=? AND w.owner_id=? AND w.assignment_id=? AND w.kind='submission'",
    'AND w.protocol_version=2',
    "AND w.status IN ('reserved','uploading','ready','committed')"
  ].join(' '), workflowId, actor.id, assignmentId);
  if (!wf || (generation !== undefined && Number(wf.generation) !== generation))
    fail('STALE_DESTINATION', 'The selected recording/generation changed.');
  return wf;
}
function projection(intent) {
  return {intent_id: intent.id, submission_id: intent.id,
    assignment_id: intent.assignment_id, workflow_id: intent.workflow_id,
    workflow_generation: intent.workflow_generation,
    asset_id: intent.status === 'ready' ? intent.selected_asset_id : null,
    status: intent.status, ready: intent.status === 'ready'};
}
const receipt = async (env, intentId) => {
  const intent = await first(env, 'SELECT * FROM submission_intents WHERE id=?', intentId);
  if (!intent) fail('STALE_DESTINATION', 'This submission was reset.');
  return projection(intent);
};
async function lookupOperation(env, actor, requestId, operation, fingerprint) {
  const row = await first(env,
    'SELECT * FROM lifecycle_operations WHERE actor_id=? AND client_request_id=?',
    actor.id, requestId);
  if (!row) return null;
  if (row.operation !== operation || row.canonical_request_sha256 !== fingerprint)
    fail('IDEMPOTENCY_KEY_REUSED', 'The request ID belongs to a different operation.');
  const target = await first(env, 'SELECT id,client_request_id FROM submission_intents WHERE id=?', row.target_id);
  if (!target || target.client_request_id !== requestId)
    fail('STALE_DESTINATION', 'A newer recording replaced the original submission.');
  const ack = JSON.parse(row.acknowledgement_json);
  if (operation === 'student_submit') ack.ready = Boolean(ack.ready);
  return ack;
}
export function attachmentStatements(env, intentId, stamp, workflowId) {
  // Inserts the review and advances readiness in the *same* D1 batch as
  // final Submit if already committed, or as workflow commit otherwise.
  return [
    st(env, [
      'INSERT OR IGNORE INTO submissions',
      '(id,assignment_id,participant_id,asset_id,render_key,created_at,recording_source,timed_playback_json)',
      "SELECT i.id,i.assignment_id,i.student_id,w.asset_id,'initial',?,u.recording_source,u.evaluation_manifest_json",
      'FROM submission_intents i JOIN media_workflows w',
      'ON w.id=i.workflow_id AND w.generation=i.workflow_generation',
      'JOIN uploads u ON u.id=w.current_upload_id AND u.asset_id=w.asset_id',
      'JOIN assets a ON a.id=w.asset_id',
      "WHERE i.id=? AND i.status='pending_media' AND w.status='committed' AND u.state='attached'",
      'AND NOT EXISTS(SELECT 1 FROM submissions s WHERE s.assignment_id=i.assignment_id',
      'AND s.participant_id=i.student_id)'
    ].join(' '), stamp, intentId),
    st(env, [
      'UPDATE workspace_states SET revision=revision+1 WHERE changes()=1',
      'AND user_id=(SELECT c.owner_id FROM submission_intents i',
      'JOIN assignments a ON a.id=i.assignment_id JOIN units u ON u.id=a.unit_id',
      'JOIN classes c ON c.id=u.class_id WHERE i.id=?)'
    ].join(' '), intentId),
    st(env, [
      "UPDATE submission_intents SET status='ready',selected_asset_id=(",
      'SELECT s.asset_id FROM submissions s WHERE s.id=submission_intents.id),updated_at=?',
      "WHERE id=? AND status='pending_media'",
      'AND EXISTS(SELECT 1 FROM submissions s WHERE s.id=submission_intents.id)'
    ].join(' '), stamp, intentId),
    // Both uploads and replacements have the same completion gate. Infer the
    // specific event from the previously accepted start event in D1, not UI.
    createVideoLifecycleService(env).completeStatement({
      workflowId,occurredAt:stamp,
      readySql:[
        'EXISTS(SELECT 1 FROM submission_intents i WHERE i.id=?',
        "AND i.status='ready' AND i.workflow_id=w.id",
        'AND i.workflow_generation=w.generation AND i.selected_asset_id=w.asset_id)'
      ].join(' '),readyArgs:[intentId]
    })
  ];
}


async function replaceRegularStudentSubmission(env, student, body, prior, wf, fingerprint) {
  const stamp=Date.now(), assignmentId=body.assignment_id;
  // Keep the public submission ID stable, but atomically retire the old video
  // and review source. A teacher Done/start wins by fencing the first UPDATE.
  const updated=await batch(env,[
    st(env,[
      'UPDATE submission_intents SET client_request_id=?,workflow_id=?,workflow_generation=?,',
      "timed_attempt_id=NULL,selected_asset_id=NULL,source='manual',status='pending_media',",
      'failure_code=NULL,submitted_at=?,updated_at=?',
      'WHERE id=? AND assignment_id=? AND student_id=? AND client_request_id=?',
      'AND ' + replacementAllowedSQL("'submission:' || submission_intents.assignment_id || ':' || submission_intents.student_id"),
      'AND NOT EXISTS(SELECT 1 FROM submissions s WHERE s.id=submission_intents.id',
      'AND (s.in_progress_locked=1 OR s.submission_locked=1 OR s.published=1 OR s.evaluated_asset_id IS NOT NULL))',
      "AND NOT EXISTS(SELECT 1 FROM review_publications p WHERE p.review_kind='submission'",
      "AND p.review_id=submission_intents.id AND p.status IN ('pending','blocked','published'))",
      'AND EXISTS(SELECT 1 FROM media_workflows w JOIN media_destination_heads h',
      'ON h.destination_key=w.destination_key AND h.latest_workflow_id=w.id AND h.generation=w.generation',
      "WHERE w.id=? AND w.owner_id=? AND w.assignment_id=? AND w.generation=?",
      "AND w.kind='submission' AND w.protocol_version=2",
      "AND w.status IN ('reserved','uploading','ready','committed'))"
    ].join(' '),body.client_request_id,wf.id,wf.generation,stamp,stamp,
      prior.id,assignmentId,student.id,prior.client_request_id,
      wf.id,student.id,assignmentId,wf.generation),
    // Only a successful, fenced intent mutation may emit REPLACEMENT_STARTED.
    createVideoLifecycleService(env).startStatement({
      eventType:VIDEO_LIFECYCLE_EVENTS.REPLACEMENT_STARTED,
      workflowId:wf.id,occurredAt:stamp,supersededAssetId:prior.selected_asset_id||null,
      acceptedSql:[
        'EXISTS(SELECT 1 FROM submission_intents i WHERE i.id=?',
        'AND i.client_request_id=? AND i.workflow_id=w.id',
        "AND i.workflow_generation=w.generation AND i.status IN ('pending_media','ready'))"
      ].join(' '),acceptedArgs:[prior.id,body.client_request_id]
    }),
    // Queue the superseded object in the same transaction as D1 invalidation.
    // The old submission still exists at this point, so its object key is
    // captured before DELETE; canceling a recorder never reaches this path.
    // The deletion worker must recheck *all* references before touching R2.
    st(env, [
      'INSERT OR IGNORE INTO object_deletions(object_key,created_at)',
      'SELECT a.object_key,? FROM submissions s JOIN assets a ON a.id=s.asset_id',
      'WHERE s.id=? AND EXISTS(SELECT 1 FROM submission_intents i',
      'WHERE i.id=s.id AND i.client_request_id=?)'
    ].join(' '),stamp,prior.id,body.client_request_id),
    st(env,'DELETE FROM submissions WHERE id=? AND EXISTS(SELECT 1 FROM submission_intents i WHERE i.id=? AND i.client_request_id=?)',
      prior.id,prior.id,body.client_request_id),
    st(env,"DELETE FROM review_media_bindings WHERE review_kind='submission' AND review_id=? AND EXISTS(SELECT 1 FROM submission_intents i WHERE i.id=? AND i.client_request_id=?)",
      prior.id,prior.id,body.client_request_id),
    st(env,[
      'UPDATE workspace_states SET revision=revision+1 WHERE',
      'user_id=(SELECT c.owner_id FROM assignments a JOIN units u ON u.id=a.unit_id',
      'JOIN classes c ON c.id=u.class_id WHERE a.id=?)',
      'AND EXISTS(SELECT 1 FROM submission_intents i WHERE i.id=? AND i.client_request_id=?)'
    ].join(' '),assignmentId,prior.id,body.client_request_id),
    ...attachmentStatements(env,prior.id,stamp,wf.id),
    st(env,[
      'INSERT OR IGNORE INTO lifecycle_operations',
      '(actor_id,client_request_id,operation,target_kind,target_id,canonical_request_sha256,acknowledgement_json,created_at)',
      "SELECT ?,?,'student_submit','submission_intent',i.id,?,",
      "json_object('intent_id',i.id,'submission_id',i.id,'assignment_id',i.assignment_id,",
      "'workflow_id',i.workflow_id,'workflow_generation',i.workflow_generation,",
      "'asset_id',CASE WHEN i.status='ready' THEN i.selected_asset_id ELSE NULL END,",
      "'status',i.status,'ready',i.status='ready'),?",
      'FROM submission_intents i WHERE i.id=? AND i.client_request_id=?'
    ].join(' '),student.id,body.client_request_id,fingerprint,stamp,prior.id,body.client_request_id)
  ]);
  if(!changes(updated[0]))
    fail('SUBMISSION_LOCKED','The teacher started reviewing or a newer recording won the race.');
  const ack=await lookupOperation(env,student,body.client_request_id,'student_submit',fingerprint);
  if(!ack) fail('SAVE_UNCERTAIN','Unable to confirm the replacement Submit.',503);
  return receipt(env,prior.id);
}

export async function finalizeStudentSubmission(env, student, body, source = 'manual') {
  env=await sharedContentEnvironment(env,student);
  protocol(body);
  const assignmentId = requireId(body.assignment_id, 'assignment_id');
  if (!Number.isSafeInteger(body.workflow_generation) || body.workflow_generation < 1)
    fail('MEDIA_REFERENCE_INVALID', 'A current workflow generation is required.', 400);
  const assignment = await assignmentFor(env, student, assignmentId, 'student');
  if(env.sharedContent)env={...env,contentAcceptance:{id:assignmentId,revision:body.content_revision_id||body.request?.content_revision_id}};
  const fingerprint = await lifecycleRequestFingerprint(body);
  const seen = await lookupOperation(env, student, body.client_request_id, 'student_submit', fingerprint);
  if (seen) return seen;
  const prior = await intentFor(env, assignmentId, student.id);
  if (prior) {
    if (prior.client_request_id === body.client_request_id)
      return receipt(env, prior.id);
    if (!await canReplaceRegularIntent(env,assignment,prior))
      fail('SUBMISSION_LOCKED', 'The teacher has started reviewing or the timed attempt is final.');
  }
  ensureAccepting(assignment);
  const head = await first(env,
    'SELECT * FROM media_destination_heads WHERE destination_key=?',
    keyFor(assignmentId, student.id));
  const workflowId = requireId(body.workflow_id || head?.latest_workflow_id, 'workflow_id');
  const wf = await workflowFor(env, student, assignmentId, workflowId, body.workflow_generation);
  const payload = JSON.parse(wf.request_json || '{}');
  const timed = assignment.extra_time_seconds !== null;
  if (timed !== Boolean(payload.evaluation_attempt_id))
    fail('STALE_DESTINATION', 'The recording does not belong to this attempt.');
  let attemptId = null, takeId = null;
  if (timed) {
    attemptId = payload.evaluation_attempt_id;
    const attempt = await first(env, [
      "SELECT * FROM evaluation_attempts WHERE id=? AND assignment_id=? AND participant_id=? AND status='started'"
    ].join(' '), attemptId, assignmentId, student.id);
    const take = attempt && await first(env, [
      'SELECT * FROM timed_attempt_takes',
      'WHERE evaluation_attempt_id=? AND attempt_number=? AND workflow_id=? AND workflow_generation=?',
      "AND status IN ('recording','completed')"
    ].join(' '), attempt.id, attempt.attempt_count, wf.id, wf.generation);
    if (!attempt || !take || payload.timed_take_id !== take.id)
      fail('STALE_DESTINATION', 'A later timed take owns this submission.');
    takeId = take.id;
  }
  if (prior) return replaceRegularStudentSubmission(env,student,body,prior,wf,fingerprint);
  const stamp = Date.now(), intentId = id();
  // The unique (assignment_id,student_id) constraint serializes Submit. The
  // timed take/attempt predicates serialize it against new-take CAS updates.
  const inserted = await batch(env, [
    st(env, [
      'INSERT OR IGNORE INTO submission_intents',
      '(id,assignment_id,student_id,client_request_id,workflow_id,workflow_generation,',
      'timed_attempt_id,source,status,submitted_at,created_at,updated_at)',
      "SELECT ?,w.assignment_id,w.owner_id,?,w.id,w.generation,?,?,'pending_media',?,?,?",
      'FROM media_workflows w JOIN media_destination_heads h ON h.destination_key=w.destination_key',
      'AND h.latest_workflow_id=w.id AND h.generation=w.generation',
      'JOIN assignments a ON a.id=w.assignment_id',
      'JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id JOIN class_memberships m ON m.class_id=u.class_id AND m.user_id=w.owner_id',
      "WHERE w.id=? AND w.owner_id=? AND w.kind='submission' AND w.protocol_version=2",
      "AND w.status IN ('reserved','uploading','ready','committed')",
      'AND a.release_at IS NOT NULL AND MAX(a.release_at,COALESCE(c.starts_at,0),COALESCE(u.starts_at,0))<=? AND (MIN(COALESCE(a.closes_at,c.ends_at),COALESCE(c.ends_at,a.closes_at)) IS NULL OR MIN(COALESCE(a.closes_at,c.ends_at),COALESCE(c.ends_at,a.closes_at))>?)',
      'AND NOT EXISTS(SELECT 1 FROM submission_intents i WHERE i.assignment_id=w.assignment_id AND i.student_id=w.owner_id)',
      'AND ((a.extra_time_seconds IS NULL AND ? IS NULL) OR',
      '(a.extra_time_seconds IS NOT NULL AND EXISTS(',
      'SELECT 1 FROM evaluation_attempts e JOIN timed_attempt_takes t ON t.evaluation_attempt_id=e.id',
      "WHERE e.id=? AND e.participant_id=w.owner_id AND e.assignment_id=w.assignment_id AND e.status='started'",
      'AND t.id=? AND t.attempt_number=e.attempt_count AND t.workflow_id=w.id',
      "AND t.workflow_generation=w.generation AND t.status IN ('recording','completed'))))"
    ].join(' '), intentId,body.client_request_id,attemptId,source,stamp,stamp,stamp,
    wf.id,student.id,stamp,stamp,attemptId,attemptId,takeId),
    // UPLOAD_STARTED describes the accepted pending submission intent.
    createVideoLifecycleService(env).startStatement({
      eventType:VIDEO_LIFECYCLE_EVENTS.UPLOAD_STARTED,
      workflowId:wf.id,occurredAt:stamp,
      acceptedSql:[
        'EXISTS(SELECT 1 FROM submission_intents i WHERE i.id=?',
        'AND i.client_request_id=? AND i.workflow_id=w.id',
        "AND i.workflow_generation=w.generation AND i.status IN ('pending_media','ready'))"
      ].join(' '),acceptedArgs:[intentId,body.client_request_id]
    }),
    st(env, [
      'UPDATE workspace_states SET revision=revision+1 WHERE changes()=1 AND',
      'user_id=(SELECT c.owner_id FROM assignments a JOIN units u ON u.id=a.unit_id',
      'JOIN classes c ON c.id=u.class_id WHERE a.id=?)'
    ].join(' '), assignmentId),
    st(env, 'UPDATE assignments SET has_submissions=1 WHERE id=? AND EXISTS(SELECT 1 FROM submission_intents WHERE id=?)',
      assignmentId,intentId),
    st(env, [
      "UPDATE evaluation_attempts SET status='submitted',submitted_at=?",
      "WHERE id=? AND participant_id=? AND status='started'",
      'AND EXISTS(SELECT 1 FROM submission_intents WHERE id=?)'
    ].join(' '), stamp,attemptId,student.id,intentId),
    st(env, [
      "UPDATE timed_attempt_takes SET status='submitted'",
      'WHERE id=? AND EXISTS(SELECT 1 FROM submission_intents WHERE id=?)'
    ].join(' '), takeId,intentId),
    ...attachmentStatements(env,intentId,stamp,wf.id),
    st(env, [
      'INSERT OR IGNORE INTO lifecycle_operations',
      '(actor_id,client_request_id,operation,target_kind,target_id,canonical_request_sha256,acknowledgement_json,created_at)',
      "SELECT ?,?,'student_submit','submission_intent',i.id,?,",
      "json_object('intent_id',i.id,'submission_id',i.id,'assignment_id',i.assignment_id,",
      "'workflow_id',i.workflow_id,'workflow_generation',i.workflow_generation,",
      "'asset_id',CASE WHEN i.status='ready' THEN i.selected_asset_id ELSE NULL END,",
      "'status',i.status,'ready',i.status='ready'),?",
      'FROM submission_intents i WHERE i.id=? AND i.client_request_id=?'
    ].join(' '),student.id,body.client_request_id,fingerprint,stamp,intentId,body.client_request_id)
  ]);
  const winner = await intentFor(env, assignmentId,student.id);
  if (!winner || (winner.id !== intentId && (winner.workflow_id !== wf.id ||
      winner.client_request_id !== body.client_request_id)))
    fail('SUBMISSION_FINALIZED', 'A different Submit or retake won the race.');
  // Concurrent identical retries share the original acknowledgement.
  const ack = await lookupOperation(env,student,body.client_request_id,'student_submit',fingerprint);
  if (ack) return ack;
  if (!changes(inserted[0])) fail('SUBMISSION_FINALIZED','Another attempt was accepted.');
  return receipt(env,winner.id);
}

export async function reserveStudentDraftWorkflow(env, student, body) {
  env=await sharedContentEnvironment(env,student);
  protocol(body);
  const assignmentId = requireId(body.assignment_id,'assignment_id');
  const request = body.request;
  if (!request || typeof request !== 'object' || Array.isArray(request))
    fail('MEDIA_REFERENCE_INVALID','A content-bound video request is required.',400);
  const manifest = validateContentManifest(body.content_manifest,{maxSize:2*1024**3});
  if (!Number.isSafeInteger(request.size) || request.size !== manifest.total_size ||
      typeof request.filename !== 'string' || !request.filename ||
      !/^video\/[a-zA-Z0-9.+-]+$/.test(String(request.mime || 'video/mp4')))
    fail('CONTENT_MISMATCH','The video request and manifest do not agree.',422);
  const requestJson = canonicalLifecycleJson({...request,content_manifest:manifest,protocol_version:2});
  const fingerprint = await lifecycleRequestFingerprint({protocol_version:2,
    client_request_id:body.client_request_id,assignment_id:assignmentId,request:requestJson});
  const prior = await first(env,
    'SELECT * FROM media_workflows WHERE owner_id=? AND client_request_id=?',
    student.id,body.client_request_id);
  if (prior) {
    if (prior.request_fingerprint !== fingerprint || prior.assignment_id !== assignmentId)
      fail('IDEMPOTENCY_KEY_REUSED','This recording request ID belongs to different media.');
    return {workflow:prior,created:false};
  }
  const assignment = await assignmentFor(env,student,assignmentId,'student');
  if(env.sharedContent)env={...env,contentAcceptance:{id:assignmentId,revision:body.content_revision_id||body.request?.content_revision_id}};
  const priorIntent=await intentFor(env,assignmentId,student.id);
  if(priorIntent && !await canReplaceRegularIntent(env,assignment,priorIntent))
    fail('SUBMISSION_LOCKED','The teacher has locked this review or the timed attempt is final.');
  ensureAccepting(assignment);
  const attemptId = request.evaluation_attempt_id || null, takeId = request.timed_take_id || null;
  if ((assignment.extra_time_seconds !== null) !== Boolean(attemptId && takeId))
    fail('STALE_DESTINATION','The recording has no current timed take.');
  const wfId = id(), stamp=Date.now(), key=keyFor(assignmentId,student.id);
  // Unlike timed assessments, ordinary recordings may create a newer workflow.
  // A teacher lock/publication still prevents allocating a replacement workflow.
  const noIntent = assignment.extra_time_seconds===null
    ? ["NOT EXISTS(SELECT 1 FROM submissions s WHERE s.assignment_id=? AND s.participant_id=?",
       "AND (s.in_progress_locked=1 OR s.submission_locked=1 OR s.published=1 OR s.evaluated_asset_id IS NOT NULL))",
       "AND NOT EXISTS(SELECT 1 FROM review_publications p JOIN submission_intents i ON i.id=p.review_id",
       "WHERE i.assignment_id=? AND i.student_id=? AND p.review_kind='submission'",
       "AND p.status IN ('pending','blocked','published'))",
       'AND ' + replacementAllowedSQL('?')].join(' ')
    : 'NOT EXISTS(SELECT 1 FROM submission_intents i WHERE i.assignment_id=? AND i.student_id=?) AND ' + replacementAllowedSQL('?');
  const noIntentArgs=assignment.extra_time_seconds===null
    ? [assignmentId,student.id,assignmentId,student.id,key] : [assignmentId,student.id,key];
  await batch(env,[
    st(env,[
      'INSERT OR IGNORE INTO media_workflows',
      '(id,owner_id,client_request_id,kind,assignment_id,destination_key,request_json,request_fingerprint,',
      'status,generation,expected_asset_id,expires_at,created_at,updated_at,protocol_version,content_manifest_json)',
      "SELECT ?,?,?,'submission',?,?,?,?,'reserved',0,NULL,?,?,?,2,?",
      'WHERE '+noIntent,
      'AND EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id',
      'JOIN class_memberships m ON m.class_id=u.class_id AND m.user_id=? WHERE a.id=?',
      'AND a.release_at IS NOT NULL AND MAX(a.release_at,COALESCE(c.starts_at,0),COALESCE(u.starts_at,0))<=? AND (MIN(COALESCE(a.closes_at,c.ends_at),COALESCE(c.ends_at,a.closes_at)) IS NULL OR MIN(COALESCE(a.closes_at,c.ends_at),COALESCE(c.ends_at,a.closes_at))>?))',
      'AND (? IS NULL OR EXISTS(SELECT 1 FROM evaluation_attempts e JOIN timed_attempt_takes t',
      'ON t.evaluation_attempt_id=e.id WHERE e.id=? AND e.assignment_id=? AND e.participant_id=?',
      "AND e.status='started' AND t.id=? AND t.attempt_number=e.attempt_count",
      "AND t.status='recording' AND t.workflow_id IS NULL))"
    ].join(' '),wfId,student.id,body.client_request_id,assignmentId,key,requestJson,fingerprint,
    stamp+30*86400000,stamp,stamp,canonicalLifecycleJson(manifest),
    ...noIntentArgs,student.id,assignmentId,stamp,stamp,attemptId,attemptId,assignmentId,student.id,takeId),
    st(env,[
      'INSERT INTO media_destination_heads(destination_key,generation,latest_workflow_id,updated_at)',
      'SELECT destination_key,1,id,? FROM media_workflows WHERE id=? AND generation=0 AND '+noIntent,
      'ON CONFLICT(destination_key) DO UPDATE SET generation=generation+1,',
      'latest_workflow_id=excluded.latest_workflow_id,updated_at=excluded.updated_at',
      'WHERE '+noIntent
    ].join(' '),stamp,wfId,...noIntentArgs,...noIntentArgs),
    st(env,[
      'UPDATE media_workflows SET generation=(SELECT h.generation FROM media_destination_heads h',
      'WHERE h.destination_key=media_workflows.destination_key AND h.latest_workflow_id=media_workflows.id)',
      'WHERE id=? AND generation=0 AND EXISTS(SELECT 1 FROM media_destination_heads h',
      'WHERE h.destination_key=media_workflows.destination_key AND h.latest_workflow_id=media_workflows.id)'
    ].join(' '),wfId),
    st(env,[
      "UPDATE media_workflows SET status='superseded',updated_at=?",
      "WHERE destination_key=? AND id<>? AND status IN ('reserved','uploading','ready')",
      'AND NOT EXISTS(SELECT 1 FROM submission_intents i WHERE i.workflow_id=media_workflows.id AND i.workflow_generation=media_workflows.generation)',
      'AND NOT EXISTS(SELECT 1 FROM assignment_submission_revisions r WHERE r.workflow_id=media_workflows.id AND r.workflow_generation=media_workflows.generation)',
      'AND EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=? AND h.latest_workflow_id=?)'
    ].join(' '),stamp,key,wfId,key,wfId),
    st(env,[
      'INSERT OR IGNORE INTO media_workflow_grants(workflow_id,grantee_id,relationship,created_at)',
      "SELECT id,owner_id,'owner',? FROM media_workflows WHERE id=? AND generation>0"
    ].join(' '),stamp,wfId),
    // A successful UPLOAD_STARTED also permanently freezes the teacher's
    // instructional video for this assignment. The workflow generation is
    // assigned above in this same D1 batch: a rejected or stale reservation
    // cannot set the lock. No R2 transfer or final Submit is required.
    createVideoLifecycleService(env).lockStatement({
      destinationKey:replacementDestination('assignment',assignmentId),
      lockedAt:stamp,triggerKind:'student_upload_started',triggeredBy:student.id,
      acceptedSql:[
        'EXISTS(SELECT 1 FROM media_workflows w WHERE w.id=?',
        "AND w.kind='submission' AND w.assignment_id=? AND w.owner_id=?",
        'AND w.generation>0 AND EXISTS(SELECT 1 FROM media_destination_heads h',
        'WHERE h.destination_key=w.destination_key AND h.latest_workflow_id=w.id',
        'AND h.generation=w.generation))'
      ].join(' '),acceptedArgs:[wfId,assignmentId,student.id]
    })
  ]);
  const workflow = await first(env,
    'SELECT * FROM media_workflows WHERE owner_id=? AND client_request_id=?',
    student.id,body.client_request_id);
  if (!workflow || workflow.generation===0) {
    if (await replacementNotAllowed(env,key))
      fail('REPLACEMENT_NOT_ALLOWED','The destination is locked.');
    fail('SUBMISSION_FINALIZED','The assignment or take is finalized.');
  }
  if (workflow.request_fingerprint!==fingerprint)
    fail('IDEMPOTENCY_KEY_REUSED','This request ID belongs to different media.');
  return {workflow,created:workflow.id===wfId};
}

export async function registerStudentDraftWorkflow(env, student, body) {
  env=await sharedContentEnvironment(env,student);
  const wfId=requireId(body?.workflow_id,'workflow_id');
  const wf=await first(env,
    "SELECT * FROM media_workflows WHERE id=? AND owner_id=? AND kind='submission' AND protocol_version=2",
    wfId,student.id);
  if(!wf) fail('STALE_DESTINATION','Recording is unavailable.');
  const intent=await intentFor(env,wf.assignment_id,student.id);
  // An accepted final intent is durable even after the deadline or teacher lock.
  if(intent && intent.workflow_id===wf.id && intent.workflow_generation===wf.generation)
    return projection(intent);
  const assignment=await assignmentFor(env,student,wf.assignment_id,'student');
  if(intent) {
    if(!await canReplaceRegularIntent(env,assignment,intent))
      fail('SUBMISSION_LOCKED','The teacher has locked this review or the timed attempt is final.');
  }
  ensureAccepting(assignment);
  await workflowFor(env,student,assignment.id,wf.id,wf.generation);
  // Defense in depth for workflows migrated from legacy grants.
  await run(env, "DELETE FROM media_workflow_grants WHERE workflow_id=? AND relationship='teacher'",wf.id);
  if(assignment.extra_time_seconds===null) return {workflow_id:wf.id,final:false};
  const payload=JSON.parse(wf.request_json||'{}');
  const attempt=await first(env,
    "SELECT * FROM evaluation_attempts WHERE id=? AND assignment_id=? AND participant_id=? AND status='started'",
    payload.evaluation_attempt_id||'',assignment.id,student.id);
  const take=attempt && await first(env,
    "SELECT * FROM timed_attempt_takes WHERE id=? AND evaluation_attempt_id=? AND attempt_number=? AND status IN ('recording','completed')",
    payload.timed_take_id||'',attempt.id,attempt.attempt_count);
  if(!take) fail('STALE_DESTINATION','The current timed take changed.');
  // A recording may be registered again after a lost response. Fence both the
  // claim and the read-only replay against the current attempt and destination.
  const authority=[
    "EXISTS(SELECT 1 FROM evaluation_attempts e WHERE e.id=timed_attempt_takes.evaluation_attempt_id AND e.attempt_count=timed_attempt_takes.attempt_number AND e.participant_id=? AND e.assignment_id=? AND e.status='started')",
    "AND EXISTS(SELECT 1 FROM media_workflows w JOIN media_destination_heads h ON h.destination_key=w.destination_key AND h.latest_workflow_id=w.id AND h.generation=w.generation WHERE w.id=? AND w.generation=? AND w.owner_id=? AND w.status IN ('reserved','uploading','ready','committed'))",
    'AND NOT EXISTS(SELECT 1 FROM submission_intents WHERE assignment_id=? AND student_id=?)'
  ].join(' ');
  const authorityArgs=[student.id,assignment.id,wf.id,wf.generation,student.id,assignment.id,student.id];
  const claimed=await run(env,[
    'UPDATE timed_attempt_takes SET workflow_id=?,workflow_generation=?',
    'WHERE id=? AND evaluation_attempt_id=? AND attempt_number=?',
    "AND status='recording' AND (workflow_id IS NULL OR workflow_id=?)",
    'AND (workflow_id IS NOT ? OR workflow_generation IS NOT ?) AND '+authority
  ].join(' '),wf.id,wf.generation,take.id,attempt.id,attempt.attempt_count,wf.id,wf.id,wf.generation,...authorityArgs);
  if(!changes(claimed)){
    const same=await first(env,"SELECT 1 FROM timed_attempt_takes WHERE id=? AND workflow_id=? AND workflow_generation=? AND status IN ('recording','completed') AND "+authority,take.id,wf.id,wf.generation,...authorityArgs);
    if(!same){
      const accepted=await intentFor(env,assignment.id,student.id);
      if(accepted?.workflow_id===wf.id && accepted.workflow_generation===wf.generation)return projection(accepted);
      fail('STALE_DESTINATION','A different recording won this timed take.');
    }
  }
  if(Number(attempt.attempt_count)>=(Number(assignment.max_attempts)||1))
    return finalizeStudentSubmission(env,student,{
      protocol_version:2,client_request_id:'auto:'+wf.id,assignment_id:assignment.id,...(env.sharedContent?{content_revision_id:payload.content_revision_id}:{}),
      workflow_id:wf.id,workflow_generation:wf.generation
    },'last_attempt');
  return {workflow_id:wf.id,final:false,attempt_count:attempt.attempt_count,take_id:take.id};
}

export async function commitStudentDraftMedia(env, student, body) {
  env=await sharedContentEnvironment(env,student);
  const wfId=requireId(body?.workflow_id,'workflow_id');
  const wf=await first(env,
    "SELECT * FROM media_workflows WHERE id=? AND owner_id=? AND kind='submission' AND protocol_version=2",
    wfId,student.id);
  if(!wf) fail('STALE_DESTINATION','Recording unavailable.');
  const intent=await intentFor(env,wf.assignment_id,student.id);
  const matchingIntent=!!(intent && intent.workflow_id===wf.id && intent.workflow_generation===wf.generation);
  const acceptedRevision=await first(env,'SELECT 1 FROM assignment_submission_revisions WHERE workflow_id=? AND workflow_generation=? AND student_id=?',wf.id,wf.generation,student.id);
  // Accepted media finishes against its selected generation, independently of
  // current publication or participation dates. Drafts still require access.
  const assignment=matchingIntent||acceptedRevision ? await first(env.contentSystemEnv||env,'SELECT * FROM assignments WHERE id=?',wf.assignment_id) : await assignmentFor(env,student,wf.assignment_id,'student');
  if(intent && !matchingIntent && !acceptedRevision && !await canReplaceRegularIntent(env,assignment,intent))
    fail('SUBMISSION_LOCKED','The teacher has locked the prior submission.');
  if (wf.status==='superseded' || wf.status==='discarded' || wf.status==='expired')
    fail('STALE_DESTINATION','The recording is no longer valid.');
  if(!['ready','committed'].includes(wf.status))
    fail('MEDIA_NOT_READY','Verified media is not ready.');
  const upload=await first(env,[
    'SELECT u.* FROM uploads u JOIN assets a ON a.id=u.asset_id',
    'WHERE u.id=? AND u.asset_id=? AND u.state IN (\'complete\',\'attached\')'
  ].join(' '),wf.current_upload_id,wf.asset_id);
  if(!upload) fail('MEDIA_NOT_READY','Verified media is unavailable.');
  const stamp=Date.now(),headArgs=[wf.destination_key,wf.id,wf.generation];
  const allowed=[
    'EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=?',
    'AND h.latest_workflow_id=? AND h.generation=?) OR EXISTS(SELECT 1 FROM submission_intents i WHERE i.workflow_id=media_workflows.id AND i.workflow_generation=media_workflows.generation) OR EXISTS(SELECT 1 FROM assignment_submission_revisions r WHERE r.workflow_id=media_workflows.id AND r.workflow_generation=media_workflows.generation)'
  ].join(' ');
  const noOther=assignment.extra_time_seconds===null||acceptedRevision ? '1=1' :
    'NOT EXISTS(SELECT 1 FROM submission_intents i WHERE i.assignment_id=? AND i.student_id=? AND (i.workflow_id<>? OR i.workflow_generation<>?))';
  const noOtherArgs=assignment.extra_time_seconds===null||acceptedRevision?[]:[wf.assignment_id,student.id,wf.id,wf.generation];
  const list=[
    st(env,[
      "UPDATE media_workflows SET status='committed',updated_at=?",
      "WHERE id=? AND owner_id=? AND status='ready' AND asset_id=? AND generation=? AND current_upload_id=?",
      'AND ('+allowed+') AND '+noOther
    ].join(' '),stamp,wf.id,student.id,wf.asset_id,wf.generation,wf.current_upload_id,...headArgs,...noOtherArgs),
    st(env,[
      "UPDATE uploads SET state='attached' WHERE id=? AND state='complete'",
      "AND EXISTS(SELECT 1 FROM media_workflows w WHERE w.id=? AND w.status='committed'",
      'AND w.current_upload_id=uploads.id AND w.asset_id=uploads.asset_id)'
    ].join(' '),wf.current_upload_id,wf.id),
    st(env,[
      'UPDATE media_destination_heads SET committed_workflow_id=?,committed_asset_id=?,updated_at=?',
      'WHERE destination_key=? AND latest_workflow_id=? AND generation=?',
      "AND EXISTS(SELECT 1 FROM media_workflows WHERE id=? AND status='committed')",
      'AND (committed_workflow_id IS NOT ? OR committed_asset_id IS NOT ?)'
    ].join(' '),wf.id,wf.asset_id,stamp,...headArgs,wf.id,wf.id,wf.asset_id),
    st(env,[
      "UPDATE timed_attempt_takes SET recording_asset_id=?,completed_at=?,",
      "status=CASE WHEN EXISTS(SELECT 1 FROM submission_intents i WHERE i.workflow_id=?",
      ") THEN 'submitted' ELSE 'completed' END",
      "WHERE workflow_id=? AND workflow_generation=? AND status IN ('recording','submitted')",
      "AND (recording_asset_id IS NOT ? OR completed_at IS NULL OR status IS NOT CASE WHEN EXISTS(SELECT 1 FROM submission_intents i WHERE i.workflow_id=?) THEN 'submitted' ELSE 'completed' END)",
      "AND EXISTS(SELECT 1 FROM media_workflows WHERE id=? AND owner_id=? AND generation=? AND asset_id=? AND current_upload_id=? AND status='committed' AND ("+allowed+") AND "+noOther+")"
    ].join(' '),wf.asset_id,stamp,wf.id,wf.id,wf.generation,wf.asset_id,wf.id,
      wf.id,student.id,wf.generation,wf.asset_id,wf.current_upload_id,...headArgs,...noOtherArgs)
  ];
  if(matchingIntent) list.push(...attachmentStatements(env,intent.id,stamp,wf.id));
  await batch(env,list);
  const current=await first(env,'SELECT status,asset_id FROM media_workflows WHERE id=?',wf.id);
  if(current?.status!=='committed' || current.asset_id!==wf.asset_id)
    fail('STALE_DESTINATION','This upload lost to another recording or reset.');
  return {workflow_id:wf.id,status:'committed',asset_id:wf.asset_id,
    attached:Boolean(matchingIntent && (await receipt(env,intent.id)).ready)};
}

export async function discardStudentDraftWorkflow(env, student, wfId) {
  const result=await run(env,[
    "UPDATE media_workflows SET status='discarded',updated_at=?",
    "WHERE id=? AND owner_id=? AND kind='submission'",
    "AND status IN ('reserved','uploading','ready','superseded')",
    'AND NOT EXISTS(SELECT 1 FROM submission_intents i',
    'WHERE i.workflow_id=media_workflows.id AND i.workflow_generation=media_workflows.generation)',
    'AND NOT EXISTS(SELECT 1 FROM assignment_submission_revisions r WHERE r.workflow_id=media_workflows.id AND r.workflow_generation=media_workflows.generation)'
  ].join(' '),Date.now(),requireId(wfId,'workflow_id'),student.id);
  if(!changes(result)) fail('SUBMISSION_FINALIZED','This recording cannot be discarded.');
  // R2 deletion is deferred to reference-aware cleanup, never a losing retake.
  return {workflow_id:wfId,status:'discarded'};
}
export async function startStudentTimedAttempt(env,student,body) {
  env=await sharedContentEnvironment(env,student);
  protocol(body);
  const assignmentId=requireId(body.assignment_id,'assignment_id');
  const assignment=await assignmentFor(env,student,assignmentId,'student');
  if(env.sharedContent)env={...env,contentAcceptance:{id:assignmentId,revision:body.content_revision_id||body.request?.content_revision_id}};
  ensureAccepting(assignment);
  if(assignment.extra_time_seconds===null || !assignment.video_asset_id)
    fail('NOT_TIMED','This assignment is not a timed evaluation.');
  const asset=await first(env,'SELECT metadata_json FROM assets WHERE id=?',assignment.video_asset_id);
  const duration=Number(JSON.parse(asset?.metadata_json||'{}').duration);
  if(!(duration>0)) fail('MEDIA_NOT_READY','Teacher prompt video is not ready.');
  const prior=await first(env,
    'SELECT * FROM evaluation_attempts WHERE assignment_id=? AND participant_id=?',
    assignmentId,student.id);
  if(prior?.request_id===body.client_request_id)
    return takeReceipt(env,prior,assignment);
  if(await intentFor(env,assignmentId,student.id))
    fail('SUBMISSION_FINALIZED','Final Submit forfeited the remaining attempts.');
  const limit=Number(assignment.max_attempts)||1;
  if(prior && (Number(prior.attempt_count)>=limit || prior.status!=='started'))
    fail('ATTEMPTS_EXHAUSTED','No attempts remain.');
  const stamp=Date.now(),evalId=prior?.id||id(),takeId=id();
  const noFinal='NOT EXISTS(SELECT 1 FROM submission_intents WHERE assignment_id=? AND student_id=?)';
  const writes=prior?[
    st(env,[
      'UPDATE evaluation_attempts SET request_id=?,teacher_asset_id=?,teacher_duration=?,extra_time_seconds=?,',
      "status='started',started_at=?,submitted_at=NULL,attempt_count=attempt_count+1",
      "WHERE id=? AND request_id=? AND participant_id=? AND assignment_id=? AND status='started'",
      'AND attempt_count<? AND '+noFinal
    ].join(' '),body.client_request_id,assignment.video_asset_id,duration,assignment.extra_time_seconds,
      stamp,prior.id,prior.request_id,student.id,assignmentId,limit,assignmentId,student.id),
    // Fix legacy bug: refresh teacher workspace, not student workspace.
    st(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND changes()=1',
      assignment.teacher_id)
  ]:[
    st(env,[
      'INSERT OR IGNORE INTO evaluation_attempts',
      '(id,request_id,assignment_id,participant_id,teacher_asset_id,teacher_duration,extra_time_seconds,started_at,attempt_count)',
      'SELECT ?,?,?,?,?,?,?,?,1 WHERE '+noFinal
    ].join(' '),evalId,body.client_request_id,assignmentId,student.id,
      assignment.video_asset_id,duration,assignment.extra_time_seconds,stamp,assignmentId,student.id)
  ];
  writes.push(
    st(env,[
      'INSERT OR IGNORE INTO timed_attempt_takes',
      '(id,evaluation_attempt_id,attempt_number,teacher_asset_id,status,started_at)',
      "SELECT ?,e.id,e.attempt_count,e.teacher_asset_id,'recording',e.started_at",
      'FROM evaluation_attempts e WHERE e.id=? AND e.request_id=? AND e.participant_id=?',
      "AND e.status='started' AND "+noFinal
    ].join(' '),takeId,evalId,body.client_request_id,student.id,assignmentId,student.id),
    st(env,[
      "UPDATE timed_attempt_takes SET status='abandoned' WHERE evaluation_attempt_id=?",
      "AND status='recording' AND attempt_number < (SELECT attempt_count FROM evaluation_attempts WHERE id=?)",
      'AND '+noFinal
    ].join(' '),evalId,evalId,assignmentId,student.id)
  );
  await batch(env,writes);
  const current=await first(env,'SELECT * FROM evaluation_attempts WHERE assignment_id=? AND participant_id=?',
    assignmentId,student.id);
  if(!current || current.request_id!==body.client_request_id)
    fail('STALE_DESTINATION','Submit or a different retake won the race.');
  return takeReceipt(env,current,assignment);
}
async function takeReceipt(env,attempt,assignment) {
  const take=await first(env,
    'SELECT * FROM timed_attempt_takes WHERE evaluation_attempt_id=? AND attempt_number=?',
    attempt.id,attempt.attempt_count);
  return {id:attempt.id,take_id:take?.id||null,request_id:attempt.request_id,
    attempt_count:attempt.attempt_count,max_attempts:Number(assignment.max_attempts)||1,
    status:attempt.status,teacher_asset_id:attempt.teacher_asset_id,
    teacher_duration:attempt.teacher_duration,extra_time_seconds:attempt.extra_time_seconds,
    started_at:attempt.started_at};
}

export async function resetStudentTimedAttempt(env,teacher,body) {
  env=await sharedContentEnvironment(env,teacher);
  const assignmentId=requireId(body?.assignment_id,'assignment_id');
  const evalId=requireId(body?.attempt_id,'attempt_id');
  const resetOp=env.contentLifecycle?await operation(env,teacher,body,'timed_reset',assignmentId):null;
  if(resetOp?.replay)return resetOp.replay;
  const assignment=await assignmentFor(env,teacher,assignmentId,'teacher');
  const attempt=await first(env,
    'SELECT * FROM evaluation_attempts WHERE id=? AND assignment_id=?',evalId,assignmentId);
  if(!attempt) fail('STALE_DESTINATION','The attempt no longer exists.');
  if(env.contentLifecycle&&(await first(env,`SELECT 1 FROM assignments WHERE id=? AND closes_at<=${databaseClock}
    UNION ALL SELECT 1 FROM assignment_frozen_submissions WHERE assignment_id=? AND student_id=?
    UNION ALL SELECT 1 FROM media_replacement_locks WHERE destination_key=?`,assignmentId,assignmentId,attempt.participant_id,keyFor(assignmentId,attempt.participant_id))))
    fail('VERSIONED_REPLACEMENT_REQUIRED','This response is frozen or permanently evaluated. Create a versioned replacement assignment instead of resetting it.');
  if((await replacementPolicy(env,assignmentId,attempt.participant_id))?.history_only)fail('ASSIGNMENT_REPLACED','Historical attempts cannot be reset.');
  const token='reset:'+id(),stamp=Date.now();
  const claim='EXISTS(SELECT 1 FROM evaluation_attempts e WHERE e.id=? AND e.request_id=? AND e.assignment_id=? AND e.participant_id=?)';
  const args=[evalId,token,assignmentId,attempt.participant_id];
  const pair=[assignmentId,attempt.participant_id];
  const key=keyFor(...pair);
  const ops=[
    st(env,'UPDATE evaluation_attempts SET request_id=? WHERE id=? AND assignment_id=? AND participant_id=? AND request_id=?',
      token,evalId,assignmentId,attempt.participant_id,attempt.request_id),
    // Block publications before removing source review; preserve published audit.
    st(env,[
      "UPDATE review_publications SET status='cancelled',cancelled_at=?,updated_at=?",
      "WHERE review_kind='submission' AND status IN ('pending','blocked')",
      'AND review_id IN (SELECT id FROM submission_intents WHERE assignment_id=? AND student_id=?)',
      'AND '+claim
    ].join(' '),stamp,stamp,...pair,...args),
    st(env,[
      "DELETE FROM review_media_bindings WHERE review_kind='submission'",
      'AND review_id IN (SELECT id FROM submission_intents WHERE assignment_id=? AND student_id=?)',
      'AND '+claim
    ].join(' '),...pair,...args),
    st(env,'DELETE FROM submissions WHERE assignment_id=? AND participant_id=? AND '+claim,...pair,...args),
    st(env,'DELETE FROM submission_intents WHERE assignment_id=? AND student_id=? AND '+claim,...pair,...args),
    st(env,[
      "UPDATE media_workflows SET status='superseded',updated_at=?",
      "WHERE destination_key=? AND status IN ('reserved','uploading','ready','committed') AND NOT EXISTS(SELECT 1 FROM assignment_submission_revisions r WHERE r.workflow_id=media_workflows.id AND r.workflow_generation=media_workflows.generation) AND "+claim
    ].join(' '),stamp,key,...args),
    st(env,[
      "UPDATE uploads SET state='aborted' WHERE assignment_id=? AND owner_id=?",
      "AND state='pending' AND kind='submission' AND NOT EXISTS(SELECT 1 FROM media_workflows w JOIN assignment_submission_revisions r ON r.workflow_id=w.id AND r.workflow_generation=w.generation WHERE w.current_upload_id=uploads.id) AND "+claim
    ].join(' '),...pair,...args),
    st(env,'DELETE FROM media_destination_heads WHERE destination_key=? AND '+claim,key,...args),
    st(env,'DELETE FROM timed_attempt_takes WHERE evaluation_attempt_id=? AND '+claim,evalId,...args),
    st(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND '+claim,
      assignment.teacher_id,...args),
    st(env,'DELETE FROM evaluation_attempts WHERE id=? AND assignment_id=? AND participant_id=? AND request_id=?',
      evalId,assignmentId,attempt.participant_id,token)
  ];
  if(resetOp){
    const generation=attempt.acceptance_generation;
    const takes=await all(env,'SELECT * FROM timed_attempt_takes WHERE evaluation_attempt_id=?',evalId);
    const intent=await intentFor(env,assignmentId,attempt.participant_id);
    const review=intent?await first(env,'SELECT * FROM submissions WHERE id=?',intent.id):null;
    // Fence the live attempt and acceptance head before archiving/removing it.
    const snapshotGuards=[
      assertContentStatement(env,'EXISTS(SELECT 1 FROM evaluation_attempts WHERE id=? AND status=? AND submitted_at IS ? AND attempt_count=?)',[evalId,attempt.status,attempt.submitted_at,attempt.attempt_count]),
      assertContentStatement(env,'(SELECT id FROM submission_intents WHERE assignment_id=? AND student_id=?) IS ? AND (SELECT status FROM submission_intents WHERE assignment_id=? AND student_id=?) IS ?',[...pair,intent?.id??null,...pair,intent?.status??null]),
      assertContentStatement(env,'(SELECT COUNT(*) FROM timed_attempt_takes WHERE evaluation_attempt_id=?)=?',[evalId,takes.length]),
      ...takes.map(take=>assertContentStatement(env,'EXISTS(SELECT 1 FROM timed_attempt_takes WHERE id=? AND status=? AND workflow_id IS ? AND workflow_generation IS ? AND recording_asset_id IS ? AND completed_at IS ?)',[take.id,take.status,take.workflow_id,take.workflow_generation,take.recording_asset_id,take.completed_at]))
    ];
    ops.splice(1,0,assertContentStatement(env,claim,args),...snapshotGuards,
      st(env,`INSERT INTO assignment_timed_reset_history(id,assignment_id,student_id,generation,teacher_id,reset_at,attempt_json,takes_json,intent_json,review_json)
        VALUES(?,?,?,?,?,${databaseClock},?,?,?,?)`,id(),...pair,generation,teacher.id,JSON.stringify(attempt),JSON.stringify(takes),intent?JSON.stringify(intent):null,review?JSON.stringify(review):null),
      st(env,`INSERT INTO assignment_acceptance_generations VALUES(?,?,?) ON CONFLICT(assignment_id,student_id) DO UPDATE SET generation=excluded.generation`,...pair,generation+1),
      st(env,'DELETE FROM assignment_submission_heads WHERE assignment_id=? AND student_id=?',...pair));
    return resetOp.commit(ops,{ok:true,participant_id:attempt.participant_id,generation:generation+1,invalidated_at:stamp});
  }
  const results=await batch(env,ops);
  if(!changes(results[0])) fail('STALE_DESTINATION','A later retake won the reset race.');
  // Never queue deletion of source assets here. R2 cleanup respects references.
  return {ok:true,participant_id:attempt.participant_id,invalidated_at:stamp};
}

export async function projectFinalSubmissionTiles(env,actor,view='teaching') {
  env=await sharedContentEnvironment(env,actor);
  const teacher=view==='teaching';
  const rows=await all(env,[
    'SELECT i.*,s.id AS review_id,s.published,s.in_progress_locked,s.submission_locked,',
    'v.id AS verified_asset_id,usr.display_name AS participant_name,a.title AS assignment_title',
    'FROM submission_intents i JOIN assignments a ON a.id=i.assignment_id',
    'JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id',
    'JOIN users usr ON usr.id=i.student_id',
    'LEFT JOIN submissions s ON s.id=i.id',
    'LEFT JOIN assets v ON v.id=i.selected_asset_id AND v.id=s.asset_id',
    'WHERE a.archived_at IS NULL AND '+(teacher?'c.owner_id=?':
      'i.student_id=? AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=i.student_id)'),
    'ORDER BY i.submitted_at DESC,i.id'
  ].join(' '),actor.id);
  return rows.map(row=>({
    id:row.id,assignment_id:row.assignment_id,student_id:row.student_id,
    name:teacher?row.participant_name:'Your upload',
    assignment_title:row.assignment_title,workflow_id:row.workflow_id,
    asset_id:row.status==='ready'&&row.verified_asset_id?row.selected_asset_id:null,
    media_ready:row.status==='ready'&&Boolean(row.verified_asset_id),
    status:row.status==='ready'?(row.published?'Published':row.in_progress_locked?'In progress':'Unreviewed')
      :row.status==='media_failed'?'Submitted · video unavailable':'Submitted · video synchronizing',
    published:Boolean(row.published),locked:Boolean(row.submission_locked||row.in_progress_locked),
    submission_locked:Boolean(row.submission_locked),
    in_progress_locked:Boolean(row.in_progress_locked),submitted_at:row.submitted_at
  }));
}
export async function teacherCanPlayFinalMedia(env,teacher,assetId) {
  env=await sharedContentEnvironment(env,teacher);
  return Boolean(await first(env,[
    'SELECT 1 FROM submission_intents i',
    "JOIN submissions s ON s.id=i.id AND s.asset_id=? AND i.status='ready'",
    'JOIN assets v ON v.id=s.asset_id',
    'JOIN assignments a ON a.id=i.assignment_id JOIN units u ON u.id=a.unit_id',
    'JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND a.archived_at IS NULL LIMIT 1'
  ].join(' '),assetId,teacher.id));
}
