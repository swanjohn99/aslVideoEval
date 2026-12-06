import test from 'node:test';
import assert from 'node:assert/strict';
import {handleClasses2} from '../../../cloudflare/classes-data/routes.js';
const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
const prefix='/api/classes-data';
const env={APP_ORIGIN:origin,CLASSES_DATA_ENABLED:'1',CLASSES_DATA_TEACHER_IDS:'teacher',DB:{}};
const call=(path,options={},context=env)=>handleClasses2(new Request(origin+prefix+path,options),context,null,prefix+path);
test('synthetic staging status does not read DB; old endpoints no longer exist',async()=>{
  const r=await call('/status');assert.equal(r.status,200);assert.equal((await r.json()).account_id,'teacher');
  for(const path of ['/bootstrap','/teacher/manifest','/teacher/generation/old','/teacher/save/old','/teacher/commit'])assert.equal((await call(path)).status,404);
  assert.equal((await call('/status',{}, {...env,APP_ORIGIN:'https://production.example'})).status,404);
});
test('save route rejects cross-origin, invalid revision and mismatched byte counts before D1',async()=>{
  assert.equal((await call('/teacher/workspace',{method:'POST'})).status,403);
  const headers={Origin:origin,'Content-Type':'application/octet-stream','X-Base-Revision':'0','X-Save-Id':'id','X-Workspace-Part-Sizes':'4'};
  assert.equal((await call('/teacher/workspace',{method:'POST',headers:{...headers,'X-Base-Revision':'-1'},body:new Uint8Array([31,139,8])})).status,400);
  assert.equal((await call('/teacher/workspace',{method:'POST',headers,body:new Uint8Array([31,139,8])})).status,400);
});
