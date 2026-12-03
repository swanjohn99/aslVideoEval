import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

const clientId = '4f84fa3d-8929-4042-ad45-c895e06b42ff';
const tenant = '9188040d-6c67-4c5b-b112-36a304b66dad';
const issuer = `https://login.microsoftonline.com/${tenant}/v2.0`;
const keys = await crypto.subtle.generateKey({name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
  publicExponent: new Uint8Array([1,0,1]), hash: 'SHA-256'}, true, ['sign', 'verify']);
const jwk = {...await crypto.subtle.exportKey('jwk', keys.publicKey), kid: 'test-key', use: 'sig', alg: 'RS256', issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0'};
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
async function fixture({sharedContent=false}={}) {
  const codes = new Map();
  let exchanges = 0;
  const app = await personalCloudflareFixture({sharedContent,bindings: {MICROSOFT_CLIENT_ID: clientId,
    MICROSOFT_CLIENT_SECRET: 'test-secret', APP_ORIGIN: 'https://personal.test'},
    outboundService: async request => {
      if (request.url === 'https://login.microsoftonline.com/common/discovery/v2.0/keys')
        return Response.json({keys: [jwk]});
      assert.equal(request.url, 'https://login.microsoftonline.com/common/oauth2/v2.0/token');
      exchanges++;
      const body = new URLSearchParams(await request.text());
      const item = codes.get(body.get('code'));
      assert.equal(body.get('client_id'), clientId);
      assert.equal(body.get('client_secret'), 'test-secret');
      assert.equal(body.get('redirect_uri'), 'https://personal.test/api/auth/microsoft/callback');
      assert.equal(body.get('grant_type'), 'authorization_code');
      assert.equal(Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.get('code_verifier')))).toString('base64url'), item.challenge);
      codes.delete(body.get('code'));
      const now = Math.floor(Date.now()/1000);
      const claims = {iss:issuer,tid:tenant,aud:clientId,sub:'microsoft-user-1',email:'newuser@outlook.com',
        name:'Microsoft Learner',iat:now,exp:now+3600,nonce:item.nonce,...item.claims};
      const message = encode({alg:'RS256',kid:'test-key'}) + '.' + encode(claims);
      const signature = Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(message))).toString('base64url');
      return Response.json({id_token: message + '.' + (item.badSignature ? Buffer.alloc(256).toString('base64url') : signature)});
    }});
  async function begin(options={}) {
    const response = await app.api('/api/auth/microsoft/start'+(options.next?'?'+new URLSearchParams({next:options.next}):''), {redirect:'manual'});
    assert.equal(response.status,302,await response.clone().text());
    const url = new URL(response.headers.get('location'));
    assert.equal(url.origin,'https://login.microsoftonline.com');
    assert.equal(url.searchParams.get('scope'),'openid profile email');
    assert.equal(url.searchParams.get('code_challenge_method'),'S256');
    const cookie = response.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
    const code = crypto.randomUUID();
    codes.set(code,{nonce:url.searchParams.get('nonce'),challenge:url.searchParams.get('code_challenge'),...options});
    return {path:`/api/auth/microsoft/callback?state=${url.searchParams.get('state')}&code=${code}`,cookie};
  }
  return {...app,begin,finish:attempt=>app.api(attempt.path,{cookie:attempt.cookie,redirect:'manual'}),exchanges:()=>exchanges};
}

test('Microsoft sign-in issues reusable, revocable sessions and does not interfere with Google sign-in',async()=>{
  const app=await fixture();
  try {
    const status=await app.ok('/api/auth/status');
    assert.equal(status.microsoft_configured,true);
    assert.equal(status.google_configured,false);
    const attempt=await app.begin();
    const response=await app.finish(attempt);
    assert.equal(response.status,302,await response.clone().text());
    const cookie=response.headers.getSetCookie().find(value=>value.startsWith('still_session=')).split(';')[0];
    const user=(await app.ok('/api/auth/status',{cookie})).user;
    assert.equal(user.email,'newuser@outlook.com');
    assert.equal((await app.finish(await app.begin())).status,302);
    assert.equal((await app.finish(attempt)).status,400);
    assert.equal((await app.api('/api/auth/google/start')).status,503);
    assert.equal((await app.api('/api/auth/logout',{cookie,body:{}})).status,204);
    assert.equal((await app.ok('/api/auth/status',{cookie})).user,null);
  }finally{await app.close();}
});

test('Microsoft rejects replay, forged tokens, invalid identity and email collisions',async()=>{
  const app=await fixture();
  try {
    const first=await app.begin();
    assert.equal((await app.api(first.path)).status,400);
    assert.equal(app.exchanges(),0);
    for(const options of [
      {badSignature:true},{claims:{aud:'incorrect'}},{claims:{nonce:'wrong'}},
      {claims:{iss:'https://evil.example/v2.0'}},{claims:{exp:1}},
      {claims:{email:'not-an-email'}}
    ]) {
      const attempt=await app.begin(options);
      assert.equal((await app.finish(attempt)).status,401);
    }
    const existing=await app.account('existing');
    const collision=await app.begin({claims:{email:existing.email}});
    assert.equal((await app.finish(collision)).status,409);
    assert.equal((await app.db.prepare('SELECT count(*) AS n FROM users').first()).n,1);
  }finally{await app.close();}
});

test('microsoft invitation survives signup and onboarding',async t=>{
  const app=await fixture({sharedContent:true});t.after(()=>app.close());
  const invitation='/invite?code='+'a'.repeat(32);
  const response=await app.finish(await app.begin({next:invitation}));
  assert.equal(response.status,302);
  const returned=new URL(response.headers.get('location'));
  assert.equal(returned.pathname+returned.search,invitation);
  const cookie=response.headers.getSetCookie().find(value=>value.startsWith('still_session=')).split(';')[0];
  const welcome=await app.api(invitation,{cookie,redirect:'manual'});
  assert.equal(welcome.status,302);
  const url=new URL(welcome.headers.get('location'));
  assert.equal(url.pathname,'/welcome');
  assert.equal(url.searchParams.get('next'),invitation);
  await app.ok('/api/lms/studio-view',{cookie,method:'PUT',body:{view:'participating'}});
  const next=await app.api(url.pathname+url.search,{cookie,redirect:'manual'});
  assert.equal(new URL(next.headers.get('location')).pathname+new URL(next.headers.get('location')).search,invitation);
  assert.equal((await app.api(invitation,{cookie})).status,200);
});
