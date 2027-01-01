import {isLinkedAssignment,preservedAssignment,reconcileClassAgainstLibraries} from '../../shared/classes-data/library-model.js';
import {protectedContentChanged} from '../../shared/classes-data/protected-instructions.js';
import {isAssignmentOpenForSplit,partitionAssignmentAudience} from '../../shared/classes-data/assignment-split-policy.js';
import {validateInstructionalContent} from '../../shared/classes-data/instructional-content.js';
import {remapInstructionalRecords} from '../../shared/classes-data/studio-records.js';
import {definitionRevision} from '../../shared/classes-data/model.js';

export async function prepareLibrarySync(input,participation){
  const result=await reconcileClassAgainstLibraries(input);
  if(result.blocked)throw Object.assign(Error('SCHEDULE_CONFLICT: '+result.warnings.join(' ')),{code:'SCHEDULE_CONFLICT'});
  const sync_ops=result.changed?await planAssignmentSync(input.course,result.course,participation,input.now):[];
  return {course:result.course,unchanged:!result.changed,sync_ops};
}

// Mutate only the proposed class. One membership read covers all changed occurrences.
export async function planAssignmentSync(before,course,readParticipation,now,allocate=()=>crypto.randomUUID()){
  const previous=new Map();
  for(const unit of before.units)for(const item of unit.items){
    if(isLinkedAssignment(item))previous.set(item.id,{unit,item});
  }
  const changes=[];
  for(const unit of course.units)for(const item of unit.items){
    const old=previous.get(item.id);
    if(!old||!protectedContentChanged(old.item,item))continue;
    if(old.unit.id!==unit.id)throw Error('Keep the changed assignment in its original unit.');
    changes.push({unit,item,old});
  }
  if(!changes.length)return [];
  const states=await readParticipation(before.id,changes.map(c=>c.item.id));
  const ops=[];
  for(const {unit,item,old} of changes){
    const state=states.find(s=>s.id===item.id);
    if(!state)throw Error('Refresh to verify student access.');
    const {authorized,started,retained}=state;
    if(!retained){
      validateInstructionalContent(item);
      ops.push({type:'in_place_protected',id:item.id});
      continue;
    }
    const partition=partitionAssignmentAudience({authorized,started});
    const newId=isAssignmentOpenForSplit(before,old.unit,old.item,now)&&partition.notStartedCount>0?allocate():null;
    const original=preservedAssignment(old.item,Boolean(newId));
    const siblings=[original];
async function buildSplitReplacement(item,courseId,newId,allocate){
  const remapped=remapInstructionalRecords(item.comments,item.annotations,{
    allocate,
    newOwner:{scope:'class',classId:courseId,itemId:newId}
  });
  const replacement={
    ...item,
    id:newId,
    group_id:newId,
    version:1,
    predecessor_id:null,
    comments:remapped.comments,
    ...(remapped.annotations.length?{annotations:remapped.annotations}:{})
  };
  if(!remapped.annotations.length)delete replacement.annotations;
  replacement.definition_revision=await definitionRevision(replacement);
  validateInstructionalContent(replacement);
  return replacement;
}

    if(newId)siblings.push(await buildSplitReplacement(item,course.id,newId,allocate));
    unit.items.splice(unit.items.indexOf(item),1,...siblings);
    ops.push({type:'split',id:item.id,newId,authorized:partition.authorizedIds,started:partition.startedIds});
  }
  return ops;
}
