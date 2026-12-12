import test from 'node:test';
import assert from 'node:assert/strict';
import {projectClassArchive} from '../shared/classes-data/class-archive-projection.js';
import {deriveArchiveAccountKey,signArchiveManifest,verifyArchiveManifest,sealArchiveCompletion,verifyArchiveCompletion} from '../cloudflare/class-archive-signing.js';
import {importArchiveKey,writeClassArchive,inspectClassArchive,readArchiveMedia} from '../web/class-archive-format.js';
import {DIGEST_ALG,hashChunk,computeContentFingerprint} from '../shared/media-fingerprint.js';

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
  const seal=await sealArchiveCompletion(secret,signature);
  await verifyArchiveCompletion(secret,signature,seal);
  await assert.rejects(verifyArchiveCompletion(secret,signature,'0'.repeat(64)),/completion/);
  assert.notEqual(await deriveArchiveAccountKey(secret,ownerId),await deriveArchiveAccountKey(secret,'other'));
});
test('archive round trip verifies every logical permission, deduplicates bytes and rejects tampering',async()=>{
  const manifest={...projectClassArchive({course,ownerId,revision:1}),asset_ids:['a','b']};
  const envelope=await signArchiveManifest(secret,manifest),key=await importArchiveKey(await deriveArchiveAccountKey(secret,ownerId));
  const bytes=new TextEncoder().encode('original video bytes');
  const digest=await computeContentFingerprint({totalBytes:bytes.length,partHashes:[await hashChunk(bytes)]});
  const authorized=[],loaded=[],parts=[];
  const verify=async(e,seal)=>{await verifyArchiveManifest(secret,ownerId,e.payload,e.signature);await verifyArchiveCompletion(secret,e.signature,seal);};
  const options={key,envelope,ownerId,sink:{write:async b=>parts.push(new Blob([b]))},
    authorize:async id=>{authorized.push(id);return {allowed:true,asset_id:id,size:bytes.length,digest,digestAlg:DIGEST_ALG,mime:'video/mp4'};},
    loadBlob:async id=>{loaded.push(id);return new Blob([bytes]);},finalize:async e=>sealArchiveCompletion(secret,e.signature)};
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
