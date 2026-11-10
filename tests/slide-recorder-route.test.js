import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../cloudflare/personal-worker.js';

const db = {prepare() {return {bind() {return {first: async () => ({id:'teacher',email:'test@example.com'})};}};}};
const assets = {fetch: async request => new Response(new URL(request.url).pathname)};
const env = {DB:db,ASSETS:assets};
const url = p => 'https://clipresponse-staging.michelle-boruah.workers.dev'+p;
const signed = p => new Request(url(p),{headers:{Cookie:'still_session=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'}});

test('unsigned slide pages redirect to login but assets reject anonymous requests',async()=>{
  const page=await worker.fetch(new Request(url('/slide-recorder/')),env);
  assert.equal(page.status,302);
  assert.equal(new URL(page.headers.get('Location')).searchParams.get('next'),'/slide-recorder/');
  assert.equal((await worker.fetch(new Request(url('/slide-recorder/assets/main.js')),env)).status,401);
});
test('signed-in users can load local slide recorder and bundled static assets',async()=>{
  const page=await worker.fetch(signed('/slide-recorder/'),env);
  assert.equal(page.status,200);
  assert.equal(await page.text(),'/slide-recorder/index.html');
  const asset=await worker.fetch(signed('/slide-recorder/assets/main.js'),env);
  assert.equal(asset.status,200);
  assert.equal(await asset.text(),'/slide-recorder/assets/main.js');
  const redirect=await worker.fetch(signed('/slide-recorder'),env);
  assert.equal(redirect.status,308);
  assert.equal(new URL(redirect.headers.get('Location')).pathname,'/slide-recorder/');
});
test('slide recorder rejects uploads and other mutation requests',async()=>{
  const request=new Request(url('/slide-recorder/'),{method:'POST',headers:{Cookie:'still_session=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'}});
  assert.equal((await worker.fetch(request,env)).status,405);
});
