import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {handleLifecycleRoute} from '../cloudflare/lifecycle-routes.js';

function createDb(){
  const db=new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE lifecycle_policy(singleton INTEGER PRIMARY KEY CHECK(singleton=1),active_protocol INTEGER NOT NULL DEFAULT 2,writes_available INTEGER NOT NULL DEFAULT 1,activated_at INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
    INSERT INTO lifecycle_policy VALUES(1,2,1,1,1,1);
    CREATE TABLE workspace_states(user_id TEXT PRIMARY KEY,revision INTEGER NOT NULL DEFAULT 0,library_json TEXT NOT NULL DEFAULT '[]',session_json TEXT NOT NULL DEFAULT '{}',write_token TEXT);
    CREATE TABLE assets(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,kind TEXT NOT NULL,object_key TEXT,filename TEXT,mime TEXT,size INTEGER,duration REAL,width INTEGER,height INTEGER,archived_at INTEGER,archive_expires_at INTEGER,archive_deleted_at INTEGER);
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
