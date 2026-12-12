import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {handleLifecycleRoute} from '../cloudflare/lifecycle-routes.js';
import {handleLms,serveMedia,scheduledCleanup} from '../cloudflare/lms.js';
import {hashChunk,computeContentFingerprint} from '../shared/media-fingerprint.js';
import {uploadRichTextAttachment,serveRichTextAttachment} from '../cloudflare/rich-text-attachments.js';
import {loadEnrolledStudentAssets,loadTeacherPublishedAssets} from '../cloudflare/class-blobs.js';
import {loadWorkspaceMetadata} from '../cloudflare/review-lifecycle.js';

function createDb(){
  const db=new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE lifecycle_policy(singleton INTEGER PRIMARY KEY CHECK(singleton=1),active_protocol INTEGER NOT NULL DEFAULT 2,writes_available INTEGER NOT NULL DEFAULT 1,activated_at INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
    INSERT INTO lifecycle_policy VALUES(1,2,1,1,1,1);
    CREATE TABLE workspace_states(user_id TEXT PRIMARY KEY,revision INTEGER NOT NULL DEFAULT 0,library_json TEXT NOT NULL DEFAULT '[]',session_json TEXT NOT NULL DEFAULT '{}',write_token TEXT,asset_set_signature BLOB,asset_set_pending_ids TEXT);
    CREATE TABLE assets(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,kind TEXT NOT NULL,object_key TEXT,filename TEXT,mime TEXT,size INTEGER,metadata_json TEXT NOT NULL DEFAULT '{}',archived_at INTEGER,archive_expires_at INTEGER,archive_deleted_at INTEGER);
    CREATE TABLE media_workflows(id TEXT PRIMARY KEY,asset_id TEXT,status TEXT);
  `);
  const wrap=sql=>({
    bind:(...args)=>({
      first:async()=>db.prepare(sql).get(...args)??null,
      all:async()=>({results:db.prepare(sql).all(...args)}),
      run:async()=>({meta:{changes:db.prepare(sql).run(...args).changes}})
    })
  });
  return {
    raw:db,
    prepare:wrap,
    batch:async stmts=>{
      const out=[];
      for(const s of stmts)out.push(await s.run());
      return out;
    }
  };
}

const req=(path,method='GET',body)=>new Request('https://example.test'+path,{
  method,
  headers:{'Content-Type':'application/json'},
  body:body?JSON.stringify(body):undefined
});

test('handleLifecycleRoute serves capabilities and GET/POST /api/teacher/workspace-metadata without legacy tables',async()=>{
  const DB=createDb();
  const env={DB,LIFECYCLE_RELEASE_ID:'rel-1'};
  const user={id:'teacher-1'};

  const caps=await handleLifecycleRoute(req('/api/lifecycle/capabilities'),env,user,'/api/lifecycle/capabilities');
  assert.equal(caps.status,200);
  const capsBody=await caps.json();
  assert.equal(capsBody.protocol_version,2);
  assert.equal(capsBody.writes_available,true);

  const initial=await handleLifecycleRoute(req('/api/teacher/workspace-metadata'),env,user,'/api/teacher/workspace-metadata');
  assert.equal(initial.status,200);
  assert.deepEqual(await initial.json(),{revision:0,state:{library:[],session:{}},assets:[]});

  const saved=await handleLifecycleRoute(req('/api/teacher/workspace-metadata','POST',{
    protocol_version:2,
    client_request_id:'req-1',
    revision:0,
    state:{library:[],session:{scale:1.25}}
  }),env,user,'/api/teacher/workspace-metadata');
  assert.equal(saved.status,200);
  assert.deepEqual(await saved.json(),{revision:1});

  const after=await handleLifecycleRoute(req('/api/teacher/workspace-metadata'),env,user,'/api/teacher/workspace-metadata');
  assert.deepEqual((await after.json()).state.session,{scale:1.25});

  // Maintenance blocks mutating requests.
  DB.raw.exec('UPDATE lifecycle_policy SET writes_available=0 WHERE singleton=1');
  const blocked=await handleLifecycleRoute(req('/api/teacher/workspace-metadata','POST',{
    protocol_version:2,
    client_request_id:'req-2',
    revision:1,
    state:{library:[],session:{scale:1.5}}
  }),env,user,'/api/teacher/workspace-metadata');
  assert.equal(blocked.status,426);
});

test('full migrations-personal schema has no orphaned triggers and supports media uploads and asset reads',async()=>{
  const dir=new URL('../migrations-personal/',import.meta.url);
  const db=new DatabaseSync(':memory:');
  for(const file of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort()){
    db.exec(readFileSync(new URL(file,dir),'utf8'));
  }
  const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all().map(r=>r.name));
  const triggers=db.prepare("SELECT name,tbl_name,sql FROM sqlite_master WHERE type='trigger'").all();
  const sqlKeywords=new Set(['NEW','OLD','SET','OF','ON','JSON_TREE','JSON_EACH']);
  for(const tr of triggers){
    const refs=[...(tr.sql||'').matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+([a-zA-Z_][a-zA-Z0-9_]*)/gi)].map(m=>m[1]);
    const missing=[...new Set(refs.filter(r=>!tables.has(r)&&!sqlKeywords.has(r.toUpperCase())))];
    assert.deepEqual(missing,[],`Trigger ${tr.name} on ${tr.tbl_name} references missing tables: ${missing.join(', ')}`);
  }

  db.prepare("INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES('t1','t1@example.edu','Teacher','s','h',1000,1000)").run();
  db.prepare(`INSERT INTO uploads(id,owner_id,kind,asset_id,object_key,multipart_id,filename,mime,size,metadata_json,state,created_at,recording_source)
    VALUES('up1','t1','reference','a1','reference/t1/a1/demo.mp4','mp1','demo.mp4','video/mp4',1234,'{"duration":12.5,"width":1280,"height":720}','pending',1000,'unknown')`).run();
  db.prepare(`INSERT INTO media_workflows(id,owner_id,client_request_id,kind,destination_key,request_json,request_fingerprint,status,generation,current_upload_id,expires_at,created_at,updated_at,protocol_version,content_manifest_json)
    VALUES('wf1','t1','req1','reference','reference:t1:a1','{}','fp1','uploading',1,'up1',9999999999999,1000,1000,2,'{}')`).run();
  db.prepare("INSERT INTO media_objects(id,digest_alg,digest,size,object_key,state,created_at,updated_at) VALUES('physical-1','sha256-chunks-10m-v1',?,1234,'objects/test','ready',1000,1000)").run('a'.repeat(64));
  db.prepare(`INSERT INTO assets(id,owner_id,kind,media_object_id,filename,mime,size,metadata_json,created_at)
    VALUES('a1','t1','reference','physical-1','demo.mp4','video/mp4',1234,'{"duration":12.5,"width":1280,"height":720}',1000)`).run();
  db.prepare("UPDATE media_workflows SET status='committed',asset_id='a1',updated_at=1001 WHERE id='wf1'").run();
  db.prepare("INSERT INTO media_replacement_locks(destination_key,locked_at,trigger_kind,triggered_by) VALUES('assignment:x',1002,'media_start','t1')").run();

  const d1={
    prepare:sql=>({
      bind:(...args)=>({
        first:async()=>db.prepare(sql).get(...args)??null,
        all:async()=>({results:db.prepare(sql).all(...args)}),
        run:async()=>({meta:{changes:db.prepare(sql).run(...args).changes}})
      })
    })
  };
  const teacherAssets=await loadTeacherPublishedAssets(d1,'t1');
  assert.equal(teacherAssets.length,1);
  assert.equal(teacherAssets[0].duration,12.5);
  assert.equal(teacherAssets[0].width,1280);
  assert.equal(teacherAssets[0].height,720);

  const studentAssets=await loadEnrolledStudentAssets(d1,'t1');
  assert.equal(studentAssets.length,1);
  assert.equal(studentAssets[0].duration,12.5);

  const meta=await loadWorkspaceMetadata({DB:d1},{id:'t1'},{includeAssets:true});
  assert.equal(meta.assets.length,1);
  assert.equal(meta.assets[0].duration,12.5);
  assert.equal(meta.assets[0].width,1280);
  assert.equal(meta.assets[0].height,720);

  // Verify POST /api/media/workflows returns workflow_id matching id so upload-manager
  // reserves uploads under /api/media/workflows/:id/uploads on the first attempt.
  db.exec('PRAGMA foreign_keys=ON');
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys,1);
  db.exec('UPDATE lifecycle_policy SET writes_available=1 WHERE singleton=1');
  const d1WithBatch={
    ...d1,
    batch:async stmts=>{db.exec('BEGIN IMMEDIATE');try{const out=[];for(const s of stmts)out.push(await s.run());db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}}
  };
  const sha='0'.repeat(64);
  const wfRes=await handleLms(
    req('/api/media/workflows','POST',{
      kind:'reference',
      filename:'clip.webm',
      mime:'video/webm',
      size:1024,
      metadata:{duration:2.5,width:640,height:480},
      manifest:{version:1,part_size:10485760,total_size:1024,sha256_parts:[sha]},
      protocol_version:2,
      client_request_id:'wf-shape-check'
    }),
    {DB:d1WithBatch,VIDEOS:{createMultipartUpload:async()=>({uploadId:'mp2'})}},
    {id:'t1',email:'t1@example.edu'},
    '/api/media/workflows'
  );
  assert.equal(wfRes.status,201);
  const wfBody=await wfRes.json();
  assert.ok(wfBody.id);
  assert.equal(wfBody.workflow_id,wfBody.id);
  assert.equal(wfBody.workflow_generation,1);
});


test('fresh canonical schema deduplicates authenticated route uploads and protects physical bytes',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const dir=new URL('../migrations-personal/',import.meta.url);
  for(const file of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort())db.exec(readFileSync(new URL(file,dir),'utf8'));
  db.exec('PRAGMA foreign_keys=ON');
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys,1);
  db.exec('UPDATE lifecycle_policy SET writes_available=1 WHERE singleton=1');
  const addUser=id=>db.prepare('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)').run(id,id+'@example.edu',id,'s','h',1000,1000);
  addUser('a');addUser('b');addUser('c');
  assert.equal(db.prepare("SELECT count(*) AS n FROM pragma_table_info('assets') WHERE name='object_key'").get().n,0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM pragma_table_info('rich_text_attachments') WHERE name='object_key'").get().n,0);
  const D1={prepare:sql=>({bind:(...args)=>({
    first:async()=>db.prepare(sql).get(...args)??null,
    all:async()=>({results:db.prepare(sql).all(...args)}),
    run:async()=>({meta:{changes:Number(db.prepare(sql).run(...args).changes)}})
  })}),async batch(stmts){
    db.exec('BEGIN IMMEDIATE');
    try{const out=[];for(const s of stmts)out.push(await s.run());db.exec('COMMIT');return out;}
    catch(e){db.exec('ROLLBACK');throw e;}
  }};
  const objects=new Map(),pending=new Map(),deleted=[];
  const bucket={
    async createMultipartUpload(key,options){
      const uploadId=crypto.randomUUID();
      pending.set(uploadId,{key,options,parts:new Map()});
      return {uploadId};
    },
    resumeMultipartUpload(key,id){
      return {
        async uploadPart(number,bytes){
          const p=pending.get(id);
          assert.equal(p.key,key);
          const etag=crypto.randomUUID();p.parts.set(number,{etag,bytes:new Uint8Array(bytes)});return {partNumber:number,etag};
        },
        async complete(parts){
          const p=pending.get(id);
          if(!p)throw Error('Already completed');
          const chunks=parts.map(({partNumber,etag})=>{const part=p.parts.get(partNumber);assert.equal(part.etag,etag);return part.bytes;});
          const blob=new Blob(chunks);
          const o={key,size:blob.size,customMetadata:p.options.customMetadata,httpEtag:'"media"',blob};
          objects.set(key,o);pending.delete(id);return o;
        },
        async abort(){pending.delete(id);}
      };
    },
    async head(key){return objects.get(key)||null;},
    async get(key,options){const o=objects.get(key);if(!o)return null;const range=options?.range;return {...o,body:range?o.blob.slice(range.offset,range.offset+range.length).stream():o.blob.stream()};},
    async put(key,blob,options){if(objects.has(key))return null;const o={key,size:blob.size,blob,customMetadata:options.customMetadata,httpEtag:'"media"'};objects.set(key,o);return o;},
    async delete(key){deleted.push(key);objects.delete(key);}
  };
  const env={DB:D1,VIDEOS:bucket};
  const call=(path,user,method='GET',body)=>handleLms(req(path,method,body),env,{id:user},path);
  const bytes=new Uint8Array([1,2,3,4]);
  const partHash=await hashChunk(bytes);
  const manifest={version:1,part_size:10485760,total_size:bytes.length,sha256_parts:[partHash]};
  const intent={kind:'reference',filename:'a.mp4',mime:'video/mp4',size:bytes.length,metadata:{},manifest,protocol_version:2,client_request_id:'request'};
  assert.equal((await call('/api/media/workflows','a','POST',{...intent,protocol_version:1})).status,426);
  async function upload(owner,filename,mime){
    const start=await call('/api/media/workflows',owner,'POST',{...intent,filename,mime});
    assert.equal(start.status,201);
    const wf=(await start.json()).workflow_id;
    const reserve=await call('/api/media/workflows/'+wf+'/uploads',owner,'POST');
    assert.equal(reserve.status,201);
    const id=(await reserve.json()).upload_id;
    const partPath='/api/uploads/'+id+'/parts/1';
    const send=body=>handleLms(new Request('https://example.test'+partPath,{method:'PUT',headers:{'Content-Length':String(body.length)},body}),env,{id:owner},partPath);
    assert.equal((await send(new Uint8Array([9,2,3,4]))).status,422);
    assert.equal((await send(bytes)).status,200);
    const completePath='/api/uploads/'+id+'/complete';
    const complete=await call(completePath,owner,'POST');
    assert.equal(complete.status,201);
    const asset=(await complete.json()).asset_id;
    assert.equal((await call(completePath,owner,'POST')).status,200);
    assert.equal((await call('/api/media/workflows/'+wf+'/commit',owner,'POST')).status,200);
    return asset;
  }
  const a=await upload('a','one.mp4','video/mp4');
  const b=await upload('b','two.webm','video/webm');
  assert.notEqual(a,b);
  const physical=db.prepare("SELECT * FROM media_objects WHERE state='ready'").all();
  assert.equal(physical.length,1);
  const first=physical[0];
  assert.equal(db.prepare('SELECT count(*) AS n FROM assets WHERE media_object_id=?').get(first.id).n,2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM upload_parts').get().n,0);
  const get=(owner,id,method='GET')=>serveMedia(new Request('https://example.test/media/'+id,{method}),env,{id:owner});
  const response=await get('a',a);
  assert.equal(response.headers.get('Content-Type'),'video/mp4');
  assert.match(response.headers.get('Content-Disposition'),/one.mp4/);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),bytes);
  const head=await get('b',b,'HEAD');
  assert.equal(head.headers.get('Content-Type'),'video/webm');
  assert.match(head.headers.get('Content-Disposition'),/two.webm/);
  await assert.rejects(get('b',a),{status:403});
  const fp={digestAlg:first.digest_alg,digest:first.digest,size:first.size};
  const attachmentCopy='attachment:00000000-0000-4000-8000-000000000009';
  const attachmentMiss='attachment:00000000-0000-4000-8000-000000000008';
  const batch=(owner,intents)=>call('/api/media/preflight',owner,'POST',{accountId:owner,intents});
  const unauthorized={type:'attachment',id:attachmentMiss,filename:'unknown.pdf',...fp};
  const other=(await (await batch('c',[unauthorized,{...unauthorized,digest:'0'.repeat(64)}])).json()).results;
  assert.deepEqual(other,[{status:'upload_required'},{status:'upload_required'}]);
  const registered=await (await call('/api/media/workflows','a','POST',{...intent,client_request_id:'duplicate',filename:'copy.webm',mime:'video/webm'})).json();
  const intents=[{type:'video',workflowId:registered.workflow_id,...fp},
    {type:'attachment',id:attachmentCopy,filename:'copy.pdf',...fp}];
  const objectCount=objects.size,uploadCount=pending.size;
  db.prepare('UPDATE media_objects SET unreferenced_at=1 WHERE id=?').run(first.id);
  const hit=await batch('a',intents);
  assert.equal(hit.status,200);
  const hits=(await hit.json()).results;
  assert.equal(hits[0].status,'committed');assert.notEqual(hits[0].asset_id,a);
  assert.deepEqual(hits[1],{id:attachmentCopy,ready:true,status:'committed'});
  assert.deepEqual((await (await batch('a',intents)).json()).results,hits);
  assert.equal(objects.size,objectCount);assert.equal(pending.size,uploadCount);
  assert.equal(db.prepare('SELECT unreferenced_at FROM media_objects WHERE id=?').get(first.id).unreferenced_at,null);
  assert.equal(db.prepare('SELECT media_object_id FROM assets WHERE id=?').get(hits[0].asset_id).media_object_id,first.id);
  assert.equal(db.prepare('SELECT media_object_id FROM rich_text_attachments WHERE id=?').get(attachmentCopy).media_object_id,first.id);
  assert.equal((await get('a',hits[0].asset_id,'HEAD')).headers.get('Content-Type'),'video/webm');
  assert.equal((await call('/api/media/preflight','c','POST',{accountId:'a',intents})).status,403);
  assert.equal((await batch('a',Array.from({length:21},()=>intents[1]))).status,400);
  const attachment='attachment:00000000-0000-4000-8000-000000000001';
  const putAttachment=body=>uploadRichTextAttachment(new Request('https://example.test/upload',{method:'PUT',headers:{'X-Attachment-Owner':'c','X-Attachment-Name':'three.pdf','X-Attachment-Size':String(body.length)},body}),env,{id:'c'},attachment);
  assert.equal((await putAttachment(bytes)).status,200);
  assert.equal((await putAttachment(bytes)).status,200);
  assert.equal((await putAttachment(new Uint8Array([9,2,3,4]))).status,409);
  assert.equal(db.prepare('SELECT media_object_id FROM rich_text_attachments WHERE id=?').get(attachment).media_object_id,first.id);
  const attachmentResponse=await serveRichTextAttachment(new Request('https://example.test/media/'+attachment),env,{id:'c'},attachment);
  assert.equal(attachmentResponse.headers.get('Content-Type'),'application/octet-stream');
  assert.match(attachmentResponse.headers.get('Content-Disposition'),/three.pdf/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM media_objects').get().n,1);
  // Expiry of a logical asset and the old upload's age cannot delete shared bytes.
  db.prepare('UPDATE assets SET archive_deleted_at=1 WHERE id=?').run(a);
  db.exec('UPDATE uploads SET created_at=0; UPDATE media_temporary_deletions SET created_at=0');
  await scheduledCleanup(env);
  assert.equal(deleted.length,2);
  assert.ok(!deleted.includes(first.object_key));
  assert.ok(objects.has(first.object_key));
  assert.equal((await get('b',b)).status,200);
  await assert.rejects(get('a',a),{status:403});

  await t.test('evaluated preflight preserves MP4 validation and committed replay',async()=>{
    const invalidStart=await call('/api/media/workflows','c','POST',{
      ...intent,kind:'evaluated',client_request_id:'evaluated-attachment'
    });
    assert.equal(invalidStart.status,201);
    const invalidWorkflow=(await invalidStart.json()).workflow_id;
    const invalidIntent={type:'video',workflowId:invalidWorkflow,...fp};
    assert.deepEqual((await (await batch('c',[invalidIntent])).json()).results,[{status:'upload_required'}]);
    const invalidState=db.prepare('SELECT status,asset_id FROM media_workflows WHERE id=?').get(invalidWorkflow);
    assert.equal(invalidState.status,'reserved');
    assert.equal(invalidState.asset_id,null);
    const invalidReserve=await call('/api/media/workflows/'+invalidWorkflow+'/uploads','c','POST');
    assert.equal(invalidReserve.status,201);
    const invalidUpload=(await invalidReserve.json()).upload_id;
    const invalidPath='/api/uploads/'+invalidUpload+'/parts/1';
    await assert.rejects(handleLms(new Request('https://example.test'+invalidPath,{
      method:'PUT',headers:{'Content-Length':String(bytes.length)},body:bytes
    }),env,{id:'c'},invalidPath),{status:400,message:'Publish requires an exported MP4.'});
    assert.equal(db.prepare('SELECT count(*) AS n FROM assets WHERE owner_id=? AND kind=?').get('c','evaluated').n,0);
    assert.equal((await call('/api/media/workflows/'+invalidWorkflow,'c','DELETE')).status,200);

    const mp4=new Uint8Array([0,0,0,12,...new TextEncoder().encode('ftypisom')]);
    const mp4Hashes=[await hashChunk(mp4)];
    const mp4Manifest={version:1,part_size:10485760,total_size:mp4.length,sha256_parts:mp4Hashes};
    const validStart=await call('/api/media/workflows','c','POST',{
      ...intent,kind:'evaluated',client_request_id:'evaluated-mp4',size:mp4.length,manifest:mp4Manifest
    });
    assert.equal(validStart.status,201);
    const validWorkflow=(await validStart.json()).workflow_id;
    const validIntent={type:'video',workflowId:validWorkflow,digestAlg:fp.digestAlg,size:mp4.length,
      digest:await computeContentFingerprint({totalBytes:mp4.length,partHashes:mp4Hashes})};
    assert.deepEqual((await (await batch('c',[validIntent])).json()).results,[{status:'upload_required'}]);
    const validReserve=await call('/api/media/workflows/'+validWorkflow+'/uploads','c','POST');
    assert.equal(validReserve.status,201);
    const validUpload=(await validReserve.json()).upload_id;
    const validPath='/api/uploads/'+validUpload+'/parts/1';
    assert.equal((await handleLms(new Request('https://example.test'+validPath,{
      method:'PUT',headers:{'Content-Length':String(mp4.length)},body:mp4
    }),env,{id:'c'},validPath)).status,200);
    assert.equal((await call('/api/uploads/'+validUpload+'/complete','c','POST')).status,201);
    const committed=await call('/api/media/workflows/'+validWorkflow+'/commit','c','POST');
    assert.equal(committed.status,200);
    const receipt=await committed.json();
    assert.equal(receipt.status,'committed');
    assert.deepEqual((await (await batch('c',[validIntent])).json()).results,[receipt]);
    const evaluated=await get('c',receipt.asset_id);
    assert.equal(evaluated.headers.get('Content-Type'),'video/mp4');
    assert.deepEqual(new Uint8Array(await evaluated.arrayBuffer()),mp4);
  });
});
