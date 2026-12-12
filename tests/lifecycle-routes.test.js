import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {handleLifecycleRoute} from '../cloudflare/lifecycle-routes.js';
import {handleLms} from '../cloudflare/lms.js';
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
  db.exec('UPDATE lifecycle_policy SET writes_available=1 WHERE singleton=1');
  const d1WithBatch={
    ...d1,
    batch:async stmts=>{const out=[];for(const s of stmts)out.push(await s.run());return out;}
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
