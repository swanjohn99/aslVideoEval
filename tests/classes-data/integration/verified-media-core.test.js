import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {CHUNK_BYTES,DIGEST_ALG,hashChunk,computeContentFingerprint} from '../../../shared/media-fingerprint.js';
import {fingerprintVerifiedParts,readVerifiedAttachment,completeVerifiedMultipart} from '../../../cloudflare/media-verification.js';
import {canonicalResolutionStatements} from '../../../cloudflare/media-canonical-resolution.js';

test('single PUT and verified multipart use the same fixed-size fingerprint',async()=>{
  const bytes=new Uint8Array(CHUNK_BYTES+1);
  bytes[0]=7;bytes[CHUNK_BYTES]=9;
  const partHashes=await Promise.all([hashChunk(bytes.subarray(0,CHUNK_BYTES)),hashChunk(bytes.subarray(CHUNK_BYTES))]);
  const parts=partHashes.map((hash,i)=>({part_number:i+1,size:i?1:CHUNK_BYTES,etag:'etag'+i,verified_sha256:hash,verified_at:1}));
  const manifest={version:1,part_size:CHUNK_BYTES,total_size:bytes.length,sha256_parts:partHashes};
  const streamed=new ReadableStream({start(c){c.enqueue(bytes.subarray(0,17));c.enqueue(bytes.subarray(17));c.close();}});
  const result=await readVerifiedAttachment(streamed,bytes.length,50*1024*1024);
  const expected=await computeContentFingerprint({totalBytes:bytes.length,partHashes});
  assert.equal(result.digest,expected);
  assert.deepEqual(await fingerprintVerifiedParts(bytes.length,parts,manifest),{digestAlg:DIGEST_ALG,digest:expected,size:bytes.length});
  assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()),bytes);
  for(const patch of [{verified_at:null},{size:CHUNK_BYTES-1},{verified_sha256:'a'.repeat(64)},{part_number:2},{etag:''}]){
    await assert.rejects(fingerprintVerifiedParts(bytes.length,[{...parts[0],...patch},parts[1]],manifest),TypeError);
  }
});

test('single PUT rejects short or oversized actual bytes',async()=>{
  for(const [actual,declared] of [[2,1],[1,2]]) {
    await assert.rejects(readVerifiedAttachment(new Blob([new Uint8Array(actual)]).stream(),declared,10),TypeError);
  }
  await assert.rejects(readVerifiedAttachment(new Blob(['x']).stream(),11,10),TypeError);
});

function fixture(t){
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  sqlite.exec('PRAGMA foreign_keys=ON');
  sqlite.exec(readFileSync(new URL('../../../migrations-personal/0127_class_blobs.sql',import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('../../../migrations-personal/0129_class_blob_assets.sql',import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('../../../migrations-personal/9999_zzzzzzzzzzzzzzzzzzzzzzzzz_media_temporary_deletions.sql',import.meta.url),'utf8'));
  sqlite.exec("CREATE TABLE intents(id TEXT PRIMARY KEY,owner TEXT NOT NULL,state TEXT NOT NULL); CREATE TABLE logical_assets(id TEXT PRIMARY KEY,owner TEXT NOT NULL,filename TEXT NOT NULL,mime TEXT NOT NULL,media_object_id TEXT NOT NULL REFERENCES media_objects(id));");
  const db={prepare(sql){return {bind(...args){return {sql,args};}}}};
  const batch=statements=>{
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      for(const {sql,args} of statements)sqlite.prepare(sql).run(...args);
      sqlite.exec('COMMIT');
    }catch(e){sqlite.exec('ROLLBACK');throw e;}
  };
  const add=(id,owner)=>sqlite.prepare("INSERT INTO intents VALUES(?,?,'pending')").run(id,owner);
  const generation=(n,size=1)=>({id:'object-'+n,key:'objects/00000000-0000-4000-8000-'+String(n).padStart(12,'0'),digestAlg:DIGEST_ALG,digest:'a'.repeat(64),size,now:123});
  const resolve=(g,intent,owner,logicalId,filename,mime)=>batch(canonicalResolutionStatements(db,g,{
    authority:{sql:"EXISTS(SELECT 1 FROM intents WHERE id=? AND owner=? AND state='pending')",args:[intent,owner]},
    attach:({stmt,canonical,guard})=>[stmt("INSERT INTO logical_assets(id,owner,filename,mime,media_object_id) SELECT ?,?,?,?,("+
      canonical.sql+") WHERE "+guard.sql+" AND EXISTS("+canonical.sql+")",
      logicalId,owner,filename,mime,...canonical.args,...guard.args,...canonical.args)],
    attached:canonical=>({sql:"EXISTS(SELECT 1 FROM logical_assets WHERE id=? AND owner=? AND media_object_id=("+canonical.sql+"))",args:[logicalId,owner,...canonical.args]}),
    finish:({stmt,guard})=>[stmt("UPDATE intents SET state='complete' WHERE id=? AND "+guard.sql,intent,...guard.args)]
  }));
  return {sqlite,add,generation,resolve};
}

test('identical verified generations share physical bytes but not logical headers or ownership',t=>{
  const {sqlite,add,generation,resolve}=fixture(t);
  add('first','a');add('second','b');
  const g1=generation(1),g2=generation(2);
  resolve(g1,'first','a','asset-a','one.mp4','video/mp4');
  sqlite.prepare("UPDATE media_objects SET unreferenced_at=99").run();
  resolve(g2,'second','b','asset-b','two.webm','video/webm');
  const objects=sqlite.prepare('SELECT id,object_key,unreferenced_at FROM media_objects').all();
  assert.deepEqual(objects.map(r=>[r.id,r.object_key,r.unreferenced_at]),[[g1.id,g1.key,null]]);
  assert.deepEqual(sqlite.prepare('SELECT * FROM logical_assets ORDER BY id').all().map(r=>[r.owner,r.filename,r.mime,r.media_object_id]),[
    ['a','one.mp4','video/mp4',g1.id],['b','two.webm','video/webm',g1.id]]);
  assert.deepEqual(sqlite.prepare('SELECT object_key FROM media_temporary_deletions').all().map(r=>r.object_key),[g2.key]);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM intents WHERE state='complete'").get().n,2);
  // Replaying a completed intent cannot create a second logical record.
  resolve(g2,'second','b','asset-b','two.webm','video/webm');
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM logical_assets').get().n,2);
  // A redundant generation remains fenced even when its bytes are deleted.
  sqlite.prepare('UPDATE media_temporary_deletions SET deleted_at=124').run();
  add('replay','b');
  resolve(g2,'replay','b','asset-replay','three.webm','video/webm');
  assert.equal(sqlite.prepare("SELECT state FROM intents WHERE id='replay'").get().state,'pending');
});

test('stale owner/session authority makes no changes and a logical conflict rolls back',t=>{
  const {sqlite,add,generation,resolve}=fixture(t);
  add('first','a');
  resolve(generation(1),'first','b','asset-a','one','video/mp4');
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM media_objects').get().n,0);
  resolve(generation(1),'first','a','asset-a','one','video/mp4');
  add('second','b');
  const g2={...generation(2),digest:'b'.repeat(64)};
  assert.throws(()=>resolve(g2,'second','b','asset-a','two','video/mp4'));
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM media_objects').get().n,1);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM media_temporary_deletions').get().n,0);
  assert.equal(sqlite.prepare("SELECT state FROM intents WHERE id='second'").get().state,'pending');
  resolve(g2,'second','b','asset-b','two','video/mp4');
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM media_objects').get().n,2);
});

test('a deleting generation does not block a new ready object and size mismatch fails closed',t=>{
  const {sqlite,add,generation,resolve}=fixture(t);
  add('first','a');add('second','b');add('third','c');
  resolve(generation(1),'first','a','asset-a','one','video/mp4');
  sqlite.prepare("UPDATE media_objects SET state='deleting'").run();
  resolve(generation(2),'second','b','asset-b','two','video/mp4');
  resolve(generation(3,2),'third','c','asset-c','three','video/mp4');
  assert.equal(sqlite.prepare("SELECT id FROM media_objects WHERE state='ready'").get().id,'object-2');
  assert.equal(sqlite.prepare("SELECT state FROM intents WHERE id='third'").get().state,'pending');
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM media_temporary_deletions').get().n,0);
});

test('multipart completion retries recover only the exact server-owned generation',async()=>{
  const digest=await hashChunk(new Uint8Array([3]));
  const parts=[{part_number:1,size:1,etag:'verified-etag',verified_sha256:digest,verified_at:1}];
  const manifest={version:1,part_size:CHUNK_BYTES,total_size:1,sha256_parts:[digest]};
  const upload={id:'upload-1',object_key:'objects/generation-1',multipart_id:'multipart-1',size:1};
  const object={key:upload.object_key,size:1,customMetadata:{uploadId:upload.id}};
  let completes=0,heads=0;
  const bucket={resumeMultipartUpload(key,id){
    assert.equal(key,upload.object_key);assert.equal(id,upload.multipart_id);
    return {async complete(snapshot){
      assert.deepEqual(snapshot,[{partNumber:1,etag:'verified-etag'}]);
      if (++completes===1)return object;
      throw new Error('multipart already completed');
    }};
  },async head(key){assert.equal(key,upload.object_key);heads++;return object;}};
  const first=await completeVerifiedMultipart(bucket,upload,parts,manifest);
  assert.equal(heads,0);
  assert.deepEqual(await completeVerifiedMultipart(bucket,upload,parts,manifest),first);
  assert.equal(heads,1);
  bucket.head=async()=>({...object,customMetadata:{uploadId:'other'}});
  await assert.rejects(completeVerifiedMultipart(bucket,upload,parts,manifest),/already completed/);
  bucket.head=async()=>({...object,size:2});
  await assert.rejects(completeVerifiedMultipart(bucket,upload,parts,manifest),/already completed/);
});
