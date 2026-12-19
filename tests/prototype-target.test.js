import test from 'node:test';
import assert from 'node:assert/strict';
import {prototypeTarget as t, verifyPrototypeTarget, activatePrototype} from '../scripts/prototype-target.mjs';

const config = () => ({name:t.worker,vars:{APP_ORIGIN:t.origin},
  d1_databases:[{binding:'DB',database_name:t.database,database_id:t.uuid,migrations_dir:'migrations-personal'}],
  r2_buckets:[{binding:'VIDEOS',bucket_name:t.bucket}]});
function fixture(overrides = {}) {
  const replies = {
    ['/d1/database/' + t.uuid]:{name:t.database,uuid:t.uuid},
    ['/r2/buckets/' + t.bucket]:{name:t.bucket},
    ['/r2/buckets/' + t.bucket + '/domains/managed']:{enabled:false},
    ['/r2/buckets/' + t.bucket + '/domains/custom']:{domains:[]},
    ['/r2/buckets/' + t.bucket + '/lifecycle']:{rules:[{enabled:true,conditions:{prefix:''},abortMultipartUploadsTransition:{condition:{type:'Age',maxAge:604800}}}]},
    ['/workers/scripts/' + t.worker + '/settings']:{bindings:[{name:'DB',id:t.uuid},{name:'VIDEOS',bucket_name:t.bucket},{name:'APP_ORIGIN',text:t.origin}]},
    ...overrides
  };
  return async path => {assert.ok(Object.hasOwn(replies,path));return replies[path];};
}
test('prototype verification accepts only dedicated identities and private storage', async () => {
  await verifyPrototypeTarget(config(),t.account,fixture());
  for(const field of ['name','origin','database','uuid','bucket']) {
    const next=config();
    if(field==='name')next.name='clipresponse-staging';
    if(field==='origin')next.vars.APP_ORIGIN='https://other.example';
    if(field==='database')next.d1_databases[0].database_name='production';
    if(field==='uuid')next.d1_databases[0].database_id='different';
    if(field==='bucket')next.r2_buckets[0].bucket_name='production';
    await assert.rejects(verifyPrototypeTarget(next,t.account,()=>{throw Error('No API before validation');}),/dedicated prototype/);
  }
  await assert.rejects(verifyPrototypeTarget(config(),'other',fixture()),/dedicated prototype/);
  for(const overrides of [
    {['/r2/buckets/' + t.bucket + '/domains/managed']:{enabled:true}},
    {['/r2/buckets/' + t.bucket + '/domains/custom']:{domains:[{enabled:true}]}},
    {['/d1/database/' + t.uuid]:{name:'production',uuid:t.uuid}},
    {['/workers/scripts/' + t.worker + '/settings']:{bindings:[]}},
    {['/r2/buckets/' + t.bucket + '/lifecycle']:{rules:[{enabled:true,deleteObjectsTransition:{}}]}}
  ]) await assert.rejects(verifyPrototypeTarget(config(),t.account,fixture(overrides)),/no mutation allowed/);
});

test('failed acknowledgement or a push during activation closes prototype writes again', async () => {
  for(const failure of ['read','current','acknowledgement','enable']) {
    let writes=0,checks=0;
    await assert.rejects(activatePrototype({
      enable:async()=>{writes=1;if(failure==='enable')throw Error('D1 failure');},
      read:async()=>{if(failure==='read')throw Error('Read failed');return {writes_available:failure==='acknowledgement'?0:writes};},
      current:async()=>{if(++checks===2&&failure==='current')throw Error('Concurrent push');},
      disable:async()=>{writes=0;}
    }));
    assert.equal(writes,0);
  }
  const result=await activatePrototype({enable:async()=>{},read:async()=>({writes_available:1}),current:async()=>{},disable:async()=>assert.fail('Successful release must stay available')});
  assert.equal(result.writes_available,1);
});
