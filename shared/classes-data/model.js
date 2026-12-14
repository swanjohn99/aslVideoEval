import {PROTOCOL_VERSION,fail,keys,object,id,integer,string,bool,oneOf,array,uniqueIds,nullable,own,canonicalJson,hashJson,digest} from './contracts.js';

import {legacyAssessmentFields,validateInstructionalContent,validateResponseModeOverride} from './instructional-content.js';
import {validateScheduleHierarchy,participationWindow} from './scheduling.js';
import {validateVideoFeedback} from './video-feedback.js';

// Convert existing class documents at their read boundary. The old academic due
// date was authoritative; never substitute the final submission cutoff. Strip
// legacy per-item rosters; assignment student access now lives in D1.
export function normalizeLegacyAssignmentDates(course){
  for(const unit of Array.isArray(course?.units)?course.units:[]){
    for(const item of Array.isArray(unit?.items)?unit.items:[]){
      if(item?.type==='assignment'){
        if(own(item,'due_at')){
          item.ends_at=item.due_at;
          delete item.due_at;
        }
        delete item.submission_student_ids;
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
const itemFields=[...required,'type'];
// Optional compatibility fields for legacy prompts; new items use comments.
const legacyPromptFields=['description','asset_id','video_replaced_at'];
const assignmentFields=['group_id','version','predecessor_id','grace_days','closes_at','close_origin','definition_revision'];
const libraryLinkFields=['library_id','reuse_mode','source','template_slot_id','source_chain','source_deleted'];
const protectedAssignmentFields=['assignment_metadata','assessment','comments',...legacyAssessmentFields];
const additionalAssignmentFields=[...protectedAssignmentFields,'submission_student_ids','expected_response_format','response_mode_override',...libraryLinkFields];
function core(v){
  id(v.id);string(v.title);if(!v.title.trim())fail('Empty title');
  state(v.publication_state);timestamp(v.starts_at);timestamp(v.ends_at);
  for(const key of originFields)if(own(v,key))nullable(v[key],string);
}
function validateLibraryLinkFields(v){
  if(own(v,'library_id'))nullable(v.library_id,id);
  if(own(v,'reuse_mode'))nullable(v.reuse_mode,x=>oneOf(x,['link','copy'],'reuse_mode'));
  if(own(v,'source'))nullable(v.source,s=>canonicalJson(s));
  if(own(v,'template_slot_id'))nullable(v.template_slot_id,id);
  if(own(v,'source_chain'))nullable(v.source_chain,arr=>array(arr,x=>id(x,'source_chain entry'),'source_chain'));
  if(own(v,'source_deleted'))bool(v.source_deleted,'source_deleted');
}
function classHeader(v){
  keys(v,classFields,[...originFields,'allow_video_comments','allow_text_comments','video_retention_days','allow_content_export','synced_library_revision',...libraryLinkFields],'class');core(v);integer(v.revision);
  if(own(v,'video_retention_days'))oneOf(v.video_retention_days,[60,90,180,365,730],'retention days');
  for(const key of ['allow_video_comments','allow_text_comments','allow_content_export'])if(own(v,key))bool(v[key],key);
  if(own(v,'synced_library_revision'))nullable(v.synced_library_revision,x=>integer(x,'synced_library_revision'));
  validateLibraryLinkFields(v);
  string(v.timezone);
  try{new Intl.DateTimeFormat('en-US',{timeZone:v.timezone});}catch{fail('Invalid IANA timezone','INVALID_SCHEDULE',{entity_ids:[v.id]});}
  if(typeof v.deadline_time!=='string'||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v.deadline_time))
    fail('Invalid deadline time','INVALID_SCHEDULE',{entity_ids:[v.id]});
  uniqueIds(v.tags);bool(v.favorite);return v;
}
function unitHeader(v,parent){keys(v,required,[...originFields,...libraryLinkFields],'unit');core(v);validateLibraryLinkFields(v);return v;}
const lessonOptionalFields=[...originFields,'comments_private','comments',...libraryLinkFields];
function itemHeader(v,parent){
  object(v);oneOf(v.type,['lesson','assignment'],'item type');
  keys(v,v.type==='assignment'?[...itemFields,...assignmentFields]:itemFields,
    v.type==='assignment'?[...originFields,...additionalAssignmentFields,...legacyPromptFields]:[...lessonOptionalFields,...legacyPromptFields],'item');
  core(v);
  if(v.type==='lesson'&&own(v,'comments_private'))bool(v.comments_private,'comments_private');
  if(own(v,'comments'))array(v.comments,c=>{
    object(c,'study comment');canonicalJson(c);
    if(own(c,'feedback')){
      id(c.asset_id,'feedback target video');
      validateVideoFeedback(c.feedback);
    }
  });
  validateLibraryLinkFields(v);
  if(v.type==='assignment'&&own(v,'expected_response_format'))oneOf(v.expected_response_format,['video','written','both','choice'],'expected_response_format');
  if(v.type==='assignment'&&own(v,'response_mode_override'))validateResponseModeOverride(v.response_mode_override);
  // Teacher descriptions may contain rich text and private metadata; the view
  // provider independently allowlists public nodes/attachments.
  if(own(v,'description'))canonicalJson(v.description);
  if(own(v,'asset_id'))nullable(v.asset_id,id);
  if(own(v,'video_replaced_at'))integer(v.video_replaced_at,'video replacement time');
  validateInstructionalContent(v);
  if(v.type==='assignment'){
    id(v.group_id);integer(v.version,'version',1);nullable(v.predecessor_id,id);
    integer(v.grace_days,'grace days');timestamp(v.closes_at);
    nullable(v.close_origin,string);
    if(own(v,'submission_student_ids'))uniqueIds(v.submission_student_ids);
    digest(v.definition_revision);
    for(const field of protectedAssignmentFields)if(own(v,field))canonicalJson(v[field]);
  }
  return v;
}
// Definition identity deliberately excludes display ID/version, title, roster,
// link provenance/overrides, publication and schedule. Opaque supported
// response/quiz metadata is retained.
import {instructionSnapshot as protectedAssignmentBody} from './protected-instructions.js';

function legacyAssignmentBody(item){
  object(item);
  // Retain the historical null-default hash for legacy definitions (including
  // locked versions), while allowing new documents to omit unused prompt fields.
  const body={type:item.type,description:item.description??null,asset_id:item.asset_id??null};
  for(const field of protectedAssignmentFields)if(own(item,field))body[field]=item[field];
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
      if(v.type==='assignment'&&verifyDefinitions&&await definitionRevision(v)!==v.definition_revision&&
         await hashJson(legacyAssignmentBody(v))!==v.definition_revision)
        fail('Instruction definition hash mismatch','INVALID_DOCUMENT',{entity_ids:[v.id]});
    }else fail('Unknown record kind');
    if(seen.has(v.id))fail('Duplicate entity ID','INVALID_DOCUMENT',{entity_ids:[v.id]});
    seen.add(v.id);yield JSON.parse(canonicalJson(record));
  }
  if(!course)fail('Missing class root');
}
export async function validateSingleClass(course,{validateSchedule=true}={}){
  object(course,'class');
  const seen=new Set();
  for await(const record of validateClass(classRecords(course),{seen})){void record;}
  if(validateSchedule)validateScheduleHierarchy(course);
  return JSON.parse(canonicalJson(course));
}
export async function validateWorkspace(v){
  keys(v,['schema_version','teacher_id','revision','classes']);
  if(v.schema_version!==PROTOCOL_VERSION)fail('Unsupported workspace schema');
  id(v.teacher_id);integer(v.revision);array(v.classes,()=>{});
  const seen=new Set();
  for(const course of v.classes){
    for await(const record of validateClass(classRecords(course),{seen})){void record;}
    validateScheduleHierarchy(course);
  }
  return JSON.parse(canonicalJson(v));
}
export const isPublished=(...ancestors)=>ancestors.length>0&&ancestors.every(x=>x?.publication_state==='published');
export function canParticipate({course,unit,item,membership,eligible,now}){
  if(!membership||!eligible||!isPublished(course,unit,item)||item.type!=='assignment')return false;
  const {start,cutoff}=participationWindow(course,unit,item);
  return (start==null||now>=start)&&(cutoff==null||now<cutoff);
}
// Adapter helper: use a dedicated opaque bag for new assignment-type fields.
// This preserves fields through a round trip without expanding the public view.
export function preserveAssignmentMetadata(item,extra){
  object(extra);canonicalJson(extra);return {...item,assignment_metadata:{...item.assignment_metadata,...extra}};
}
