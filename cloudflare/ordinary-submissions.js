import {operation,statement as st,conflict} from './assignment-operations.js';
import {assertContentStatement,revisionFence} from './shared-content.js';
import {attachmentStatements} from './student-submissions.js';
import {createVideoLifecycleService,VIDEO_LIFECYCLE_EVENTS} from './media-lifecycle-events.js';
import {validateOrdinarySubmission} from '../web/ordinary-submission-contract.js';

const first=(env,sql,...args)=>st(env,sql,...args).first();
const clock="CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)";
export async function ordinarySubmissionActive(env){
  if(!await first(env,"SELECT 1 FROM sqlite_master WHERE name='ordinary_submission_policy'"))return false;
  return !!(await first(env,'SELECT o.active FROM ordinary_submission_policy o JOIN content_lifecycle_policy c ON c.singleton=o.singleton WHERE o.singleton=1 AND c.active=1'))?.active;
}
export async function ordinarySubmissionProjection(env,user,assignmentId){
  return first(env,`SELECT r.*,w.status AS media_status,w.asset_id AS resolved_asset_id
    FROM assignment_submission_heads h JOIN assignment_submission_revisions r
    ON r.assignment_id=h.assignment_id AND r.student_id=h.student_id AND r.generation=h.generation AND r.revision=h.revision
    LEFT JOIN media_workflows w ON w.id=r.workflow_id AND w.generation=r.workflow_generation
    WHERE h.assignment_id=? AND h.student_id=?`,assignmentId,user.id);
}

// Everything, including the receipt and trusted timestamp, commits in one D1
// batch. In particular this never calls the independent component endpoints.
export async function submitOrdinaryAssignment(env,user,body){
  validateOrdinarySubmission(body);
  const op=await operation(env,user,body,'ordinary_submit',body.assignment_id);
  if(op.replay)return op.replay; // Receipts survive newer heads, closure and reset.
  const a=await env.DB.prepare('SELECT * FROM assignments WHERE id=?').bind(body.assignment_id).first();
  if(!a)conflict('Assignment unavailable.','FORBIDDEN',403);
  if(a.extra_time_seconds!==null||a.quiz_set_id!=null)conflict('Use the timed or quiz completion flow.','INVALID_REQUEST',400);
  if(a.text_response_required&&!body.text?.trim()||a.video_response_required&&!body.video)
    conflict('Complete every required response before submitting.','MISSING_REQUIRED_RESPONSE');
  const assignment=body.assignment_id,student=user.id;
  const prior=await first(env,'SELECT * FROM submission_intents WHERE assignment_id=? AND student_id=?',assignment,student);
  const wf=body.video&&await first(env,"SELECT * FROM media_workflows WHERE id=? AND generation=? AND assignment_id=? AND owner_id=? AND kind='submission' AND protocol_version=2 AND status IN ('reserved','uploading','ready','committed')",body.video.workflow_id,body.video.workflow_generation,assignment,student);
  if(body.video&&!wf)conflict('The selected recording changed. Your local work is retained.','STALE_DESTINATION');
  const changed=!!wf&&(wf.id!==prior?.workflow_id||wf.generation!==prior?.workflow_generation);
  // A required video may be retained, but dropping an accepted optional video
  // requires an explicit reset rather than silently deleting its review source.
  if(prior&&!wf)conflict('Retain the accepted video or explicitly reset the response.','SOURCE_CHANGED');
  const revisionId=crypto.randomUUID(),intentId=prior?.id||crypto.randomUUID();
  const statements=[
    assertContentStatement(env,'EXISTS(SELECT 1 FROM lifecycle_policy WHERE singleton=1 AND active_protocol=2 AND writes_available=1) AND EXISTS(SELECT 1 FROM ordinary_submission_policy WHERE singleton=1 AND active=1) AND EXISTS(SELECT 1 FROM content_lifecycle_policy WHERE singleton=1 AND active=1)'),
    revisionFence(env,assignment,body.content_revision_id),
    assertContentStatement(env,`EXISTS(SELECT 1 FROM content_assignment_participation a JOIN class_memberships m ON m.class_id=a.class_id JOIN classes c ON c.id=a.class_id WHERE a.id=? AND m.user_id=? AND c.owner_id<>?)`,[assignment,student,student]),
    assertContentStatement(env,'EXISTS(SELECT 1 FROM assignments WHERE id=? AND window_generation=? AND lifecycle_revision=?)',[assignment,body.window_generation,body.window_revision]),
    assertContentStatement(env,'EXISTS(SELECT 1 FROM assignment_student_targets WHERE assignment_id=? AND student_id=?)',[assignment,student]),
    assertContentStatement(env,'COALESCE((SELECT generation FROM assignment_submission_heads WHERE assignment_id=? AND student_id=?),1)=? AND COALESCE((SELECT revision FROM assignment_submission_heads WHERE assignment_id=? AND student_id=?),0)=?',[assignment,student,body.expected_generation,assignment,student,body.expected_revision]),
    assertContentStatement(env,'COALESCE((SELECT draft_revision FROM written_responses WHERE assignment_id=? AND student_id=?),0)=?',[assignment,student,body.expected_writing_draft_revision]),
    assertContentStatement(env,`NOT EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key=?) AND NOT EXISTS(SELECT 1 FROM assignment_student_closures s JOIN assignment_closures c ON c.id=s.closure_id WHERE c.assignment_id=? AND s.student_id=?) AND NOT EXISTS(SELECT 1 FROM submissions WHERE assignment_id=? AND participant_id=? AND (in_progress_locked=1 OR submission_locked=1 OR published=1 OR evaluated_asset_id IS NOT NULL)) AND NOT EXISTS(SELECT 1 FROM review_publications WHERE review_kind='submission' AND review_id=? AND status IN ('pending','blocked','published'))`,['submission:'+assignment+':'+student,assignment,student,assignment,student,intentId]),
    assertContentStatement(env,'(SELECT workflow_id FROM submission_intents WHERE assignment_id=? AND student_id=?) IS ? AND (SELECT workflow_generation FROM submission_intents WHERE assignment_id=? AND student_id=?) IS ?',[assignment,student,prior?.workflow_id??null,assignment,student,prior?.workflow_generation??null])
  ];
  if(wf)statements.push(assertContentStatement(env,`EXISTS(SELECT 1 FROM media_workflows w WHERE w.id=? AND w.generation=? AND w.owner_id=? AND w.assignment_id=? AND w.status IN ('reserved','uploading','ready','committed') AND (EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.latest_workflow_id=w.id AND h.generation=w.generation) OR EXISTS(SELECT 1 FROM submission_intents i WHERE i.workflow_id=w.id AND i.workflow_generation=w.generation)))`,[wf.id,wf.generation,student,assignment]));
  if(changed){
    if(prior)statements.push(st(env,'DELETE FROM submissions WHERE id=?',intentId),st(env,"DELETE FROM review_media_bindings WHERE review_kind='submission' AND review_id=?",intentId));
    statements.push(st(env,`INSERT INTO submission_intents(id,assignment_id,student_id,client_request_id,workflow_id,workflow_generation,source,status,submitted_at,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'manual','pending_media',${clock},${clock},${clock})
      ON CONFLICT(assignment_id,student_id) DO UPDATE SET client_request_id=excluded.client_request_id,workflow_id=excluded.workflow_id,workflow_generation=excluded.workflow_generation,selected_asset_id=NULL,status='pending_media',failure_code=NULL,submitted_at=excluded.submitted_at,updated_at=excluded.updated_at`,intentId,assignment,student,body.client_request_id,wf.id,wf.generation),
      createVideoLifecycleService(env).startStatement({eventType:prior?VIDEO_LIFECYCLE_EVENTS.REPLACEMENT_STARTED:VIDEO_LIFECYCLE_EVENTS.UPLOAD_STARTED,workflowId:wf.id,supersededAssetId:prior?.selected_asset_id||null,acceptedSql:'EXISTS(SELECT 1 FROM submission_intents i WHERE i.id=? AND i.workflow_id=w.id AND i.workflow_generation=w.generation AND i.client_request_id=?)',acceptedArgs:[intentId,body.client_request_id]}),
      ...attachmentStatements(env,intentId,Date.now(),wf.id));
  }
  statements.push(st(env,`INSERT INTO assignment_submission_revisions(id,assignment_id,student_id,generation,revision,content_revision_id,submitted_text,source_intent_id,source_asset_id,workflow_id,workflow_generation,accepted_at,window_generation)
    SELECT ?,?,?,?,?,?,?,?,w.asset_id,?,?,${clock},? FROM (SELECT 1) LEFT JOIN media_workflows w ON w.id=? WHERE EXISTS(SELECT 1 FROM content_assignment_participation p WHERE p.id=?)`,revisionId,assignment,student,body.expected_generation,body.expected_revision+1,body.content_revision_id,body.text,wf?intentId:null,wf?.id??null,wf?.generation??null,body.window_generation,wf?.id??null,assignment),
    assertContentStatement(env,'EXISTS(SELECT 1 FROM assignment_submission_revisions WHERE id=?)',[revisionId]),
    st(env,`INSERT INTO assignment_submission_heads VALUES(?,?,?,?) ON CONFLICT(assignment_id,student_id) DO UPDATE SET generation=excluded.generation,revision=excluded.revision`,assignment,student,body.expected_generation,body.expected_revision+1));
  if(body.text!==null)statements.push(st(env,'INSERT OR IGNORE INTO written_responses(id,assignment_id,student_id,content_revision_id) VALUES(?,?,?,?)',crypto.randomUUID(),assignment,student,body.content_revision_id),st(env,`UPDATE written_responses SET submitted_text=?,submission_revision=submission_revision+1,submitted_at=(SELECT accepted_at FROM assignment_submission_revisions WHERE id=?) WHERE assignment_id=? AND student_id=?`,body.text,revisionId,assignment,student));
  statements.push(st(env,'UPDATE assignments SET has_submissions=1 WHERE id=?',assignment),st(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=(SELECT c.owner_id FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE a.id=?)',assignment));
  return op.commit(statements,null,{sql:`SELECT json_object('bundle_id',r.id,'assignment_id',r.assignment_id,'generation',r.generation,'revision',r.revision,'accepted_at',r.accepted_at,'content_revision_id',r.content_revision_id,'workflow_id',r.workflow_id,'workflow_generation',r.workflow_generation,'ready',r.workflow_id IS NULL OR w.status='committed') FROM assignment_submission_revisions r LEFT JOIN media_workflows w ON w.id=r.workflow_id WHERE r.id=?`,bindings:[revisionId]});
}
