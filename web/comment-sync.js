import {commentAttachments} from '../shared/classes-data/comment-rich-text.js';
// Durable comment publication: immutable destination, stable IDs, no DOM.
export function committedAsset(job){
  const r=job.outcome||{};
  return r.committed_receipt?.asset_id||r.committedReceipt?.asset_id||r.canonical_receipt?.asset_id||r.asset_id||r.asset?.id||r.receipt?.asset_id||r.assetId||null;
}
const segment=encodeURIComponent;
export async function publishTeacherVideoComment({job,request,teacherStore}){
  const {target,record,isDraftIsolated}=job.commentPublication;
  const assetId=committedAsset(job);
  if(!assetId)throw Error('Committed video receipt has no asset ID');
  if(!target?.id||!target.class_id||!record?.commentId)throw Object.assign(Error('Missing comment destination'),{code:'INVALID_REQUEST'});
  // Queued video publication can outlive the Studio mount; check attached files before
  // publishing the document, including class study-material saves.
  for(const node of commentAttachments(record.rich_text)){
    const result=await request('/api/media/cache-permission/'+segment(node.id)+'?version='+segment(node.id));
    if(!result.allowed||!result.download_available)throw Object.assign(Error('Attachment upload pending'),{status:409,code:'ATTACHMENT_NOT_READY'});
  }
  const path='/api/classes-data/lessons/'+segment(target.id);
  const latest=isDraftIsolated?{teacher_comments:[],student_threads:[],teacher_revision:0}:
    await request(path+'/comments?class_id='+segment(target.class_id)+(target.is_assignment?'&private=1':''));
  const common={id:record.commentId,timestamp:record.timestamp??null,
    body:String(record.body||'').trim()||'Video comment',...(Array.isArray(record.rich_text)?{rich_text:record.rich_text}:{}),asset_id:assetId,
    status:record.status==='draft'?'draft':'published',created_at:record.createdAt};
  const post=(suffix,body)=>request(path+suffix,{method:'POST',body:JSON.stringify({
    class_id:target.class_id,client_request_id:record.requestId||record.commentId,...body
  })});
  if(record.replyTarget){
    const thread=(latest.student_threads||[]).find(t=>t.student_id===record.replyTarget.student_id);
    if(!thread||!(thread.comments||[]).some(c=>c.id===record.replyTarget.comment_id))
      throw Object.assign(Error('Original student comment unavailable'),{code:'NOT_FOUND'});
    const replies=thread.teacher_replies||[];
    if(replies.some(c=>c.id===common.id))return {};
    await post('/student-comments/'+segment(record.replyTarget.student_id)+'/replies',{
      expected_teacher_revision:thread.teacher_revision||0,
      replies:[...replies,{...common,target_comment_id:record.replyTarget.comment_id}]
    });
    return {};
  }
  const comment={...common,parent_comment_id:record.parentCommentId||null,
    comment_kind:record.commentKind||'video',...(record.question?{question:record.question}:{})};
  const locked=target.locked||target.student_started||(latest.student_threads||[]).some(t=>t.comments?.length);
  if(target.is_assignment&&locked&&record.instruction)throw Object.assign(Error('Students have already started working on this assignment. Instructions are locked.'),{code:'ASSIGNMENT_LOCKED',status:409});
  const study=target.is_assignment?!locked:(isDraftIsolated||target.publication_state==='draft');
  if(study && record.instruction !== false){
    const saved=await teacherStore.saveItemContent(target.class_id,target.id,{appendComment:comment});
    if(saved.status!=='saved'&&saved.status!=='clean')
      throw Object.assign(Error('Class save pending; retry after synchronization'),{code:'SAVE_PENDING'});
    return {item:saved.item};
  }
  const comments=latest.teacher_comments||[];
  if(comments.some(c=>c.id===common.id))return {};
  await post('/teacher-comments',{expected_revision:latest.teacher_revision||0,comments:[...comments,{...comment,...(typeof record.instruction==='boolean'?{instruction:record.instruction}:{})}],
    ...(target.is_assignment?{comments_private:true}:{})});
  return {};
}
export function commentRetryable(error){
  return !['NOT_FOUND','READ_ONLY','INVALID_REQUEST','WORKSPACE_CHANGED','SAVE_REJECTED','FORBIDDEN','ASSIGNMENT_LOCKED'].includes(error?.code)&&
    (!error?.status||[408,409,425,429].includes(error.status)||error.status>=500);
}
