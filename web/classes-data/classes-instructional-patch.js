import {validateAssessment} from '../../shared/classes-data/instructional-content.js';

const patchError=(code,message)=>Object.assign(new Error(message),{code});

// Reject Classes-owned metadata edits before entering any write transaction.
export function assertInstructionalPatchAllowed(patch={}){
  if(patch.title!==undefined||patch.publication_state!==undefined){
    throw patchError('READ_ONLY','Edit item titles and publication state in Classes.');
  }
}

function applyAssessmentPatch(item,assessment){
  if(assessment===undefined)return;
  if(item.type!=='assignment'){
    throw patchError('INVALID_REQUEST','Quizzes can only be saved on assignments.');
  }
  if(assessment===null){
    delete item.assessment;
    return;
  }
  try{
    validateAssessment(assessment,{published:item.publication_state==='published'});
  }catch(error){
    throw patchError('INVALID_REQUEST',error.message);
  }
  item.assessment=structuredClone(assessment);
}

// Apply an instructional content patch to an already authorized class item in memory.
// Callers retain transport, authorization, dirty-record, class-lifetime, linked-library,
// assignment definition_revision, and commit ordering responsibilities.
export function applyInstructionalPatch(item,patch={},now=Date.now()){
  assertInstructionalPatchAllowed(patch);
  if(patch.comments!==undefined&&!Array.isArray(patch.comments)){
    throw patchError('INVALID_REQUEST','Study comments must be an array.');
  }
  if(patch.appendComment!==undefined&&!patch.appendComment?.id){
    throw patchError('INVALID_REQUEST','Comment ID is required.');
  }
  applyAssessmentPatch(item,patch.assessment);
  if(patch.description!==undefined){
    item.description=structuredClone(patch.description);
  }
  if(patch.asset_id!==undefined){
    const nextAssetId=patch.asset_id||null;
    if(item.asset_id&&item.asset_id!==nextAssetId)item.video_replaced_at=now;
    item.asset_id=nextAssetId;
  }
  if(patch.comments!==undefined){
    item.comments=structuredClone(patch.comments);
  }
  if(patch.appendComment!==undefined){
    const current=Array.isArray(item.comments)?item.comments:[];
    if(current.some(comment=>comment.id===patch.appendComment.id)){
      return {item,unchanged:true};
    }
    item.comments=[...current,structuredClone(patch.appendComment)];
  }
  return {item,unchanged:false};
}
