import test from 'node:test';
import assert from 'node:assert/strict';
import {classes2Page,handleClasses2,isClasses2Host} from '../../../cloudflare/classes-data/routes.js';
import {preparePreviewSave} from '../../../web/classes-data/preview-transport.js';
import {verifyCommitRequest} from '../../../shared/classes-data/contracts.js';
const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
const env={APP_ORIGIN:origin,DB:{},CLASSES_DATA_TEACHER_IDS:'fixture-teacher'};
test('Classes2 is restricted to the expected staging origin',async()=>{
  assert.equal(isClasses2Host(new Request(origin+'/classes2'),env),true);
  const req=new Request('https://clipresponse.example/classes2');
  assert.equal((await classes2Page(req,env,async()=>null)).status,404);
});
test('anonymous page does not consult authentication',async()=>{
  const r=await classes2Page(new Request(origin+'/classes2'),{...env,ASSETS:{fetch:async()=>new Response('preview')}},async()=>{throw Error('auth called');});
  assert.equal(r.status,200);
});
test('anonymous API fails closed without isolated binding or on another host',async()=>{
  const req=new Request(origin+'/api/classes-data/status');
  assert.equal((await handleClasses2(req,env,null,'/api/classes-data/status')).status,503);
  assert.equal((await handleClasses2(new Request('https://example.com/api/classes-data/status'),env,null,'/api/classes-data/status')).status,404);
});
test('preview encoder produces a genuine hashed wire request and compressed chunks',async()=>{
  const frozen=await preparePreviewSave({schema_version:1,teacher_id:'fixture-teacher',revision:1,archive_catalog_revision:0,classes:[],archive_catalog:[]},{base_revision:1,reviewed_revision:null,actions:[]});
  const {pages,...wire}=frozen.request;await verifyCommitRequest(wire);
  assert.ok(pages.length);assert.ok(frozen.chunks.length);
});

test('public shell embeds configured identity without D1 access',async()=>{
  const r=await classes2Page(new Request(origin+'/classes2'),{...env,DB:new Proxy({},{get(){throw Error('D1 touched');}}),
    ASSETS:{fetch:async()=>new Response('<meta name="classes2-account" content="">',{headers:{'Content-Type':'text/html'}})}},async()=>{throw Error('auth called');});
  assert.match(await r.text(),/name="classes2-account" content="fixture-teacher"/);
});
