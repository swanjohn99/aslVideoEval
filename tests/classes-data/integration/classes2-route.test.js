import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {classes2Page,handleClasses2} from '../../../cloudflare/classes-data/routes.js';
import {encodeWorkspace,decodeWorkspace} from '../../../web/classes-data/workspace-compression-worker.js';

const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
const prefix='/api/classes-data';
const env={APP_ORIGIN:origin,CLASSES_DATA_ENABLED:'1',CLASSES_DATA_TEACHER_IDS:'teacher',DB:{}};
const call=(path,options={},context=env)=>{
  const full=new URL(prefix+path,origin);
  return handleClasses2(new Request(full,options),context,null,full.pathname);
};

const m0124=await readFile(new URL('../../../migrations-personal/0124_teacher_workspace_versioning.sql',import.meta.url),'utf8');
const m0125=await readFile(new URL('../../../migrations-personal/0125_simplify_teacher_workspace_versioning.sql',import.meta.url),'utf8');
const m0126=await readFile(new URL('../../../migrations-personal/0126_teacher_workspaces_active.sql',import.meta.url),'utf8');

function sqliteEnv(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(m0124);db.exec(m0125);db.exec(m0126);
  const queries=[];
  const makeStatement=(sql,params=[])=>({
    bind:(...next)=>makeStatement(sql,next),
    all:async()=>{queries.push(sql);return {results:db.prepare(sql).all(...params)};},
    first:async()=>{queries.push(sql);return db.prepare(sql).get(...params)??null;},
    run:async()=>{queries.push(sql);return db.prepare(sql).run(...params);},
    _sql:sql,_params:params
  });
  const d1={
    prepare:sql=>makeStatement(sql),
    batch:async statements=>{
      db.exec('BEGIN IMMEDIATE');
      try{
        const out=[];
        for(const s of statements){
          queries.push(s._sql);
          if(/^\s*SELECT/i.test(s._sql))out.push({results:db.prepare(s._sql).all(...s._params)});
          else out.push(db.prepare(s._sql).run(...s._params));
        }
        db.exec('COMMIT');
        return out;
      }catch(e){db.exec('ROLLBACK');throw e;}
    }
  };
  return {context:{...env,DB:d1},db,queries};
}

test('synthetic staging status and shell embed identity without D1; old endpoints return 404',async()=>{
  const r=await call('/status');assert.equal(r.status,200);assert.equal((await r.json()).account_id,'teacher');
  for(const path of ['/bootstrap','/teacher/manifest','/teacher/generation/old','/teacher/save/old','/teacher/commit'])assert.equal((await call(path)).status,404);
  assert.equal((await call('/status',{}, {...env,APP_ORIGIN:'https://production.example'})).status,404);
  const page=await classes2Page(new Request(origin+'/classes2'),{
    ...env,
    DB:new Proxy({},{get(){throw Error('D1 touched');}}),
    ASSETS:{fetch:async()=>new Response('<meta name="classes2-account" content="">',{headers:{'Content-Type':'text/html'}})}
  });
  assert.equal(page.status,200);
  assert.match(await page.text(),/name="classes2-account" content="teacher"/);
});

test('save route rejects cross-origin, invalid active scope, invalid revision and mismatched byte counts before D1',async()=>{
  assert.equal((await call('/teacher/workspace',{method:'POST'})).status,403);
  assert.equal((await call('/teacher/workspace?active=2')).status,400);
  assert.equal((await call('/teacher/workspace?active=abc')).status,400);
  const headers={Origin:origin,'Content-Type':'application/octet-stream','X-Base-Revision':'0','X-Save-Id':'id','X-Workspace-Part-Sizes':'4'};
  assert.equal((await call('/teacher/workspace',{method:'POST',headers:{...headers,'X-Base-Revision':'-1'},body:new Uint8Array([31,139,8])})).status,400);
  assert.equal((await call('/teacher/workspace',{method:'POST',headers,body:new Uint8Array([31,139,8])})).status,400);
});

test('active and inactive binary routes persist opaque parts independently, support shrinking and lightweight revision checks',async t=>{
  const {context,db,queries}=sqliteEnv(t);
  // Empty initial revisions and 204 responses
  let rev=await call('/teacher/workspace/revisions',{},context);
  assert.equal(rev.status,200);
  assert.deepEqual(await rev.json(),{active:{revision:0,updated_at:null},inactive:{revision:0,updated_at:null}});
  let emptyGet=await call('/teacher/workspace?active=1',{},context);
  assert.equal(emptyGet.status,204);assert.equal(emptyGet.headers.get('X-Workspace-Revision'),'0');

  // Save a multipart active workspace (split into 2 parts explicitly)
  const activeWs={schema_version:1,teacher_id:'teacher',revision:0,classes:[{id:'c1',title:'Active 1',publication_state:'draft',starts_at:null,ends_at:null,revision:0,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,units:[]}]};
  const activeBytes=(await encodeWorkspace(activeWs))[0];
  const splitAt=Math.floor(activeBytes.byteLength/2);
  const partSizes=`${splitAt},${activeBytes.byteLength-splitAt}`;
  let save=await call('/teacher/workspace?active=1',{method:'POST',headers:{Origin:origin,'Content-Type':'application/octet-stream','X-Base-Revision':'0','X-Save-Id':'a1','X-Workspace-Part-Sizes':partSizes},body:activeBytes},context);
  assert.equal(save.status,200);assert.deepEqual(await save.json(),{revision:1,save_id:'a1'});
  assert.equal(db.prepare("SELECT count(*) AS n FROM teacher_workspaces WHERE teacher_id='teacher' AND active=1").get().n,2);

  // Save an independent inactive workspace (active=0)
  const inactiveWs={schema_version:1,teacher_id:'teacher',revision:0,classes:[{id:'p1',title:'Past 1',publication_state:'published',starts_at:100,ends_at:200,revision:0,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,units:[]}]};
  const inactiveBytes=(await encodeWorkspace(inactiveWs))[0];
  save=await call('/teacher/workspace?active=0',{method:'POST',headers:{Origin:origin,'Content-Type':'application/octet-stream','X-Base-Revision':'0','X-Save-Id':'i1','X-Workspace-Part-Sizes':String(inactiveBytes.byteLength)},body:inactiveBytes},context);
  assert.equal(save.status,200);assert.deepEqual(await save.json(),{revision:1,save_id:'i1'});

  // Shrinking active workspace from 2 parts to 1 deletes surplus active part without touching inactive
  save=await call('/teacher/workspace?active=1',{method:'POST',headers:{Origin:origin,'Content-Type':'application/octet-stream','X-Base-Revision':'1','X-Save-Id':'a2','X-Workspace-Part-Sizes':String(activeBytes.byteLength)},body:activeBytes},context);
  assert.equal(save.status,200);assert.deepEqual(await save.json(),{revision:2,save_id:'a2'});
  assert.equal(db.prepare("SELECT count(*) AS n FROM teacher_workspaces WHERE teacher_id='teacher' AND active=1").get().n,1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM teacher_workspaces WHERE teacher_id='teacher' AND active=0").get().n,1);

  // Latest-save retry returns 200; stale save returns 409
  const retry=await call('/teacher/workspace?active=1',{method:'POST',headers:{Origin:origin,'Content-Type':'application/octet-stream','X-Base-Revision':'1','X-Save-Id':'a2','X-Workspace-Part-Sizes':String(activeBytes.byteLength)},body:activeBytes},context);
  assert.equal(retry.status,200);assert.deepEqual(await retry.json(),{revision:2,save_id:'a2'});
  const stale=await call('/teacher/workspace?active=1',{method:'POST',headers:{Origin:origin,'Content-Type':'application/octet-stream','X-Base-Revision':'1','X-Save-Id':'a3','X-Workspace-Part-Sizes':String(activeBytes.byteLength)},body:activeBytes},context);
  assert.equal(stale.status,409);

  // Lightweight revision check reads part zero only without compressed_data
  queries.length=0;
  rev=await call('/teacher/workspace/revisions',{},context);
  assert.equal(rev.status,200);
  const revs=await rev.json();
  assert.equal(revs.active.revision,2);assert.equal(revs.inactive.revision,1);
  assert.equal(queries.length,1);assert.ok(!queries[0].includes('compressed_data'));

  // Round-trip binary GET decodes cleanly for both active and inactive
  const gotActive=await call('/teacher/workspace?active=1',{},context);
  assert.equal(gotActive.headers.get('X-Workspace-Revision'),'2');
  assert.deepEqual((await decodeWorkspace(new Uint8Array(await gotActive.arrayBuffer()))).classes.map(c=>c.id),['c1']);
  const gotInactive=await call('/teacher/workspace?active=0',{},context);
  assert.equal(gotInactive.headers.get('X-Workspace-Revision'),'1');
  assert.deepEqual((await decodeWorkspace(new Uint8Array(await gotInactive.arrayBuffer()))).classes.map(c=>c.id),['p1']);
});
