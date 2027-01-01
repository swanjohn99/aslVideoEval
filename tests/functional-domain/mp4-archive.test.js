import test from 'node:test';
import assert from 'node:assert/strict';
import {videoPayload} from '../media-functional/mp4-helper.mjs';
import {projectClassArchive} from '../../shared/classes-data/class-archive-projection.js';
import {deriveArchiveAccountKey,signArchiveManifest,verifyArchiveManifest,sealArchiveCompletion,verifyArchiveCompletion} from '../../cloudflare/class-archive-signing.js';
import {importArchiveKey,writeClassArchive,inspectClassArchive,readArchiveMedia} from '../../web/class-archive-format.js';
import {DIGEST_ALG,hashChunk,computeContentFingerprint} from '../../shared/media-fingerprint.js';

test('new archive export is deferred even for a published class',()=>{
  const course={id:'synthetic-class',title:'Archive video',publication_state:'published',units:[]};
  assert.throws(()=>projectClassArchive({course,ownerId:'synthetic-student',revision:1}),
    {status:503,code:'ARCHIVE_DEFERRED'});
});

test('archive MP4 round trip preserves two distinct clips while sharing identical bytes under separate permissions',async()=>{
  const ownerId='synthetic-student',secret='synthetic-archive-test-secret-1234567890';
  const a=(await videoPayload('standard')).buffer,b=(await videoPayload('alternate')).buffer;
  const blobs=new Map([['a',a],['a-copy',a],['b',b]]);
  const fingerprints=new Map();
  for(const [id,bytes] of blobs) fingerprints.set(id,await computeContentFingerprint({totalBytes:bytes.length,partHashes:[await hashChunk(bytes)]}));
  assert.equal(fingerprints.get('a'),fingerprints.get('a-copy'));
  assert.notEqual(fingerprints.get('a'),fingerprints.get('b'));
  const course={id:'synthetic-class',title:'Archive video',publication_state:'published',units:[]};
  const manifest={format:'clipresponse-class-archive-manifest',version:1,owner_id:ownerId,
    created_at:1700000000000,class_revision:1,includes_instructional_content:false,
    course,responses:[],threads:[],asset_ids:[...blobs.keys()]};
  const envelope=await signArchiveManifest(secret,manifest);
  const key=await importArchiveKey(await deriveArchiveAccountKey(secret,ownerId));
  const parts=[],authorized=[],loaded=[];
  await writeClassArchive({key,envelope,ownerId,sink:{write:async bytes=>parts.push(new Blob([bytes]))},
    authorize:async id=>{
      authorized.push(id);
      return {allowed:true,asset_id:id,size:blobs.get(id).length,digest:fingerprints.get(id),digestAlg:DIGEST_ALG,mime:'video/mp4'};
    },
    loadBlob:async id=>{loaded.push(id);return new Blob([blobs.get(id)],{type:'video/mp4'});},
    finalize:(e,mediaDigest)=>sealArchiveCompletion(secret,e.signature,mediaDigest)});
  assert.deepEqual(authorized,['a','a-copy','b']);
  assert.deepEqual(loaded,['a','b']);
  const file=new Blob(parts);
  const result=await inspectClassArchive({file,key,ownerId,verify:async(e,seal,mediaDigest)=>{
    await verifyArchiveManifest(secret,ownerId,e.payload,e.signature);
    await verifyArchiveCompletion(secret,e.signature,seal,mediaDigest);
  }});
  assert.equal(result.media[0].offset,result.media[1].offset);
  assert.notEqual(result.media[0].offset,result.media[2].offset);
  for(const entry of result.media){
    const clip=await readArchiveMedia(file,key,entry);
    assert.ok(Buffer.from(await clip.arrayBuffer()).equals(blobs.get(entry.id)));
  }
});
