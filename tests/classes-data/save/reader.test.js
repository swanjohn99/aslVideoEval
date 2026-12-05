import test from 'node:test';
import assert from 'node:assert/strict';
import {createExamples,fixtureActors} from '../../helpers/classes-data-contracts.js';
import {canonicalJson,requestHash} from '../../../shared/classes-data/contracts.js';
import {encodeDocument,splitDescriptor} from '../../../shared/classes-data/codec.js';
import {materializeClass} from '../../../shared/classes-data/model.js';
import {readCommittedSnapshot,createStagedSnapshotReader} from '../../../cloudflare/classes-data/save/index.js';

async function fixture(){
  const e=await createExamples(),actor=fixtureActors.teacher,documents=new Map(),pages=new Map();
  async function document(value,doc_id,kind){
    const bytes=new TextEncoder().encode(canonicalJson(value));
    const encoded=await encodeDocument(bytes,{teacher_id:actor.id,doc_id,kind});
    const result=await splitDescriptor(encoded.descriptor,'generation:reader');
    documents.set(doc_id,bytes);
    for(const p of result.pages)pages.set(p.ref.page_id,p.page);
    return result.root;
  }
  const course=await document(e.course,'document:class','working-class');
  const archive=await document(e.archived,'document:archive','archived-class');
  const second=await document({records:[{class_id:e.archived.id,scope:'archived',descriptor:archive}],next:null},'document:page:two','manifest');
  const first=await document({records:[{class_id:e.course.id,scope:'working',descriptor:course}],next:second},'document:page:one','manifest');
  const root=await document({schema_version:1,teacher_id:actor.id,revision:1,archive_catalog_revision:1,class_count:2,first},'document:root','manifest');
  const storage={
    readPage:async(a,doc,ref)=>pages.get(ref.page_id),
    readDocument:async(a,descriptor)=>({async *[Symbol.asyncIterator](){
      const bytes=documents.get(descriptor.doc_id);
      // Exercise incremental UTF-8 and digest processing, including split emoji.
      for(let offset=0;offset<bytes.length;offset+=7)yield bytes.slice(offset,offset+7);
    }})
  };
  return {e,actor,root,storage,documents,document,first,second};
}

async function classes(snapshot){
  const result=[];
  for await(const entry of snapshot.classes)result.push({scope:entry.scope,course:await materializeClass(entry.records)});
  return result;
}

test('paged manifests read both scopes in order and verify every document',async()=>{
  const f=await fixture(),snapshot=await readCommittedSnapshot(f.storage,f.actor,f.root);
  assert.deepEqual(await classes(snapshot),[
    {scope:'working',course:f.e.course},{scope:'archived',course:f.e.archived}
  ]);
});

test('corrupted class bytes and truncated manifests fail before staging',async()=>{
  const f=await fixture();
  const raw=f.documents.get('document:class').slice();raw[raw.indexOf(65)]=66;
  f.documents.set('document:class',raw);
  await assert.rejects(classes(await readCommittedSnapshot(f.storage,f.actor,f.root)),{code:'INVALID_DOCUMENT'});
  f.documents.set(f.root.doc_id,f.documents.get(f.root.doc_id).slice(0,-1));
  await assert.rejects(readCommittedSnapshot(f.storage,f.actor,f.root),{code:'INVALID_DOCUMENT'});
});

test('paged manifests reject wrong counts and descriptors of the wrong kind',async()=>{
  const f=await fixture();
  const invalid=await f.document({records:[{class_id:f.e.course.id,scope:'working',descriptor:f.first}],next:null},'document:invalid','manifest');
  const wrongCount=await f.document({schema_version:1,teacher_id:f.actor.id,revision:1,archive_catalog_revision:1,class_count:1,first:f.first},'document:wrong','manifest');
  await assert.rejects(classes(await readCommittedSnapshot(f.storage,f.actor,wrongCount)),{code:'INVALID_DOCUMENT'});
  const root=await f.document({schema_version:1,teacher_id:f.actor.id,revision:1,archive_catalog_revision:1,class_count:1,first:invalid},'document:invalid-root','manifest');
  await assert.rejects(classes(await readCommittedSnapshot(f.storage,f.actor,root)),{code:'INVALID_DOCUMENT'});
});

test('staged reads remain bound to the authenticated save and frozen root',async()=>{
  const f=await fixture(),calls=[];
  const reader=createStagedSnapshotReader({
    authorizeRoot:async(a,save,root)=>calls.push(['authorize',a.id,save,root.doc_id]),
    readPage:async(a,save,root,doc,ref)=>{
      calls.push(['page',a.id,save,root.doc_id]);return f.storage.readPage(a,doc,ref);
    },
    readDocument:async(a,save,root,descriptor)=>{
      calls.push(['document',a.id,save,root.doc_id]);return f.storage.readDocument(a,descriptor);
    }
  });
  const request={protocol_version:1,save_id:'save:reader',base_revision:1,reviewed_revision:null,root_descriptor:f.root,actions:[],request_hash:'0'.repeat(64)};
  request.request_hash=await requestHash(request);
  const pending=reader(f.actor,request);request.save_id='save:mutated';
  assert.equal((await classes(await pending)).length,2);
  assert.equal(calls[0][0],'authorize');
  for(const call of calls)assert.deepEqual(call.slice(1),[f.actor.id,'save:reader',f.root.doc_id]);
});
