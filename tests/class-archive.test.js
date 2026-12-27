import test from 'node:test';
import assert from 'node:assert/strict';
import {projectClassArchive} from '../shared/classes-data/class-archive-projection.js';
import {computeArchiveMediaDigest,validateArchiveAssetIds} from '../shared/classes-data/class-archive-integrity.js';
import {deriveArchiveAccountKey,signArchiveManifest,verifyArchiveManifest,sealArchiveCompletion,verifyArchiveCompletion} from '../cloudflare/class-archive-signing.js';
import {importArchiveKey,writeClassArchive,inspectClassArchive,readArchiveMedia} from '../web/class-archive-format.js';
import {exportClassArchive,importClassArchive} from '../web/class-archive-api.js';
import {DIGEST_ALG,hashChunk,computeContentFingerprint} from '../shared/media-fingerprint.js';
import {loadClassArchiveManifest,resolveArchiveMediaDescriptors,verifyArchiveFinalizeMedia} from '../cloudflare/class-archive.js';

const ownerId='student-a',secret='test-only-secret-not-for-deployment-1234567890';
const course={id:'class-a',title:'ASL',publication_state:'published',units:[
  {id:'unit-a',title:'Unit',publication_state:'published',items:[
    {id:'a',type:'assignment',title:'Response',publication_state:'published',asset_id:'teacher-video',description:'Instruction',comments:[
      {id:'instruction',body:'Teacher instruction',status:'published'},
      {id:'draft',body:'Secret draft',status:'draft'},
      {id:'question',body:'Secret question',comment_kind:'question'}]},
    {id:'hidden',type:'assignment',title:'Hidden',publication_state:'draft'}]}]};
const responses=[
  {student_id:ownerId,class_id:course.id,assignment_id:'a',submitted_at:1,submitted_data:{video:{asset_id:'own-video'},written:{text:'my answer'}},published_feedback_data:{written:'returned',private_note:'private'},teacher_feedback_data:{written:'unpublished'}},
  {student_id:'other',class_id:course.id,assignment_id:'a',submitted_at:1,submitted_data:{written:{text:'other student secret'}}},
  {student_id:ownerId,class_id:'other-class',assignment_id:'a',submitted_at:1,submitted_data:{written:{text:'wrong class secret'}}}
];
test('archive projection denies instruction by default and excludes other students and private records',()=>{
  const args={course,ownerId,responses,includeInstructions:true,revision:1,threads:[
    {student_id:ownerId,class_id:course.id,lesson_id:'a',comments:[{id:'own',body:'own comment',status:'published'},{id:'d',body:'draft secret',status:'draft'}],teacher_replies:[{id:'r',target_comment_id:'own',body:'my feedback'},{id:'other-r',target_comment_id:'other',body:'other reply secret'}]},
    {student_id:'other',class_id:course.id,lesson_id:'a',comments:[{id:'other',body:'other thread secret'}]}
  ]};
  const result=projectClassArchive(args);
  assert.equal(result.includes_instructional_content,false);
  assert.equal(result.course.units[0].items.length,1);
  assert.equal(result.course.units[0].items[0].asset_id,undefined);
  assert.equal(result.responses.length,1);
  assert.equal(result.responses[0].submitted_data.video.asset_id,'own-video');
  assert.equal(result.responses[0].published_feedback_data.written,'returned');
  assert.equal(result.threads.length,1);
  assert.equal(result.threads[0].teacher_replies.length,1);
  assert.doesNotMatch(JSON.stringify(result),/secret|unpublished|private_note|teacher-video/);
  const allowed=projectClassArchive({...args,course:{...course,allow_content_export:true}});
  assert.equal(allowed.includes_instructional_content,true);
  assert.equal(allowed.course.units[0].items[0].asset_id,'teacher-video');
  assert.equal(allowed.course.units[0].items[0].comments.length,1);
  assert.equal(projectClassArchive({...args,course:{...course,allow_content_export:true},includeInstructions:false}).includes_instructional_content,false);
});
test('archive signature and completion seal bind the original account',async()=>{
  const manifest=projectClassArchive({course,ownerId,revision:1});
  const {payload,signature}=await signArchiveManifest(secret,manifest);
  assert.deepEqual(await verifyArchiveManifest(secret,ownerId,payload,signature),manifest);
  await assert.rejects(verifyArchiveManifest(secret,'other',payload,signature),/original account/);
  await assert.rejects(verifyArchiveManifest(secret,ownerId,payload.replace('ASL','altered'),signature),/not issued/);
  const mediaDigest=await computeArchiveMediaDigest([],[]);
  const seal=await sealArchiveCompletion(secret,signature,mediaDigest);
  await verifyArchiveCompletion(secret,signature,seal,mediaDigest);
  await assert.rejects(verifyArchiveCompletion(secret,signature,'0'.repeat(64),mediaDigest),/completion/);
  await assert.rejects(verifyArchiveCompletion(secret,signature,seal,'0'.repeat(64)),/completion/);
  assert.notEqual(await deriveArchiveAccountKey(secret,ownerId),await deriveArchiveAccountKey(secret,'other'));
});
test('archive round trip verifies every logical permission, deduplicates bytes and rejects tampering',async()=>{
  const manifest={...projectClassArchive({course,ownerId,revision:1}),asset_ids:['a','b']};
  const envelope=await signArchiveManifest(secret,manifest),key=await importArchiveKey(await deriveArchiveAccountKey(secret,ownerId));
  const bytes=new TextEncoder().encode('original video bytes');
  const digest=await computeContentFingerprint({totalBytes:bytes.length,partHashes:[await hashChunk(bytes)]});
  const authorized=[],loaded=[],parts=[];
  const verify=async(e,seal,mediaDigest)=>{await verifyArchiveManifest(secret,ownerId,e.payload,e.signature);await verifyArchiveCompletion(secret,e.signature,seal,mediaDigest);};
  const options={key,envelope,ownerId,sink:{write:async b=>parts.push(new Blob([b]))},
    authorize:async id=>{authorized.push(id);return {allowed:true,asset_id:id,size:bytes.length,digest,digestAlg:DIGEST_ALG,mime:'video/mp4'};},
    loadBlob:async id=>{loaded.push(id);return new Blob([bytes]);},finalize:async(e,mediaDigest)=>sealArchiveCompletion(secret,e.signature,mediaDigest)};
  await writeClassArchive(options);
  assert.deepEqual(authorized,['a','b']);assert.deepEqual(loaded,['a']);
  const file=new Blob(parts);
  const result=await inspectClassArchive({file,key,ownerId,verify});
  assert.equal(result.media.length,2);assert.equal(result.media[0].offset,result.media[1].offset);
  assert.equal(await (await readArchiveMedia(file,key,result.media[1])).text(),'original video bytes');
  const wrongKey=await importArchiveKey(await deriveArchiveAccountKey(secret,'other'));
  await assert.rejects(inspectClassArchive({file,key:wrongKey,ownerId:'other',verify}));
  const damaged=new Uint8Array(await file.arrayBuffer());damaged[damaged.length-1]^=1;
  await assert.rejects(inspectClassArchive({file:new Blob([damaged]),key,ownerId,verify}));
  await assert.rejects(inspectClassArchive({file:file.slice(0,file.size-1),key,ownerId,verify}));
  await assert.rejects(writeClassArchive({...options,finalize:async()=>{throw Error('revoked');}}),/revoked/);
  await assert.rejects(writeClassArchive({...options,authorize:async id=>({allowed:id==='a',asset_id:id,size:bytes.length,digest,digestAlg:DIGEST_ALG})}),/verify archive media/);
});


test('archive includes authorized class-wide teacher broadcasts without drafts, quizzes, duplicates or cross-class content',()=>{
  const input={course:{...course,allow_content_export:true},ownerId,includeInstructions:true,teacherComments:[
    {class_id:course.id,lesson_id:'a',comments:[{id:'instruction',body:'duplicate'}, {id:'broadcast',body:'Published broadcast',asset_id:'broadcast-video'}, {id:'draft-broadcast',body:'secret',status:'draft'}, {id:'quiz-broadcast',question:{correct_answer:'secret'} }]},
    {class_id:course.id,lesson_id:'hidden',comments:[{id:'hidden-broadcast',body:'secret'}]},
    {class_id:'other',lesson_id:'a',comments:[{id:'foreign',body:'secret'}]}
  ]};
  const result=projectClassArchive(input);
  assert.deepEqual(result.course.units[0].items[0].comments.map(c=>c.id),['instruction','broadcast']);
  assert.doesNotMatch(JSON.stringify(result),/secret|duplicate/);
  assert.equal(projectClassArchive({...input,includeInstructions:false}).course.units[0].items[0].comments,undefined);
  assert.equal(projectClassArchive({...input,course}).course.units[0].items[0].comments,undefined);
});

test('archive acquisition loads teacher broadcast BLOBs only for requested instructional content',async()=>{
  const zip=async value=>Array.from(new Uint8Array(await new Response(new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()));
  const teacher_data=await zip({...course,allow_content_export:true});
  const teacher_comments_data=await zip([{id:'broadcast',body:'Published broadcast',asset_id:'broadcast-video'}]);
  const batches=[];
  const db={prepare(sql){return {sql,bind(...args){return {sql,args,first:async()=>({teacher_revision:1})};}};},async batch(statements){
    batches.push(statements);
    return [{results:[{teacher_data,teacher_revision:1}]},{results:[]},{results:[]},...(statements.length===4?[{results:[{class_id:course.id,lesson_id:'a',teacher_comments_data,total_rows:1,total_bytes:teacher_comments_data.length}]}]:[])];
  }};
  const own=await loadClassArchiveManifest(db,ownerId,course.id);
  assert.equal(batches[0].length,3);
  assert.deepEqual(own.asset_ids,[]);
  const full=await loadClassArchiveManifest(db,ownerId,course.id,{includeInstructions:true});
  assert.equal(batches[1].length,4);
  assert.match(batches[1][3].sql,/lesson_teacher_comment_blobs/);
  assert.deepEqual(batches[1][3].args.slice(0,2),[ownerId,course.id]);
  assert.ok(full.asset_ids.includes('broadcast-video'));
});

const docId='attachment:11111111-1111-1111-1111-111111111111';
const bigDocId='attachment:22222222-2222-2222-2222-222222222222';
const utf8=s=>new TextEncoder().encode(s);
const digestOf=async bytes=>computeContentFingerprint({totalBytes:bytes.length,partHashes:[await hashChunk(bytes)]});

async function buildArchive({blobs,key,envelope,finalize}){
  const digests=new Map();
  for(const [id,bytes] of blobs)digests.set(id,await digestOf(bytes));
  const parts=[];
  await writeClassArchive({
    key,envelope,ownerId,
    sink:{write:async chunk=>parts.push(new Blob([chunk]))},
    authorize:async id=>({allowed:true,asset_id:id,size:blobs.get(id).length,digest:digests.get(id),digestAlg:DIGEST_ALG,mime:id.startsWith('attachment:')?'application/octet-stream':'video/mp4'}),
    loadBlob:async id=>new Blob([blobs.get(id)]),
    finalize
  });
  return new Blob(parts);
}

test('adversarial: valid account key with substituted media and recomputed descriptor/AEAD records is rejected on import (#359)',async()=>{
  const manifest={...projectClassArchive({course,ownerId,revision:1}),asset_ids:['a',docId]};
  const envelope=await signArchiveManifest(secret,manifest);
  const key=await importArchiveKey(await deriveArchiveAccountKey(secret,ownerId));
  const origA=utf8('authentic video bytes'),origDoc=utf8('authentic pdf bytes');
  let issuedSeal;
  const legitFile=await buildArchive({
    blobs:new Map([['a',origA],[docId,origDoc]]),key,envelope,
    finalize:async(e,mediaDigest)=>{issuedSeal=await sealArchiveCompletion(secret,e.signature,mediaDigest);return issuedSeal;}
  });
  const verify=async(e,seal,mediaDigest)=>{
    await verifyArchiveManifest(secret,ownerId,e.payload,e.signature);
    await verifyArchiveCompletion(secret,e.signature,seal,mediaDigest);
  };
  const legit=await inspectClassArchive({file:legitFile,key,ownerId,verify});
  assert.equal(await (await readArchiveMedia(legitFile,key,legit.media[0])).text(),'authentic video bytes');
  assert.equal(await (await readArchiveMedia(legitFile,key,legit.media[1])).text(),'authentic pdf bytes');

  const forgedFile=await buildArchive({
    blobs:new Map([['a',utf8('substituted malicious video bytes!')],[docId,origDoc]]),key,envelope,
    finalize:async()=>issuedSeal
  });
  await assert.rejects(inspectClassArchive({file:forgedFile,key,ownerId,verify}),/completion could not be verified/);
});

test('adversarial: forged duplicate alias is rejected while legitimate duplicate aliases succeed (#359)',async()=>{
  const manifest={...projectClassArchive({course,ownerId,revision:1}),asset_ids:['a','b']};
  const envelope=await signArchiveManifest(secret,manifest);
  const key=await importArchiveKey(await deriveArchiveAccountKey(secret,ownerId));
  const bytesA=utf8('video A bytes'),bytesB=utf8('video B bytes (different)');
  let issuedSeal;
  await buildArchive({
    blobs:new Map([['a',bytesA],['b',bytesB]]),key,envelope,
    finalize:async(e,mediaDigest)=>{issuedSeal=await sealArchiveCompletion(secret,e.signature,mediaDigest);return issuedSeal;}
  });
  const forgedAliasFile=await buildArchive({
    blobs:new Map([['a',bytesA],['b',bytesA]]),key,envelope,
    finalize:async()=>issuedSeal
  });
  const verify=async(e,seal,mediaDigest)=>{
    await verifyArchiveManifest(secret,ownerId,e.payload,e.signature);
    await verifyArchiveCompletion(secret,e.signature,seal,mediaDigest);
  };
  await assert.rejects(inspectClassArchive({file:forgedAliasFile,key,ownerId,verify}),/completion could not be verified/);
});

test('adversarial: missing, extra, unsorted, and duplicate asset IDs are rejected (#359)',async()=>{
  const d=await digestOf(utf8('clip'));
  assert.throws(()=>validateArchiveAssetIds('not-array'),/Invalid archive asset list/);
  assert.throws(()=>validateArchiveAssetIds(['a','a']),/Invalid archive asset list/);
  assert.throws(()=>validateArchiveAssetIds(['b','a']),/Invalid archive asset list/);
  assert.throws(()=>validateArchiveAssetIds(['bad\tid']),/Invalid archive asset list/);
  await assert.rejects(computeArchiveMediaDigest(['a','b'],[{id:'a',digest:d,size:4}]),/do not match/);
  await assert.rejects(computeArchiveMediaDigest(['a'],[{id:'a',digest:d,size:4},{id:'b',digest:d,size:4}]),/do not match/);
  await assert.rejects(computeArchiveMediaDigest(['a','b'],[{id:'a',digest:d,size:4},{id:'a',digest:d,size:4}]),/Invalid archive media descriptor/);
  await assert.rejects(computeArchiveMediaDigest(['a'],[{id:'a',digestAlg:'sha1',digest:d,size:4}]),/Invalid archive media descriptor/);
  await assert.rejects(computeArchiveMediaDigest(['a'],[{id:'a',digest:'not-hex',size:4}]),/Invalid archive media descriptor/);
  await assert.rejects(computeArchiveMediaDigest(['a'],[{id:'a',digest:d,size:0}]),/Invalid archive media descriptor/);
  await assert.rejects(computeArchiveMediaDigest([bigDocId],[{id:bigDocId,digest:d,size:50*1024*1024+1}]),/Invalid archive media descriptor/);
});

test('adversarial: finalization enforces per-asset authorization, exact coverage, and digest match while preserving post-revocation verification (#359)',async()=>{
  const bytesA=utf8('authorized video'),bytesDoc=utf8('authorized attachment');
  const digestA=await digestOf(bytesA),digestDoc=await digestOf(bytesDoc);
  const assetIds=['a',docId];
  const goodDigest=await computeArchiveMediaDigest(assetIds,[
    {id:'a',digestAlg:DIGEST_ALG,digest:digestA,size:bytesA.length},
    {id:docId,digestAlg:DIGEST_ALG,digest:digestDoc,size:bytesDoc.length}
  ]);
  let revoked=false;
  const resolvers={
    resolveAsset:async(_env,_user,id)=>revoked||id!=='a'?null:{id,digestAlg:DIGEST_ALG,digest:digestA,size:bytesA.length},
    resolveAttachment:async(_env,_user,id)=>revoked||id!==docId?null:{id,digestAlg:DIGEST_ALG,digest:digestDoc,size:bytesDoc.length}
  };
  const descriptors=await resolveArchiveMediaDescriptors({}, {id:ownerId}, assetIds, resolvers);
  assert.equal(descriptors.length,2);
  const serverDigest=await verifyArchiveFinalizeMedia({}, {id:ownerId}, assetIds, goodDigest, resolvers);
  assert.equal(serverDigest,goodDigest);

  const manifest={...projectClassArchive({course,ownerId,revision:1}),asset_ids:assetIds};
  const envelope=await signArchiveManifest(secret,manifest);
  const completion=await sealArchiveCompletion(secret,envelope.signature,serverDigest);

  await assert.rejects(verifyArchiveFinalizeMedia({}, {id:ownerId}, assetIds, 'f'.repeat(64), resolvers),e=>e.status===409&&e.code==='ARCHIVE_MEDIA_MISMATCH');
  await assert.rejects(verifyArchiveFinalizeMedia({}, {id:ownerId}, assetIds, null, resolvers),e=>e.status===400&&e.code==='INVALID_ARCHIVE');
  await assert.rejects(resolveArchiveMediaDescriptors({}, null, assetIds, resolvers),e=>e.status===400&&e.code==='INVALID_REQUEST');
  await assert.rejects(resolveArchiveMediaDescriptors({}, {id:ownerId}, ['a'], {resolveAsset:async()=>({id:'a',digestAlg:DIGEST_ALG,digest:null,size:10})}),e=>e.status===409&&e.code==='ARCHIVE_MEDIA_UNAVAILABLE');

  revoked=true;
  await assert.rejects(verifyArchiveFinalizeMedia({}, {id:ownerId}, assetIds, goodDigest, resolvers),e=>e.status===403&&e.code==='ARCHIVE_MEDIA_FORBIDDEN');
  await verifyArchiveCompletion(secret,envelope.signature,completion,goodDigest);
});

test('class-archive-api sends X-Archive-Media-Digest on finalize and verify (#359)',async t=>{
  const manifest={...projectClassArchive({course,ownerId,revision:1}),asset_ids:['a']};
  const envelope=await signArchiveManifest(secret,manifest);
  const rawKey=await deriveArchiveAccountKey(secret,ownerId);
  const clip=utf8('api test video');
  const digest=await digestOf(clip);
  const expectedMediaDigest=await computeArchiveMediaDigest(['a'],[{id:'a',digestAlg:DIGEST_ALG,digest,size:clip.length}]);
  const seenHeaders=new Map();
  const written=[];
  const origFetch=globalThis.fetch,origPicker=globalThis.showSaveFilePicker;
  t.after(()=>{globalThis.fetch=origFetch;globalThis.showSaveFilePicker=origPicker;});
  globalThis.showSaveFilePicker=async()=>({createWritable:async()=>({
    write:async chunk=>{written.push(new Blob([chunk]));},
    close:async()=>{},
    abort:async()=>{}
  })});
  globalThis.fetch=async(url,opts={})=>{
    if(url.endsWith('/archives/key'))return Response.json({account_id:ownerId,key:rawKey});
    if(url.includes('/archive-manifest'))return Response.json(envelope);
    if(url.includes('/permission'))return Response.json({allowed:true,asset_id:'a',size:clip.length,digest,digestAlg:DIGEST_ALG,mime:'video/mp4'});
    if(url.startsWith('/media/'))return new Response(clip,{status:200});
    if(url.endsWith('/archives/finalize')){
      seenHeaders.set('finalize',opts.headers['X-Archive-Media-Digest']);
      return Response.json({completion:await sealArchiveCompletion(secret,opts.headers['X-Archive-Signature'],opts.headers['X-Archive-Media-Digest'])});
    }
    if(url.endsWith('/archives/verify')){
      seenHeaders.set('verify',opts.headers['X-Archive-Media-Digest']);
      await verifyArchiveCompletion(secret,opts.headers['X-Archive-Signature'],opts.headers['X-Archive-Completion'],opts.headers['X-Archive-Media-Digest']);
      return Response.json({valid:true,account_id:ownerId});
    }
    throw Error('Unexpected fetch: '+url);
  };
  await exportClassArchive({ownerId,getAccountId:()=>ownerId,classId:course.id,title:course.title,includeInstructions:false});
  let saved=null;
  await importClassArchive({file:new Blob(written),ownerId,getAccountId:()=>ownerId,store:{save:async row=>{saved=row;return row.envelope.signature;}}});
  assert.equal(seenHeaders.get('finalize'),expectedMediaDigest);
  assert.equal(seenHeaders.get('verify'),expectedMediaDigest);
  assert.equal(saved.media.length,1);
});

test('inspectClassArchive rejects valid AEAD media whose bytes do not match its descriptor digest (#359)',async()=>{
  const manifest={...projectClassArchive({course,ownerId,revision:1}),asset_ids:['a']};
  const envelope=await signArchiveManifest(secret,manifest);
  const key=await importArchiveKey(await deriveArchiveAccountKey(secret,ownerId));
  const nonce=crypto.getRandomValues(new Uint8Array(16));
  const parts=[new Blob([utf8('CLIPRESPONSE-ARCHIVE-1\n'),nonce])];
  let seq=0;
  const writeRecord=async bytes=>{
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const aad=new Uint8Array(20);aad.set(nonce);new DataView(aad.buffer).setUint32(16,seq++);
    const cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,bytes));
    const len=new Uint8Array(4);new DataView(len.buffer).setUint32(0,iv.length+cipher.length);
    parts.push(new Blob([len,iv,cipher]));
  };
  const body=utf8('actual chunk bytes');
  await writeRecord(utf8(JSON.stringify(envelope)));
  await writeRecord(utf8(JSON.stringify({id:'a',size:body.length,digest:'0'.repeat(64),mime:'video/mp4',duplicate:false})));
  await writeRecord(body);
  await assert.rejects(
    inspectClassArchive({file:new Blob(parts),key,ownerId,verify:async()=>{}}),
    /Archive media integrity check failed/
  );
});
