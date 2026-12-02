import test from 'node:test';
import assert from 'node:assert/strict';
import {createLifecycleServerServices} from '../cloudflare/lifecycle-services.js';
import {lifecycleMiniflareFixture} from './helpers/lifecycle-miniflare.mjs';
test('injected authorization, asset lookup, revision fingerprint and D1 are testable',async t=>{
  // Dependency injection is tested against the current schema, not a legacy
  // migration seed whose archived assignments cannot be rewritten by later migrations.
  const app=await lifecycleMiniflareFixture({sharedContent:true});t.after(()=>app.close());
  await app.db.prepare('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)').bind('student','student@example.test','Student','s','h',1234,1234).run();
  await app.db.prepare('INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,created_at) VALUES(?,?,?,?,?,?,?,?)').bind('asset','student','submission','key','clip.webm','video/webm',20,1234).run();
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
  assert.deepEqual(await services.all('SELECT id FROM assets'),[{id:'asset'}]);
});
test('missing injected dependencies are rejected',()=>{
  assert.throws(()=>createLifecycleServerServices({}),/D1/);
  assert.throws(()=>createLifecycleServerServices({db:{prepare(){},batch(){}},
    authorizeAssignment:()=>{},authorizeReview:()=>{},lookupAsset:()=>{}}),/reviewFingerprint/);
});
