import {PROTOCOL_VERSION,fail,keys,object,id,integer,string,bool,oneOf,array,uniqueIds,nullable,own,canonicalJson,hashJson,digest} from './contracts.js';

import {legacyAssessmentFields,validateInstructionalContent} from './instructional-content.js';

// Convert existing class documents at their read boundary. The old academic due
// date was authoritative; never substitute the final submission cutoff.
export function normalizeLegacyAssignmentDates(course){
  for(const unit of Array.isArray(course?.units)?course.units:[]){
    for(const item of Array.isArray(unit?.items)?unit.items:[]){
      if(item?.type==='assignment'&&own(item,'due_at')){
        item.ends_at=item.due_at;
        delete item.due_at;
      }
    }
  }
  return course;
}

export function newEntityId(){return globalThis.crypto.randomUUID();}
const state=v=>oneOf(v,['draft','published'],'publication state');
const timestamp=v=>nullable(v,x=>integer(x,'UTC milliseconds'));
const required=['id','title','publication_state','starts_at','ends_at'];
const originFields=['start_origin','end_origin'];
const classFields=[...required,'revision','timezone','deadline_time','tags','favorite'];
const itemFields=[...required,'type','description','asset_id'];
const assignmentFields=['group_id','version','predecessor_id','grace_days','closes_at','close_origin','submission_student_ids','definition_revision'];
const libraryLinkFields=['library_id','reuse_mode','source'];
const additionalAssignmentFields=['assignment_metadata','assessment','comments',...libraryLinkFields,...legacyAssessmentFields];
function dateOrder(start,end,record){
  if(start!==null&&end!==null&&start>=end&&record.end_origin!=='manual_close'&&record.close_origin!=='manual_close')
    fail('Schedule end must follow start','INVALID_SCHEDULE',{entity_ids:[record.id]});
}
function core(v){
  id(v.id);string(v.title);if(!v.title.trim())fail('Empty title');
  state(v.publication_state);timestamp(v.starts_at);timestamp(v.ends_at);
  dateOrder(v.starts_at,v.ends_at,v);
  for(const key of originFields)if(own(v,key))nullable(v[key],string);
}
function checkParent(v,parent,unit=false){
  if(!parent)return;
  if(v.starts_at!==null&&parent.starts_at!==null&&v.starts_at<parent.starts_at&&v.start_origin!=='publish'&&parent.start_origin!=='publish')
    fail('Child starts before parent','INVALID_SCHEDULE',{entity_ids:[v.id,parent.id]});
  // Assignment windows are independent after class end; unit schedules are not.
  if(unit&&v.ends_at!==null&&parent.ends_at!==null&&v.ends_at>parent.ends_at&&parent.end_origin!=='manual_close')
    fail('Unit ends after class','INVALID_SCHEDULE',{entity_ids:[v.id,parent.id]});
}
function classHeader(v){
  keys(v,classFields,originFields,'class');core(v);integer(v.revision);
  string(v.timezone);
  try{new Intl.DateTimeFormat('en-US',{timeZone:v.timezone});}catch{fail('Invalid IANA timezone','INVALID_SCHEDULE',{entity_ids:[v.id]});}
  if(typeof v.deadline_time!=='string'||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v.deadline_time))
    fail('Invalid deadline time','INVALID_SCHEDULE',{entity_ids:[v.id]});
  uniqueIds(v.tags);bool(v.favorite);return v;
}
function unitHeader(v,parent){keys(v,required,originFields,'unit');core(v);checkParent(v,parent,true);return v;}
const lessonOptionalFields=[...originFields,'comments_private','comments',...libraryLinkFields];
function itemHeader(v,parent){
  object(v);oneOf(v.type,['lesson','assignment'],'item type');
  keys(v,v.type==='assignment'?[...itemFields,...assignmentFields]:itemFields,
    v.type==='assignment'?[...originFields,...additionalAssignmentFields]:lessonOptionalFields,'item');
  core(v);checkParent(v,parent);
  if(v.type==='lesson'&&own(v,'comments_private'))bool(v.comments_private,'comments_private');
  if(own(v,'comments'))array(v.comments,c=>{object(c,'study comment');canonicalJson(c);});
  if(own(v,'library_id'))nullable(v.library_id,id);
  if(own(v,'reuse_mode'))nullable(v.reuse_mode,x=>oneOf(x,['link','copy'],'reuse_mode'));
  if(own(v,'source'))canonicalJson(v.source);
  // Teacher descriptions may contain rich text and private metadata; the view
  // provider independently allowlists public nodes/attachments.
  canonicalJson(v.description);nullable(v.asset_id,id);validateInstructionalContent(v);
  if(v.type==='assignment'){
    id(v.group_id);integer(v.version,'version',1);nullable(v.predecessor_id,id);
    integer(v.grace_days,'grace days');timestamp(v.closes_at);
    nullable(v.close_origin,string);uniqueIds(v.submission_student_ids);digest(v.definition_revision);
    if(v.closes_at!==null&&v.starts_at!==null&&v.closes_at<=v.starts_at&&v.close_origin!=='manual_close')
      fail('Assignment closes before start','INVALID_SCHEDULE',{entity_ids:[v.id]});
    if(v.ends_at!==null&&v.closes_at!==null&&v.closes_at<v.ends_at&&v.close_origin!=='manual_close')
      fail('Assignment cutoff before due date','INVALID_SCHEDULE',{entity_ids:[v.id]});
    for(const field of additionalAssignmentFields)if(own(v,field))canonicalJson(v[field]);
  }
  return v;
}
// Definition identity deliberately excludes display ID/version, title, roster,
// publication and schedule. Opaque supported response/quiz metadata is retained.
function protectedAssignmentBody(item){
  object(item);
  const body={type:item.type,description:item.description,asset_id:item.asset_id};
  for(const field of additionalAssignmentFields)if(own(item,field))body[field]=item[field];
  return body;
}
export function protectedAssignmentSnapshot(item){
  return canonicalJson(protectedAssignmentBody(item));
}
export async function definitionRevision(item){
  return hashJson(protectedAssignmentBody(item));
}
export function* classRecords(course){
  object(course);
  const {units,...header}=course;array(units,()=>{});
  yield {kind:'class',parent_id:null,value:header};
  for(const unit of units){
    object(unit);const {items,...unitValue}=unit;array(items,()=>{});
    yield {kind:'unit',parent_id:course.id,value:unitValue};
    for(const item of items)yield {kind:'item',parent_id:unit.id,value:item};
  }
}
// A single class stream, in authored preorder. It does not materialize a
// class-sized array. Supply a workspace-wide seen set to detect cross-class IDs.
export async function* validateClass(records,{seen=new Set(),verifyDefinitions=true}={}){
  let course=null,unit=null;
  for await(const record of records){
    keys(record,['kind','parent_id','value']);const v=record.value;canonicalJson(v);
    if(record.kind==='class'){
      if(course||record.parent_id!==null)fail('Invalid class root');course=classHeader(v);
    }else if(record.kind==='unit'){
      if(!course||record.parent_id!==course.id)fail('Unit parent mismatch');unit=unitHeader(v,course);
    }else if(record.kind==='item'){
      if(!unit||record.parent_id!==unit.id)fail('Item parent or order mismatch');
      itemHeader(v,unit);
      if(v.type==='assignment'&&verifyDefinitions&&await definitionRevision(v)!==v.definition_revision)
        fail('Instruction definition hash mismatch','INVALID_DOCUMENT',{entity_ids:[v.id]});
    }else fail('Unknown record kind');
    if(seen.has(v.id))fail('Duplicate entity ID','INVALID_DOCUMENT',{entity_ids:[v.id]});
    seen.add(v.id);yield JSON.parse(canonicalJson(record));
  }
  if(!course)fail('Missing class root');
}
export async function validateSingleClass(course){
  object(course,'class');
  const seen=new Set();
  for await(const record of validateClass(classRecords(course),{seen})){void record;}
  return JSON.parse(canonicalJson(course));
}
export async function validateWorkspace(v){
  keys(v,['schema_version','teacher_id','revision','classes']);
  if(v.schema_version!==PROTOCOL_VERSION)fail('Unsupported workspace schema');
  id(v.teacher_id);integer(v.revision);array(v.classes,()=>{});
  const seen=new Set();
  for(const course of v.classes)for await(const record of validateClass(classRecords(course),{seen})){void record;}
  return JSON.parse(canonicalJson(v));
}
export const isPublished=(...ancestors)=>ancestors.length>0&&ancestors.every(x=>x?.publication_state==='published');
export function canParticipate({course,unit,item,membership,eligible,now}){
  if(!membership||!eligible||!isPublished(course,unit,item)||item.type!=='assignment')return false;
  const start=Math.max(course.starts_at??0,unit.starts_at??0,item.starts_at??0);
  return now>=start&&(item.closes_at===null||now<item.closes_at);
}
// Adapter helper: use a dedicated opaque bag for new assignment-type fields.
// This preserves fields through a round trip without expanding the public view.
export function preserveAssignmentMetadata(item,extra){
  object(extra);canonicalJson(extra);return {...item,assignment_metadata:{...item.assignment_metadata,...extra}};
}
