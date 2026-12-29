import {planChildDates} from './child-dates.js';
import {detachLinkInPlace} from '../../shared/classes-data/library-model.js';
import {resolveInstructionalPermissions} from '../../shared/classes-data/instructional-permissions.js';
import {searchTeachingClasses} from '../cloud-portal-order.js';
import {organizerSelection} from '../class-organization.js';
import {initializeClassDates,validateClassDates,validateScheduleHierarchy,refreshAssignmentCutoffs,rebaseFutureSchedules,initializePublishedStart,participationWindow} from '../../shared/classes-data/scheduling.js';
import {defaultAssessment,validateInstructionalContent} from '../../shared/classes-data/instructional-content.js';
import {remapInstructionalRecords} from '../../shared/classes-data/studio-records.js';
import {workspaceError} from './workspace-store.js';
import {isInactiveClass} from '../../shared/classes-data/class-projection.js';
export {isInactiveClass};

const copy=structuredClone;
const fail=(code,message)=>{throw workspaceError(code,message);};
const arrays=v=>Array.isArray(v)?v:[];
const title=v=>v.title??v.name??'';
function aliases(value,position){
  return {...copy(value),title:title(value),name:title(value),position,
    publication_state:value.publication_state??'draft'};
}
function renderItem(item,position){
  const {replacement_children,...rest}=item;
  const result=aliases(rest,position);
  result.kind=item.type;result.content_type=item.type;
  result.replacement_children=arrays(replacement_children).map(renderItem);
  return result;
}
function renderUnit(unit,position){
  const {items:rawItems,...rest}=unit;
  const items=arrays(rawItems).map(renderItem);
  return {...aliases(rest,position),items,content_items:items,
    lessons:items.filter(i=>i.type==='lesson'),assignments:items.filter(i=>i.type==='assignment'),
    lessons_revision:unit.lessons_revision??unit.revision??0};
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
  const {units:rawUnits,...rest}=course;
  return {...aliases(rest,position),status,read_only:past,inactive:past,timing_revision:course.timing_revision??course.revision??0,
    units:arrays(rawUnits).map(renderUnit),tag_names:arrays(course.tags).map(t=>typeof t==='string'?t:t.name),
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
function collectSubtreeIds(node,ids=[]){
  if(!node||typeof node!=='object')return ids;
  if(typeof node.id==='string'&&node.id)ids.push(node.id);
  for(const child of [...arrays(node.units),...arrays(node.items)])collectSubtreeIds(child,ids);
  return ids;
}
function collectWorkspaceIds(workspace,inactiveClasses){
  const ids=new Set();
  const walk=records=>{
    for(const entity of arrays(records)){
      if(typeof entity?.id==='string'&&entity.id)ids.add(entity.id);
      walk(entity?.units);
      walk(entity?.items);
    }
  };
  walk(workspace?.classes);
  walk(inactiveClasses);
  return ids;
}
function hasEntityId(workspace,inactiveClasses,entityId){
  return Boolean(locate(workspace,entityId)||locateInClasses(inactiveClasses,entityId));
}
function hasSubtreeCollision(workspace,inactiveClasses,node){
  const ids=collectSubtreeIds(node);
  if(new Set(ids).size!==ids.length)return true;
  const existing=collectWorkspaceIds(workspace,inactiveClasses);
  return ids.some(entityId=>existing.has(entityId));
}
function allocateUniqueId(workspace,inactiveClasses,allocate,used=collectWorkspaceIds(workspace,inactiveClasses)){
  for(let attempt=0;attempt<16;attempt++){
    const candidate=allocate();
    if(typeof candidate==='string'&&candidate&&!used.has(candidate)){
      used.add(candidate);
      return candidate;
    }
  }
  fail('ID_COLLISION','Duplicate entity ID.');
}
function applyCopyCommand(workspace,inactiveClasses,entity,command,allocate){
  const used=collectWorkspaceIds(workspace,inactiveClasses);
  const id=command.new_id||allocateUniqueId(workspace,inactiveClasses,allocate,used);
  if(command.new_id&&used.has(id))fail('INVALID_EDIT','Duplicate copy ID.');
  used.add(id);
  const nextChildId=()=>allocateUniqueId(workspace,inactiveClasses,allocate,used);
  workspace.classes.push(copyClass(entity,id,command.title||title(entity)+' copy',nextChildId));
}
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
    if(record.type==='lesson'||record.type==='assignment'){
      const remapped=remapInstructionalRecords(record.comments,record.annotations,{
        allocate,
        newOwner:{scope:'class',classId:id,itemId:nextId}
      });
      record.comments=remapped.comments;
      if(remapped.annotations.length)record.annotations=remapped.annotations;
      else delete record.annotations;
    }
    if(record.type==='assignment'){record.group_id=nextId;record.version=1;record.predecessor_id=null;record.grace_days=0;record.closes_at=null;record.close_origin=null;}
    for(const child of [...arrays(record.units),...arrays(record.items)])scrub(child,allocate());
  };
  scrub(result,id);
  for(const rootKey of ['library_id','reuse_mode','source','template_slot_id','source_chain'])delete result[rootKey];
  result.title=name;delete result.name;result.revision=0;result.favorite=false;delete result.allow_content_export;return result;
}
function resetChildDates(hit,decision){
  if(!['class','unit'].includes(hit.kind)||!['all','conflicts'].includes(decision.scope))fail('INVALID_EDIT','Invalid schedule reset.');
  const current=planChildDates(hit.course,hit.entity)[decision.scope];
  if(JSON.stringify(current)!==JSON.stringify(decision.entries))fail('INVALID_EDIT','Schedules changed. Review the dates again before saving.');
  const ids=new Set(current.map(entry=>entry.id));
  function reset(node){
    if(ids.has(node.id)){
      node.starts_at=node.ends_at=null;
      delete node.start_origin;
      delete node.end_origin;
    }
    for(const child of node.units??node.items??[])reset(child);
  }
  reset(hit.entity);
}

// Explicit commands are the only teacher mutation seam. Unknown operations
// fail closed rather than allowing an accidental legacy API write.
export function applyCommand(input,command,{allocate=newId,now=Date.now,inactiveClasses=[],lockedIds=new Set()}={}){
  const workspace={...input,classes:Array.isArray(input?.classes)?input.classes.slice():[]};
  let hit=command.target_id?locate(workspace,command.target_id):null;
  let previousCourse=null;
  if(hit&&command.type!=='copy'){
    const courseIndex=workspace.classes.indexOf(hit.course);
    previousCourse=hit.course;
    const clonedCourse=copy(hit.course);
    workspace.classes[courseIndex]=clonedCourse;
    hit=hit.kind==='class'
      ?{kind:'class',course:clonedCourse,parent:null,entity:clonedCourse,records:workspace.classes,index:courseIndex}
      :locateInClasses([clonedCourse],command.target_id);
  }
  const inactiveHit=!hit&&command.target_id?locateInClasses(inactiveClasses,command.target_id):null;
  if(command.target_id&&!hit){
    if(inactiveHit){
      if(command.type==='copy'&&inactiveHit.kind==='class')hit=inactiveHit;
      else fail('READ_ONLY','Past classes are read-only.');
    }else fail('TARGET_DELETED','Item no longer exists.');
  }
  if(hit&&command.type!=='copy'&&!(command.type==='delete'&&hit.kind==='class')&&isInactiveClass(hit.course,now()))fail('READ_ONLY','Past classes are read-only.');
  const entity=hit?.entity;
  const isLocked=id=>lockedIds instanceof Set?lockedIds.has(id):Array.isArray(lockedIds)?lockedIds.includes(id):false;
  const hitAncestors=!hit||hit.kind==='class'?[]:hit.kind==='unit'?[{kind:'class',node:hit.course}]:[{kind:'class',node:hit.course},{kind:'unit',node:hit.parent}];
  const perms=hit?resolveInstructionalPermissions({
    workspace:'classes',
    kind:hit.kind,
    node:entity,
    ancestors:hitAncestors,
    workspaceReadOnly:false,
    workspaceEditable:true,
    classReadOnly:isInactiveClass(hit.course,now()),
    classArchived:Boolean(hit.course?.archived_at),
    lockedActivity:hit.kind==='assignment'&&isLocked(entity.id)
  }):null;
  checkLinkedCommand(hit,command,perms);
  const need=()=>{if(!entity)fail('INVALID_EDIT','A target is required.');};
  switch(command.type){
    case 'patch':{
      need();const fields=command.fields||{};
      const oldZone=entity.timezone;
      if(hit.kind==='class'&&Object.hasOwn(fields,'timezone'))rebaseFutureSchedules(entity,oldZone,fields.timezone,now());
      patch(entity,fields);
      if(command.dateReset)resetChildDates(hit,command.dateReset);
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
      replaceAssignment(hit,command,workspace,allocate,now);
      break;
    }
    case 'rename':need();if(!String(command.title||'').trim())fail('INVALID_EDIT','Title is required.');entity.title=command.title.trim();delete entity.name;break;
    case 'favorite':need();if(hit.kind!=='class')fail('INVALID_EDIT','Favorite requires a class.');entity.favorite=!!command.favorite;break;
    case 'tags':need();if(hit.kind!=='class'||!Array.isArray(command.tags))fail('INVALID_EDIT','Invalid class tags.');entity.tags=copy(command.tags);break;
    case 'create':{
      const value=copy(command.entity||{}),kind=command.kind;
      if(!['class','unit','lesson','assignment'].includes(kind))fail('INVALID_EDIT','Unknown content kind.');
      const id=value.id||allocateUniqueId(workspace,inactiveClasses,allocate);
      if(hasEntityId(workspace,inactiveClasses,id))fail('INVALID_EDIT','Duplicate entity ID.');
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
        const item={comments:[],...record,type:kind,...(kind==='assignment'?{group_id:id,version:1,predecessor_id:null,grace_days:record.grace_days??0,closes_at:record.closes_at??null,close_origin:record.close_origin??null}: {})};
        delete item.submission_student_ids;
        if(kind==='assignment'&&!Object.hasOwn(item,'assessment'))item.assessment=defaultAssessment();
        validateInstructionalContent(item);entity.items.push(item);
      }
      break;
    }
    case 'detach':{
      need();const detached=detachLinkInPlace(hit.course,entity.id);
      workspace.classes[workspace.classes.findIndex(c=>c.id===hit.course.id)]=detached;
      break;
    }
    case 'insert_from_library':{
      need();const child=copy(command.entity);
      if(!child?.id||hasSubtreeCollision(workspace,inactiveClasses,child)||child.publication_state!=='draft')fail('INVALID_EDIT','Invalid Library occurrence.');
      if(hit.kind==='class'&&Array.isArray(child.items))entity.units.push(child);
      else if(hit.kind==='unit'&&['lesson','assignment'].includes(child.type))entity.items.push(child);
      else fail('INVALID_EDIT','Invalid Library parent.');
      break;
    }
    case 'create_from_library':{
      if(entity)fail('INVALID_EDIT','Class cannot have a parent.');
      const course=copy(command.entity);
      if(!course?.id||hasSubtreeCollision(workspace,inactiveClasses,course)||course.publication_state!=='draft'||course.starts_at!==null||course.ends_at!==null||!Array.isArray(course.units))fail('INVALID_EDIT','Invalid new class template instance.');
      workspace.classes.push(course);
      break;
    }
    case 'copy':need();if(hit.kind!=='class')fail('INVALID_EDIT','Copy requires a class.');
      applyCopyCommand(workspace,inactiveClasses,entity,command,allocate);break;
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
        initializeClassDates(hit.course,instant);
        const publish=record=>{
          if(record.publication_state!=='published'){
            initializePublishedStart(hit.course,record,instant);
            record.publication_state='published';
          }
          if(record.type==='assignment')validateInstructionalContent(record);
        };
        for(const {node} of hitAncestors)publish(node);
        const publishTarget=record=>{
          publish(record);
          if(operation==='publish_all')for(const child of [...arrays(record.units),...arrays(record.items)])publishTarget(child);
        };
        publishTarget(entity);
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
    case 'reorder':{
      need();const records=hit.kind==='class'?entity.units:hit.kind==='unit'?entity.items:null;
      if(!records||!Array.isArray(command.ids)||records.length!==command.ids.length||new Set(command.ids).size!==records.length||command.ids.some(id=>!records.some(r=>r.id===id)))fail('INVALID_EDIT','Reorder must include all siblings exactly once.');
      const map=new Map(records.map(r=>[r.id,r]));records.splice(0,records.length,...command.ids.map(id=>map.get(id)));break;
    }
    default:fail('UNSUPPORTED_COMMAND','No experimental mapping for '+command.type);
  }
  const changedCourse=command.type!=='copy'&&hit?.course&&workspace.classes.find(c=>c.id===hit.course.id);
  const createdCourses=workspace.classes.filter(c=>!input.classes.some(old=>old.id===c.id));
  for(const course of [...(changedCourse?[changedCourse]:[]),...createdCourses]){
    validateScheduleHierarchy(course);
    const previous=course===changedCourse?previousCourse:null;
    validateClassDates(course,previous);
    refreshAssignmentCutoffs(course,previous);
  }
  return {workspace};
}

function checkLinkedCommand(hit,command,perms) {
  const administration=new Set(['title','starts_at','ends_at','grace_days','closes_at','close_origin','assessment','response_mode_override','timezone','deadline_time','allow_content_export','video_retention_days','allow_video_comments','allow_text_comments','comments_private']);
  if(hit&&['create','insert_from_library','reorder'].includes(command.type)&&perms.effectivelyLinked)fail('READ_ONLY','Detach the linked ancestor before changing its tree.');
  if(hit&&['rename','patch','replace','delete','detach'].includes(command.type)){
    if(perms.hasLinkedAncestor&&['delete','detach','replace','rename'].includes(command.type))fail('LINKED_ANCESTOR','Detach the linked ancestor before changing its content.');
    if(perms.effectivelyLinked&&command.type==='patch'){
      if(Object.keys(command.fields||{}).some(key=>!administration.has(key)||key==='title'&&hit.kind!=='class'))fail('READ_ONLY','Edit instructional content at its original Library source.');
      if(command.fields?.assessment&&command.fields.assessment.type!=='submission')fail('READ_ONLY','Edit quiz content at its Library source.');
    }
    if(perms.directLink&&command.type==='rename'&&!perms.actions.canRename)fail('READ_ONLY','Rename linked content at its Library source.');
    if(perms.effectivelyLinked&&command.type==='replace')fail('READ_ONLY','Edit linked content at its Library source.');
  }
}

function replaceAssignment(hit,command,workspace,allocate,now) {
  const {entity}=hit;
  if(hit.kind!=='assignment')fail('INVALID_EDIT','Replacement requires an assignment.');
  const instant=now();
  // Close the previous version to new submissions.
  entity.closes_at=Math.min(participationWindow(hit.course,hit.parent,entity).cutoff??instant,instant);
  entity.close_origin='manual_close';
  // Build the draft replacement as an independent new version (defaults to All students).
  const replacementId=command.new_id||allocate();
  if(locate(workspace,replacementId))fail('INVALID_EDIT','Duplicate replacement ID.');
  const nextVersion=Math.max(1,Number(entity.version)||1)+1;
  const remappedReplacement=remapInstructionalRecords(entity.comments,entity.annotations,{
    allocate,
    newOwner:{scope:'class',classId:hit.course.id,itemId:replacementId}
  });
  const replacement={
    ...copy(entity),
    id:replacementId,
    publication_state:'draft',
    group_id:entity.group_id||entity.id,
    version:nextVersion,
    predecessor_id:entity.id,
    closes_at:null,
    close_origin:null,
    comments:remappedReplacement.comments,
    ...(remappedReplacement.annotations.length?{annotations:remappedReplacement.annotations}:{})
  };
  if(!remappedReplacement.annotations.length)delete replacement.annotations;
  delete replacement.submission_student_ids;
  delete replacement.definition_revision;
  const fields=command.fields||{};
  patch(replacement,fields);
  if(Object.hasOwn(fields,'starts_at'))replacement.start_origin='scheduled';
  if(Object.hasOwn(fields,'ends_at'))replacement.end_origin='scheduled';
  if(Object.hasOwn(fields,'closes_at'))replacement.close_origin='manual_close';
  validateInstructionalContent(replacement);
  hit.records.splice(hit.index+1,0,replacement);
}
