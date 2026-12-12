import test from 'node:test';
import assert from 'node:assert/strict';
import {collectMediaAssetIds,mediaReferenceSet} from '../../../cloudflare/media-references.js';
import {classAssetSetDigest} from '../../../shared/classes-data/asset-set.js';
test('reference sets include nested feedback clips and structured attachments, not strings',async()=>{
  const data={video:{asset_id:'b'},comments:[{asset_id:'b',status:'draft',feedback:[{clips:[{asset_id:'a'}]}]},
    {rich_text:[{type:'attachment',id:'attachment:example'}],body:'{"asset_id":"not-a-reference"}'}]};
  assert.deepEqual(collectMediaAssetIds(data),['a','attachment:example','b']);
  const refs=await mediaReferenceSet(data);
  assert.equal(refs.signature.length,32);
  assert.equal(refs.digest,await classAssetSetDigest(['a','attachment:example','b']));
  const reordered=await mediaReferenceSet({asset_id:'a'},data);
  assert.deepEqual(reordered.signature,refs.signature);
});
