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

export function studioStageAuthor(item,hasSelection=true){
  if(!hasSelection)return '';
  return !item||item.is_prompt||item.is_teacher?'Teacher':item.author_name||'Student';
}

// These are the effective dates already projected from class, unit and item.
// The server still enforces all participation restrictions.
export function studioParticipationStart(item,{isTeacher=false,now=Date.now()}={}){
  if(isTeacher||!item)return null;
  const raw=item.effective_starts_at??item.release_at??item.starts_at;
  const start=Number(raw);
  return raw!=null&&Number.isFinite(start)&&start>now?start:null;
}
export function studioParticipationMessage(item,options){
  const start=studioParticipationStart(item,options);
  if(start===null)return '';
  let date;
  try{
    date=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short',timeZone:item.schedule_timezone||'UTC'}).format(start);
  }catch{
    date=new Date(start).toLocaleString();
  }
  return 'Class participation starts on '+date+' ('+(item.schedule_timezone||'UTC')+').';
}
