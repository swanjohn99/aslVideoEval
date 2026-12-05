import {canonicalJson, fail, validateAction, hashJson} from '../../../shared/classes-data/contracts.js';
import {materializeClass, classRecords, definitionRevision, validateClass} from '../../../shared/classes-data/model.js';
import {rebaseCalendarTimezone, shiftCalendarDays} from '../../../web/schedule-dates.js';

const equal = (a,b) => canonicalJson(a) === canonicalJson(b);
const clone = v => structuredClone(v);
const error = (message, ids, code='INVALID_DOCUMENT') => fail(message,code,{entity_ids:ids});
const index = c => new Map(c ? [...classRecords(c)].map(r=>[r.value.id,r]) : []);
const cutoff = (item,now) => Math.min(item.closes_at ?? now,now);
const strip = ({revision,...c})=>c;

function rebaseDates(next,old,zone,previousZone,now) {
  if(!old || zone===previousZone)return;
  for(const field of ['starts_at','ends_at','due_at','closes_at']){
    const origin=field==='starts_at'?'start_origin':field==='ends_at'?'end_origin':'close_origin';
    if(old[field]>now && next[field]===old[field] &&
       !(field!=='due_at' && ['manual_close','publish'].includes(old[origin]))) {
      next[field]=rebaseCalendarTimezone(old[field],previousZone,zone);
    }
  }
}

function applyActions(course,old,actions,now,members){
  const current=index(course), previous=index(old);
  const targets=new Map();
  for(const a of actions){
    validateAction(a);
    if(!current.has(a.entity_id)) {
      if(a.kind==='delete'&&previous.has(a.entity_id))continue;
      error('Action target missing',[a.entity_id]);
    }
    const r=current.get(a.entity_id);
    if(a.entity_type && a.entity_type!==(r.kind==='item'?r.value.type:r.kind))error('Wrong action entity type',[a.entity_id]);
    if(a.kind==='delete')error('Deleted entity still present in submitted tree',[a.entity_id]);
    const list=targets.get(a.entity_id)??[];list.push(a);targets.set(a.entity_id,list);
  }
  function actionsFor(v, parent, inheritedPublish=false){
    const before=previous.get(v.id)?.value;
    const list=targets.get(v.id)??[];
    // Snapshot data is not authority for lifecycle or version identifiers.
    v.publication_state=before?.publication_state??'draft';
    if(before && before.end_origin==='manual_close'){
      v.ends_at=before.ends_at;v.end_origin=before.end_origin;
    }
    if(v.type==='assignment'&&before){
      for(const field of ['group_id','version','predecessor_id'])
        if(v[field]!==before[field])error('Assignment identity cannot change',[v.id]);
      if(before.close_origin==='manual_close'){
        v.closes_at=before.closes_at;v.close_origin=before.close_origin;
      }
      if(!list.some(a=>a.kind==='roster'))v.submission_student_ids=clone(before.submission_student_ids);
    }
    if(v.type==='assignment'&&!before && (v.version!==1||v.predecessor_id!==null))
      error('New assignment must begin at version one',[v.id]);
    if(v.type==='assignment'&&!before){
      if(members===undefined)error('Authoritative membership required for new assignments',[v.id],'RETRYABLE');
      v.submission_student_ids=clone(members);
    }
    let publishAll=inheritedPublish;
    if(inheritedPublish){
      v.publication_state='published';
      if(before?.publication_state!=='published'||v.starts_at===null){
        v.starts_at=Math.max(parent?.starts_at??now,now);v.start_origin='publish';
      }
    }
    for(const a of list){
      switch(a.kind){
        case 'draft':v.publication_state='draft';publishAll=false;break;
        case 'publish':
        case 'publish_all':
          v.publication_state='published';
          if(before?.publication_state!=='published'){
            v.starts_at=parent?.starts_at>now?parent.starts_at:now;v.start_origin='publish';
          }
          if(a.kind==='publish_all')publishAll=true;
          break;
        case 'close':
          if(v.type==='assignment'){v.closes_at=cutoff(v,now);v.close_origin='manual_close';}
          else {v.ends_at=Math.min(v.ends_at??now,now);v.end_origin='manual_close';}
          break;
        case 'roster':
          if(v.type!=='assignment')error('Roster requires an assignment',[v.id]);
          v.submission_student_ids=clone(a.student_ids);break;
        case 'schedule':
          for(const k of ['starts_at','ends_at','due_at','grace_days','closes_at'])
            if(Object.hasOwn(a,k)){
              if(!Object.hasOwn(v,k)||k==='grace_days'&&a[k]===null)error('Invalid schedule field',[v.id],'INVALID_SCHEDULE');
              v[k]=a[k];
              if(k==='starts_at')v.start_origin='scheduled';
              if(k==='ends_at')v.end_origin='scheduled';
              if(k==='closes_at')v.close_origin='scheduled';
            }
          if(v.type==='assignment'&&!Object.hasOwn(a,'closes_at')&&v.close_origin!=='manual_close'&&
            (Object.hasOwn(a,'due_at')||Object.hasOwn(a,'grace_days'))){
            v.closes_at=v.due_at===null?null:shiftCalendarDays(v.due_at,v.grace_days,course.timezone);
            v.close_origin='scheduled';
          }
          break;
      }
    }
    return publishAll;
  }
  const all=actionsFor(course,null);
  for(const u of course.units){
    const children=actionsFor(u,course,all);
    for(const item of u.items)actionsFor(item,u,children);
  }
}

// Pure per-class reconciliation. The caller must supply the authoritative fenced
// activity read, never browser activity. The fixture implementation materializes
// one class, not the workspace; a streaming record spool is a follow-up.
export async function reconcileClass(old,next,state,saveId,actions=[]){
  old=old?clone(old):null;next=next?clone(next):null;
  if(!old&&!next)error('Missing class',[]);
  const classId=(old??next).id,now=state.clock.now;
  if(old&&next&&old.id!==next.id)error('Cross-class move',[old.id,next.id]);
  const original=index(old), incoming=index(next);
  const events=state.activity.filter(e=>e.command.class_id===classId);
  const byAssignment=new Map(), groupSubmitters=new Map(), highest=new Map();
  for(const r of original.values())if(r.value.type==='assignment'){
    const v=r.value;
    highest.set(v.group_id,Math.max(highest.get(v.group_id)??0,v.version));
  }
  for(const e of events){
    const v=original.get(e.command.assignment_id)?.value;
    if(!v || v.type!=='assignment'||v.version!==e.command.version ||
      v.definition_revision!==e.command.definition_revision)error('Activity does not match retained definition',[e.command.assignment_id]);
    const list=byAssignment.get(v.id)??[];list.push(e);byAssignment.set(v.id,list);
    if(e.command.kind==='submitted'){
      const set=groupSubmitters.get(v.group_id)??new Set();set.add(e.student_id);groupSubmitters.set(v.group_id,set);
    }
  }
  const retained=[],replacements=[];
  for(const a of actions)if(a.kind==='delete'&&byAssignment.has(a.entity_id))
    error('Accepted student work prevents deletion',[a.entity_id],'PROTECTED_DELETION');
  if(old&&old.ends_at!==null&&old.ends_at<=now){
    if(next&&!equal(strip(old),strip(next))||actions.length)error('Ended class is read-only',[classId],'INVALID_SCHEDULE');
    return {course:old,retained_ids:[],replacements:[]};
  }
  const deletingClass=!next;
  if(!next){
    if(!byAssignment.size)return {course:null,retained_ids:[],replacements:[]};
    next={...old,units:[]};retained.push(classId);
  }
  for(const r of incoming.values()){
    const prior=original.get(r.value.id);
    if(prior&&(prior.parent_id!==r.parent_id || prior.kind!==r.kind ||
      prior.value.type!==r.value.type))error('Moving existing entities is unsupported',[r.value.id]);
  }
  if(old){
    rebaseDates(next,old,next.timezone,old.timezone,now);
    for(const u of next.units){
      rebaseDates(u,original.get(u.id)?.value,next.timezone,old.timezone,now);
      for(const item of u.items)rebaseDates(item,original.get(item.id)?.value,next.timezone,old.timezone,now);
    }
  }
  // Apply explicit intentions before preservation so a delete cannot erase work.
  applyActions(next,old,deletingClass?actions.filter(a=>a.kind!=='delete'||a.entity_id!==classId):actions,now,state.members);
  for(const oldUnit of old?.units??[]){
    let unit=next.units.find(u=>u.id===oldUnit.id);
    for(const item of oldUnit.items){
      if(!byAssignment.has(item.id))continue;
      if(!unit){unit={...oldUnit,items:[]};next.units.push(unit);retained.push(unit.id);}
      const pos=unit.items.findIndex(i=>i.id===item.id);
      if(pos<0){unit.items.push(clone(item));retained.push(item.id);continue;}
      const edited=unit.items[pos];
      if(await definitionRevision(edited)===item.definition_revision)continue;
      const submitted=new Set(byAssignment.get(item.id).filter(e=>e.command.kind==='submitted').map(e=>e.student_id));
      const group=groupSubmitters.get(item.group_id)??new Set();
      const version=(highest.get(item.group_id)??item.version)+1;highest.set(item.group_id,version);
      const replacement={...edited,id:'replacement:'+await hashJson([saveId,item.id]),version,
        group_id:item.group_id,predecessor_id:item.id,publication_state:'draft',
        submission_student_ids:edited.submission_student_ids.filter(s=>!group.has(s)||
          actions.some(a=>a.kind==='roster'&&a.entity_id===item.id&&a.student_ids.includes(s)))};
      replacement.definition_revision=await definitionRevision(replacement);
      unit.items.splice(pos,1,{...item,closes_at:cutoff(item,now),close_origin:'manual_close',
        submission_student_ids:[...submitted]},replacement);
      retained.push(item.id);replacements.push(replacement.id);
    }
  }
  const versions=new Set();
  for(const u of next.units)for(const item of u.items)if(item.type==='assignment'){
    const key=JSON.stringify([item.group_id,item.version]);
    if(versions.has(key))error('Duplicate assignment group version',[item.id]);
    versions.add(key);item.definition_revision=await definitionRevision(item);
  }
  next.revision=old?old.revision+(equal(strip(old),strip(next))?0:1):1;
  for await(const ignored of validateClass(classRecords(next))){void ignored;}
  return {course:next,retained_ids:[...new Set(retained)],replacements};
}

export async function planClass(base_records,submitted_records,current_state,save_id){
  const old=await materializeClass(base_records),next=await materializeClass(submitted_records);
  const result=await reconcileClass(old,next,current_state,save_id);
  return {records:classRecords(result.course),retained_ids:result.retained_ids,view_input:classRecords(result.course)};
}
