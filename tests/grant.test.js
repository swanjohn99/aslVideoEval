import test from 'node:test';
import assert from 'node:assert/strict';
import {handleGrant} from '../cloudflare/grant.js';
import {grantPlans} from '../web/grant-plans.js';
const url='https://example.com/api/grant';
test('grant tiers increase capacity, price and retention',()=>{for(let i=1;i<grantPlans.length;i++)for(const key of ['price','students','gb','days'])assert.ok(grantPlans[i][key]>grantPlans[i-1][key]);});
test('grant context requires authentication and a class ID; submissions are deferred',async()=>{
 assert.equal((await handleGrant(new Request(url),null,null)).status,401);
 assert.equal((await handleGrant(new Request(url),null,{id:'u'})).status,400);
 assert.equal((await handleGrant(new Request(url,{method:'POST'}),null,{id:'u'})).status,405);
});
test('class context is limited to owned published nondeleted classes and derives account identity from session',async()=>{
 let sql,args;const db={prepare:s=>{sql=s;return {bind:(...a)=>{args=a;return {first:async()=>({id:'c',name:'Independent ASL'})}}}}};
 const response=await handleGrant(new Request(url+'?class_id=c&account_id=spoof'),db,{id:'u'});
 assert.equal(response.status,200);
 assert.deepEqual(args,['c','u']);
 assert.match(sql,/owner_id=\?/);
 assert.match(sql,/publication_state='published'/);
 assert.match(sql,/deleted_at IS NULL/);
 assert.deepEqual(await response.json(),{account_id:'u',class_id:'c',class_name:'Independent ASL'});
 const missing={prepare:()=>({bind:()=>({first:async()=>null})})};
 assert.equal((await handleGrant(new Request(url+'?class_id=other'),missing,{id:'u'})).status,404);
});
import worker from '../cloudflare/personal-worker.js';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const grantEnv=user=>({DB:{prepare:()=>({bind:()=>({first:async()=>user})})},ASSETS:{fetch:async req=>new Response(new URL(req.url).pathname)}});
const signedGrant=path=>new Request('https://example.com'+path,{headers:{Cookie:'still_session=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'}});
test('all grant page aliases require the same app session',async()=>{
  for(const path of ['/grant','/grant/','/grant.html']){
    const response=await worker.fetch(new Request('https://example.com'+path+'?source=menu'),grantEnv(null));
    assert.equal(response.status,302);
    const target=new URL(response.headers.get('Location'));
    assert.equal(target.pathname,'/login');
    assert.equal(target.searchParams.get('next'),'/grant?source=menu');
    const expired=await worker.fetch(signedGrant(path),grantEnv(null));
    assert.equal(expired.status,302);
    const signed=await worker.fetch(signedGrant(path),grantEnv({id:'teacher',studio_view:'teaching'}));
    assert.equal(signed.status,200);
    assert.equal(await signed.text(),'/grant.html');
    assert.match(signed.headers.get('Cache-Control'),/no-store/);
  }
});
test('grant page honors onboarding and fails closed without D1',async()=>{
  const response=await worker.fetch(signedGrant('/grant'),grantEnv({id:'new',onboarding_pending:1}));
  assert.equal(new URL(response.headers.get('Location')).pathname,'/welcome');
  assert.equal((await worker.fetch(signedGrant('/grant'),{})).status,503);
});
test('grant uses shared portal styling and account controls rather than a second sign-in header',()=>{
  const html=readFileSync(new URL('../web/grant.html',import.meta.url),'utf8');
  const js=readFileSync(new URL('../web/grant.js',import.meta.url),'utf8');
  assert.match(html,/class="portal-topbar"/);
  assert.match(html,/href="\/cloud-portal.css"/);
  assert.match(html,/id="account-menu-host"/);
  assert.doesNotMatch(html,/>Sign in<\/a>/);
  assert.match(js,/import \{mountAccountMenu\} from '\.\/account-menu.js'/);
  assert.match(js,/await getAccountStatus\(\)/);
  assert.match(js,/account\.setUser\(user,\{teacher\}\)/);
});
test('grant page discloses eligibility and defers submission',()=>{
 const html=readFileSync(new URL('../web/grant.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../web/grant.js',import.meta.url),'utf8');
 assert.match(html,/Institution-affiliated classes are not eligible/);
 assert.match(html,/id="grant-class-name"/);
 assert.match(html,/id="submit"[^>]*disabled/);
 assert.match(js,/class_id/);
 assert.doesNotMatch(js,/method:\s*['"]POST/);
});

test('class-specific menu link opens a separate tab and verified ID is included in the future application form',()=>{
 const portal=readFileSync(new URL('../web/cloud-portal.js',import.meta.url),'utf8');
 const html=readFileSync(new URL('../web/grant.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../web/grant.js',import.meta.url),'utf8');
 assert.match(portal,/grantLink\.href='\/grant\?'\+new URLSearchParams\(\{class_id:course\.id\}\)/);
 assert.match(portal,/grantLink\.target='_blank'/);
 assert.match(portal,/grantLink\.rel='noopener noreferrer'/);
 assert.match(html,/id="grant-application-class-id" type="hidden" name="class_id" disabled/);
 assert.match(js,/data\.class_id!==classId/);
 assert.match(js,/applicationClass\.value=data\.class_id;applicationClass\.disabled=false/);
 assert.match(js,/classIdDisplay\.textContent='Class ID: '\+data\.class_id/);
});

test('release endpoint hashes the actual protected grant HTML without exposing it publicly',async()=>{
  const paths=[];
  const env=grantEnv(null);
  env.ASSETS.fetch=async req=>{const path=new URL(req.url).pathname;paths.push(path);return new Response(path);};
  const response=await worker.fetch(new Request('https://example.com/api/lifecycle/release'),env);
  assert.equal(response.status,200);
  const result=await response.json();
  for(const path of ['/library.html','/welcome.html','/grant.html','/classes2.html']){
    assert.ok(paths.includes(path));
    assert.equal(result.protected_assets[path],createHash('sha256').update(path).digest('hex'));
  }
  assert.equal((await worker.fetch(new Request('https://example.com/grant.html'),env)).status,302);
});
