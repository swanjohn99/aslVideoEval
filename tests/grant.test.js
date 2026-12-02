import test from 'node:test';
import assert from 'node:assert/strict';
import {handleGrant} from '../cloudflare/grant.js';
import {grantPlans} from '../web/grant-plans.js';
const url='https://example.com/api/grant';
const payload={business_name:'Tutor',website:'',statement:'I teach independent students through online lessons.',plan_id:'starter',agree:true,monthly_price:0};
const request=(body=payload)=>new Request(url,{method:'POST',headers:{Origin:'https://example.com'},body:JSON.stringify(body)});
test('grant tiers increase capacity, price and retention',()=>{for(let i=1;i<grantPlans.length;i++)for(const key of ['price','students','gb','days'])assert.ok(grantPlans[i][key]>grantPlans[i-1][key]);});
test('requires authentication and valid application',async()=>{assert.equal((await handleGrant(request(),null,null)).status,401);assert.equal((await handleGrant(request({...payload,plan_id:'fake'}),null,{id:'u'})).status,400);});
test('uses server pricing and rejects duplicate submissions',async()=>{let args,changes=1;const db={prepare:()=>({bind:(...a)=>{args=a;return {run:async()=>({meta:{changes}})}}})};const response=await handleGrant(request(),db,{id:'u'});assert.equal(response.status,201);assert.equal(args[5],9);assert.equal((await response.json()).application.status,'pending');changes=0;assert.equal((await handleGrant(request(),db,{id:'u'})).status,409);});

import worker from '../cloudflare/personal-worker.js';
import {readFileSync} from 'node:fs';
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
