// Pure archive projection. Only data already scoped to the requesting student
// may enter this function. Unknown fields are intentionally not exported.
import {publicVideoFeedback} from './video-feedback.js';
import {normalizeCommentRichText} from './comment-rich-text.js';
import {validAttachmentNode} from './rich-text-attachment.js';

const list=v=>Array.isArray(v)?v:[];
const validId=v=>typeof v==='string'&&v.length>0&&v.length<=128;
const text=v=>typeof v==='string'?v:'';
const number=v=>Number.isFinite(v)?v:null;
const own=(v,k)=>v!=null&&Object.hasOwn(v,k);
const published=v=>v?.publication_state==='published';
const visibleComment=v=>v&&v.status!=='draft'&&v.comment_kind!=='question'&&!v.question&&validId(v.id);

function legacyDescription(value,depth=0){
  if(typeof value==='string')return value;
  if(!Array.isArray(value)||depth>12)return [];
  return value.flatMap(node=>{
    if(!node||typeof node!=='object')return [];
    if(validAttachmentNode(node))return [{type:'attachment',id:node.id,name:node.name,size:node.size,created_at:node.created_at}];
    if(typeof node.text==='string')return [{...(node.type==='text'?{type:'text'}:{}),text:node.text}];
    if(!Array.isArray(node.children))return [];
    // Preserve text of legacy formatting, never arbitrary markup/URLs.
    return [{type:'paragraph',children:legacyDescription(node.children,depth+1)}];
  });
}
function comment(c){
  const out={id:c.id,body:text(c.body),status:'published',asset_id:validId(c.asset_id)?c.asset_id:null,
    timestamp:number(c.timestamp),created_at:number(c.created_at),comment_kind:c.asset_id?'video':'text'};
  for(const field of ['parent_comment_id','target_comment_id'])if(validId(c[field]))out[field]=c[field];
  if(typeof c.instruction==='boolean')out.instruction=c.instruction;
  if(Array.isArray(c.rich_text))out.rich_text=normalizeCommentRichText(c.rich_text);
  if(Array.isArray(c.feedback))out.feedback=publicVideoFeedback(c.feedback);
  return out;
}
function comments(values){return list(values).filter(visibleComment).map(comment);}
function node(n){return {id:n.id,title:text(n.title),publication_state:'published',starts_at:number(n.starts_at),ends_at:number(n.ends_at)};}
function submitted(value){
  if(!value||typeof value!=='object')return null;
  const out={};
  if(typeof value.written?.text==='string')out.written={text:value.written.text,submitted_at:number(value.written.submitted_at)};
  if(validId(value.video?.asset_id))out.video={asset_id:value.video.asset_id,submitted_at:number(value.video.submitted_at),recording_source:value.video.recording_source==='camera'?'camera':'uploaded'};
  if(value.quiz)out.quiz={completed:value.quiz.completed===true,answers:list(value.quiz.answers).filter(a=>validId(a?.question_id)&&typeof a.answer==='string').map(a=>({question_id:a.question_id,answer:a.answer,answered_at:number(a.answered_at)}))};
  return Object.keys(out).length?out:null;
}
function publishedFeedback(value){
  if(typeof value==='string')return {written:value};
  if(!value||typeof value!=='object')return null;
  const out={};
  for(const field of ['written','text','feedback','grade','score']){
    if(typeof value[field]==='string'||(['grade','score'].includes(field)&&Number.isFinite(value[field])))out[field]=value[field];
  }
  if(Array.isArray(value.feedback))out.feedback=publicVideoFeedback(value.feedback);
  return Object.keys(out).length?out:null;
}
export function projectClassArchive({course,ownerId,includeInstructions=false,responses=[],threads=[],teacherComments=[],deniedAssignmentIds=null,assignmentAccessRevision=0,createdAt=Date.now(),revision}){
  if(!published(course)||!validId(ownerId)||!validId(course.id))throw Error('Published class and authenticated account are required.');
  const deniedSet=deniedAssignmentIds instanceof Set
    ? deniedAssignmentIds
    : new Set(Array.isArray(deniedAssignmentIds)?deniedAssignmentIds:[]);
  const allowed=includeInstructions===true&&course.allow_content_export===true;
  const byItem=new Map();
  const broadcasts=new Map();
  if(allowed)for(const row of list(teacherComments)){
    if(row?.class_id===course.id&&validId(row.lesson_id))broadcasts.set(row.lesson_id,list(row.comments));
  }
  const projected={...node(course),timezone:text(course.timezone)||'UTC',deadline_time:text(course.deadline_time)||'23:59',
    allow_content_export:allowed,units:list(course.units).filter(published).map(unit=>({...node(unit),items:list(unit.items).filter(i=>published(i)&&['lesson','assignment'].includes(i.type)&&!(i.type==='assignment'&&deniedSet.has(i.id))).map(item=>{
      const out={...node(item),type:item.type,comments_private:true};
      if(item.type==='assignment'){
        out.group_id=validId(item.group_id)?item.group_id:item.id;
        out.version=Number.isSafeInteger(item.version)?item.version:1;
        out.grace_days=Number.isSafeInteger(item.grace_days)?item.grace_days:0;
        out.closes_at=number(item.closes_at);
      }
      byItem.set(item.id,out);
      // Linked content must be resolved against current server authority by a
      // later stage; don't copy potentially stale embedded library definitions.
      const linked=item.source?.mode==='link'||item.reuse_mode==='link'||(item.library_id&&item.reuse_mode!=='copy'&&item.source?.mode!=='copy');
      if(allowed&&!linked){
        if(validId(item.asset_id))out.asset_id=item.asset_id;
        if(own(item,'description'))out.description=legacyDescription(item.description);
      }else if(allowed&&linked)out.instruction_unavailable=true;
      if(allowed){
        // Match live Studio precedence: visible embedded instructions first,
        // then class-native teacher broadcasts (including linked-item discussions).
        const seen=new Set();
        out.comments=comments([...(linked?[]:list(item.comments)),...list(broadcasts.get(item.id))]).filter(c=>{
          if(seen.has(c.id))return false;
          seen.add(c.id);return true;
        });
      }
      return out;
    })}))};
  const safeResponses=list(responses).filter(r=>r?.student_id===ownerId&&r.class_id===course.id&&byItem.get(r.assignment_id)?.type==='assignment'&&r.submitted_at!=null).map(r=>({
    assignment_id:r.assignment_id,submitted_at:number(r.submitted_at),assignment_version:number(r.assignment_version),
    submitted_data:submitted(r.submitted_data),published_feedback_data:publishedFeedback(r.published_feedback_data),
    published_at:number(r.published_at)
  }));
  const safeThreads=list(threads).filter(r=>r?.student_id===ownerId&&r.class_id===course.id&&byItem.has(r.lesson_id)).map(r=>{
    const ownComments=comments(r.comments);
    const ownIds=new Set(ownComments.map(c=>c.id));
    return {item_id:r.lesson_id,comments:ownComments,
      teacher_replies:comments(r.teacher_replies).filter(c=>ownIds.has(c.target_comment_id)),
      teacher_evaluations:list(r.teacher_evaluations).filter(e=>ownIds.has(e?.target_comment_id)).map(e=>({target_comment_id:e.target_comment_id,feedback:publicVideoFeedback(e.feedback)})).filter(e=>e.feedback.length)};
  });
  const accessRev=Number.isSafeInteger(assignmentAccessRevision)&&assignmentAccessRevision>0?assignmentAccessRevision:0;
  return {format:'clipresponse-class-archive-manifest',version:1,owner_id:ownerId,created_at:createdAt,class_revision:revision,
    ...(accessRev?{assignment_access_revision:accessRev}:{}),
    includes_instructional_content:allowed,course:projected,responses:safeResponses,threads:safeThreads};
}
