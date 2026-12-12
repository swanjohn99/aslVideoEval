import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {processCanonicalMediaDeletions,retireDueMedia} from '../cloudflare/media-deletion-service.js';
import {processTemporaryMediaDeletions} from '../cloudflare/media-temporary-cleanup.js';
const DAY=86400000,now=Date.now();
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 for(const f of readdirSync('migrations-personal').filter(x=>x.endsWith('.sql')).sort())db.exec(readFileSync('migrations-personal/'+f,'utf8'));
 db.exec('PRAGMA foreign_keys=ON');assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys,1);
 db.exec("INSERT INTO users(id,email,display_name,salt,password_hash,created_at,email_verified_at) VALUES('u','u@x','u','s','h',1,1)");
 const DB={prepare(sql){const make=args=>({sql,args,bind:(...v)=>make(v),first:async()=>db.prepare(sql).get(...args),all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:{changes:db.prepare(sql).run(...args).changes}})});return make([]);},async batch(stmts){db.exec('BEGIN IMMEDIATE');try{const r=[];for(const s of stmts)r.push(await s.run());db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}};
 const deleted=[];const env={DB,VIDEOS:{async delete(key){deleted.push(key);}}};
 function add(id='a',object='o',kind='video'){
  db.prepare("INSERT OR IGNORE INTO media_objects(id,digest_alg,digest,size,object_key,state,created_at,updated_at) VALUES(?,'sha256-chunks-10m-v1',?,1,?,'ready',?,?)").run(object,(object==='o'?'a':'b').repeat(64),'objects/'+object,now-20*DAY,now-20*DAY);
  if(kind==='video')db.prepare("INSERT INTO assets(id,owner_id,kind,media_object_id,filename,mime,size,created_at) VALUES(?,'u','reference',?,'x','video/mp4',1,?)").run(id,object,now-70*DAY);
  else db.prepare("INSERT INTO rich_text_attachments(id,owner_id,media_object_id,filename,size,created_at,ready) VALUES(?,'u',?,'x.pdf',1,?,1)").run(id,object,now-70*DAY);
 }
 const ref=(source,id)=>db.prepare("INSERT INTO media_references(source_type,source_id,asset_id) VALUES('library',?,?)").run(source,id);
 return {db,env,deleted,add,ref};
}
test('shared references protect bytes; last removal starts seven days; history survives',async t=>{
 const {db,env,deleted,add,ref}=fixture(t);add();add('attachment:x','o','pdf');ref('first','a');ref('second','attachment:x');
 db.exec("CREATE TABLE history(asset_id TEXT REFERENCES assets(id)); INSERT INTO history VALUES('a'); DELETE FROM media_references WHERE source_id='first'");
 await processCanonicalMediaDeletions(env,now+8*DAY);assert.deepEqual(deleted,[]);
 db.exec("DELETE FROM media_references WHERE source_id='second'");
 await processCanonicalMediaDeletions(env,now);assert.deepEqual(deleted,[]);
 await processCanonicalMediaDeletions(env,now+8*DAY);assert.deepEqual(deleted,['objects/o']);
 assert.equal(db.prepare('SELECT count(*) n FROM media_objects').get().n,0);
 assert.equal(db.prepare('SELECT media_object_id FROM assets').get().media_object_id,null);
 assert.ok(db.prepare('SELECT media_retired_at FROM rich_text_attachments').get().media_retired_at);
 assert.equal(db.prepare('SELECT asset_id FROM history').get().asset_id,'a');assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 assert.throws(()=>ref('late','a'),/Ready non-retired/);
});
test('claim excludes attachment and preserves deleting state on R2 or acknowledgement failure',async t=>{
 const {db,env,deleted,add,ref}=fixture(t);add();
 env.VIDEOS.delete=async()=>{assert.throws(()=>ref('race','a'),/Ready non-retired/);throw Error('R2 unavailable');};
 await processCanonicalMediaDeletions(env,now);assert.equal(db.prepare('SELECT state FROM media_objects').get().state,'deleting');
 assert.throws(()=>db.exec("UPDATE media_objects SET state='ready'"),/terminal/);
 env.VIDEOS.delete=async key=>deleted.push(key);
 const batch=env.DB.batch;env.DB.batch=async()=>{throw Error('ack failed');};
 await processCanonicalMediaDeletions(env,now+DAY);assert.equal(db.prepare('SELECT state FROM media_objects').get().state,'deleting');
 env.DB.batch=batch;await processCanonicalMediaDeletions(env,now+2*DAY);assert.equal(db.prepare('SELECT count(*) n FROM media_objects').get().n,0);assert.equal(deleted.length,2);
});
test('indexed usage expiration retains other usage and ordinary unchanged membership cannot revive it',async t=>{
 const {db,env,add,ref}=fixture(t);add();ref('expired','a');ref('retained','a');
 db.prepare("UPDATE media_references SET expires_at=? WHERE source_id='expired'").run(now-1);
 await retireDueMedia(env,now);assert.ok(db.prepare("SELECT retired_at FROM media_references WHERE source_id='expired'").get().retired_at);
 assert.equal(db.prepare('SELECT unreferenced_at FROM media_objects').get().unreferenced_at,null);
 assert.match(db.prepare("EXPLAIN QUERY PLAN SELECT * FROM media_references WHERE retired_at IS NULL AND expires_at IS NOT NULL AND expires_at<?").all(now).map(x=>x.detail).join(' '),/media_references_due/);
});
test('late temporary writes remain eligible after a successful deletion; canonical keys are excluded',async t=>{
 const {db,env,add,deleted}=fixture(t);add();
 db.prepare('INSERT INTO media_temporary_deletions(object_key,created_at) VALUES(?,?)').run('objects/00000000-0000-4000-8000-000000000001',now-2*DAY);
 db.prepare('INSERT INTO media_temporary_deletions(object_key,created_at) VALUES(?,?)').run('objects/o',now-2*DAY);
 await processTemporaryMediaDeletions(env,now);await processTemporaryMediaDeletions(env,now+2*DAY);
 assert.equal(deleted.length,2);assert.ok(deleted.every(x=>x.endsWith('000000000001')));
});


import {gzipSync} from 'node:zlib';
import {saveTeacherClass} from '../cloudflare/class-blobs.js';
import {uploadRichTextAttachment} from '../cloudflare/rich-text-attachments.js';
import {CHUNK_BYTES} from '../shared/media-fingerprint.js';

test('revision-guarded retention extensions restore only ready usages and survive deletion races',async t=>{
 const {db,env,add}=fixture(t);add();
 const course={id:'c',title:'Class',publication_state:'draft',starts_at:null,ends_at:null,revision:1,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,units:[]};
 const save=(base,days,token)=>saveTeacherClass(env.DB,'u','c',{base_revision:base,save_id:token,active:1,teacher_data:new Uint8Array(gzipSync(JSON.stringify({...course,video_retention_days:days})))},now);
 await save(0,60,'first');
 db.exec("INSERT INTO media_references(source_type,source_id,asset_id) VALUES('class_teacher','c','a')");
 const deadline=db.prepare('SELECT expires_at FROM media_references').get().expires_at;
 assert.equal(deadline,now-10*DAY);
 await retireDueMedia(env,now);assert.ok(db.prepare('SELECT retired_at FROM media_references').get().retired_at);
 await save(1,90,'extend');assert.equal(db.prepare('SELECT retired_at FROM media_references').get().retired_at,null);assert.equal(db.prepare('SELECT unreferenced_at FROM media_objects').get().unreferenced_at,null);
 await assert.rejects(save(1,180,'conflict'));assert.equal(db.prepare('SELECT video_retention_days FROM class_blobs').get().video_retention_days,90);
 await save(2,60,'shorten');await retireDueMedia(env,now);
 env.VIDEOS.delete=async()=>{await save(3,90,'after-claim');assert.ok(db.prepare('SELECT retired_at FROM media_references').get().retired_at);};
 await processCanonicalMediaDeletions(env,now+8*DAY);
 assert.equal(db.prepare('SELECT video_retention_days FROM class_blobs').get().video_retention_days,90);
 assert.ok(db.prepare('SELECT media_retired_at FROM assets').get().media_retired_at);
});

test('PDF PUT recovers exact bytes after D1 failure; abandoned and late PUTs stay fenced',async t=>{
 const {db,env}=fixture(t);const objects=new Map();let puts=0;
 env.VIDEOS.put=async(key,blob,options)=>{puts++;if(objects.has(key))return null;const obj={key,size:blob.size,customMetadata:options.customMetadata};objects.set(key,obj);return obj;};
 env.VIDEOS.head=async key=>objects.get(key)||null;env.VIDEOS.delete=async key=>objects.delete(key);
 const request=(id,bytes)=>uploadRichTextAttachment(new Request('https://local.test/api/attachments/upload/'+id,{method:'PUT',headers:{'X-Attachment-Owner':'u','X-Attachment-Name':'paper.pdf','X-Attachment-Size':String(bytes.length)},body:bytes}),env,{id:'u'},id);
 const id='attachment:00000000-0000-4000-8000-000000000001';const bytes=new Uint8Array(CHUNK_BYTES+1);bytes[0]=37;
 const batch=env.DB.batch;env.DB.batch=async()=>{throw Error('D1 unavailable');};
 await assert.rejects(request(id,bytes),/D1 unavailable/);assert.equal(objects.size,1);
 env.DB.batch=batch;assert.equal((await request(id,bytes)).status,200);assert.equal(objects.size,1);assert.equal(puts,2);
 // A completion receipt is still unfinished work until its destination saves.
 db.prepare('UPDATE media_objects SET unreferenced_at=?').run(now-8*DAY);
 await processCanonicalMediaDeletions(env,now);assert.equal(objects.size,1);
 await retireDueMedia(env,now+31*DAY);assert.ok(db.prepare('SELECT fenced_at FROM attachment_upload_generations').get().fenced_at);
 assert.equal(db.prepare('SELECT count(*) n FROM media_temporary_deletions').get().n,0,'canonical generation must never enter temporary queue');
 assert.equal((await request(id,bytes)).status,409);assert.equal(puts,2);
 await processCanonicalMediaDeletions(env,now+39*DAY);assert.equal(objects.size,0);
});
import {handleLms,serveMedia} from '../cloudflare/lms.js';
import {attachmentPermission,serveRichTextAttachment} from '../cloudflare/rich-text-attachments.js';

test('retention blocks remote bytes before maintenance and preserves authorized cached copies after physical retirement',async t=>{
 const {db,env,add,ref}=fixture(t);add();const attachment='attachment:00000000-0000-4000-8000-000000000002';add(attachment,'o','pdf');ref('video','a');ref('pdf',attachment);
 let reads=0;env.VIDEOS.head=async()=>{reads++;return {size:1};};env.VIDEOS.get=async()=>{reads++;return {size:1,body:'x'};};
 db.prepare('UPDATE media_references SET expires_at=?').run(now-1);
 await assert.rejects(serveMedia(new Request('https://local.test/media/a'),env,{id:'u'}),error=>error.status===403);
 assert.equal((await serveRichTextAttachment(new Request('https://local.test/media/'+attachment),env,{id:'u'},attachment)).status,403);
 const permission=async()=>{
  const path='/api/media/cached/a/permission';
  const video=await (await handleLms(new Request('https://local.test'+path),env,{id:'u'},path)).json();
  const pdf=await (await attachmentPermission(new Request('https://local.test/api/attachments/permission/'+attachment),env,{id:'u'},attachment)).json();
  assert.equal(video.allowed,true);assert.equal(pdf.allowed,true);assert.equal(video.download_available,false);assert.equal(pdf.download_available,false);
 };
 await permission();assert.equal(reads,0);
 await retireDueMedia(env,now);await processCanonicalMediaDeletions(env,now+8*DAY);
 await permission();assert.equal(reads,0);assert.equal(db.prepare('SELECT count(*) n FROM media_objects').get().n,0);
});

test('committed video reservations transfer protection only when the source saves; active workflow reattachment is guarded',async t=>{
 const {db,env,add,ref,deleted}=fixture(t);add();
 db.prepare(`INSERT INTO media_workflows(id,owner_id,client_request_id,kind,destination_key,request_json,request_fingerprint,status,asset_id,expires_at,created_at,updated_at,protocol_version,content_manifest_json)
 VALUES('workflow','u','receipt','reference','library','{}','digest','committed','a',?,?,?,2,'{}')`).run(now+30*DAY,now,now);
 assert.equal(db.prepare("SELECT count(*) n FROM media_references WHERE source_type='media_workflow'").get().n,1);
 await processCanonicalMediaDeletions(env,now+8*DAY);assert.deepEqual(deleted,[]);
 ref('saved','a');assert.ok(db.prepare('SELECT released_at FROM media_workflows').get().released_at);
 assert.equal(db.prepare("SELECT count(*) n FROM media_references WHERE source_type='media_workflow'").get().n,0);
 db.exec("DELETE FROM media_references WHERE source_id='saved'");
 env.VIDEOS.delete=async key=>{assert.throws(()=>db.exec("UPDATE media_workflows SET status='uploading'"),/Ready workflow/);deleted.push(key);};
 await processCanonicalMediaDeletions(env,now+8*DAY);assert.deepEqual(deleted,['objects/o']);
 assert.equal(db.prepare('SELECT asset_id FROM media_workflows').get().asset_id,'a');
});

test('a failed canonical retry cannot starve a new candidate',async t=>{
 const {db,env,add,deleted}=fixture(t);add();add('b','p');
 db.exec("UPDATE media_objects SET state='deleting' WHERE id='o'");
 env.VIDEOS.delete=async key=>{if(key==='objects/o')throw Error('persistent R2 failure');deleted.push(key);};
 await processCanonicalMediaDeletions(env,now,1);assert.deepEqual(deleted,['objects/p']);
 assert.equal(db.prepare("SELECT state FROM media_objects WHERE id='o'").get().state,'deleting');
});

test('an in-flight single PUT is fenced before finalization and a late write is deleted again',async t=>{
 const {db,env}=fixture(t);const objects=new Map();const id='attachment:00000000-0000-4000-8000-000000000003';
 const key=()=>db.prepare('SELECT object_key FROM attachment_upload_generations').get().object_key;
 env.VIDEOS.put=async(k,blob,options)=>{
   db.exec('UPDATE attachment_upload_generations SET expires_at=0');
   await retireDueMedia(env,now);
   await processTemporaryMediaDeletions(env,now+2*DAY);assert.equal(objects.size,0);
   const object={key:k,size:blob.size,customMetadata:options.customMetadata};objects.set(k,object);return object;
 };
 env.VIDEOS.head=async k=>objects.get(k);env.VIDEOS.delete=async k=>objects.delete(k);
 const response=await uploadRichTextAttachment(new Request('https://local.test/upload',{method:'PUT',headers:{'X-Attachment-Owner':'u','X-Attachment-Name':'late.pdf','X-Attachment-Size':'1'},body:new Uint8Array([37])}),env,{id:'u'},id);
 assert.equal(response.status,503);assert.equal(db.prepare('SELECT count(*) n FROM media_objects').get().n,0);assert.ok(objects.has(key()));
 await processTemporaryMediaDeletions(env,now+4*DAY);assert.equal(objects.size,0);
 assert.ok(db.prepare('SELECT fenced_at FROM attachment_upload_generations').get().fenced_at);
});
import {readVerifiedAttachment,fingerprintVerifiedParts} from '../cloudflare/media-verification.js';
import {hashChunk,computeContentFingerprint} from '../shared/media-fingerprint.js';
test('PDF fingerprints match multipart below and at 10 MiB and through the 50 MiB transport limit',async()=>{
 for(const size of [CHUNK_BYTES-1,CHUNK_BYTES,50*1024*1024]){
  const bytes=new Uint8Array(size);bytes[0]=37;bytes[size-1]=70;
  const hashes=[];const parts=[];
  for(let offset=0;offset<size;offset+=CHUNK_BYTES){const chunk=bytes.subarray(offset,Math.min(size,offset+CHUNK_BYTES));const hash=await hashChunk(chunk);hashes.push(hash);parts.push({part_number:parts.length+1,size:chunk.length,etag:'part-'+parts.length,verified_sha256:hash,verified_at:1});}
  const manifest={version:1,part_size:CHUNK_BYTES,total_size:size,sha256_parts:hashes};
  const put=await readVerifiedAttachment(new Blob([bytes]).stream(),size,50*1024*1024);
  assert.equal(put.digest,(await fingerprintVerifiedParts(size,parts,manifest)).digest);
  assert.equal(put.digest,await computeContentFingerprint({totalBytes:size,partHashes:hashes}));
 }
 await assert.rejects(readVerifiedAttachment(new Blob(['x']).stream(),50*1024*1024+1,50*1024*1024),TypeError);
});
