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
test('unauthenticated deep link preserves the destination',async()=>{
  const r=await classes2Page(new Request(origin+'/classes2'),env,async()=>null);
  assert.equal(r.status,302);assert.equal(new URL(r.headers.get('Location')).searchParams.get('next'),'/classes2');
});
test('API fails closed for nonallowlisted users and missing binding',async()=>{
  const req=new Request(origin+'/api/classes-data/status');
  assert.equal((await handleClasses2(req,env,{id:'real-user'},'/api/classes-data/status')).status,403);
  assert.equal((await handleClasses2(req,env,{id:'fixture-teacher'},'/api/classes-data/status')).status,503);
});
test('preview encoder produces a genuine hashed wire request and compressed chunks',async()=>{
  const frozen=await preparePreviewSave({schema_version:1,teacher_id:'fixture-teacher',revision:1,archive_catalog_revision:0,classes:[],archive_catalog:[]},{base_revision:1,reviewed_revision:null,actions:[]});
  const {pages,...wire}=frozen.request;await verifyCommitRequest(wire);
  assert.ok(pages.length);assert.ok(frozen.chunks.length);
});
