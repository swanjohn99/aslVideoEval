import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {schemaFingerprint, resourceNames, selectResources} from '../scripts/select-staging-schema.mjs';

const original = {name:'clipresponse-staging',vars:{APP_ORIGIN:'https://clipresponse-staging.michelle-boruah.workers.dev'},d1_databases:[{binding:'DB',database_name:'clipresponse-staging',database_id:'e0b812c4-fc75-44b8-9b90-0358877c88c9',migrations_dir:'migrations-personal'}],r2_buckets:[{binding:'VIDEOS',bucket_name:'clipresponse-videos-staging'}]};

test('fingerprint changes for schema edits and remains stable for unrelated files',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'staging-schema-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'001.sql'),'CREATE TABLE t(id);');
  const first=await schemaFingerprint(dir);
  await writeFile(join(dir,'notes.txt'),'unrelated');
  assert.equal(await schemaFingerprint(dir),first);
  await writeFile(join(dir,'001.sql'),'CREATE TABLE t(id,name);');
  assert.notEqual(await schemaFingerprint(dir),first);
  await writeFile(join(dir,'001.sql'),'CREATE TABLE t(id);');
  await writeFile(join(dir,'002.sql'),'ALTER TABLE t ADD COLUMN name;');
  assert.notEqual(await schemaFingerprint(dir),first);
});

test('new schema creates isolated resources, retry reuses them and production is refused',async()=>{
  const digest='a'.repeat(24), names=resourceNames(digest);
  const db={name:names.database,uuid:'12345678-1234-1234-1234-123456789abc'};
  const created=[];
  const api=async(path,options={})=>{
    if(path.startsWith('/d1/database/'))return {name:'clipresponse-staging'};
    if(path.startsWith('/d1/database?'))return created.includes('d1')?[db]:[];
    if(path.startsWith('/r2/buckets?'))return {buckets:created.includes('r2')?[{name:names.bucket}]:[]};
    if(path==='/d1/database'&&options.method==='POST'){created.push('d1');return db;}
    if(path==='/r2/buckets'&&options.method==='POST'){created.push('r2');return {};}
    throw Error('Unexpected API call: '+path);
  };
  const first=await selectResources(original,api,digest);
  assert.equal(first.d1_databases[0].database_id,db.uuid);
  assert.equal(first.r2_buckets[0].bucket_name,names.bucket);
  assert.deepEqual(await selectResources(original,api,digest),first);
  assert.deepEqual(created,['d1','r2']);
  assert.equal(original.d1_databases[0].database_name,'clipresponse-staging');
  await assert.rejects(selectResources({...original,name:'clipresponse'},api,digest),/outside isolated/);
  await assert.rejects(selectResources(original,async()=>({name:'production'}),digest),/does not belong/);
});
