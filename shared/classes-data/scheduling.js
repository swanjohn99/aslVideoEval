import {fail} from './contracts.js';
import {shiftScheduledEndDays,rebaseCalendarTimezone,scheduleDate,scheduleTimestamp,calendarStartWithinEnd} from './schedule-dates.js';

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
  const zone=course.timezone||'UTC';
  const within=(start,end)=>calendarStartWithinEnd(start,end,zone);
  function visit(node,parent,parentNode){
    const start=finite(node?.starts_at),end=ownEnd(node);
    const bad=message=>fail((node?.title||node?.id||'Item')+': '+message,'INVALID_SCHEDULE',{entity_ids:[node?.id,parentNode?.id].filter(Boolean)});
    if(node?.starts_at!=null&&start===null||rawEnd(node)!=null&&end===null)bad('Choose valid schedule dates.');
    if(!within(start,end))bad('End date cannot precede start date.');
    if(parent){
      if(start!=null&&parent.start!=null&&start<parent.start||!within(parent.start,end))
        bad('Scheduled dates cannot precede the parent start date.');
      if(!within(start,parent.end)||end!=null&&parent.end!=null&&end>parent.end)
        bad('Scheduled dates cannot exceed the parent end date.');
    }
    const effective={start:start??parent?.start??null,end:end??parent?.end??null};
    if(!within(effective.start,effective.end))bad('Inherited end precedes start.');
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
  const cutoff=grace===0?due:shiftScheduledEndDays(due,grace,timezone);
  if(finite(cutoff)==null)throw new RangeError('Final submission date is outside the supported calendar range.');
  return cutoff;
}

/**
 * @typedef {{starts_at?: number|null, ends_at?: number|null}} ScheduleBounds
 * @typedef {ScheduleBounds & {type?: string, due_at?: number|null, closes_at?: number|null,
 *   grace_days?: number|null, close_origin?: string|null}} ScheduledItem
 */

/**
 * Resolve inherited dates and submission overrides in epoch milliseconds.
 * @param {ScheduleBounds & {timezone?: string}} course
 * @param {ScheduleBounds} unit
 * @param {ScheduledItem} item
 * @returns {{start: number|null, end: number|null, cutoff: number|null}}
 */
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

// Derive time-sensitive states from instants rather than cached booleans.
/**
 * Supply the academic end as due when the caller distinguishes late from open.
 * @param {{start?: number|null, due?: number|null, cutoff?: number|null}} bounds
 * @param {number} [now]
 * @returns {'upcoming'|'closed'|'late'|'open'}
 */
export function scheduleStatus({start=null,due=null,cutoff=null},now=Date.now()){
  if(start!=null&&now<start)return 'upcoming';
  if(cutoff!=null&&now>=cutoff)return 'closed';
  if(due!=null&&now>=due)return 'late';
  return 'open';
}
export function nextScheduleBoundary(values,now=Date.now()){
  let next=null;
  for(const value of values)if(Number.isFinite(value)&&value>now&&(next==null||value<next))next=value;
  return next;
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

const items=u=>u?.content_items??u?.items??[...(u?.lessons||[]),...(u?.assignments||[])];
const type=(n,fallback)=>n?.type||n?.kind||fallback;
const name=n=>n?.title||n?.name||'Untitled';
const kindLabel=k=>k[0].toUpperCase()+k.slice(1);
const endOf=n=>n.ends_at;
const leaves=u=>{
  const result=[],seen=new Set();
  function visit(n){if(!n||seen.has(n.id||n))return;seen.add(n.id||n);result.push(n);for(const child of n.replacement_children||[])visit(child);}
  for(const n of items(u))visit(n);
  return result;
};

// The academic boundaries constrain the graph; grace periods and manual
// assignment submission closures never restrict a parent schedule.
export function scheduleConstraints({kind,item,course,unit:parentUnit,timezone=course?.timezone||'UTC',originalTimezone=timezone,now=Date.now()}){
  const unit=kind==='unit'?item:kind==='class'?null:parentUnit??(course?.units||[]).find(u=>leaves(u).some(n=>n.id===item.id));
  const ancestors=kind==='class'?[]:kind==='unit'?[['class',course]]:[['class',course],['unit',unit]];
  const descendants=kind==='class'?(item.units||[]).flatMap(u=>[['unit',u],...leaves(u).map(n=>[type(n,'lesson'),n])]):kind==='unit'?leaves(item).map(n=>[type(n,'lesson'),n]):[];
  function boundary(k,n,side){
    if(!n)return null;
    let value=side==='start'?n.starts_at:endOf(n);
    if(value==null)return null;
    const manual=side==='end'&&n.end_origin==='manual_close'&&k!=='assignment';
    if(!manual&&value>now&&timezone!==originalTimezone)value=rebaseCalendarTimezone(value,originalTimezone,timezone);
    return {value,side,label:kindLabel(k)+' '+(side==='start'?'start date':k==='assignment'?'due date':'end date'),name:name(n),kind:k,id:n.id};
  }
  const parents=[...ancestors].reverse().flatMap(([k,n])=>[boundary(k,n,'start'),boundary(k,n,'end')]).filter(Boolean);
  const children=descendants.flatMap(([k,n])=>[boundary(k,n,'start'),boundary(k,n,'end')]).filter(Boolean);
  const strongest=(list,mode)=>list.reduce((best,b)=>!best||(mode==='max'?b.value>best.value:b.value<best.value)?b:best,null);
  const parentStart=strongest(parents.filter(b=>b.side==='start'),'max');
  const parentEnd=strongest(parents.filter(b=>b.side==='end'),'min');
  const childStart=strongest(children,'min'),childEnd=strongest(children,'max');
  const markers=[parentStart,parentEnd].filter(Boolean);
  function limits(side,other){
    const own=other==null?null:{value:other,side:side==='start'?'end':'start',label:side==='start'?(kind==='assignment'?'Assignment due date':'End date'):'Start date',name:'',kind:'self'};
    const lower=strongest([parentStart,side==='end'?own:null,side==='end'?childEnd:null].filter(Boolean),'max');
    const upper=strongest([parentEnd,side==='start'?own:null,side==='start'?childStart:null].filter(Boolean),'min');
    return {lower,upper,markers};
  }
  function violations(value,side,other){
    if(value==null)return []; // unbounded side (after resolving inheritance)
    const {lower,upper}=limits(side,other);
    return [lower&&(value<lower.value||side==='end'&&lower.side==='start'&&!calendarStartWithinEnd(lower.value,value,timezone))?lower:null,
      upper&&(value>upper.value||side==='start'&&upper.side==='end'&&!calendarStartWithinEnd(value,upper.value,timezone))?upper:null].filter(Boolean);
  }
  const allowed=(value,side,other)=>violations(value,side,other).length===0;
  // A publication instant may be later than the normal date-only start time.
  // Selecting its local calendar date must not open a child before its parent.
  function startForDate(date){
    const value=scheduleTimestamp(date,timezone);
    return value!=null&&parentStart&&value<parentStart.value&&scheduleDate(parentStart.value,timezone)===date?parentStart.value:value;
  }
  return {parentStart,parentEnd,childStart,childEnd,limits,allowed,violations,markers,startForDate,
    inherited:side=>(side==='start'?parentStart:parentEnd)?.value??null};
}

