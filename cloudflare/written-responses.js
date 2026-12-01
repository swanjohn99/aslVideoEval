import {ordinarySubmissionActive} from './ordinary-submissions.js';
import {evaluationBundleGuard,evaluationWarning} from './accepted-bundles.js';
import {contentBatch,assertContentStatement,revisionFence} from './shared-content.js';
import {statement as st,operation,conflict} from './assignment-operations.js';
import {replacementPolicy} from './assignment-replacements.js';
const json=value=>Response.json(value,{headers:{'Cache-Control':'private, no-store'}});
const first=(env,q,...args)=>st(env,q,...args).first();
const assignmentFor=(env,id)=>env.DB.prepare('SELECT a.*,c.owner_id,c.ends_at AS class_ends_at,c.starts_at AS class_starts_at,u.starts_at AS unit_starts_at FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE a.id=? AND a.archived_at IS NULL').bind(id).first();
export async function writtenResponseRoutes(req,env,user,path){
 const student=/^\/api\/student\/assignments\/([^/]+)\/written-response(\/submit)?$/.exec(path);
 const list=/^\/api\/teacher\/assignments\/([^/]+)\/written-responses$/.exec(path);
 const review=/^\/api\/teacher\/written-responses\/([^/]+)(?:\/(start|save|publish))?$/.exec(path);
 if(!student&&!list&&!review)return null;
 if(review)return reviewRoute(req,env,user,review);
 const assignment=await assignmentFor(env,(student||list)[1]);
 if(!assignment)conflict('Assignment unavailable.','FORBIDDEN',403);
 if(list){
  if(assignment.owner_id!==user.id)conflict('Assignment unavailable.','FORBIDDEN',403);
  if(req.method!=='GET')conflict('Method not allowed.','INVALID_REQUEST',405);
  return json({evaluation_open_until:env.contentLifecycle?await evaluationWarning(env,assignment.id):null,responses:(await st(env,'SELECT r.id,r.student_id,r.submitted_text,r.submission_revision,r.submitted_at,(SELECT b.id FROM assignment_submission_heads h JOIN assignment_submission_revisions b ON b.assignment_id=h.assignment_id AND b.student_id=h.student_id AND b.generation=h.generation AND b.revision=h.revision WHERE h.assignment_id=r.assignment_id AND h.student_id=r.student_id) AS accepted_bundle_id,u.display_name,v.feedback,v.private_note,v.edit_revision,v.published_at,(SELECT s.asset_id FROM submissions s WHERE s.assignment_id=r.assignment_id AND s.participant_id=r.student_id) AS source_video_asset_id,(SELECT i.client_request_id FROM submission_intents i WHERE i.assignment_id=r.assignment_id AND i.student_id=r.student_id) AS source_video_request_id FROM written_responses r JOIN users u ON u.id=r.student_id LEFT JOIN written_response_reviews v ON v.response_id=r.id WHERE r.assignment_id=? AND r.submitted_at IS NOT NULL',assignment.id).all()).results});
 }
 const member=await first(env,'SELECT 1 FROM class_memberships m JOIN units u ON u.class_id=m.class_id WHERE u.id=? AND m.user_id=?',assignment.unit_id,user.id);
 if(!member||assignment.release_at===null||Math.max(assignment.release_at,assignment.class_starts_at||0,assignment.unit_starts_at||0)>Date.now())conflict('Assignment unavailable.','FORBIDDEN',403);
 const current=await first(env,'SELECT * FROM written_responses WHERE assignment_id=? AND student_id=?',assignment.id,user.id);
 const policy=await replacementPolicy(env,assignment.id,user.id);
 if(req.method==='GET')return json({response:current,feedback:current?await first(env,'SELECT published_feedback,published_at FROM written_response_reviews WHERE response_id=?',current.id):null,content_revision_id:assignment.content_revision_id,response_policy:policy});
 const submitting=req.method==='POST'&&!!student[2];
 if(submitting&&assignment.extra_time_seconds===null&&!assignment.quiz_set_id&&await ordinarySubmissionActive(env))conflict('Submit all assignment responses together.','CLIENT_UPDATE_REQUIRED',426);
 if(!submitting&&!(req.method==='PUT'&&!student[2]))conflict('Method not allowed.','INVALID_REQUEST',405);
 const body=await req.json(),op=await operation(env,user,body,submitting?'written_submit':'written_save',assignment.id);
 if(op.replay)return json(op.replay);
 if(typeof body.text!=='string'||body.text.length>10000||submitting&&!body.text.trim())conflict('Write a response of at most 10000 characters.','INVALID_REQUEST',400);
 if(!Number.isSafeInteger(body.expected_draft_revision)||body.expected_draft_revision!==(current?.draft_revision||0))conflict('Writing changed on another device. Your local writing has been retained.');
 if(policy?.can_respond===false)conflict(policy.history_only?'Your teacher replaced this assignment. Your writing is retained locally.':'This response is locked or closed. Your writing is retained locally.',policy.history_only?'ASSIGNMENT_REPLACED':'SUBMISSION_LOCKED');
 const id=current?.id||crypto.randomUUID(),nextRevision=body.expected_draft_revision+1;
 const statements=[revisionFence(env,assignment.id,body.content_revision_id),assertContentStatement(env,`EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id JOIN class_memberships m ON m.class_id=c.id WHERE a.id=? AND m.user_id=? AND a.archived_at IS NULL AND a.release_at IS NOT NULL AND MAX(a.release_at,COALESCE(u.starts_at,0),COALESCE(c.starts_at,0))<=CAST(strftime('%s','now') AS INTEGER)*1000 AND MIN(COALESCE(a.closes_at,9223372036854775807),COALESCE(c.ends_at,9223372036854775807))>CAST(strftime('%s','now') AS INTEGER)*1000)`,[assignment.id,user.id]),assertContentStatement(env,'NOT EXISTS(SELECT 1 FROM media_replacement_locks WHERE destination_key=?)',['submission:'+assignment.id+':'+user.id])];
 if(current){statements.push(assertContentStatement(env,'EXISTS(SELECT 1 FROM written_responses WHERE id=? AND draft_revision=?)',[id,body.expected_draft_revision]),st(env,'UPDATE written_responses SET draft_text=?,draft_revision=draft_revision+1 WHERE id=?',body.text,id));}
 else statements.push(st(env,'INSERT INTO written_responses(id,assignment_id,student_id,content_revision_id,draft_text,draft_revision) VALUES(?,?,?,?,?,1)',id,assignment.id,user.id,body.content_revision_id,body.text));
 const submittedAt=submitting?Date.now():current?.submitted_at||null;
 if(submitting)statements.push(st(env,'UPDATE written_responses SET submitted_text=draft_text,submission_revision=submission_revision+1,submitted_at=? WHERE id=?',submittedAt,id));
 const ack={response:{id,draft_text:body.text,draft_revision:nextRevision,submission_revision:(current?.submission_revision||0)+Number(submitting),submitted_at:submittedAt}};
 return json(await op.commit(statements,ack));
}
async function reviewRoute(req,env,user,match){
 const response=await first(env,'SELECT w.*,c.owner_id FROM written_responses w JOIN assignments a ON a.id=w.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE w.id=?',match[1]);
 if(!response||response.owner_id!==user.id||!response.submitted_at)conflict('Submitted writing unavailable.','FORBIDDEN',403);
 const current=await first(env,'SELECT * FROM written_response_reviews WHERE response_id=?',response.id);
 if(!match[2]&&req.method==='GET')return json({response:{id:response.id,student_id:response.student_id,submitted_text:response.submitted_text,submission_revision:response.submission_revision},review:current});
 if(req.method!=='POST'||!match[2])conflict('Method not allowed.','INVALID_REQUEST',405);
 const body=await req.json(),op=await operation(env,user,body,'written_review_'+match[2],response.id);if(op.replay)return json(op.replay);
 if(body.source_submission_revision!==response.submission_revision)conflict('The student resubmitted their writing. Reload it before reviewing.','SOURCE_CHANGED');
 if(body.expected_edit_revision!==(current?.edit_revision||0))conflict('Feedback changed. Reload before saving.','REVIEW_CONFLICT');
 if(current?.published_at)conflict('Written feedback is already published.','REVIEW_PUBLISHED');
 const feedback=match[2]==='start'?(current?.feedback||''):body.feedback;
 const privateNote=match[2]==='start'?(current?.private_note||''):body.private_note||'';
 if(typeof feedback!=='string'||feedback.length>10000||typeof privateNote!=='string'||privateNote.length>10000)conflict('Feedback is too long.','INVALID_REQUEST',400);
 if(match[2]==='publish'&&!feedback.trim())conflict('Save student-visible feedback before publishing.','INVALID_REQUEST',400);
 if(match[2]==='publish'&&feedback!==(current?.feedback||''))conflict('Save feedback before publishing.','REVIEW_CONFLICT');
 const revision=(current?.edit_revision||0)+1,publishedAt=match[2]==='publish'?Date.now():null;
 const statements=[assertContentStatement(env,'(SELECT asset_id FROM submissions WHERE assignment_id=? AND participant_id=?) IS ? AND (SELECT client_request_id FROM submission_intents WHERE assignment_id=? AND student_id=?) IS ?',[response.assignment_id,response.student_id,body.source_video_asset_id||null,response.assignment_id,response.student_id,body.source_video_request_id||null]),assertContentStatement(env,'EXISTS(SELECT 1 FROM written_responses WHERE id=? AND submission_revision=?)',[response.id,body.source_submission_revision]),assertContentStatement(env,'COALESCE((SELECT edit_revision FROM written_response_reviews WHERE response_id=?),0)=?',[response.id,body.expected_edit_revision]),st(env,"INSERT OR IGNORE INTO media_replacement_locks VALUES(?,?,'written_review',?)",'submission:'+response.assignment_id+':'+response.student_id,Date.now(),user.id),st(env,'INSERT INTO written_response_reviews(response_id,source_revision,edit_revision,feedback,private_note,published_feedback,published_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(response_id) DO UPDATE SET source_revision=excluded.source_revision,edit_revision=excluded.edit_revision,feedback=excluded.feedback,private_note=excluded.private_note,published_feedback=excluded.published_feedback,published_at=excluded.published_at',response.id,response.submission_revision,revision,feedback,privateNote,publishedAt?feedback:null,publishedAt)];
 if(env.contentLifecycle)statements.unshift(await evaluationBundleGuard(env,response.assignment_id,response.student_id,body));
 return json(await op.commit(statements,{edit_revision:revision,published_at:publishedAt,evaluation_open_until:env.contentLifecycle?await evaluationWarning(env,response.assignment_id):null}));
}
