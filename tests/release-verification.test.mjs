import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyDeployedRelease} from '../scripts/release-verification.mjs';
const hash=body=>createHash('sha256').update(body).digest('hex');
const manifest={release_id:'new',schema_fingerprint:'schema',contracts:{v:2},assets:{'/a.js':hash('new asset'),'/library.html':hash('protected'),'/welcome.html':hash('welcome'),'/grant.html':hash('grant'),'/class-invitation.html':hash('invite'),'/classes2.html':hash('classes2')}};
function fixture(asset,overrides={}){
  let attempts=0;const waits=[],paths=[];
  const fetchImpl=async(url,options)=>{
    const path=new URL(url).pathname;paths.push(path);
    assert.equal(options.cache,'no-store');assert.equal(options.redirect,'error');
    if(path==='/api/lifecycle/release'){attempts++;return Response.json({...manifest,protected_assets:{'/library.html':hash('protected'),'/welcome.html':hash('welcome'),'/grant.html':hash('grant'),'/class-invitation.html':hash('invite'),'/classes2.html':hash('classes2')},...overrides});}
    if(path==='/lifecycle-release.json')return Response.json(manifest);
    if(path==='/a.js')return new Response(asset(attempts));
    throw Error('Unexpected public fetch '+path);
  };
  return {options:{origin:'https://example.test',manifest,fetchImpl,delays:[1,2],sleep:async ms=>waits.push(ms),log:()=>{}},waits,paths,attempts:()=>attempts};
}
test('transient stale asset retries the whole canonical release and verifies hashes',async()=>{
  const f=fixture(attempt=>attempt===1?'old asset':'new asset');
  assert.equal(await verifyDeployedRelease(f.options),manifest);
  assert.deepEqual(f.waits,[1]);assert.equal(f.attempts(),2);
  assert.equal(f.paths.includes('/library.html'),false);
  assert.equal(f.paths.includes('/welcome.html'),false);
  assert.equal(f.paths.includes('/grant.html'),false);
  assert.equal(f.paths.includes('/class-invitation.html'),false);
  assert.equal(f.paths.includes('/classes2.html'),false);
});
test('persistent wrong bytes never pass, with actual and expected hash diagnostics',async()=>{
  const f=fixture(()=> 'old asset');
  await assert.rejects(verifyDeployedRelease(f.options),error=>error.message.includes('3 attempts')&&error.message.includes(hash('old asset'))&&error.message.includes(hash('new asset')));
  assert.deepEqual(f.waits,[1,2]);assert.equal(f.attempts(),3);
});
test('wrong protected asset and wrong release identity fail closed',async()=>{
  for(const overrides of [{protected_assets:{}},{protected_assets:{'/library.html':hash('protected'),'/welcome.html':hash('wrong welcome')}},{release_id:'old'}]){
    const f=fixture(()=> 'new asset',overrides);
    await assert.rejects(verifyDeployedRelease(f.options),/Maintenance remains enabled/);
  }
});

test('missing or mismatched grant hash fails closed even when all other assets match',async()=>{
  const protected_assets={'/library.html':hash('protected'),'/welcome.html':hash('welcome'),'/class-invitation.html':hash('invite')};
  for(const grantHash of [undefined,hash('wrong grant')]){
    const f=fixture(()=> 'new asset',{protected_assets:{...protected_assets,...(grantHash?{'/grant.html':grantHash}:{})}});
    await assert.rejects(verifyDeployedRelease(f.options),error=>error.message.includes('Maintenance remains enabled')&&error.message.includes('/grant.html'));
    assert.equal(f.paths.includes('/grant.html'),false);
  }
});

test('missing or mismatched invitation HTML hash fails closed',async()=>{
  const protected_assets={'/library.html':hash('protected'),'/welcome.html':hash('welcome'),'/grant.html':hash('grant')};
  for(const inviteHash of [undefined,hash('wrong invite')]){
    const f=fixture(()=> 'new asset',{protected_assets:{...protected_assets,...(inviteHash?{'/class-invitation.html':inviteHash}:{})}});
    await assert.rejects(verifyDeployedRelease(f.options),error=>error.message.includes('/class-invitation.html'));
    assert.equal(f.paths.includes('/class-invitation.html'),false);
  }
});

test('missing or mismatched Classes2 HTML hash fails closed without requesting the authenticated route',async()=>{
  const protected_assets={'/library.html':hash('protected'),'/welcome.html':hash('welcome'),'/grant.html':hash('grant'),'/class-invitation.html':hash('invite')};
  for(const classesHash of [undefined,hash('wrong Classes2')]){
    const f=fixture(()=> 'new asset',{protected_assets:{...protected_assets,...(classesHash?{'/classes2.html':classesHash}:{})}});
    await assert.rejects(verifyDeployedRelease(f.options),error=>error.message.includes('Maintenance remains enabled')&&error.message.includes('/classes2.html'));
    assert.equal(f.paths.includes('/classes2.html'),false);
  }
});
