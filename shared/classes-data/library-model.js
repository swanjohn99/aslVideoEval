// Pure JSON-native domain model for shared Class, Unit, Assignment, and Lesson Libraries.
// No DOM, IndexedDB, or Worker I/O.
import {
  fail,
  keys,
  object,
  id,
  integer,
  string,
  bool,
  oneOf,
  array,
  nullable,
  own,
  canonicalJson,
  sha256
} from './contracts.js';
import {VALID_RESPONSE_MODES, defaultAssessment} from './instructional-content.js';
import {validateScheduleHierarchy, refreshAssignmentCutoffs} from './scheduling.js';
import {hasClassEnded} from './class-projection.js';
import {definitionRevision, newEntityId} from './model.js';
import {
  responsePlacementContent,
  remapInstructionalRecords,
  validateInstructionRecords
} from './studio-records.js';
import {isDirectLink} from './instructional-permissions.js';

export {isDirectLink};

export const INSTRUCTIONAL_LIBRARY_TYPES=Object.freeze(['class','unit','assignment','lesson']);
export const LIBRARY_TYPES=Object.freeze(['class','unit','assignment','lesson','response']);
export const EXPECTED_RESPONSE_MODES=VALID_RESPONSE_MODES;

const FORBIDDEN_LIBRARY_FIELDS=new Set([
  'starts_at','ends_at','start_origin','end_origin','publication_state',
  'grace_days','closes_at','close_origin','submission_student_ids',
  'allow_content_export','video_retention_days','comments_private',
  'continuous_recording','timed_recording','time_limit_seconds','max_attempts',
  'timezone','deadline_time','allow_video_comments','allow_text_comments',
  'synced_library_revision','response_mode_override','archived_at','deleted_at',
  'group_id','version','predecessor_id','replacement_children',
  'definition_revision','source_deleted'
]);

const arrays=v=>Array.isArray(v)?v:[];
const copy=v=>structuredClone(v);

function resolveLibraryEntry(librariesById,entryId){
  if(!librariesById||!entryId)return null;
  return librariesById instanceof Map?librariesById.get(entryId)??null:librariesById[entryId]??null;
}

export async function deterministicOccurrenceId(classId,parentOccurrenceId,slotId){
  id(classId,'class ID');
  id(parentOccurrenceId,'parent occurrence ID');
  id(slotId,'slot ID');
  const hex=await sha256(new TextEncoder().encode(`${classId}:${parentOccurrenceId}:${slotId}`));
  return `occ:${hex.slice(0,32)}`;
}

function rejectForbiddenFields(node,context){
  if(!node||typeof node!=='object'||Array.isArray(node))return;
  for(const key of Object.keys(node)){
    if(FORBIDDEN_LIBRARY_FIELDS.has(key))fail(`${context} cannot include class-only field ${key}`);
  }
}

function validateLibraryInstructions(node, expectedOwner) {
  const allowedAnnotationPurposes = (expectedOwner?.libraryType === 'assignment' || node?.type === 'assignment')
    ? ['timedInstruction', 'quizQuestion']
    : ['timedInstruction'];
  validateInstructionRecords(node, expectedOwner, {allowedAnnotationPurposes});
}

function validateLibraryTags(tags){
  array(tags,t=>{
    string(t,'tag');
    if(!t.trim()||t.length>60)fail('Invalid library tag');
  },'tags',12);
  if(new Set(tags).size!==tags.length)fail('Duplicate library tag');
}

function validateLibraryLinkedChild(node,kind,seenSlots){
  rejectForbiddenFields(node,kind);
  keys(node,['id','slot_id','library_id','reuse_mode','title'],[...(kind==='item'?['type']:[]),'source'],'linked '+kind);
  id(node.id,kind+' ID');
  id(node.slot_id,kind+' slot_id');
  if(seenSlots){
    if(seenSlots.has(node.slot_id))fail('Duplicate slot_id: '+node.slot_id);
    seenSlots.add(node.slot_id);
  }
  id(node.library_id,kind+' library_id');
  oneOf(node.reuse_mode,['link'],'reuse_mode');
  string(node.title,kind+' title');
  if(!node.title.trim())fail('Empty title');
  if(own(node,'type'))oneOf(node.type,['lesson','assignment'],'item type');
  if(own(node,'source'))canonicalJson(node.source);
}

function validateLibraryItemContent(node,context,{requireSlot=false,seenSlots=null,rootOwner=null}={}){
  rejectForbiddenFields(node,context);
  oneOf(node.type,['lesson','assignment'],'item type');
  if(isDirectLink(node)){
    validateLibraryLinkedChild(node,'item',seenSlots);
    return;
  }
  const required=requireSlot?['id','slot_id','type','title']:['id','type','title'];
  const optional=node.type==='assignment'
    ?['comments','annotations','quiz_mode','expected_response_format']
    :['comments','annotations'];
  keys(node,required,optional,context);
  id(node.id,context+' id');
  if(requireSlot){
    id(node.slot_id,context+' slot_id');
    if(seenSlots){
      if(seenSlots.has(node.slot_id))fail('Duplicate slot_id: '+node.slot_id);
      seenSlots.add(node.slot_id);
    }
  }
  string(node.title,context+' title');
  if(!node.title.trim())fail('Empty title');
  const expectedOwner=rootOwner?{...rootOwner,itemId:node.id}:null;
  validateLibraryInstructions(node,expectedOwner);
  if(node.type==='assignment'&&own(node,'quiz_mode')){
    bool(node.quiz_mode,'quiz_mode');
  }
  if(node.type==='assignment'&&own(node,'expected_response_format')){
    oneOf(node.expected_response_format,EXPECTED_RESPONSE_MODES,'expected_response_format');
  }
}

function validateLibraryUnitContent(node,context,{requireSlot=false,seenSlots=null,rootOwner=null}={}){
  rejectForbiddenFields(node,context);
  if(requireSlot&&isDirectLink(node)){
    validateLibraryLinkedChild(node,'unit',seenSlots);
    return;
  }
  const required=requireSlot?['id','slot_id','title','items']:['id','title','items'];
  keys(node,required,[],context);
  id(node.id,context+' id');
  if(requireSlot){
    id(node.slot_id,context+' slot_id');
    if(seenSlots){
      if(seenSlots.has(node.slot_id))fail('Duplicate slot_id: '+node.slot_id);
      seenSlots.add(node.slot_id);
    }
  }
  string(node.title,context+' title');
  if(!node.title.trim())fail('Empty title');
  const itemSlots=new Set();
  array(node.items,item=>{
    object(item,'unit library item');
    validateLibraryItemContent(item,'library unit item',{requireSlot:true,seenSlots:itemSlots,rootOwner});
  },'items',500);
}

function validateLibraryEntryBody(entry){
  if(entry.library_type==='class'){
    const unitSlots=new Set();
    const rootOwner={scope:'library',libraryType:'class',entryId:entry.id};
    array(entry.units,unit=>{
      object(unit,'class template unit');
      validateLibraryUnitContent(unit,'class template unit',{requireSlot:true,seenSlots:unitSlots,rootOwner});
    },'units',500);
    return;
  }
  if(entry.library_type==='unit'){
    const itemSlots=new Set();
    const rootOwner={scope:'library',libraryType:'unit',entryId:entry.id};
    array(entry.items,item=>{
      object(item,'unit library item');
      validateLibraryItemContent(item,'unit library item',{requireSlot:true,seenSlots:itemSlots,rootOwner});
    },'items',500);
    return;
  }
  if(entry.library_type==='response'){
    if(own(entry,'description'))canonicalJson(entry.description);
    if(own(entry,'video_replaced_at'))integer(entry.video_replaced_at,'video replacement time');
    if(own(entry,'asset_id'))nullable(entry.asset_id,x=>id(x,'asset_id'));
    return;
  }
  const rootOwner={scope:'library',libraryType:entry.library_type,entryId:entry.id,itemId:entry.id};
  validateLibraryInstructions(entry,rootOwner);
  if(entry.library_type==='assignment'&&own(entry,'quiz_mode'))bool(entry.quiz_mode,'quiz_mode');
  if(entry.library_type==='assignment'&&own(entry,'expected_response_format')){
    oneOf(entry.expected_response_format,EXPECTED_RESPONSE_MODES,'expected_response_format');
  }
}

export function validateLibraryEntry(entry, {clone = true, canonicalize = true} = {}){
  rejectForbiddenFields(entry,'library entry');
  object(entry,'library entry');
  oneOf(entry.library_type,LIBRARY_TYPES,'library_type');
  const commonReq=['id','library_type','title','tags','favorite','revision'];
  let extraReq=[],extraOpt=[];
  if(entry.library_type==='class')extraReq=['units'];
  else if(entry.library_type==='unit')extraReq=['items'];
  else if(entry.library_type==='assignment')extraOpt=['comments','annotations','quiz_mode','expected_response_format'];
  else if(entry.library_type==='response')extraOpt=['description','asset_id','video_replaced_at'];
  else extraOpt=['comments','annotations'];

  keys(entry,[...commonReq,...extraReq],extraOpt,'library entry');
  id(entry.id,'library entry id');
  string(entry.title,'title');
  if(!entry.title.trim())fail('Empty title');
  validateLibraryTags(entry.tags);
  bool(entry.favorite,'favorite');
  integer(entry.revision,'revision');

  validateLibraryEntryBody(entry);
  if(canonicalize)canonicalJson(entry);
  return clone?copy(entry):entry;
}

function exportReusableRecords(node,newOwner,allocate){
  const comments=arrays(node?.comments).filter(c=>c&&c.purpose==='instruction');
  const annotations=arrays(node?.annotations).filter(a=>a&&(a.purpose==='timedInstruction'||a.purpose==='quizQuestion'));
  const remapped=remapInstructionalRecords(comments,annotations,{allocate,newOwner});
  return {
    comments:remapped.comments,
    ...(remapped.annotations.length?{annotations:remapped.annotations}:{})
  };
}

function exportAssignmentPayload(node,newOwner,allocate){
  /** @type {any} */
  const out=exportReusableRecords(node,newOwner,allocate);
  if(own(node,'quiz_mode')&&node.quiz_mode===true){
    out.quiz_mode=true;
  }
  if(own(node,'expected_response_format')&&VALID_RESPONSE_MODES.includes(node.expected_response_format)){
    out.expected_response_format=node.expected_response_format;
  }else if(node.assessment?.type==='submission'){
    out.expected_response_format=node.assessment.response_mode||'choice';
  }else if(VALID_RESPONSE_MODES.includes(node.response_mode_override)){
    out.expected_response_format=node.response_mode_override;
  }else{
    out.expected_response_format='choice';
  }
  return out;
}

function exportLessonPayload(node,newOwner,allocate){
  return exportReusableRecords(node,newOwner,allocate);
}

function exportResponsePayload(node){
  const out={};
  if(own(node,'description'))out.description=copy(node.description);
  if(own(node,'asset_id'))out.asset_id=node.asset_id??null;
  if(own(node,'video_replaced_at'))out.video_replaced_at=node.video_replaced_at;
  return out;
}

function exportLinkedChild(node,kind,allocate){
  const childId=allocate(),slotId=allocate();
  return {
    id:childId,
    slot_id:slotId,
    ...(kind==='item'?{type:node.type}:{}),
    title:String(node.title||node.name||'Untitled').trim()||'Untitled',
    library_id:node.library_id,
    reuse_mode:'link',
    source:{mode:'link',library_id:node.library_id}
  };
}

function exportItemNode(node,allocate,rootOwner){
  const itemType=node.type||'lesson';
  if(isDirectLink(node)&&node.library_id){
    return exportLinkedChild({...node,type:itemType},'item',allocate);
  }
  const childId=allocate(),slotId=allocate();
  const itemOwner={...rootOwner,itemId:childId};
  const base={
    id:childId,
    slot_id:slotId,
    type:itemType,
    title:String(node.title||node.name||'Untitled').trim()||'Untitled'
  };
  if(itemType==='assignment')return {...base,...exportAssignmentPayload(node,itemOwner,allocate)};
  return {...base,...exportLessonPayload(node,itemOwner,allocate)};
}

function exportUnitNode(node,allocate,rootOwner){
  if(isDirectLink(node)&&node.library_id){
    return exportLinkedChild(node,'unit',allocate);
  }
  const childId=allocate(),slotId=allocate();
  const rawItems=arrays(node.items||node.content_items);
  return {
    id:childId,
    slot_id:slotId,
    title:String(node.title||node.name||'Untitled').trim()||'Untitled',
    items:rawItems.map(item=>exportItemNode(item,allocate,rootOwner))
  };
}

/**
 * @param {any} node
 * @param {any} kind
 * @param {{id?: any, allocate?: any, tags?: any, favorite?: boolean}} [options]
 */
export function exportBranchToLibrary(node,kind,{id:entryId,allocate=newEntityId,tags=[],favorite=false}={}){
  oneOf(kind,LIBRARY_TYPES,'library_type');
  object(node,'export source');
  const resolvedId=entryId||allocate();
  const cleanTitle=String(node.title||node.name||'Untitled').trim()||'Untitled';
  const cleanTags=Array.isArray(tags)?[...new Set(tags.map(t=>typeof t==='string'?t.trim():String(t?.name||'').trim()).filter(Boolean))].slice(0,12):[];
  const base={
    id:resolvedId,
    library_type:kind,
    title:cleanTitle,
    tags:cleanTags,
    favorite:Boolean(favorite),
    revision:0
  };
  const rootOwner=kind==='response'?null:{scope:'library',libraryType:kind,entryId:resolvedId};
  if(kind==='class'){
    base.units=arrays(node.units).map(u=>exportUnitNode(u,allocate,rootOwner));
  }else if(kind==='unit'){
    const rawItems=arrays(node.items||node.content_items);
    base.items=rawItems.map(i=>exportItemNode(i,allocate,rootOwner));
  }else if(kind==='assignment'){
    Object.assign(base,exportAssignmentPayload(node,{...rootOwner,itemId:resolvedId},allocate));
  }else if(kind==='response'){
    Object.assign(base,exportResponsePayload(node));
  }else{
    Object.assign(base,exportLessonPayload(node,{...rootOwner,itemId:resolvedId},allocate));
  }
  return validateLibraryEntry(base);
}

export function collectLibraryTreeIds(node,ids=new Set()){
  if(!node||typeof node!=='object')return ids;
  if(typeof node.id==='string'&&node.id)ids.add(node.id);
  if(typeof node.slot_id==='string'&&node.slot_id)ids.add(node.slot_id);
  for(const child of [...arrays(node.units),...arrays(node.items)])collectLibraryTreeIds(child,ids);
  return ids;
}

export function collisionSafeAllocator(allocate=newEntityId,excludeIds=null){
  if(typeof allocate!=='function')fail('allocate must be a function');
  const used=new Set(excludeIds||[]);
  return ()=>{
    for(let attempt=0;attempt<16;attempt++){
      const candidate=allocate();
      if(typeof candidate==='string'&&candidate&&!used.has(candidate)){
        used.add(candidate);
        return candidate;
      }
    }
    fail('Identity collision detected; refusing to reuse an existing ID.');
  };
}

/**
 * @param {any} source
 * @param {any} kind
 * @param {{title?: any, tags?: any, favorite?: boolean, allocate?: any, excludeIds?: any}} [options]
 */
export function prepareLibraryEntryForCreation(source,kind,{title,tags,favorite,allocate=newEntityId,excludeIds=null}={}){
  oneOf(kind,LIBRARY_TYPES,'library_type');
  object(source,'creation source');
  let input=source;
  if(title!==undefined){
    string(title,'title');
    const cleanTitle=title.trim();
    if(!cleanTitle)fail('Empty title');
    input={...source,title:cleanTitle};
  }
  const excluded=new Set(excludeIds||[]);
  if(typeof source.id==='string'&&source.id)excluded.add(source.id);
  const nextId=collisionSafeAllocator(allocate,excluded);
  return exportBranchToLibrary(input,kind,{
    allocate:nextId,
    tags:tags!==undefined?tags:arrays(source.tags),
    favorite:favorite!==undefined?Boolean(favorite):Boolean(source.favorite)
  });
}

function exportInsertedLibraryChild(cloned,type,entryId,nextId){
  const branchOpts={id:entryId||undefined,allocate:nextId};
  return type==='unit'
    ?exportBranchToLibrary({title:'Copy',units:[cloned]},'class',branchOpts).units[0]
    :exportBranchToLibrary({title:'Copy',items:[{...cloned,type}]},'unit',branchOpts).items[0];
}

/**
 * @param {any} child
 * @param {any} parentKind
 * @param {{mode?: string, allocate?: any, excludeIds?: any, entryId?: string | null}} [options]
 */
export function prepareLibraryChildInsertion(child,parentKind,{mode='copy',allocate=newEntityId,excludeIds=null,entryId=null}={}){
  oneOf(mode,['link','copy'],'reuse mode');
  object(child,'library child');
  const cloned=copy(child);
  const type=cloned.library_type;
  if(mode==='link'&&!(Number.isSafeInteger(cloned.revision)&&cloned.revision>=1)){
    fail('Save this entry online before linking it.');
  }
  if(!(parentKind==='class'&&type==='unit'||parentKind==='unit'&&['lesson','assignment'].includes(type))){
    fail('Invalid Library child type.');
  }
  const excluded=new Set(excludeIds||[]);
  if(typeof cloned.id==='string'&&cloned.id)excluded.add(cloned.id);
  const nextId=collisionSafeAllocator(allocate,excluded);
  if(mode==='link'){
    return {
      id:nextId(),
      slot_id:nextId(),
      ...(type==='unit'?{}:{type}),
      title:String(cloned.title||'Untitled').trim()||'Untitled',
      library_id:cloned.id,
      reuse_mode:'link',
      source:{mode:'link',library_id:cloned.id}
    };
  }
  return exportInsertedLibraryChild(cloned,type,entryId,nextId);
}

/**
 * @param {any} source
 * @param {any} kind
 * @param {{title?: any, allocate?: any, tags?: any, favorite?: boolean}} [options]
 */
export function prepareLibraryCopy(source,kind,{title,allocate=newEntityId,tags=[],favorite=false}={}){
  oneOf(kind,LIBRARY_TYPES,'library_type');
  object(source,'copy source');
  if(typeof allocate!=='function')fail('allocate must be a function');
  if(source.library_type!==undefined&&source.library_type!==kind){
    fail('Unsupported copy source library_type: '+source.library_type);
  }
  if(source.type!==undefined&&source.type!==kind){
    fail('Unsupported copy source type: '+source.type);
  }
  if(kind!=='class'&&isDirectLink(source)){
    fail('Cannot copy a linked '+kind+' directly to the Library.');
  }
  return prepareLibraryEntryForCreation(source,kind,{title,allocate,tags,favorite});
}

function assessmentFromLibraryEntry(entry,{existingAssessment=null,responseModeOverride=null}={}){
  const base=(existingAssessment?.type==='submission'?copy(existingAssessment):defaultAssessment('submission'));
  const resolvedMode=VALID_RESPONSE_MODES.includes(responseModeOverride)
    ?responseModeOverride
    :(VALID_RESPONSE_MODES.includes(entry.expected_response_format)?entry.expected_response_format:'choice');
  return {...base,response_mode:resolvedMode};
}

async function applyMaterializedAssignmentFields(item,entry,existingItem,mode,occurrenceId){
  applyAssignmentScheduleAndVersion(item,existingItem,occurrenceId);
  if(entry.quiz_mode===true)item.quiz_mode=true;
  const hasExistingOverride=existingItem&&own(existingItem,'response_mode_override');
  const override=hasExistingOverride
    ?existingItem.response_mode_override
    :(mode!=='copy'?null:undefined);
  if(override!==undefined)item.response_mode_override=override;
  item.assessment=assessmentFromLibraryEntry(entry,{
    existingAssessment:existingItem?existingItem.assessment:null,
    responseModeOverride:override??null
  });
  item.definition_revision=await definitionRevision(item);
}

function stripInstructionRecordIds(comments,annotations){
  return {
    comments:arrays(comments).map(c=>({
      ...c,
      id:null,
      owner:null,
      parentId:null,
      videoInstanceId:null,
      content:c?.content?{...c.content,videos:arrays(c.content.videos).map(v=>({...v,instanceId:null}))}:null
    })),
    annotations:arrays(annotations).map(a=>({...a,id:null,owner:null,videoInstanceId:null}))
  };
}

function preserveUnchangedInstructionRecords(existingItem,materialized,targetOwner){
  if(!existingItem||!targetOwner)return materialized;
  const existingComments=arrays(existingItem.comments).filter(c=>c&&c.purpose==='instruction');
  const existingAnnotations=arrays(existingItem.annotations).filter(a=>a&&(a.purpose==='timedInstruction'||a.purpose==='quizQuestion'));
  const existingMatchesOwner=existingComments.every(c=>c.owner?.classId===targetOwner.classId&&c.owner?.itemId===targetOwner.itemId);
  if(!existingMatchesOwner)return materialized;
  if(canonicalJson(stripInstructionRecordIds(existingComments,existingAnnotations))===canonicalJson(stripInstructionRecordIds(materialized.comments,materialized.annotations))){
    return {comments:copy(existingComments),annotations:copy(existingAnnotations)};
  }
  return materialized;
}

async function materializeLeafItem(entry,itemType,{
  parentCourseId=null,
  occurrenceId,
  mode,
  slotId=null,
  sourceChain=null,
  libraryId=null,
  existingItem=null,
  allocate=newEntityId
}){
  const targetOwner=parentCourseId?{scope:'class',classId:parentCourseId,itemId:occurrenceId}:null;
  const rawComments=arrays(entry.comments).filter(c=>c&&c.purpose==='instruction');
  const rawAnnotations=arrays(entry.annotations).filter(a=>a&&(a.purpose==='timedInstruction'||a.purpose==='quizQuestion'));
  const remapped=targetOwner
    ?remapInstructionalRecords(rawComments,rawAnnotations,{allocate,newOwner:targetOwner})
    :{comments:copy(rawComments),annotations:copy(rawAnnotations)};
  const materialized=preserveUnchangedInstructionRecords(existingItem,remapped,targetOwner);
  /** @type {any} */
  const item={
    id:occurrenceId,
    type:itemType,
    title:entry.title,
    publication_state:existingItem?existingItem.publication_state??'draft':'draft',
    starts_at:existingItem?existingItem.starts_at??null:null,
    ends_at:existingItem?existingItem.ends_at??null:null,
    comments:materialized.comments,
    ...(materialized.annotations.length?{annotations:materialized.annotations}:{})
  };
  applyLeafMetadata(item,entry,existingItem,{itemType,mode,slotId,sourceChain,libraryId});
  if(itemType==='assignment'){
    await applyMaterializedAssignmentFields(item,entry,existingItem,mode,occurrenceId);
  }
  return item;
}

async function materializeChildFromTemplate(slotNode,{
  parentCourseId,
  parentOccurrenceId,
  parentLinked,
  parentSourceChain,
  allocate,
  librariesById
}){
  const slotId=slotNode.slot_id||slotNode.id;
  const childIsLinked=isDirectLink(slotNode)&&Boolean(slotNode.library_id);
  const childOccurrenceId=parentLinked
    ?await deterministicOccurrenceId(parentCourseId,parentOccurrenceId,slotId)
    :allocate();

  if(childIsLinked){
    const target=resolveLibraryEntry(librariesById,slotNode.library_id);
    if(!target)fail(`Linked library entry ${slotNode.library_id} is unavailable.`);
    const itemType=slotNode.type||(target.library_type==='assignment'?'assignment':'lesson');
    const chain=parentLinked?[...parentSourceChain,target.id]:[target.id];
    return materializeLeafItem(target,itemType,{
      parentCourseId,
      occurrenceId:childOccurrenceId,
      mode:'link',
      slotId:parentLinked?slotId:null,
      sourceChain:chain,
      libraryId:target.id,
      allocate
    });
  }

  return materializeLeafItem(slotNode,slotNode.type||'lesson',{
    parentCourseId,
    occurrenceId:childOccurrenceId,
    mode:parentLinked?'owned-under-link':'copy',
    slotId:parentLinked?slotId:null,
    sourceChain:parentLinked?[...parentSourceChain]:null,
    libraryId:null,
    allocate
  });
}

async function materializeUnitFromEntry(unitNode,{
  courseId,
  parentLinked,
  parentSourceChain,
  allocate,
  librariesById
}){
  const slotId=unitNode.slot_id||unitNode.id;
  const unitIsLinked=isDirectLink(unitNode)&&Boolean(unitNode.library_id);
  const unitEntry=unitIsLinked?resolveLibraryEntry(librariesById,unitNode.library_id):unitNode;
  if(unitIsLinked&&!unitEntry)fail(`Linked unit library entry ${unitNode.library_id} is unavailable.`);

  const unitId=parentLinked
    ?await deterministicOccurrenceId(courseId,courseId,slotId)
    :allocate();
  const effectiveLinked=parentLinked||unitIsLinked;
  const unitChain=unitIsLinked
    ?(parentLinked?[...parentSourceChain,unitEntry.id]:[unitEntry.id])
    :(parentLinked?[...parentSourceChain]:null);

  const items=[];
  for(const child of arrays(unitEntry.items)){
    items.push(await materializeChildFromTemplate(child,{
      parentCourseId:courseId,
      parentOccurrenceId:unitId,
      parentLinked:effectiveLinked,
      parentSourceChain:unitChain||[],
      allocate,
      librariesById
    }));
  }
  const unit={
    id:unitId,
    title:unitEntry.title,
    publication_state:'draft',
    starts_at:null,
    ends_at:null,
    items
  };
  if(parentLinked)unit.template_slot_id=slotId;
  if(unitChain?.length)unit.source_chain=[...unitChain];
  if(unitIsLinked){
    unit.library_id=unitEntry.id;
    unit.reuse_mode='link';
    unit.source={mode:'link',library_id:unitEntry.id};
  }
  return unit;
}

async function instantiateClassTemplate(validated,{mode,resolvedTitle,nextId,librariesById}){
  const classId=nextId();
  const rootLinked=mode==='link';
  const rootChain=rootLinked?[validated.id]:[];
  const units=[];
  for(const u of arrays(validated.units)){
    units.push(await materializeUnitFromEntry(u,{
      courseId:classId,
      parentLinked:rootLinked,
      parentSourceChain:rootChain,
      allocate:nextId,
      librariesById
    }));
  }
  const course={
    id:classId,
    title:resolvedTitle,
    publication_state:'draft',
    starts_at:null,
    ends_at:null,
    revision:0,
    timezone:'UTC',
    deadline_time:'23:59',
    tags:[],
    favorite:false,
    units
  };
  if(rootLinked){
    course.library_id=validated.id;
    course.reuse_mode='link';
    course.source={mode:'link',library_id:validated.id};
    course.source_chain=[validated.id];
    course.synced_library_revision=validated.revision??0;
  }
  return course;
}

async function instantiateUnitTemplate(validated,{mode,parentCourseId,resolvedTitle,nextId,librariesById}){
  if(!parentCourseId)fail('parentCourseId is required to instantiate a unit');
  const unitId=nextId();
  const unitLinked=mode==='link';
  const unitChain=unitLinked?[validated.id]:[];
  const items=[];
  for(const child of arrays(validated.items)){
    items.push(await materializeChildFromTemplate(child,{
      parentCourseId,
      parentOccurrenceId:unitId,
      parentLinked:unitLinked,
      parentSourceChain:unitChain,
      allocate:nextId,
      librariesById
    }));
  }
  const unit={
    id:unitId,
    title:resolvedTitle,
    publication_state:'draft',
    starts_at:null,
    ends_at:null,
    items
  };
  if(unitLinked){
    unit.library_id=validated.id;
    unit.reuse_mode='link';
    unit.source={mode:'link',library_id:validated.id};
    unit.source_chain=[validated.id];
  }
  return unit;
}

/**
 * @param {any} entry
 * @param {{mode?: string, parentCourseId?: any, parentOccurrenceId?: any, allocate?: any, title?: any, librariesById?: any, excludeIds?: any}} [options]
 */
export async function instantiateFromLibrary(entry,{
  mode='link',
  parentCourseId=null,
  parentOccurrenceId=null,
  allocate=newEntityId,
  title=null,
  librariesById=new Map(),
  excludeIds=null
}={}){
  oneOf(mode,['link','copy'],'reuse mode');
  const validated=validateLibraryEntry(entry);
  const resolvedTitle=typeof title==='string'&&title.trim()?title.trim():validated.title;
  const excluded=new Set(excludeIds||[]);
  excluded.add(validated.id);
  const nextId=collisionSafeAllocator(allocate,excluded);
  void parentOccurrenceId;

  if(validated.library_type==='class'){
    return instantiateClassTemplate(validated,{mode,resolvedTitle,nextId,librariesById});
  }
  if(validated.library_type==='unit'){
    return instantiateUnitTemplate(validated,{mode,parentCourseId,resolvedTitle,nextId,librariesById});
  }
  const occurrenceId=nextId();
  const itemType=validated.library_type==='assignment'?'assignment':'lesson';
  return materializeLeafItem({...validated,title:resolvedTitle},itemType,{
    parentCourseId,
    occurrenceId,
    mode,
    slotId:null,
    sourceChain:mode==='link'?[validated.id]:null,
    libraryId:mode==='link'?validated.id:null,
    allocate:nextId
  });
}

export function isLinkedAssignment(item){
  return item?.type==='assignment'&&item.reuse_mode!=='copy'&&item.source?.mode!=='copy'&&
    Boolean(item.library_id||item.source_chain?.length);
}
const independent=item=>item.type==='assignment'&&!isLinkedAssignment(item);

export function preservedAssignment(item,hasReplacement){
  const original=copy(item);
  clearLinkProperties(original,{keepSlot:!hasReplacement});
  return original;
}

function clearLinkProperties(node,{keepSlot=false}={}){
  delete node.library_id;
  delete node.reuse_mode;
  delete node.source;
  delete node.source_chain;
  delete node.source_deleted;
  delete node.response_mode_override;
  if(!keepSlot)delete node.template_slot_id;
}

export function detachLinkInPlace(inputCourse,targetId){
  const course=copy(inputCourse);
  const rootLinked=isDirectLink(course);
  const dropChainId=(node,removedLibraryId)=>{
    if(Array.isArray(node.source_chain)){
      node.source_chain=node.source_chain.filter(x=>x!==removedLibraryId);
      if(!node.source_chain.length)delete node.source_chain;
    }
  };
  const detachOwnedDescendants=(container,detachedLibraryId)=>{
    for(const child of [...arrays(container.units),...arrays(container.items)]){
      if(isDirectLink(child)){
        if(detachedLibraryId)dropChainId(child,detachedLibraryId);
        // If a nested linked unit stays linked, scrub detached ancestor from its children too.
        for(const nested of arrays(child.items)){
          if(detachedLibraryId)dropChainId(nested,detachedLibraryId);
        }
      }else{
        clearLinkProperties(child);
        if(Array.isArray(child.items))detachOwnedDescendants(child,detachedLibraryId);
      }
    }
  };

  if(targetId===course.id){
    if(!rootLinked)fail('Class is not linked to a Library entry.');
    const oldLibraryId=course.library_id;
    clearLinkProperties(course);
    detachOwnedDescendants(course,oldLibraryId);
    return course;
  }

  for(const unit of arrays(course.units)){
    if(unit.id===targetId){
      if(rootLinked)throw Object.assign(new Error('Detach the parent linked Class before detaching this Unit.'),{code:'LINKED_ANCESTOR'});
      if(!isDirectLink(unit))fail('Unit is not linked to a Library entry.');
      const oldLibraryId=unit.library_id;
      clearLinkProperties(unit);
      detachOwnedDescendants(unit,oldLibraryId);
      return course;
    }
    const item=arrays(unit.items).find(i=>i.id===targetId);
    if(item){
      if(rootLinked)throw Object.assign(new Error('Detach the parent linked Class before detaching this item.'),{code:'LINKED_ANCESTOR'});
      if(isDirectLink(unit))throw Object.assign(new Error('Detach the parent linked Unit before detaching this item.'),{code:'LINKED_ANCESTOR'});
      if(!isDirectLink(item))fail('Item is not linked to a Library entry.');
      clearLinkProperties(item);
      return course;
    }
  }
  fail('Target not found in class.');
}

// Freeze a class into a self-contained snapshot without altering definition_revision.
export function freezeClassLinks(inputCourse){
  const course=copy(inputCourse);
  clearLinkProperties(course);
  delete course.synced_library_revision;
  for(const unit of arrays(course.units)){
    clearLinkProperties(unit);
    for(const item of arrays(unit.items)){
      clearLinkProperties(item);
    }
  }
  return course;
}

function retainOrRemoveItem(item,targetList,{isStarted,removedLessonIds}){
  if(independent(item)){targetList.push(item);return;}
  if(item.type==='assignment'&&isStarted(item.id)){
    const next=copy(item);
    next.source_deleted=true;
    targetList.push(next);
  }else if(item.type==='lesson'){
    removedLessonIds.push(item.id);
  }
}

async function reconcileLeafItem(existingItem,entry,{courseId,isStarted,removedLessonIds,libraryId=null,slotId=null,sourceChain=null}){
  if(independent(existingItem))return existingItem;
  if(!entry){
    if(existingItem.type==='assignment'&&isStarted(existingItem.id)){
      const next=copy(existingItem);
      next.source_deleted=true;
      return next;
    }
    if(existingItem.type==='lesson')removedLessonIds.push(existingItem.id);
    return null;
  }
  const itemType=existingItem.type||(entry.library_type==='assignment'?'assignment':'lesson');
  const updated=await materializeLeafItem(entry,itemType,{
    parentCourseId:courseId,
    occurrenceId:existingItem.id,
    mode:libraryId?'link':'owned-under-link',
    slotId,
    sourceChain,
    libraryId,
    existingItem
  });
  delete updated.source_deleted;
  return updated;
}

async function reconcileUnitChild({child,existing,unitChain,parentOccurrenceId,ctx}){
  const childSlot=child.slot_id||child.id;
  const childIsLinked=isDirectLink(child)&&Boolean(child.library_id);
  const childChain=childIsLinked?[...unitChain,child.library_id]:[...unitChain];
  if(existing){
    const targetEntry=childIsLinked?resolveLibraryEntry(ctx.librariesById,child.library_id):child;
    return reconcileLeafItem(existing,targetEntry,{
      courseId:ctx.courseId,
      isStarted:ctx.isStarted,
      removedLessonIds:ctx.removedLessonIds,
      libraryId:childIsLinked?child.library_id:null,
      slotId:childSlot,
      sourceChain:childChain
    });
  }
  if(childIsLinked&&!resolveLibraryEntry(ctx.librariesById,child.library_id))return null;
  return materializeChildFromTemplate(child,{
    parentCourseId:ctx.courseId,
    parentOccurrenceId,
    parentLinked:true,
    parentSourceChain:unitChain,
    allocate:newEntityId,
    librariesById:ctx.librariesById
  });
}

async function reconcileLinkedUnitNode(existingUnit,unitEntry,{parentLinked=false,slotId=null,parentChain=[],ctx}){
  if(!unitEntry){
    const retained=[];
    for(const item of arrays(existingUnit.items))retainOrRemoveItem(item,retained,ctx);
    if(!retained.length)return null;
    const shell=copy(existingUnit);
    shell.source_deleted=true;
    shell.items=retained;
    return shell;
  }
  const unitChain=parentLinked?[...parentChain,unitEntry.id]:[unitEntry.id];
  const existingBySlot=new Map();
  for(const item of arrays(existingUnit.items)){
    if(item.template_slot_id)existingBySlot.set(item.template_slot_id,item);
  }
  const seenIds=new Set();
  const nextItems=[];
  for(const child of arrays(unitEntry.items)){
    const existing=existingBySlot.get(child.slot_id||child.id);
    if(existing)seenIds.add(existing.id);
    const nextItem=await reconcileUnitChild({child,existing,unitChain,parentOccurrenceId:existingUnit.id,ctx});
    if(nextItem)nextItems.push(nextItem);
  }
  for(const leftover of arrays(existingUnit.items)){
    if(!seenIds.has(leftover.id))retainOrRemoveItem(leftover,nextItems,ctx);
  }
  const nextUnit=copy(existingUnit);
  delete nextUnit.source_deleted;
  nextUnit.title=unitEntry.title;
  if(slotId)nextUnit.template_slot_id=slotId;
  nextUnit.source_chain=unitChain;
  nextUnit.library_id=unitEntry.id;
  nextUnit.reuse_mode='link';
  nextUnit.source={mode:'link',library_id:unitEntry.id};
  nextUnit.items=nextItems;
  return nextUnit;
}

function retainDeletedClassSourceUnits(course,ctx){
  const retainedUnits=[];
  for(const unit of arrays(course.units)){
    const retainedItems=[];
    for(const item of arrays(unit.items))retainOrRemoveItem(item,retainedItems,ctx);
    if(retainedItems.length){
      const shell=copy(unit);
      shell.source_deleted=true;
      shell.items=retainedItems;
      retainedUnits.push(shell);
    }
  }
  course.units=retainedUnits;
  course.source_deleted=true;
}

async function reconcileInlineTemplateUnit({templateUnit,unitSlot,existingUnit,existingItemsBySlot,seenItemIds,rootChain,ctx}){
  const unitId=existingUnit?existingUnit.id:await deterministicOccurrenceId(ctx.courseId,ctx.courseId,unitSlot);
  const nextItems=[];
  for(const child of arrays(templateUnit.items)){
    const childSlot=child.slot_id||child.id;
    const existing=existingItemsBySlot.get(childSlot);
    if(existing)seenItemIds.add(existing.id);
    const nextItem=await reconcileUnitChild({child,existing,unitChain:rootChain,parentOccurrenceId:unitId,ctx});
    if(nextItem)nextItems.push(nextItem);
  }
  if(existingUnit){
    for(const leftover of arrays(existingUnit.items)){
      if(!seenItemIds.has(leftover.id))retainOrRemoveItem(leftover,nextItems,ctx);
    }
  }
  const builtUnit=existingUnit?copy(existingUnit):{id:unitId,publication_state:'draft',starts_at:null,ends_at:null};
  delete builtUnit.source_deleted;
  builtUnit.title=templateUnit.title;
  builtUnit.template_slot_id=unitSlot;
  builtUnit.source_chain=[...rootChain];
  builtUnit.items=nextItems;
  return builtUnit;
}

function indexExistingCourseSlots(course){
  const existingUnitsBySlot=new Map();
  const existingItemsBySlot=new Map();
  for(const u of arrays(course.units)){
    if(u.template_slot_id)existingUnitsBySlot.set(u.template_slot_id,u);
    for(const i of arrays(u.items)){
      if(i.template_slot_id)existingItemsBySlot.set(i.template_slot_id,i);
    }
  }
  return {existingUnitsBySlot,existingItemsBySlot};
}

function collectRetainedLeftoverUnits(units,seenUnitIds,seenItemIds,ctx){
  const retainedUnits=[];
  for(const leftoverUnit of arrays(units)){
    if(seenUnitIds.has(leftoverUnit.id))continue;
    const retained=[];
    for(const item of arrays(leftoverUnit.items)){
      if(!seenItemIds.has(item.id))retainOrRemoveItem(item,retained,ctx);
    }
    if(!retained.length)continue;
    const shell=copy(leftoverUnit);
    shell.source_deleted=true;
    shell.items=retained;
    retainedUnits.push(shell);
  }
  return retainedUnits;
}

async function reconcileLinkedClassCourse(nextCourse,classEntry,ctx){
  if(!classEntry){
    retainDeletedClassSourceUnits(nextCourse,ctx);
    return;
  }
  delete nextCourse.source_deleted;
  const rootChain=[classEntry.id];
  const {existingUnitsBySlot,existingItemsBySlot}=indexExistingCourseSlots(nextCourse);
  const seenUnitIds=new Set();
  const seenItemIds=new Set();
  const nextUnits=[];
  for(const templateUnit of arrays(classEntry.units)){
    const unitSlot=templateUnit.slot_id||templateUnit.id;
    const existingUnit=existingUnitsBySlot.get(unitSlot);
    if(isDirectLink(templateUnit)&&templateUnit.library_id){
      const targetUnit=resolveLibraryEntry(ctx.librariesById,templateUnit.library_id);
      if(existingUnit){
        seenUnitIds.add(existingUnit.id);
        for(const i of arrays(existingUnit.items))seenItemIds.add(i.id);
        const merged=await reconcileLinkedUnitNode(existingUnit,targetUnit,{parentLinked:true,slotId:unitSlot,parentChain:rootChain,ctx});
        if(merged)nextUnits.push(merged);
      }else if(targetUnit){
        nextUnits.push(await materializeUnitFromEntry(templateUnit,{
          courseId:ctx.courseId,parentLinked:true,parentSourceChain:rootChain,allocate:newEntityId,librariesById:ctx.librariesById
        }));
      }
      continue;
    }
    if(existingUnit)seenUnitIds.add(existingUnit.id);
    nextUnits.push(await reconcileInlineTemplateUnit({
      templateUnit,unitSlot,existingUnit,existingItemsBySlot,seenItemIds,rootChain,ctx
    }));
  }
  nextCourse.units=[...nextUnits,...collectRetainedLeftoverUnits(nextCourse.units,seenUnitIds,seenItemIds,ctx)];
}

async function reconcileUnlinkedClassCourse(nextCourse,ctx){
  const nextUnits=[];
  for(const unit of arrays(nextCourse.units)){
    if(isDirectLink(unit)&&unit.library_id){
      const merged=await reconcileLinkedUnitNode(unit,resolveLibraryEntry(ctx.librariesById,unit.library_id),{ctx});
      if(merged)nextUnits.push(merged);
      continue;
    }
    const nextItems=[];
    for(const item of arrays(unit.items)){
      if(isDirectLink(item)&&item.library_id){
        const merged=await reconcileLeafItem(item,resolveLibraryEntry(ctx.librariesById,item.library_id),{
          courseId:ctx.courseId,
          isStarted:ctx.isStarted,
          removedLessonIds:ctx.removedLessonIds,
          libraryId:item.library_id,
          slotId:item.template_slot_id||null,
          sourceChain:[item.library_id]
        });
        if(merged)nextItems.push(merged);
      }else{
        nextItems.push(item);
      }
    }
    nextUnits.push({...unit,items:nextItems});
  }
  nextCourse.units=nextUnits;
}

async function syncResponsePlacementsInItem(item,librariesById,isStarted){
  if(independent(item)&&isStarted(item.id))return;
  for(const ann of arrays(item.annotations)){
    if(ann.purpose!=='timedInstruction'||!ann.responseLibraryId)continue;
    const source=resolveLibraryEntry(librariesById,ann.responseLibraryId);
    if(!source||source.library_type!=='response')continue;
    const content=responsePlacementContent(source,ann.id);
    if(canonicalJson(ann.content)===canonicalJson(content))continue;
    ann.content=content;
    if(item.type==='assignment')item.definition_revision=await definitionRevision(item);
  }
}

async function syncResponsePlacementsInCourse(nextCourse,librariesById,isStarted){
  for(const unit of arrays(nextCourse.units)){
    for(const item of arrays(unit.items)){
      await syncResponsePlacementsInItem(item,librariesById,isStarted);
    }
  }
}

export async function reconcileClassAgainstLibraries({
  course:inputCourse,
  librariesById=new Map(),
  startedAssignmentIds=new Set(),
  libraryRevision=null,
  now=Date.now()
}){
  const course=copy(inputCourse);
  // Keep post-academic-end instructional snapshots unchanged even during grace.
  if(hasClassEnded(course,now)){
    return {changed:false,revisionUpdated:false,blocked:false,course,removedLessonIds:[],warnings:[]};
  }
  const startedSet=startedAssignmentIds instanceof Set
    ?startedAssignmentIds
    :Array.isArray(startedAssignmentIds)?new Set(startedAssignmentIds):null;
  const ctx={
    courseId:course.id,
    librariesById,
    isStarted:itemId=>Boolean(startedSet&&startedSet.has(itemId)),
    removedLessonIds:[]
  };
  const nextCourse=course;
  if(isDirectLink(course)){
    await reconcileLinkedClassCourse(nextCourse,resolveLibraryEntry(librariesById,course.library_id),ctx);
  }else{
    await reconcileUnlinkedClassCourse(nextCourse,ctx);
  }

  // Owned assignments already in use stay frozen. Linked assignments continue
  // through the existing participation check and split policy.
  await syncResponsePlacementsInCourse(nextCourse,librariesById,ctx.isStarted);
  try{
    validateScheduleHierarchy(nextCourse);
  }catch(error){
    if(error&&error.code==='INVALID_SCHEDULE'){
      return {
        changed:false,
        revisionUpdated:false,
        blocked:true,
        reason:'SCHEDULE_CONFLICT',
        conflicting_ids:(error.details&&error.details.entity_ids)||[],
        message:error.message,
        course:copy(inputCourse),
        removedLessonIds:[],
        warnings:[error.message]
      };
    }
    throw error;
  }

  refreshAssignmentCutoffs(nextCourse,inputCourse);

  const {synced_library_revision:_beforeRev,...beforeComparable}=inputCourse;
  const {synced_library_revision:_afterRev,...afterComparable}=nextCourse;
  void _beforeRev;
  void _afterRev;
  const contentChanged=canonicalJson(beforeComparable)!==canonicalJson(afterComparable);

  const revisionUpdated=libraryRevision!=null&&nextCourse.synced_library_revision!==libraryRevision;
  if(libraryRevision!=null)nextCourse.synced_library_revision=libraryRevision;

  return {
    changed:contentChanged,
    revisionUpdated,
    blocked:false,
    course:nextCourse,
    removedLessonIds:ctx.removedLessonIds,
    warnings:[]
  };
}

function collectUnitDeletionImpact(unit,rootAffected,linksToTarget,affectedOccurrenceIds){
  const unitAffected=rootAffected||linksToTarget(unit);
  let affected=unitAffected;
  for(const item of arrays(unit.items)){
    if(independent(item)||(!unitAffected&&!linksToTarget(item)))continue;
    affected=true;
    if(item.type==='assignment')affectedOccurrenceIds.add(item.id);
  }
  return affected;
}

/** @param {{activeClasses?: object[], targetLibraryId: string, now?: number}} [options] */
export function computeDeletionImpact({activeClasses=[],targetLibraryId,now=Date.now()}={}){
  const affectedClassIds=new Set();
  const affectedOccurrenceIds=new Set();
  const linksToTarget=node=>{
    if(!node||typeof node!=='object')return false;
    if(isDirectLink(node)&&node.library_id===targetLibraryId)return true;
    return Array.isArray(node.source_chain)&&node.source_chain.includes(targetLibraryId);
  };
  for(const course of arrays(activeClasses)){
    if(!course||hasClassEnded(course,now))continue;
    const rootAffected=linksToTarget(course);
    let classAffected=rootAffected;
    for(const unit of arrays(course.units)){
      if(collectUnitDeletionImpact(unit,rootAffected,linksToTarget,affectedOccurrenceIds))classAffected=true;
    }
    if(classAffected)affectedClassIds.add(course.id);
  }
  return {
    class_count:affectedClassIds.size,
    assignment_occurrence_count:affectedOccurrenceIds.size,
    affected_class_ids:[...affectedClassIds],
    affected_occurrence_ids:[...affectedOccurrenceIds]
  };
}

function applyLeafMetadata(item,entry,existingItem,{itemType,mode,slotId,sourceChain,libraryId}) {
  if(existingItem&&own(existingItem,'start_origin'))item.start_origin=existingItem.start_origin;
  if(existingItem&&own(existingItem,'end_origin'))item.end_origin=existingItem.end_origin;
  if(itemType==='assignment'&&mode!=='copy')item.expected_response_format=entry.expected_response_format||'choice';
  if(itemType==='lesson'&&existingItem&&own(existingItem,'comments_private'))item.comments_private=Boolean(existingItem.comments_private);
  if(slotId)item.template_slot_id=slotId;
  if(sourceChain?.length)item.source_chain=[...sourceChain];
  if(mode==='link'&&libraryId){
    item.library_id=libraryId;
    item.reuse_mode='link';
    item.source={mode:'link',library_id:libraryId};
  }
}

function applyAssignmentScheduleAndVersion(item,existingItem,occurrenceId) {
  item.group_id=existingItem?.group_id??occurrenceId;
  item.version=existingItem?.version??1;
  item.predecessor_id=existingItem?.predecessor_id??null;
  item.grace_days=existingItem?.grace_days??0;
  item.closes_at=existingItem?.closes_at??null;
  item.close_origin=existingItem?.close_origin??null;
}
