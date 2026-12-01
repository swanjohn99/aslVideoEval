import {ordinarySubmissionActive,submitOrdinaryAssignment,ordinarySubmissionProjection} from './ordinary-submissions.js';
import {contentLifecycleActive} from './content-lifecycle.js';
import {evaluationWarning} from './accepted-bundles.js';
import {replacementPolicy} from './assignment-replacements.js';
// Protocol-v2 authenticated boundary. The existing single D1 policy row is
// authoritative; an environment flag or client header can never force a cutover.
import {validateLifecycleMutation,CONTENT_LIFECYCLE_CONTRACTS} from '../web/lifecycle-contracts.js';
import {finalizeStudentSubmission,startStudentTimedAttempt,resetStudentTimedAttempt,
  projectFinalSubmissionTiles} from './student-submissions.js';
import {saveReviewDone,markReviewStarted,projectReviewMedia,createReviewPublication,
  cancelReviewPublication,saveWorkspaceMetadata} from './review-lifecycle.js';

const respond=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
const error=(code,message,status=409)=>respond({error:{code,message}},status);
const activeMethods=new Set(['POST','PUT','PATCH','DELETE']);
const first=(env,sql,...bindings)=>env.DB.prepare(sql).bind(...bindings).first();
const cleanId=value=>typeof value==='string'&&value.length>0&&value.length<=100;
export async function policyFor(env) {
  const policy=await first(env,'SELECT active_protocol,writes_available FROM lifecycle_policy WHERE singleton=1');
  if(!policy || Number(policy.active_protocol)!==2)
    throw new Error('Lifecycle v2 database migration is required.');
  return policy;
}
export function lifecycleCapabilities(policy) {
  return {protocol_version:2,writes_available:Number(policy?.writes_available)===1,
    required_capabilities:{manifest_sha256:true,persistent_uploads:true,single_active_tab:true}};
}
const reviewPath=/^\/api\/teacher\/reviews\/([^/]+)(?:\/(done|save|start|publication)(?:\/([^/]+)\/cancel)?)?$/;
const submitPath=/^\/api\/student\/assignments\/([^/]+)\/(submit|attempts|final)$/;
const resetPath=/^\/api\/teacher\/assignments\/([^/]+)\/attempts\/([^/]+)\/reset$/;
const serviceError=cause=>{
  if(String(cause).includes('LIFECYCLE_MAINTENANCE'))return error('CLIENT_UPDATE_REQUIRED','Lifecycle writes are temporarily unavailable. Your local work is retained.',503);
  if(String(cause).includes('VERSIONED_REPLACEMENT_REQUIRED'))return error('VERSIONED_REPLACEMENT_REQUIRED','This response is frozen or permanently evaluated. Create a versioned replacement assignment.',409);
  if(String(cause).includes('PARTICIPATION_CLOSED'))return error('PARTICIPATION_CLOSED','This participation window is closed.',409);
  if(/content_transition_guards/.test(String(cause)))return error('SOURCE_CHANGED','A submitted response component changed. Refresh before reviewing.',409);
  const transition=['ASSIGNMENT_REPLACED','SUBMISSION_LOCKED','MISSING_REQUIRED_RESPONSE'].find(code=>String(cause).includes(code));
  if(transition)return error(transition,transition==='ASSIGNMENT_REPLACED'?'Your teacher replaced this assignment. Your local work is retained.':transition==='MISSING_REQUIRED_RESPONSE'?'Required response components have not all been submitted.':'The teacher has locked this response.',409);
  const code=typeof cause?.code==='string'?cause.code:'LIFECYCLE_ERROR';
  const status=Number.isInteger(cause?.status)?cause.status:500;
  return error(code,status===500?'Lifecycle request could not be completed.':String(cause?.message||code),status);
};
const requireV2=body=>{
  validateLifecycleMutation(body);
  return body;
};
const reviewInfo=async (env,user,id,kind)=>{
  if(!['submission','inbox'].includes(kind)) return null;
  const table=kind==='inbox'?'assignment_inbox_reviews':'submissions';
  const source=await first(env,`SELECT r.id,r.asset_id,r.review_json,r.review_edit_revision,
    r.published,r.render_key,r.review_updated_at_ms FROM ${table} r
    JOIN assignments a ON a.id=r.assignment_id JOIN units u ON u.id=a.unit_id
    JOIN classes c ON c.id=u.class_id
    WHERE r.id=? AND c.owner_id=?`,id,user.id);
  // A replacement Submit removes the old review source before its R2 bytes
  // arrive. Preserve the stable intent/tile ID so cached teacher tiles can
  // distinguish an accepted replacement from a failed D1 request.
  if(!source && kind==='submission') {
    const replacement=await first(env,`SELECT i.id,i.status,i.selected_asset_id,i.workflow_id,
      i.workflow_generation FROM submission_intents i
      JOIN assignments a ON a.id=i.assignment_id JOIN units u ON u.id=a.unit_id
      JOIN classes c ON c.id=u.class_id WHERE i.id=? AND c.owner_id=?`,id,user.id);
    if(replacement)return {id,review_id:id,kind,replacement_pending:replacement.status!=='ready',
      replacement_asset_id:replacement.status==='ready'?replacement.selected_asset_id:null,
      source_asset_id:replacement.status==='ready'?replacement.selected_asset_id:null};
  }
  if(!source) return null;
  const publication=await first(env,
    'SELECT id,status,review_edit_revision,source_asset_id FROM review_publications '+
    'WHERE review_kind=? AND review_id=? ORDER BY created_at DESC LIMIT 1',kind,id);
  const media=await projectReviewMedia(env,kind,id);
  const accepted=kind==='submission'?await first(env,`SELECT r.* FROM assignment_submission_heads h JOIN assignment_submission_revisions r ON r.assignment_id=h.assignment_id AND r.student_id=h.student_id AND r.generation=h.generation AND r.revision=h.revision JOIN submission_intents i ON i.assignment_id=h.assignment_id AND i.student_id=h.student_id WHERE i.id=?`,id):null;
  return {id:source.id,review_id:source.id,kind,source_asset_id:source.asset_id,
    review_edit_revision:source.review_edit_revision,review_updated_at_ms:source.review_updated_at_ms,review:JSON.parse(source.review_json||'{}'),
    published:Boolean(source.published),publication,media_bindings:media,accepted_bundle:accepted,
    evaluation_open_until:env.contentLifecycle&&kind==='submission'?await evaluationWarning(env,accepted?.assignment_id):null};
};

/** Returns null only when the legacy router should continue. */
export async function handleLifecycleRoute(req,env,user,path,onStudentSubmit = () => {}) {
  const v2Route=path==='/api/lifecycle/capabilities'||
    path==='/api/teacher/workspace-metadata'||reviewPath.test(path)||submitPath.test(path)||resetPath.test(path);
  const mutating=activeMethods.has(req.method);
  if(!v2Route&&!mutating) return null;
  const policy=await policyFor(env);
  const caps=lifecycleCapabilities(policy);
  if(path==='/api/lifecycle/capabilities'){
    if(req.method!=='GET') return error('BAD_REQUEST','Unsupported capability request.',405);
    const contentActive=await contentLifecycleActive(env);
    return respond({...caps,contracts:CONTENT_LIFECYCLE_CONTRACTS,release_id:env.LIFECYCLE_RELEASE_ID||null,
      content_lifecycle:{version:1,active:contentActive},assignment_submission:{version:1,active:await ordinarySubmissionActive(env)}});
  }
  // Every obsolete mutation path is fenced after activation, whether or not
  // its caller sends a purported v2 protocol_version header.
  if(!v2Route && mutating){
    if(!caps.writes_available)
      return error('CLIENT_UPDATE_REQUIRED','Lifecycle writes are temporarily unavailable.',503);
    if(
      path==='/api/state'||path==='/api/student/submit'||path==='/api/teacher/publish'||
      path==='/api/teacher/review-in-progress'||/\/evaluation-attempts/.test(path)) return error('CLIENT_UPDATE_REQUIRED',
      'This client uses a mutation path that predates lifecycle protocol 2.',426);
    return null;
  }
  if(mutating&&!caps.writes_available)
    return error('CLIENT_UPDATE_REQUIRED',
      'Lifecycle writes are temporarily unavailable.',426);
  try{
    const url=new URL(req.url);
    const reset=path.match(resetPath);
    if(reset && req.method==='POST') {
      const body=requireV2(await req.json());
      return respond(await resetStudentTimedAttempt(env,user,{...body,assignment_id:reset[1],attempt_id:reset[2]}));
    }
    const matchReview=path.match(reviewPath);
    const matchSubmission=path.match(submitPath);
    if(matchSubmission){
      const [,assignmentId,action]=matchSubmission;
      if(!cleanId(assignmentId))return error('BAD_REQUEST','Invalid assignment ID.',400);
      if(action==='final'&&req.method==='GET'){
        if(!await first(env,`SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id
          JOIN class_memberships m ON m.class_id=u.class_id WHERE a.id=? AND m.user_id=?`,assignmentId,user.id))
          return error('FORBIDDEN','Assignment unavailable.',403);
        const tiles=await projectFinalSubmissionTiles(env,user,'participating');
        const tile=tiles.find(x=>x.assignment_id===assignmentId);
        const intent=tile&&await first(env,'SELECT * FROM submission_intents WHERE id=?',tile.id);
        const response_policy=await replacementPolicy(env,assignmentId,user.id);
        const bundle=await ordinarySubmissionProjection(env,user,assignmentId);
        const assignment=await first(env,'SELECT content_revision_id,window_generation,lifecycle_revision FROM assignments WHERE id=?',assignmentId);
        const writing=await first(env,'SELECT draft_text,draft_revision FROM written_responses WHERE assignment_id=? AND student_id=?',assignmentId,user.id);
        const acceptance=env.contentLifecycle?await first(env,'SELECT generation FROM assignment_acceptance_generations WHERE assignment_id=? AND student_id=?',assignmentId,user.id):null;
        const ordinary={bundle,submission_contract:{...assignment,draft_text:writing?.draft_text??null,writing_draft_revision:writing?.draft_revision||0,expected_generation:bundle?.generation||acceptance?.generation||1,expected_revision:bundle?.revision||0}};
        return respond(tile?{...tile,...ordinary,final_intent:intent,media_ready:tile.media_ready,response_policy}: {...ordinary,final_intent:null,response_policy});
      }
      if(req.method!=='POST')return error('BAD_REQUEST','Unsupported student lifecycle action.',405);
      const body=requireV2(await req.json());
      if(body.assignment_id && body.assignment_id!==assignmentId)
        return error('STALE_DESTINATION','Assignment URL and request differ.',409);
      const request={...body,assignment_id:assignmentId};
      if(action==='submit'){
        const ordinary=await ordinarySubmissionActive(env);
        const assignment=await first(env,'SELECT extra_time_seconds,quiz_set_id FROM assignments WHERE id=?',assignmentId);
        if(body.submission_version===1&&!ordinary)return error('CLIENT_UPDATE_REQUIRED','Assignment submission is not activated.',426);
        if(ordinary&&assignment?.extra_time_seconds===null&&!assignment?.quiz_set_id&&body.submission_version!==1)return error('CLIENT_UPDATE_REQUIRED','Submit the whole assignment.',426);
        const receipt=body.submission_version===1?await submitOrdinaryAssignment(env,user,request):await finalizeStudentSubmission(env,user,request);
        // D1 is authoritative; the background R2 delete is never awaited.
        onStudentSubmit();
        return respond(receipt,receipt.ready?200:202);
      }
      if(action==='attempts')return respond(await startStudentTimedAttempt(env,user,request),201);
      return error('BAD_REQUEST','Unsupported student lifecycle action.',405);
    }
    if(matchReview){
      const [,reviewId,action,publicationId]=matchReview;
      if(!cleanId(reviewId))return error('BAD_REQUEST','Invalid review ID.',400);
      const kind=url.searchParams.get('kind')||'submission';
      if(!['submission','inbox'].includes(kind))
        return error('BAD_REQUEST','Invalid review type.',400);
      if(!action&&req.method==='GET'){
        const review=await reviewInfo(env,user,reviewId,kind);
        return review?respond(review):error('FORBIDDEN','Review unavailable.',403);
      }
      if(!action||req.method!=='POST')
        return error('BAD_REQUEST','Unsupported review lifecycle action.',405);
      const body=requireV2(await req.json());
      if(body.review_id&&body.review_id!==reviewId)
        return error('SOURCE_CHANGED','Review ID changed.',409);
      if(body.kind&&body.kind!==kind)return error('SOURCE_CHANGED','Review kind changed.',409);
      if(publicationId){
        const pub=await first(env,'SELECT review_id,review_kind FROM review_publications WHERE id=?',publicationId);
        if(!pub||pub.review_id!==reviewId||pub.review_kind!==kind)
          return error('FORBIDDEN','Publication unavailable.',403);
        return respond(await cancelReviewPublication(env,user,publicationId));
      }
      if(action==='start')return respond(await markReviewStarted(env,user,{...body,kind,submission_id:reviewId,asset_id:body.asset_id||body.source_asset_id}));
      if(action==='done'||action==='save'){
        const result=await saveReviewDone(env,user,{...body,kind,overwrite:action==='save',submission_id:reviewId,
          asset_id:body.asset_id||body.source_asset_id,
          expected_edit_revision:body.expected_edit_revision??body.expected_review_edit_revision});
        return respond(result);
      }
      if(action==='publication'){
        const result=await createReviewPublication(env,user,{...body,kind,submission_id:reviewId,
          publication_id:body.publication_id||body.client_request_id,
          asset_id:body.asset_id||body.source_asset_id,
          edit_revision:body.edit_revision??body.review_edit_revision});
        return respond(result,result.http_status||202);
      }
      return error('BAD_REQUEST','Unsupported review lifecycle action.',405);
    }
    if(path==='/api/teacher/workspace-metadata'&&req.method==='POST'){
      const body=requireV2(await req.json());
      return respond(await saveWorkspaceMetadata(env,user,body));
    }
    return error('BAD_REQUEST','Unsupported lifecycle action.',405);
  }catch(cause){
    return serviceError(cause);
  }
}
