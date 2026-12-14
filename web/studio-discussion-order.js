import {formatScheduleDay} from './schedule-dates.js';
import {nextScheduleBoundary} from '../shared/classes-data/scheduling.js';
// Presentation only; server-side visibility is enforced before these records arrive.
const compareCreated = (a,b) => (Number(a.created_at)||0)-(Number(b.created_at)||0) || String(a.id).localeCompare(String(b.id));
export function isStudioInstruction(item,{isAssignment=false}={}){
  // Older assignment-wide teacher notes were instructions/clarifications.
  return Boolean(item && (item.is_prompt || (item.is_teacher && (item.is_study_material ||
    item.instruction===true || (isAssignment && item.instruction!==false && !item.parent_comment_id)))));
}
// Private student views already identify the viewer; teacher review groups identify their student once.
export function showStudioCommentAuthor(item,{isAssignment=false,commentsPrivate=false,isTeacher=false,grouped=false,viewerId}={}){
  if (!item || isStudioInstruction(item,{isAssignment})) return false;
  if (item.is_teacher) return true;
  if (isTeacher && grouped) return false;
  return !(!isTeacher && (isAssignment || commentsPrivate) && viewerId != null && item.author_id === viewerId);
}
export function partitionStudioDiscussion(comments,{isAssignment=false}={}){
  const instructions=[],discussion=[];
  for(const item of comments||[]){
    (isStudioInstruction(item,{isAssignment})?instructions:discussion).push(item);
  }
  instructions.sort((a,b)=>Number(Boolean(b.is_prompt))-Number(Boolean(a.is_prompt))||compareCreated(a,b));
  return {instructions,discussion};
}
export function orderDiscussionThreads(comments){
  const ordered=[...(comments||[])].sort(compareCreated);
  const byId=new Map(ordered.map(c=>[c.id,c]));
  const rootId=c=>{
    const seen=new Set([c.id]);let current=c;
    while(current.parent_comment_id && byId.has(current.parent_comment_id)){
      if(seen.has(current.parent_comment_id))return c.id;
      seen.add(current.parent_comment_id);current=byId.get(current.parent_comment_id);
    }
    return current.id;
  };
  const children=new Map();
  for(const c of ordered){const root=rootId(c);if(root!==c.id){if(!children.has(root))children.set(root,[]);children.get(root).push(c);}}
  return ordered.filter(c=>rootId(c)===c.id).flatMap(c=>[c,...(children.get(c.id)||[])]);
}

// A timed comment targets its parent video, or the legacy item-level prompt.
export function studentTimedCommentVideo(item,comments,selected){
  if(!item.parent_comment_id){
    if(selected?.video_replaced_at&&Number(item.created_at||0)<=selected.video_replaced_at)return undefined;
    return selected?.asset_id?null:undefined;
  }
  const parent=comments.find(c=>c.id===item.parent_comment_id);
  if(parent){
    if(parent.video_replaced_at&&Number(item.created_at||0)<=parent.video_replaced_at)return undefined;
    return parent.asset_id?(parent.is_prompt?null:parent):undefined;
  }
  for(const comment of comments){
    const reply=comment.teacher_replies?.find(r=>r.id===item.parent_comment_id&&r.asset_id);
    if(reply)return {...reply,is_teacher:true,author_name:'Teacher',replyStudentId:comment.author_id};
  }
  return undefined;
}

export function studioStageAuthor(item,hasSelection=true){
  if(!hasSelection)return '';
  return !item||item.is_prompt||item.is_teacher?'Teacher':item.author_name||'Student';
}

// Class comment preferences are presentation policy, not assignment response permissions.
export function studioCommentOptions(item,{isTeacher=false,isSubmission=false}={}){
  const exempt=isTeacher||Boolean(item?.is_assignment&&isSubmission);
  return {video:exempt||item?.allow_video_comments!==false,text:exempt||item?.allow_text_comments!==false};
}
export function studioCommentFormatAllowed(options,{video=false,text=false}={}){
  return (options.video||!video)&&(options.text||!text)&&(options.video||options.text);
}

// These are the effective dates already projected from class, unit and item.
// The server still enforces all participation restrictions.
export function studioParticipationStart(item,{isTeacher=false,now=Date.now()}={}){
  if(isTeacher||!item)return null;
  const raw=item.effective_starts_at??item.release_at??item.starts_at;
  const start=Number(raw);
  return raw!=null&&Number.isFinite(start)&&start>now?start:null;
}
// An assignment's own cutoff includes the scheduled grace period or manual close.
// Do not substitute a parent class end or the academic due date.
function assignmentCutoff(item,{isTeacher=false}={}){
  if(isTeacher||!item)return null;
  const raw=item.is_assignment?item.closes_at:item.ends_at;
  const end=Number(raw);
  return raw!=null&&raw!==''&&Number.isFinite(end)?end:null;
}
export function studioParticipationEnd(item,{isTeacher=false,now=Date.now()}={}){
  const cutoff=assignmentCutoff(item,{isTeacher});
  return cutoff!==null&&now>=cutoff?cutoff:null;
}
function participationDate(item,timestamp,includeTime){
  const format={dateStyle:'medium',...(includeTime?{timeStyle:'short'}:{}),timeZone:item.schedule_timezone||'UTC'};
  try{return new Intl.DateTimeFormat(undefined,format).format(timestamp);}
  catch{return new Intl.DateTimeFormat(undefined,{...format,timeZone:'UTC'}).format(timestamp);}
}
export function studioParticipationMessage(item,options={}){
  const start=studioParticipationStart(item,options);
  const end=studioParticipationEnd(item,options);
  if(start!==null)return 'Class participation starts on '+participationDate(item,start,true)+' ('+(item.schedule_timezone||'UTC')+').'+
    (item.is_assignment?' You can add a response once the assignment opens.':'');
  if(end!==null)return (item.is_assignment?'Assignment':'Lesson')+' participation ended on '+participationDate(item,end,true)+' ('+(item.schedule_timezone||'UTC')+'). '+(item.is_assignment?'New responses':'New comments')+' are no longer accepted.';
  return '';
}
export function studioResponseButtonLabel(item,options={}){
  if(options.isTeacher||!item?.is_assignment)return '+ Add comment';
  const start=studioParticipationStart(item,options);
  if(start!==null)return 'Starts on '+participationDate(item,start,true);
  const end=studioParticipationEnd(item,options);
  return end!==null?'Ended on '+formatScheduleDay(end,item.schedule_timezone||'UTC',item.cutoff_is_scheduled??(item.close_origin!=='manual_close')):'+ Add response';
}
export function studioParticipationNextChange(item,{isTeacher=false,now=Date.now()}={}){
  const start=studioParticipationStart(item,{isTeacher,now});
  const cutoff=assignmentCutoff(item,{isTeacher});
  return nextScheduleBoundary([start,cutoff],now);
}
