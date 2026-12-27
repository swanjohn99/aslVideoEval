import test from 'node:test';
import assert from 'node:assert/strict';
import {CloudflareStorage} from '../../web/cloudflare-storage.js';

test('A reader downloads saved attachments without an upload store',async()=>{
  const node={type:'attachment',name:'hand.pdf',id:'attachment:11111111-1111-1111-1111-111111111111',size:3,created_at:1};
  const bytes=new Blob(['pdf']);
  const storage=Object.assign(Object.create(CloudflareStorage.prototype),{
    user:{id:'teacher'},records:new Map(),
    mediaSession:{store:null,describeAsset:id=>({assetId:id}),playbackManager:{
      async resolveBlob(asset){assert.equal(asset.assetId,node.id);return bytes;}
    }}
  });
  let downloaded;
  try{
    downloaded=await storage.attachmentBlob(node);
  }catch(error){
    if(error.message!=='Sign in to download this file.')throw error;
    assert.fail('RED-GREEN: A reader downloads saved attachments without an upload store');
  }
  assert.equal(downloaded,bytes);
  storage.user=null;
  await assert.rejects(()=>storage.attachmentBlob(node),/Sign in/);
});
