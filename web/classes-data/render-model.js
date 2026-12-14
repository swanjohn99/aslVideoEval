import {searchTeachingClasses} from '../cloud-portal-order.js';
import {organizerSelection} from '../class-organization.js';
import {validateScheduleHierarchy,refreshAssignmentCutoffs,rebaseFutureSchedules,initializePublishedStart,participationWindow} from '../../shared/classes-data/scheduling.js';
import {defaultAssessment,hasLegacyAssessment,validateInstructionalContent} from '../../shared/classes-data/instructional-content.js';
import {workspaceError} from './workspace-store.js';

const copy=structuredClone;
const fail=(code,message)=>{throw workspaceError(code,message);};
const arrays=v=>Array.isArray(v)?v:[];
const title=v=>v.title??v.name??'';
function aliases(value,position){
  return {...copy(value),title:title(value),name:title(value),position,
    publication_state:value.publication_state??'draft'};
}
function renderItem(item,position){
  const result=aliases(item,position);
  result.kind=item.type;result.content_type=item.type;
  result.replacement_children=arrays(item.replacement_children).map(renderItem);
  return result;
}
function renderUnit(unit,position){
  const items=arrays(unit.items).map(renderItem);
  return {...aliases(unit,position),content_items:items,
    lessons:items.filter(i=>i.type==='lesson'),assignments:items.filter(i=>i.type==='assignment'),
    lessons_revision:unit.lessons_revision??unit.revision??0};
}
export function isInactiveClass(course,now=Date.now()){
  return Boolean(course&&course.publication_state!=='draft'&&course.ends_at!=null&&course.ends_at<=now);
}
export function partitionWorkspaceClasses(classes,now=Date.now()){
  const active=[],inactive=[];
  for(const course of arrays(classes)){
    if(isInactiveClass(course,now))inactive.push(course);
    else active.push(course);
  }
  return {active,inactive};
}
export function renderClass(course,position,now=Date.now(),{readOnly=false}={}){
  const past=readOnly||isInactiveClass(course,now);
  const status=course.archived_at?'archived':course.publication_state==='draft'?'draft':
    course.starts_at!=null&&course.starts_at>now?'future':past?'past':'current';
  return {...aliases(course,position),status,read_only:past,inactive:past,timing_revision:course.timing_revision??course.revision??0,
    units:arrays(course.units).map(renderUnit),tag_names:arrays(course.tags).map(t=>typeof t==='string'?t:t.name),
    schedule_timezone:course.timezone,submission_timezone:course.timezone,submission_deadline_time:course.deadline_time};
}
export function renderWorkspace(workspace,dashboard={},inactiveWorkspace=null,now=Date.now()){
  const inactiveList=arrays(inactiveWorkspace?.classes);
  const inactiveIds=new Set(inactiveList.map(c=>c.id));
  const activeList=arrays(workspace.classes).filter(c=>!inactiveIds.has(c.id));
  const rendered=[
    ...activeList.map((c,i)=>renderClass(c,i,now,{readOnly:false})),
    ...inactiveList.map((c,i)=>renderClass(c,activeList.length+i,now,{readOnly:true}))
  ];
  return {...copy(dashboard),content_lifecycle_active:true,classes_teaching:rendered,
    classes_participating:copy(dashboard.classes_participating||[]),
    revision:workspace.revision,inactive_revision:inactiveWorkspace?.revision??0};
}
export function searchWorkspace(courses,query,periods=new Set(['current','past','future','archived','draft','inactive'])){
  return searchTeachingClasses(courses,periods,query,c=>c.tag_names||[]);
}
export function organizerData(courses,preferences=null,view='teaching'){
  const labels=new Map(),memberships=[],favorites=[];
  for(const c of courses){
    if(c.favorite)favorites.push(c.id);
    for(const raw of arrays(c.tags)){
      const label=typeof raw==='string'?{id:raw,name:raw,revision:0}:raw;
      labels.set(label.id,copy(label));memberships.push({class_id:c.id,label_id:label.id});
    }
  }
  const list=[...labels.values()];
  return {labels:list,memberships,favorites,selection:organizerSelection(preferences,list,view)};
}
function locateInClasses(classes,id){
  function walk(records,kind,parent,course){
    for(let i=0;i<records.length;i++){
      const entity=records[i], owner=course||(kind==='class'?entity:null);
      if(entity.id===id)return {entity,records,index:i,kind:entity.type||kind,parent,course:owner};
      const nested=walk(arrays(entity.units),'unit',entity,owner)||walk(arrays(entity.items),'item',entity,owner);
      if(nested)return nested;
    }
    return null;
  }
  return walk(arrays(classes),'class',null,null);
}
function locate(workspace,id){return locateInClasses(workspace.classes,id);}
export const findEntity=(workspace,id)=>locate(workspace,id)?.entity;
const newId=()=>globalThis.crypto.randomUUID();
const protectedFields=new Set(['id','type','revision','teacher_id','publication_state','units','items','submission_student_ids','definition_revision','group_id','version','predecessor_id','replacement_children','synced_library_revision','source_deleted']);
function patch(entity,fields){
  for(const [key,value] of Object.entries(fields||{})){
    if(protectedFields.has(key))fail('INVALID_EDIT','Protected field: '+key);
    entity[key]=copy(value);
  }
}
function copyClass(source,id,name,allocate){
  const result=copy(source);
  const scrub=(record,nextId)=>{
    record.id=nextId;record.publication_state='draft';
    record.starts_at=null;record.ends_at=null;
    for(const key of ['revision','definition_revision','group_id','predecessor_id','replacement_children','submission_student_ids','archived_at','deleted_at','closes_at','close_origin','start_origin','end_origin','source_deleted','synced_library_revision'])
      delete record[key];
    const mode=record.source?.mode||record.reuse_mode||null;
    const linked=mode==='link'||(mode!=='copy'&&Boolean(record.library_id));
    if(!linked){
      delete record.template_slot_id;
      delete record.source_chain;
    }else if(Array.isArray(record.source_chain)&&source.library_id){
      record.source_chain=record.source_chain.filter(linkId=>linkId!==source.library_id);
      if(!record.source_chain.length)delete record.source_chain;
    }
    if(record.type==='assignment'){record.group_id=nextId;record.version=1;record.predecessor_id=null;record.submission_student_ids=[];record.grace_days=0;record.closes_at=null;record.close_origin=null;}
    for(const child of [...arrays(record.units),...arrays(record.items)])scrub(child,allocate());
  };
  scrub(result,id);
  for(const rootKey of ['library_id','reuse_mode','source','template_slot_id','source_chain'])delete result[rootKey];
  result.title=name;delete result.name;result.revision=0;result.favorite=false;delete result.allow_content_export;return result;
}
// Explicit commands are the only teacher mutation seam. Unknown operations
// fail closed rather than allowing an accidental legacy API write.
export function applyCommand(input,command,{allocate=newId,now=Date.now,inactiveClasses=[],lockedIds=new Set()}={}){
  const workspace=copy(input);
  let hit=command.target_id?locate(workspace,command.target_id):null;
  const inactiveHit=!hit&&command.target_id?locateInClasses(inactiveClasses,command.target_id):null;
  if(command.target_id&&!hit){
    if(inactiveHit){
      if(command.type==='copy'&&inactiveHit.kind==='class')hit=inactiveHit;
      else fail('READ_ONLY','Past classes are read-only.');
    }else fail('TARGET_DELETED','Item no longer exists.');
  }
  if(hit&&command.type!=='copy'&&!(command.type==='delete'&&hit.kind==='class')&&isInactiveClass(hit.course,now()))fail('READ_ONLY','Past classes are read-only.');
  const entity=hit?.entity;
  const previousCourse=hit?.course?copy(hit.course):null;
  const need=()=>{if(!entity)fail('INVALID_EDIT','A target is required.');};
  const isLocked=id=>lockedIds instanceof Set?lockedIds.has(id):Array.isArray(lockedIds)?lockedIds.includes(id):false;
  switch(command.type){
    case 'patch':{
      need();const fields=command.fields||{};
      const oldZone=entity.timezone;
      if(hit.kind==='class'&&Object.hasOwn(fields,'timezone'))rebaseFutureSchedules(entity,oldZone,fields.timezone,now());
      patch(entity,fields);
      if(Object.hasOwn(fields,'starts_at'))entity.start_origin='scheduled';
      if(Object.hasOwn(fields,'ends_at'))entity.end_origin='scheduled';
      if(entity.type==='assignment'){
        if(Object.hasOwn(fields,'closes_at'))entity.close_origin='manual_close';
      }
      if(entity.type==='lesson'||entity.type==='assignment')validateInstructionalContent(entity);
      break;
    }
    case 'replace':{
      need();
      if(hit.kind!=='assignment')fail('INVALID_EDIT','Replacement requires an assignment.');
      const instant=now();
      const priorRoster=Array.isArray(entity.submission_student_ids)?copy(entity.submission_student_ids):[];
      const submittedSet=new Set(Array.isArray(command.submitted_student_ids)?command.submitted_student_ids:[]);
      // Close the previous version to new submissions.
      entity.closes_at=Math.min(participationWindow(hit.course,hit.parent,entity).cutoff??instant,instant);
      entity.close_origin='manual_close';
      if(submittedSet.size){
        entity.submission_student_ids=priorRoster.filter(id=>submittedSet.has(id));
      }
      // Build the draft replacement starting from the previous version's definition and eligible list.
      const replacementId=command.new_id||allocate();
      if(locate(workspace,replacementId))fail('INVALID_EDIT','Duplicate replacement ID.');
      const nextVersion=Math.max(1,Number(entity.version)||1)+1;
      const replacement={
        ...copy(entity),
        id:replacementId,
        publication_state:'draft',
        group_id:entity.group_id||entity.id,
        version:nextVersion,
        predecessor_id:entity.id,
        closes_at:null,
        close_origin:null,
        submission_student_ids:submittedSet.size?priorRoster.filter(id=>!submittedSet.has(id)):priorRoster
      };
      delete replacement.definition_revision;
      const fields=command.fields||{};
      patch(replacement,fields);
      if(Object.hasOwn(fields,'starts_at'))replacement.start_origin='scheduled';
      if(Object.hasOwn(fields,'ends_at'))replacement.end_origin='scheduled';
      if(Object.hasOwn(fields,'closes_at'))replacement.close_origin='manual_close';
      validateInstructionalContent(replacement);
      hit.records.splice(hit.index+1,0,replacement);
      break;
    }
    case 'rename':need();if(!String(command.title||'').trim())fail('INVALID_EDIT','Title is required.');entity.title=command.title.trim();delete entity.name;break;
    case 'favorite':need();if(hit.kind!=='class')fail('INVALID_EDIT','Favorite requires a class.');entity.favorite=!!command.favorite;break;
    case 'tags':need();if(hit.kind!=='class'||!Array.isArray(command.tags))fail('INVALID_EDIT','Invalid class tags.');entity.tags=copy(command.tags);break;
    case 'create':{
      const value=copy(command.entity||{}),kind=command.kind;
      if(!['class','unit','lesson','assignment'].includes(kind))fail('INVALID_EDIT','Unknown content kind.');
      const id=value.id||allocate();
      if(locate(workspace,id))fail('INVALID_EDIT','Duplicate entity ID.');
      const record={starts_at:null,ends_at:null,...value,id,title:title(value),publication_state:'draft'};
      delete record.type;
      if(!record.title.trim())fail('INVALID_EDIT','Title is required.');
      if(kind==='class'){
        if(entity)fail('INVALID_EDIT','Class cannot have a parent.');
        workspace.classes.push({timezone:'UTC',deadline_time:'23:59',...record,revision:0,units:[],tags:[],favorite:false});
      }else if(kind==='unit'){
        if(hit?.kind!=='class')fail('INVALID_EDIT','Unit requires a class.');
        entity.units.push({...record,items:[]});
      }else{
        if(hit?.kind!=='unit')fail('INVALID_EDIT','Item requires a unit.');
        const item={comments:[],...record,type:kind,...(kind==='assignment'?{group_id:id,version:1,predecessor_id:null,submission_student_ids:[],grace_days:record.grace_days??0,closes_at:record.closes_at??null,close_origin:record.close_origin??null}: {})};
        if(kind==='assignment'&&!Object.hasOwn(item,'assessment')&&!hasLegacyAssessment(item))item.assessment=defaultAssessment();
        validateInstructionalContent(item);entity.items.push(item);
      }
      break;
    }
    case 'copy':need();if(hit.kind!=='class')fail('INVALID_EDIT','Copy requires a class.');
      {const id=command.new_id||allocate();if(locate(workspace,id))fail('INVALID_EDIT','Duplicate copy ID.');
      workspace.classes.push(copyClass(entity,id,command.title||title(entity)+' copy',allocate));}break;
    case 'delete':{
      need();
      if(hit.kind==='assignment'&&isLocked(entity.id)){
        fail('ASSIGNMENT_LOCKED','Cannot delete this assignment because students have already started working on it.');
      }
      if(hit.kind==='unit'){
        const lockedItems=arrays(entity.items).filter(i=>i.type==='assignment'&&isLocked(i.id));
        if(lockedItems.length){
          entity.items=lockedItems;
          break;
        }
      }
      if(hit.kind==='class'){
        const retainedUnits=[];
        for(const unit of arrays(entity.units)){
          const lockedItems=arrays(unit.items).filter(i=>i.type==='assignment'&&isLocked(i.id));
          if(lockedItems.length){
            retainedUnits.push({...unit,items:lockedItems});
          }
        }
        if(retainedUnits.length){
          entity.units=retainedUnits;
          break;
        }
      }
      hit.records.splice(hit.index,1);
      break;
    }
    case 'lifecycle':{
      need();const operation=command.operation;
      if(!['draft','publish','publish_all','close','reopen'].includes(operation))fail('INVALID_EDIT','Unsupported lifecycle operation.');
      if(operation==='draft')entity.publication_state='draft';
      if(operation==='publish'||operation==='publish_all'){
        const instant=now();
        const initialize=record=>{
          initializePublishedStart(hit.course,record,instant);
          if(operation==='publish_all')for(const child of [...arrays(record.units),...arrays(record.items)])initialize(child);
        };
        initialize(entity);
        entity.publication_state='published';
        const check=record=>{if(record.type==='assignment')validateInstructionalContent({...record,publication_state:'published'});if(operation==='publish_all')for(const child of [...arrays(record.units),...arrays(record.items)])check(child);};
        check(entity);
      }
      if(operation==='reopen'){
        if(entity.type!=='assignment'||entity.close_origin!=='manual_close')fail('INVALID_EDIT','Only a manually closed assignment can be reopened.');
        entity.close_origin='scheduled';
        entity.closes_at=null;
      }
      if(operation==='close'){
        const instant=now();
        if(entity.type==='assignment'){entity.closes_at=Math.min(participationWindow(hit.course,hit.parent,entity).cutoff??instant,instant);entity.close_origin='manual_close';}
        else{entity.ends_at=Math.min(entity.ends_at??instant,instant);entity.end_origin='manual_close';}
      }
      break;
    }
    case 'roster':need();if(hit.kind!=='assignment'||!Array.isArray(command.fields?.student_ids))fail('INVALID_EDIT','Invalid roster.');entity.submission_student_ids=copy(command.fields.student_ids);break;
    case 'reorder':{
      need();const records=hit.kind==='class'?entity.units:hit.kind==='unit'?entity.items:null;
      if(!records||!Array.isArray(command.ids)||records.length!==command.ids.length||new Set(command.ids).size!==records.length||command.ids.some(id=>!records.some(r=>r.id===id)))fail('INVALID_EDIT','Reorder must include all siblings exactly once.');
      const map=new Map(records.map(r=>[r.id,r]));records.splice(0,records.length,...command.ids.map(id=>map.get(id)));break;
    }
    default:fail('UNSUPPORTED_COMMAND','No experimental mapping for '+command.type);
  }
  const changedCourse=hit?.course&&workspace.classes.find(c=>c.id===hit.course.id);
  const createdCourses=workspace.classes.filter(c=>!input.classes.some(old=>old.id===c.id));
  for(const course of [...(changedCourse?[changedCourse]:[]),...createdCourses]){
    validateScheduleHierarchy(course);
    refreshAssignmentCutoffs(course,course===changedCourse?previousCourse:null);
  }
  return {workspace};
}
