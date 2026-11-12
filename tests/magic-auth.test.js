import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

test('magic link uses SES, confirms by POST and is single-use',async()=>{
  let link='';
  const app=await personalCloudflareFixture({
    bindings:{APP_ORIGIN:'https://personal.test',AWS_SES_REGION:'us-east-1',SES_FROM_EMAIL:'login@example.edu',
      AWS_ACCESS_KEY_ID:'test-key',AWS_SECRET_ACCESS_KEY:'test-secret'},
    outboundService:async request=>{
      assert.equal(new URL(request.url).hostname,'email.us-east-1.amazonaws.com');
      assert.ok(request.headers.get('Authorization')?.startsWith('AWS4-HMAC-SHA256 '));
      const body=await request.json(), message=body.Content.Simple.Body.Text.Data;
      link=message.match(/https:\/\/personal\.test\/api\/auth\/magic\/verify\?token=[A-Za-z0-9_-]+/)[0];
      return Response.json({MessageId:'sent'});
    },
  });
  try {
    const result=await app.ok('/api/auth/magic/request',{body:{email:'student@example.edu'}});
    assert.match(result.message,/sign-in link/);
    assert.ok(link);
    const path=new URL(link).pathname+new URL(link).search;
    const confirm=await app.api(path);
    assert.equal(confirm.status,200);
    assert.match(await confirm.text(),/Sign in to ClipResponse/);
    assert.equal((await app.db.prepare('SELECT count(*) AS n FROM magic_links').first()).n,1);
    const token=new URL(link).searchParams.get('token');
    const headers={'Content-Type':'application/x-www-form-urlencoded'};
    const response=await app.api('/api/auth/magic/verify',{method:'POST',body:new Uint8Array(new TextEncoder().encode(new URLSearchParams({token}).toString())),headers,redirect:'manual'});
    assert.equal(response.status,302,await response.clone().text());
    const cookie=response.headers.get('set-cookie').split(';')[0];
    const status=await app.ok('/api/auth/status',{cookie});
    assert.equal(status.user.email,'student@example.edu');
    const reused=await app.api('/api/auth/magic/verify',{method:'POST',body:new Uint8Array(new TextEncoder().encode(new URLSearchParams({token}).toString())),headers});
    assert.equal(reused.status,400);
  }finally{await app.close();}
});

test('magic request requires sender configuration',async()=>{
  const app=await personalCloudflareFixture({bindings:{APP_ORIGIN:'https://personal.test'}});
  try{assert.equal((await app.api('/api/auth/magic/request',{body:{email:'student@example.edu'}})).status,503);}
  finally{await app.close();}
});
