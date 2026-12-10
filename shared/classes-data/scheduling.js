import {fail} from './contracts.js';
import {shiftCalendarDays,rebaseCalendarTimezone} from './schedule-dates.js';

const children=node=>Array.isArray(node?.units)?node.units:Array.isArray(node?.items)?node.items:[];
const finite=value=>Number.isSafeInteger(value)&&Math.abs(value)<=8.64e15?value:null;
const max=(a,b)=>a==null?b:b==null?a:Math.max(a,b);
const min=(a,b)=>a==null?b:b==null?a:Math.min(a,b);
const rawEnd=item=>item?.type==='assignment'&&Object.hasOwn(item,'due_at')?item.due_at:item?.ends_at;
const ownEnd=item=>finite(rawEnd(item));

// Runtime bounds also protect students reading older, inconsistent schedules.
export function effectiveSchedule(...nodes){
  let start=null,end=null;
  for(const node of nodes){start=max(start,finite(node?.starts_at));end=min(end,ownEnd(node));}
  return {start,end};
}

export function validateScheduleHierarchy(course){
  function visit(node,parent,parentNode){
    const start=finite(node?.starts_at),end=ownEnd(node);
    const bad=message=>fail((node?.title||node?.id||'Item')+': '+message,'INVALID_SCHEDULE',{entity_ids:[node?.id,parentNode?.id].filter(Boolean)});
    if(node?.starts_at!=null&&start===null||rawEnd(node)!=null&&end===null)bad('Choose valid schedule dates.');
    if(start!=null&&end!=null&&end<start)bad('End date cannot precede start date.');
    if(parent){
      if(start!=null&&parent.start!=null&&start<parent.start||end!=null&&parent.start!=null&&end<parent.start)
        bad('Scheduled dates cannot precede the parent start date.');
      if(start!=null&&parent.end!=null&&start>parent.end||end!=null&&parent.end!=null&&end>parent.end)
        bad('Scheduled dates cannot exceed the parent end date.');
    }
    const effective={start:start??parent?.start??null,end:end??parent?.end??null};
    if(effective.start!=null&&effective.end!=null&&effective.end<effective.start)bad('Inherited end precedes start.');
    if(node?.type==='assignment'){
      if(!Number.isSafeInteger(node.grace_days??0)||(node.grace_days??0)<0)bad('Grace period must be nonnegative whole days.');
      try{scheduledFinalSubmission(effective.end,node.grace_days??0,course.timezone||'UTC');}
      catch{bad('Final submission date is outside the supported calendar range.');}
    }
    for(const child of children(node))visit(child,effective,node);
  }
  visit(course,null,null);
  return course;
}

export function scheduledFinalSubmission(due,grace=0,timezone='UTC'){
  if(due==null)return null;
  if(!Number.isSafeInteger(grace)||grace<0)throw new RangeError('Choose a nonnegative whole-day grace period.');
  const cutoff=grace===0?due:shiftCalendarDays(due,grace,timezone);
  if(finite(cutoff)==null)throw new RangeError('Final submission date is outside the supported calendar range.');
  return cutoff;
}

export function participationWindow(course,unit,item){
  const {start,end}=effectiveSchedule(course,unit,item);
  if(item?.type!=='assignment')return {start,end,cutoff:end};
  const stored=finite(item.closes_at);
  const scheduled=scheduledFinalSubmission(end,item.grace_days??0,course?.timezone||'UTC');
  // Preserve old explicit cutoffs and extensions; recalculated schedules use the
  // common formula. A manual closure can only shorten the scheduled window.
  const cutoff=item.close_origin==='manual_close'?min(scheduled,stored):
    item.close_origin!=='scheduled'&&stored!=null?stored:scheduled;
  return {start,end,cutoff};
}

export function refreshAssignmentCutoffs(course,previousCourse){
  const previous=new Map();
  for(const unit of previousCourse?.units||[])for(const item of unit.items||[]){
    if(item.type==='assignment')previous.set(item.id,{item,unit});
  }
  for(const unit of course.units||[])for(const item of unit.items||[]){
    if(item.type!=='assignment'||item.close_origin==='manual_close')continue;
    const before=previous.get(item.id),due=effectiveSchedule(course,unit,item).end;
    const oldDue=before?effectiveSchedule(previousCourse,before.unit,before.item).end:null;
    if(!before||due!==oldDue||item.ends_at!==before.item.ends_at||item.grace_days!==before.item.grace_days||course.timezone!==previousCourse?.timezone||before.item.close_origin==='manual_close'){
      item.closes_at=scheduledFinalSubmission(due,item.grace_days??0,course.timezone||'UTC');
      item.close_origin='scheduled';
    }
  }
}

export function rebaseFutureSchedules(course,from,to,now){
  if(!from||!to||from===to)return;
  function visit(node){
    if(node.starts_at!=null&&node.starts_at>now)node.starts_at=rebaseCalendarTimezone(node.starts_at,from,to);
    if(node.ends_at!=null&&node.ends_at>now&&node.end_origin!=='manual_close')node.ends_at=rebaseCalendarTimezone(node.ends_at,from,to);
    for(const child of children(node))visit(child);
  }
  visit(course);
}

export function initializePublishedStart(course,node,instant){
  if(node.starts_at!=null)return;
  const had=Object.hasOwn(node,'start_origin'),origin=node.start_origin;
  node.starts_at=instant;node.start_origin='publish';
  try{validateScheduleHierarchy(course);}catch(error){
    node.starts_at=null;
    if(had)node.start_origin=origin;else delete node.start_origin;
    if(error.code!=='INVALID_SCHEDULE')throw error;
  }
}
