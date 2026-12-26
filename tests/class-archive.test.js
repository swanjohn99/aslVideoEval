import test from 'node:test';
import assert from 'node:assert/strict';
import {projectClassArchive} from '../shared/classes-data/class-archive-projection.js';
import {computeArchiveMediaDigest} from '../shared/classes-data/class-archive-integrity.js';
import {deriveArchiveAccountKey,signArchiveManifest,verifyArchiveManifest,sealArchiveCompletion,verifyArchiveCompletion} from '../cloudflare/class-archive-signing.js';
import {importArchiveKey,writeClassArchive,inspectClassArchive,readArchiveMedia} from '../web/class-archive-format.js';
import {DIGEST_ALG,hashChunk,computeContentFingerprint} from '../shared/media-fingerprint.js';
import {loadClassArchiveManifest} from '../cloudflare/class-archive.js';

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
