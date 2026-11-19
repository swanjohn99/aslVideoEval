import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleMiniflareFixture,seedLegacyLifecycleData} from './helpers/lifecycle-miniflare.mjs';
import {handleLifecycleRoute,lifecycleCapabilities} from '../cloudflare/lifecycle-routes.js';

const req=(path,method='GET',body)=>new Request('https://lms.example.test'+path,
  {method,headers:body===undefined?{}:{'Content-Type':'application/json'},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});

test('capabilities remain v1 until the D1 policy is explicitly activated',async t=>{
  const {db,close}=await lifecycleMiniflareFixture();t.after(close);
  const env={DB:db},user={id:'teacher'};
  const r=await handleLifecycleRoute(req('/api/lifecycle/capabilities'),env,user,'/api/lifecycle/capabilities');
  assert.equal(r.status,200);
  const caps=await r.json();
  assert.equal(caps.protocol_version,1);
  assert.equal(caps.writes_available,false);
  assert.deepEqual(caps.required_capabilities,
    {manifest_sha256:true,persistent_uploads:true,single_active_tab:true});
  const blocked=await handleLifecycleRoute(req('/api/teacher/reviews/id/done','POST',
    {protocol_version:2,client_request_id:'req'}),env,user,'/api/teacher/reviews/id/done');
  assert.equal(blocked.status,426);
  assert.equal((await blocked.json()).error.code,'CLIENT_UPDATE_REQUIRED');
  const legacy=await handleLifecycleRoute(req('/api/state','POST',{state:{}}),env,user,'/api/state');
  assert.equal(legacy,null);
});

test('future v2 activation fences every obsolete mutation path, not only known review endpoints',async t=>{
  const {db,close}=await lifecycleMiniflareFixture();t.after(close);
  await db.prepare('UPDATE lifecycle_policy SET active_protocol=2,activated_at=?,writes_available=1 WHERE singleton=1')
    .bind(Date.now()).run();
  const env={DB:db},user={id:'teacher'};
  for(const path of ['/api/state','/api/teacher/publish','/api/teacher/review-in-progress','/api/student/submit']){
    const response=await handleLifecycleRoute(req(path,'POST',{}),env,user,path);
    assert.equal(response.status,426,path);
    assert.equal((await response.json()).error.code,'CLIENT_UPDATE_REQUIRED');
  }
  for(const path of ['/api/classes','/api/assignments/a/quiz/questions'])
    assert.equal(await handleLifecycleRoute(req(path,'POST',{}),env,user,path),null);
  const r=await handleLifecycleRoute(req('/api/lifecycle/capabilities'),env,user,'/api/lifecycle/capabilities');
  assert.deepEqual([ (await r.json()).protocol_version, lifecycleCapabilities({active_protocol:2,writes_available:1}).writes_available ],
    [2,true]);
});

test('activated teacher review reads retain owner authorization and canonical revision',async t=>{
  const {db,close}=await lifecycleMiniflareFixture();t.after(close);
  await seedLegacyLifecycleData(db);
  await db.prepare('UPDATE lifecycle_policy SET active_protocol=2,activated_at=?,writes_available=1 WHERE singleton=1')
    .bind(Date.now()).run();
  const env={DB:db},path='/api/teacher/reviews/submission';
  const r=await handleLifecycleRoute(req(path),env,{id:'teacher'},path);
  assert.equal(r.status,200);
  const review=await r.json();
  assert.equal(review.review_id,'submission');
  assert.equal(review.source_asset_id,'asset');
  assert.equal(review.review_edit_revision,0);
  assert.ok(Array.isArray(review.media_bindings));
  const forbidden=await handleLifecycleRoute(req(path),env,{id:'student'},path);
  assert.equal(forbidden.status,403);
  const wrong=await handleLifecycleRoute(req(path+'/done','POST',{protocol_version:2,client_request_id:'a',
    review_id:'wrong'}),env,{id:'teacher'},path+'/done');
  assert.equal(wrong.status,409);
  assert.equal((await wrong.json()).error.code,'SOURCE_CHANGED');
});
