import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from '../helpers/personal-cloudflare.mjs';

test('prototype login links issue a single-use 180-day session', async t => {
  const origin='https://clipresponse-prototype.michelle-boruah.workers.dev';
  const app=await personalCloudflareFixture({requestOrigin:origin,bindings:{APP_ORIGIN:origin,PROTOTYPE_LOGIN_LINKS_ENABLED:'1'}});
  t.after(()=>app.close());
  const page=await app.api('/prototype-login');
  assert.equal(page.status,200,'RED-GREEN: prototype exposes the confirmed one-time sign-in page');
  const user=await app.account('prototype-proof');
  const token=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
  const hash=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
  await app.db.prepare('INSERT INTO prototype_login_tokens(user_id,token_hash,expires_at) VALUES(?,?,?)')
    .bind(user.id,hash,Date.now()+600000).run();
  const response=await app.api('/api/auth/prototype-login',{body:{token},headers:{Origin:origin}});
  assert.equal(response.status,200,await response.clone().text());
  const cookie=response.headers.get('set-cookie');
  assert.match(cookie,/HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=15552000/);
  const status=await app.ok('/api/auth/status',{cookie:cookie.split(';')[0]});
  assert.equal(status.user.id,user.id);
  assert.equal((await app.api('/api/auth/prototype-login',{body:{token},headers:{Origin:origin}})).status,401);
  const saved=await app.db.prepare('SELECT expires_at FROM sessions WHERE user_id=? ORDER BY expires_at DESC').bind(user.id).first();
  assert.ok(Math.abs(saved.expires_at-Date.now()-15552000000)<10000);
  await app.api('/api/auth/logout',{cookie:cookie.split(';')[0],body:{}});
  assert.equal((await app.ok('/api/auth/status',{cookie:cookie.split(';')[0]})).user,null);
});
