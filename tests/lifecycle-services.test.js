import test from 'node:test';
import assert from 'node:assert/strict';
import {createLifecycleServerServices} from '../cloudflare/lifecycle-services.js';
import {lifecycleMiniflareFixture,seedLegacyLifecycleData} from './helpers/lifecycle-miniflare.mjs';
test('injected authorization, asset lookup, revision fingerprint and D1 are testable',async t=>{
  const app=await lifecycleMiniflareFixture({beforeFoundation:seedLegacyLifecycleData});t.after(()=>app.close());
  const calls=[];
  const services=app.services({now:()=>1234,newId:()=> 'new-id',
    authorizeReview:async (_actor,kind,id,access)=>{calls.push([kind,id,access]);return {kind,id};}});
  assert.equal(services.now(),1234);
  assert.equal(services.newId(),'new-id');
  assert.equal((await services.lookupAsset('asset')).id,'asset');
  assert.deepEqual(await services.authorizeReview({},'submission','submission','write'),{kind:'submission',id:'submission'});
  assert.deepEqual(calls,[['submission','submission','write']]);
  assert.equal(await services.reviewFingerprint({text:'ok'}),'{"text":"ok"}');
  assert.equal((await services.first('SELECT * FROM lifecycle_policy WHERE singleton=?',1)).active_protocol,2);
  assert.equal((await services.all('SELECT id FROM submission_intents')).length,1);
});
test('missing injected dependencies are rejected',()=>{
  assert.throws(()=>createLifecycleServerServices({}),/D1/);
  assert.throws(()=>createLifecycleServerServices({db:{prepare(){},batch(){}},
    authorizeAssignment:()=>{},authorizeReview:()=>{},lookupAsset:()=>{}}),/reviewFingerprint/);
});
