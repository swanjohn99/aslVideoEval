import {canonicalClassAssetIds,classAssetSetDigest} from '../shared/classes-data/asset-set.js';

// Walk structured JSON only, not text or serialized strings. The SQL writer
// verifies owner/identity before creating registry rows.
export function collectMediaAssetIds(...documents) {
  const ids=[];
  const stack=[...documents];
  while(stack.length){
    const node=stack.pop();
    if(!node||typeof node!=='object')continue;
    if(!Array.isArray(node)){
      if(typeof node.asset_id==='string')ids.push(node.asset_id);
      if(typeof node.video_asset_id==='string')ids.push(node.video_asset_id);
      if(node.type==='attachment'&&typeof node.id==='string'&&node.id.startsWith('attachment:'))ids.push(node.id);
    }
    for(const value of Object.values(node))if(value&&typeof value==='object')stack.push(value);
  }
  return canonicalClassAssetIds(ids);
}

// Stage a canonical set in the owning document statement. Its SQL trigger
// reconciles only on a changed signature, in the same revision-guarded commit.
// Never issue standalone reference writes outside the document transaction.
export async function syncMediaReferences(assetIds) {
  const ids=canonicalClassAssetIds(assetIds);
  const digest=await classAssetSetDigest(ids);
  return {digest,signature:Uint8Array.from(digest.match(/../g),pair=>parseInt(pair,16)),json:JSON.stringify(ids)};
}
export const mediaReferenceSet=async (...documents)=>syncMediaReferences(collectMediaAssetIds(...documents));
export const referenceUpdateParams=ref=>[ref.signature,ref.signature,ref.json];
