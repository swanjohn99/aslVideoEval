import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {gzipSync,gunzipSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import {MAX_PART_SIZE,MAX_COMPRESSED_WORKSPACE_BYTES,MAX_JSON_WORKSPACE_BYTES,readBounded,workspaceChecksum} from '../../../shared/classes-data/workspace-binary-limits.js';
import {encodeBinaryWorkspace,decodeBinaryWorkspace,validateAndEncodeWorkspace} from '../../../web/classes-data/workspace-compression-worker.js';
import {handleBinaryWorkspace} from '../../../cloudflare/classes-data/workspace-binary.js';
import {createWorkspaceStore} from '../../../web/classes-data/workspace-store.js';
import {createClassesAdapter} from '../../../web/classes-data/classes-adapter.js';

const schema=readFileSync(new URL('../../../migrations-classes-data/0002_workspace_binary.sql',import.meta.url),'utf8');
const actor={id:'teacher',role:'teacher'};
function harness(){
  const db=new DatabaseSync(':memory:');
  db.exec("CREATE TABLE teacher_heads(teacher_id TEXT PRIMARY KEY,revision INTEGER,generation_id TEXT); INSERT INTO teacher_heads VALUES('teacher',1,'legacy'); CREATE TABLE experiment_state(singleton INTEGER,lifecycle_mode TEXT,writes_available INTEGER); INSERT INTO experiment_state VALUES(1,'preview',1);");
  db.exec(schema);
  const sql=(query,...args)=>({query,args:args.map(v=>v instanceof ArrayBuffer?new Uint8Array(v):v)});
  const one=async(query,...args)=>db.prepare(query).get(...args)||null;
  let beforeBatch=null,failPart=false,batches=0;
  const all=async(query,...args)=>db.prepare(query).all(...args);
  const d={sql,one,all,async batch(statements){
    batches++;
    beforeBatch?.();beforeBatch=null;
    db.exec('BEGIN');
    try{
      for(const [i,s] of statements.entries()){
        db.prepare(s.query).run(...s.args);
        if(failPart&&i===1)throw Error('injected failure');
      }
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
  }};
  const storage={async readHead(){return db.prepare('SELECT revision,generation_id FROM teacher_heads WHERE teacher_id=?').get(actor.id);}};
  const call=async(route,options)=>handleBinaryWorkspace(new Request('https://example.test'+route,options),route,d,storage,actor);
  const save=async(bytes,base,id=crypto.randomUUID(),checksum,reviewed='')=>call('/workspace-v2/save/'+id,{method:'POST',body:bytes,headers:{
    'Content-Type':'application/octet-stream','X-Workspace-SHA256':checksum??await workspaceChecksum(bytes),'X-Base-Revision':String(base),'X-Reviewed-Revision':reviewed
  }});
  return {db,call,save,batches:()=>batches,injectRace:fn=>{beforeBatch=fn;},failPart:()=>{failPart=true;}};
}
test('browser codec uses one checksum and validates raw and compressed limits',async()=>{
  const ws={teacher_id:'teacher',revision:1,classes:[{title:'ASL 👋',description:'a'.repeat(MAX_JSON_WORKSPACE_BYTES-1000)}]};
  const {parts,checksum}=await encodeBinaryWorkspace(ws);
  const bytes=Buffer.concat(parts);
  assert.equal(parts.length,1);
  assert.equal(checksum,await workspaceChecksum(bytes));
  assert.deepEqual(await decodeBinaryWorkspace(bytes,checksum),ws);
  await assert.rejects(decodeBinaryWorkspace(bytes,'0'.repeat(64)),{code:'INVALID_DOCUMENT'});
  await assert.rejects(encodeBinaryWorkspace({text:'x'.repeat(MAX_JSON_WORKSPACE_BYTES)}),{code:'CHUNK_TOO_LARGE'});
  await assert.rejects(readBounded(new Blob([new Uint8Array(MAX_COMPRESSED_WORKSPACE_BYTES+1)]).stream(),MAX_COMPRESSED_WORKSPACE_BYTES),{code:'CHUNK_TOO_LARGE'});
});
test('exact compressed limit: two binary rows, one atomic batch, one receipt, full round trip',async()=>{
  const h=harness(),id=crypto.randomUUID();
  let n=MAX_COMPRESSED_WORKSPACE_BYTES-1000;
  let bytes;
  for(let i=0;i<4;i++){bytes=gzipSync(JSON.stringify({text:'x'.repeat(n)}),{level:0});n+=MAX_COMPRESSED_WORKSPACE_BYTES-bytes.length;}
  assert.equal(bytes.length,MAX_COMPRESSED_WORKSPACE_BYTES);
  const result=await h.save(bytes,1,id);assert.equal(result.status,200);
  const receipt=await result.json();assert.equal(receipt.committed_revision,2);
  assert.equal(h.batches(),1);
  assert.deepEqual(h.db.prepare('SELECT length(compressed_data) AS size FROM teacher_workspaces ORDER BY part_number').all().map(r=>r.size),[MAX_PART_SIZE,MAX_PART_SIZE]);
  const replay=await h.save(bytes,1,id);assert.deepEqual(await replay.json(),receipt);assert.equal(h.batches(),1);
  const lookup=await h.call('/workspace-v2/save/'+id);assert.deepEqual((await lookup.json()).receipt,receipt);
  const raw=await h.call('/workspace-v2/generation/'+id+'/body');
  assert.equal(raw.headers.get('X-Workspace-SHA256'),receipt.request_hash);
  assert.deepEqual(gunzipSync(Buffer.from(await raw.arrayBuffer())),gunzipSync(bytes));
  assert.equal((await h.save(bytes,1)).status,409);
  assert.equal((await h.save(bytes,2,id)).status,409);
  assert.equal((await h.save(Buffer.concat([bytes,Buffer.of(0)]),2)).status,413);
  assert.throws(()=>h.db.exec("UPDATE teacher_heads SET revision=3 WHERE teacher_id='teacher'"),/workspace revision changed/);
});
test('stale revision in the batch and injected part failure leave no partial generation',async()=>{
  const h=harness(),bytes=gzipSync('{"classes":[]}');
  h.injectRace(()=>h.db.exec("UPDATE teacher_heads SET revision=2 WHERE teacher_id='teacher'"));
  assert.equal((await h.save(bytes,1)).status,409);
  assert.equal(h.db.prepare('SELECT count(*) AS n FROM teacher_workspaces WHERE part_number=0').get().n,0);
  h.failPart();
  await assert.rejects(h.save(bytes,2),/injected failure/);
  assert.equal(h.db.prepare('SELECT count(*) AS n FROM teacher_workspaces').get().n,0);
  assert.equal(h.db.prepare('SELECT count(*) AS n FROM teacher_workspaces WHERE part_number=0').get().n,0);
});
test('checksum mismatch rejects before storage; reviewed revision cannot bypass strict CAS',async()=>{
  const h=harness(),bytes=gzipSync('{"classes":[]}');
  assert.equal((await h.save(bytes,1,crypto.randomUUID(),'0'.repeat(64))).status,400);
  assert.equal(h.batches(),0);
  const first=await h.save(bytes,1);assert.equal(first.status,200);
  const reviewed=await h.save(bytes,1,crypto.randomUUID(),undefined,'2');assert.equal(reviewed.status,400);
  assert.equal((await (await h.call('/workspace-v2/manifest')).json()).revision,2);
});
test('binary frozen request remains durable until matching receipt and refreshed head',async()=>{
  let disk;
  const namespace={environment:'test',origin:'https://example.test',accountId:'teacher',fixture:'basic',schema:1};
  const storage={read:async()=>structuredClone(disk),update:async change=>structuredClone(disk=change(structuredClone(disk)))};
  const ws={teacher_id:'teacher',revision:1,classes:[]},store=createWorkspaceStore(namespace,{storage});
  await store.installClean(ws,{revision:1,generation_id:'old'});
  await store.edit(w=>({...w,classes:[{id:'c'}]}),{actions:[]});
  const frozen=await store.freezeSave(async(snapshot,options)=>{
    const {parts,checksum}=await encodeBinaryWorkspace(snapshot);
    return {request:{protocol_version:2,save_id:'new',request_hash:checksum,parts,...options},chunks:[]};
  });
  store.close();
  const reopened=createWorkspaceStore(namespace,{storage});
  assert.deepEqual((await reopened.hydrate()).outbox.request.parts,frozen.outbox.request.parts);
  const receipt={save_id:'new',request_hash:frozen.outbox.request.request_hash,accepted_at:1,committed_revision:2,generation_id:'new'};
  await reopened.markOutbox('new','acknowledgment-pending',{receipt});
  assert.equal((await reopened.hydrate()).meta.dirty,true);
  await reopened.acknowledge(receipt,{...ws,revision:2,classes:[{id:'c'}]},{revision:2,generation_id:'new'});
  const saved=await reopened.hydrate();
  assert.equal(saved.outbox,null);assert.equal(saved.meta.dirty,false);
});

const validWorkspace=()=>({schema_version:1,teacher_id:'teacher',revision:1,archive_catalog_revision:0,classes:[],archive_catalog:[]});
test('save-time browser validator rejects malformed active and archived classes',async()=>{
  const ws=validWorkspace();
  const encoded=await validateAndEncodeWorkspace(ws);
  assert.deepEqual(await decodeBinaryWorkspace(Buffer.concat(encoded.parts),encoded.checksum),ws);
  await assert.rejects(validateAndEncodeWorkspace({...ws,classes:[{id:'bad'}]}));
  await assert.rejects(validateAndEncodeWorkspace({...ws,archive_catalog:[{id:'bad'}]}));
});
test('actual adapter Save Workspace persists binary outbox and synchronizes from matching revision receipt without redownload',async()=>{
  let disk,commits=0,downloads=0,receipt;
  const namespace={environment:'test',origin:'https://example.test',accountId:'teacher',fixture:'basic',schema:1};
  const storage={read:async()=>structuredClone(disk),update:async change=>structuredClone(disk=change(structuredClone(disk)))};
  const store=createWorkspaceStore(namespace,{storage});
  const ws=validWorkspace(),head={revision:1,generation_id:'legacy'};
  await store.installClean(ws,head);
  await store.edit(w=>w,{actions:[]});
  let active=false;
  const gate={acquire:async()=>{active=true;return true;},snapshot:()=>({active}),release:()=>{active=false;}};
  const transport={
    readManifest:async()=>head,readWorkspace:async()=>{downloads++;throw Error('Unexpected redownload');},
    readSave:async()=>null,stageChunk:async()=>{throw Error('Unexpected legacy staging');},
    commit:async frozen=>{
      commits++;
      assert.equal(frozen.protocol_version,2);
      assert.equal((await store.hydrate()).meta.dirty,true);
      assert.equal((await store.hydrate()).outbox.request.save_id,frozen.save_id);
      assert.deepEqual(await decodeBinaryWorkspace(Buffer.concat(frozen.parts),frozen.request_hash),ws);
      receipt={save_id:frozen.save_id,request_hash:frozen.request_hash,committed_revision:2,generation_id:frozen.save_id,accepted_at:Date.now()};
      return receipt;
    }
  };
  const prepareSave=async(snapshot,options)=>{
    const {parts,checksum}=await validateAndEncodeWorkspace(snapshot);
    return {request:{protocol_version:2,save_id:crypto.randomUUID(),request_hash:checksum,parts,...options},chunks:[]};
  };
  const adapter=createClassesAdapter({namespace,store,transport,prepareSave,gate});
  await adapter.load();
  assert.equal((await adapter.save()).status,'saved');
  const result=await store.hydrate();
  assert.equal(result.working.revision,2);assert.equal(result.outbox,null);
  assert.equal(result.meta.dirty,false);assert.equal(result.meta.needs_freshness_check,true);
  assert.equal(commits,1);assert.equal(downloads,0);
  adapter.close();
});

test('revision 12 -> 13 -> 14: replacement removes surplus parts, stale save cannot mutate, only latest save ID replays',async()=>{
  const h=harness();h.db.exec("UPDATE teacher_heads SET revision=12 WHERE teacher_id='teacher'");
  const large=gzipSync(JSON.stringify({text:'x'.repeat(MAX_PART_SIZE+1000)}),{level:0});
  const small=gzipSync('{"classes":[]}');const id=crypto.randomUUID();
  const first=await h.save(large,12,id);assert.equal(first.status,200);const receipt=await first.json();assert.equal(receipt.committed_revision,13);
  assert.deepEqual(h.db.prepare('SELECT DISTINCT last_save_id FROM teacher_workspaces').all().map(r=>r.last_save_id),[id]);
  assert.deepEqual(await (await h.save(large,12,id)).json(),receipt);
  const rows=()=>h.db.prepare('SELECT part_number,total_parts,revision,length(compressed_data) AS bytes FROM teacher_workspaces ORDER BY part_number').all();
  const before=rows();assert.equal(before.length,2);assert.ok(before.every(r=>r.revision===13&&r.total_parts===2));
  const stale=await h.save(small,12);assert.equal(stale.status,409);assert.equal((await stale.json()).error.current_revision,13);assert.deepEqual(rows(),before);
  const next=await h.save(small,13);assert.equal(next.status,200);assert.equal((await next.json()).committed_revision,14);
  assert.deepEqual(rows().map(r=>({...r})),[{part_number:0,total_parts:1,revision:14,bytes:small.length}]);
  assert.equal((await h.save(large,12,id)).status,409);
  assert.equal((await (await h.call('/workspace-v2/save/'+id)).json()).receipt,null);
  assert.equal((await h.call('/workspace-v2/generation/'+id+'/body')).status,409);
});

test('strict browser conflict keeps base 12 and local draft until explicit discard/reload',async()=>{
  let disk,reads=0,commits=0;
  const namespace={environment:'test',origin:'https://example.test',accountId:'teacher',fixture:'basic',schema:1};
  const storage={read:async()=>structuredClone(disk),update:async change=>structuredClone(disk=change(structuredClone(disk)))};
  const store=createWorkspaceStore(namespace,{storage});
  const ws={...validWorkspace(),revision:12},head={revision:12,generation_id:'legacy'};
  const remote={...ws,revision:13},remoteHead={revision:13,generation_id:'other-save',binary_v2:true};
  await store.installClean(ws,head);
  await store.edit(w=>w,{actions:[]});
  let active=false;
  const gate={acquire:async()=>{active=true;return true;},snapshot:()=>({active}),release:()=>{active=false;}};
  const transport={strictRevision:true,
    readManifest:async()=>{reads++;return remoteHead;},readWorkspace:async()=>remote,
    readSave:async()=>null,commit:async frozen=>{
      commits++;assert.equal(frozen.base_revision,12);assert.equal(frozen.reviewed_revision,null);
      assert.equal((await store.hydrate()).outbox.request.save_id,frozen.save_id);
      throw Object.assign(Error('Workspace revision changed.'),{code:'WORKSPACE_CHANGED',current_revision:13,generation_id:'other-save'});
    }};
  const prepareSave=async(snapshot,options)=>{
    const {parts,checksum}=await validateAndEncodeWorkspace(snapshot);
    return {request:{protocol_version:2,save_id:crypto.randomUUID(),request_hash:checksum,parts,...options},chunks:[]};
  };
  const adapter=createClassesAdapter({namespace,store,transport,prepareSave,gate});
  await adapter.load();assert.equal(reads,0);
  const result=await adapter.save();assert.equal(result.status,'conflict');assert.equal(result.baseRevision,12);assert.equal(result.conflict.current_revision,13);
  const retained=await store.hydrate();assert.equal(retained.meta.dirty,true);assert.equal(retained.working.revision,12);
  await adapter.refresh();assert.equal(reads,0);
  await assert.rejects(adapter.saveAnyway(13),{code:'REVIEW_REQUIRED'});assert.equal(commits,1);
  await adapter.discardAndReload();const clean=await store.hydrate();assert.equal(reads,1);
  assert.equal(clean.meta.dirty,false);assert.equal(clean.outbox,null);assert.equal(clean.working.revision,13);
  adapter.close();
});
test('failed replacement rolls back deletion and keeps the previous revision readable',async()=>{
  const h=harness(),bytes=gzipSync('{"classes":[]}'),id=crypto.randomUUID();
  assert.equal((await h.save(bytes,1,id)).status,200);
  h.failPart();
  await assert.rejects(h.save(gzipSync('{"classes":[1]}'),2),/injected failure/);
  assert.equal((await (await h.call('/workspace-v2/manifest')).json()).revision,2);
  const raw=await h.call('/workspace-v2/generation/'+id+'/body');
  assert.deepEqual(Buffer.from(await raw.arrayBuffer()),bytes);
});

test('part-zero CAS detects a concurrent binary commit after the precheck',async()=>{
  const h=harness(),bytes=gzipSync('{"classes":[]}');
  const first=crypto.randomUUID(),winner=crypto.randomUUID();
  assert.equal((await h.save(bytes,1,first)).status,200);
  h.injectRace(()=>h.db.prepare('INSERT INTO teacher_workspaces VALUES(?,?,?,?,?,?,?) ON CONFLICT(teacher_id,part_number) DO UPDATE SET total_parts=excluded.total_parts,revision=excluded.revision,compressed_data=excluded.compressed_data,updated_at=excluded.updated_at,last_save_id=excluded.last_save_id').run('teacher',0,1,3,bytes,123,winner));
  const stale=await h.save(bytes,2);assert.equal(stale.status,409);
  assert.equal((await stale.json()).error.current_revision,3);
  const row=h.db.prepare('SELECT revision,last_save_id,updated_at FROM teacher_workspaces').get();
  assert.equal(row.revision,3);assert.equal(row.last_save_id,winner);assert.equal(row.updated_at,123);
});
test('latest save ID cannot be reused with different bytes; normal reads use only the current rows',async()=>{
  const h=harness(),id=crypto.randomUUID(),bytes=gzipSync('{"classes":[]}');
  assert.equal((await h.save(bytes,1,id)).status,200);
  const result=await h.save(gzipSync('{"classes":[1]}'),1,id);
  assert.equal(result.status,409);assert.equal((await result.json()).error.code,'SAVE_ID_REUSED');
  assert.equal(h.batches(),1);
  assert.deepEqual(h.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'workspace_v2_%'").all(),[]);
});
