import {operation,statement as st,conflict} from './assignment-operations.js';
import {assertContentStatement,revisionFence} from './shared-content.js';
import {contentLifecycleActive} from './content-lifecycle.js';
import {acceptedBundle,databaseClock as clock} from './accepted-bundles.js';
import {publicReviewSnapshot} from './review-lifecycle.js';

const first=(env,sql,...args)=>st(env,sql,...args).first();
const rows=async(env,sql,...args)=>(await st(env,sql,...args).all()).results;
const json=value=>Response.json(value,{headers:{'Cache-Control':'private, no-store'}});
const parse=(value,fallback={})=>value?JSON.parse(value):fallback;

export async function acceptQuizAnswer(env,user,assignment,body){
  const op=await operation(env,user,body,'quiz_answer',assignment.id);
  if(op.replay)return op.replay;
  const definition=await first(env,'SELECT * FROM authored_revisions WHERE id=?',body.content_revision_id);
  if(!definition?.quiz_set_id)conflict('Reload the quiz before answering.','CONTENT_CHANGED');
  const questions=await rows(env,'SELECT * FROM quiz_questions WHERE quiz_set_id=? ORDER BY at_seconds,position,id',definition.quiz_set_id);
  const answers=await rows(env,'SELECT question_id FROM quiz_answers WHERE assignment_id=? AND participant_id=?',assignment.id,user.id);
  const prior=await acceptedBundle(env,assignment.id,user.id);
  const resubmitting=body.resubmit===true&&!!prior;
  if(prior&&(!resubmitting||body.expected_bundle_id!==prior.id))conflict('The accepted quiz changed. Reload it before resubmitting.','SOURCE_CHANGED');
  const next=resubmitting?questions.find(q=>q.id===body.question_id):questions.find(q=>!answers.some(a=>a.question_id===q.id));
  if(!next||next.id!==body.question_id)conflict('Answer the next unanswered question before continuing.','RESPONSE_CHANGED');
  const choices=parse(next.options_json,[]);
  const answer=next.question_type==='multiple_choice'?String(body.answer):body.answer;
  if(next.question_type==='multiple_choice'?(!/^\d+$/.test(answer)||!Number.isInteger(Number(answer))||Number(answer)>=choices.length):
    (typeof answer!=='string'||!answer.trim()||answer.length>3000))conflict('Enter a valid answer.','INVALID_REQUEST',400);
  const bundleId=crypto.randomUUID();
  const writes=[revisionFence(env,assignment.id,body.content_revision_id),
    assertContentStatement(env,'EXISTS(SELECT 1 FROM content_assignment_participation p JOIN class_memberships m ON m.class_id=p.class_id WHERE p.id=? AND m.user_id=?)',[assignment.id,user.id]),
    assertContentStatement(env,`(SELECT r.id FROM assignment_submission_heads h JOIN assignment_submission_revisions r
      ON r.assignment_id=h.assignment_id AND r.student_id=h.student_id AND r.generation=h.generation AND r.revision=h.revision WHERE h.assignment_id=? AND h.student_id=?) IS ?`,[assignment.id,user.id,prior?.id??null]),
    assertContentStatement(env,'(SELECT COUNT(*) FROM quiz_answers WHERE assignment_id=? AND participant_id=?)=?',[assignment.id,user.id,answers.length]),
    resubmitting?st(env,`UPDATE quiz_answers SET answer=?,answered_at=${clock} WHERE assignment_id=? AND question_id=? AND participant_id=?`,answer.trim(),assignment.id,next.id,user.id):
      st(env,`INSERT INTO quiz_answers(assignment_id,question_id,participant_id,answer,answered_at) VALUES(?,?,?,?,${clock})`,assignment.id,next.id,user.id,answer.trim()),
    st(env,`INSERT INTO assignment_submission_revisions(id,assignment_id,student_id,generation,revision,content_revision_id,accepted_at,window_generation,quiz_answers_json)
      SELECT ?,a.id,?,COALESCE(g.generation,1),?,?,${clock},a.window_generation,
        (SELECT json_group_array(json_object('question_id',qa.question_id,'answer',qa.answer,'answered_at',qa.answered_at))
          FROM quiz_answers qa JOIN quiz_questions q ON q.id=qa.question_id WHERE qa.assignment_id=a.id AND qa.participant_id=? AND q.quiz_set_id=?)
      FROM assignments a LEFT JOIN assignment_acceptance_generations g ON g.assignment_id=a.id AND g.student_id=? WHERE a.id=?
      AND EXISTS(SELECT 1 FROM quiz_questions WHERE quiz_set_id=?)
      AND NOT EXISTS(SELECT 1 FROM quiz_questions q WHERE q.quiz_set_id=? AND NOT EXISTS(
        SELECT 1 FROM quiz_answers qa WHERE qa.assignment_id=a.id AND qa.participant_id=? AND qa.question_id=q.id))`,
      bundleId,user.id,(prior?.revision||0)+1,body.content_revision_id,user.id,definition.quiz_set_id,user.id,assignment.id,definition.quiz_set_id,definition.quiz_set_id,user.id),
    st(env,`INSERT INTO assignment_submission_heads SELECT assignment_id,student_id,generation,revision FROM assignment_submission_revisions WHERE id=?
      ON CONFLICT(assignment_id,student_id) DO UPDATE SET generation=excluded.generation,revision=excluded.revision`,bundleId),
    st(env,'UPDATE assignments SET has_submissions=1 WHERE id=?',assignment.id),
    st(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',assignment.owner_id)];
  return op.commit(writes,null,{sql:`SELECT json_object('ok',json('true'),'question_id',?,'submitted',EXISTS(SELECT 1 FROM assignment_submission_revisions WHERE id=?),'bundle_id',(SELECT id FROM assignment_submission_revisions WHERE id=?),'accepted_at',(SELECT answered_at FROM quiz_answers WHERE assignment_id=? AND participant_id=? AND question_id=?))`,bindings:[next.id,bundleId,bundleId,assignment.id,user.id,next.id]});
}

// One student, one concrete assignment, one immutable accepted definition.
// No teacher answer-sheet projection or shared asset identity grants rights.
export async function studentAssignmentReview(env,user,assignmentId){
  const assignment=await env.DB.prepare(`SELECT a.*,c.owner_id FROM assignments a JOIN units u ON u.id=a.unit_id
    JOIN classes c ON c.id=u.class_id JOIN class_memberships m ON m.class_id=c.id WHERE a.id=? AND m.user_id=? AND c.owner_id<>?`).bind(assignmentId,user.id,user.id).first();
  if(!assignment)conflict('Assignment unavailable.','FORBIDDEN',403);
  const frozen=await first(env,'SELECT * FROM assignment_frozen_submissions WHERE assignment_id=? AND student_id=?',assignmentId,user.id);
  const bundle=frozen?await first(env,'SELECT * FROM assignment_submission_revisions WHERE id=? AND assignment_id=? AND student_id=?',frozen.submission_revision_id,assignmentId,user.id):await acceptedBundle(env,assignmentId,user.id);
  const revision=bundle?.content_revision_id||assignment.content_revision_id;
  const authored=await first(env,`SELECT r.*,d.content_json FROM authored_revisions r JOIN rich_text_documents d ON d.id=r.rich_text_document_id WHERE r.id=?`,revision);
  if(!authored)conflict('Assignment definition unavailable.','CONTENT_CHANGED');
  const elapsed=!!(await first(env,`SELECT 1 FROM assignments WHERE id=? AND closes_at<=${clock}`,assignmentId));
  // Before start only an already released cohort can access its historical work.
  const started=await first(env,`SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
    WHERE a.id=? AND MAX(COALESCE(a.schedule_starts_at,0),COALESCE(u.starts_at,0),COALESCE(c.starts_at,0))<=${clock}`,assignmentId);
  if(!started&&!frozen)conflict('Assignment is not available yet.','NOT_RELEASED',404);
  const questions=authored.quiz_set_id?await rows(env,'SELECT * FROM quiz_questions WHERE quiz_set_id=? ORDER BY at_seconds,position,id',authored.quiz_set_id):[];
  const responses=bundle?parse(bundle.quiz_answers_json,[]):[];
  const settings=parse(authored.assignment_settings_json);
  const publication=bundle?await first(env,`SELECT p.frozen_snapshot_json,p.published_at,s.published_asset_id FROM review_publications p
    JOIN submissions s ON s.id=p.review_id AND p.review_kind='submission' LEFT JOIN media_workflows w ON w.id=? AND w.generation=?
    WHERE s.assignment_id=? AND s.participant_id=? AND p.status='published' AND p.source_asset_id=COALESCE(?,w.asset_id)
    ORDER BY p.published_at DESC LIMIT 1`,bundle.workflow_id,bundle.workflow_generation,assignmentId,user.id,bundle.source_asset_id):null;
  const writing=bundle?await first(env,`SELECT v.published_feedback,v.published_at FROM written_response_reviews v JOIN written_responses w ON w.id=v.response_id
    WHERE w.assignment_id=? AND w.student_id=? AND v.published_at IS NOT NULL AND v.source_revision=w.submission_revision AND w.submitted_text IS ?`,assignmentId,user.id,bundle.submitted_text):null;
  return {assignment_id:assignmentId,content_revision_id:revision,bundle_id:bundle?.id??null,
    generation:bundle?.generation??null,window_generation:frozen?.window_generation??bundle?.window_generation??assignment.window_generation,
    mode:frozen||elapsed?'historical':'active',corrections_released:!!frozen,
    definition:{title:authored.title,description:parse(authored.content_json,[]),video_asset_id:authored.video_asset_id,
      questions:questions.map(q=>({id:q.id,at_seconds:q.at_seconds,question_type:q.question_type,prompt:q.prompt,options:parse(q.options_json,[]),
        ...(frozen&&q.question_type==='multiple_choice'?{correct_option:q.correct_option}: {})}))},
    responses:{text:bundle?.submitted_text??null,video_asset_id:bundle? (await first(env,'SELECT asset_id FROM media_workflows WHERE id=? AND generation=?',bundle.workflow_id,bundle.workflow_generation))?.asset_id??bundle.source_asset_id:null,
      answers:responses.map(a=>({...a,...(frozen?{correct:questions.find(q=>q.id===a.question_id)?.question_type==='multiple_choice'?Number(a.answer)===questions.find(q=>q.id===a.question_id).correct_option:null}:{})}))},
    feedback:publication?{...publicReviewSnapshot(parse(publication.frozen_snapshot_json)),published_at:publication.published_at,video_asset_id:publication.published_asset_id}:null,
    written_feedback:writing?{text:writing.published_feedback,published_at:writing.published_at}:null,
    participation:{timed:settings.extra_time_seconds!=null,read_only:!!frozen||elapsed}};
}

export async function assignmentReviewRoute(req,env,user,path){
  const match=/^\/api\/student\/assignments\/([^/]+)\/review$/.exec(path);
  if(!match)return null;
  if(req.method!=='GET')conflict('Method not allowed.','INVALID_REQUEST',405);
  if(!await contentLifecycleActive(env))conflict('Assignment review is not activated.','CLIENT_UPDATE_REQUIRED',426);
  return json(await studentAssignmentReview(env,user,match[1]));
}
