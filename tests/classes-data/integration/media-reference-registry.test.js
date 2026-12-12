import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {syncMediaReferences,referenceUpdateParams} from '../../../cloudflare/media-references.js';

test('reference signature, revision, authorization, rollback and deletion share one statement',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  for(const file of ['0127_class_blobs.sql','0129_class_blob_assets.sql','0130_response_and_comment_blobs.sql'])
    db.exec(readFileSync(new URL('../../../migrations-personal/'+file,import.meta.url),'utf8'));
  db.exec("CREATE TABLE assets(id TEXT PRIMARY KEY,owner_id TEXT); CREATE TABLE rich_text_attachments(id TEXT PRIMARY KEY,owner_id TEXT); INSERT INTO assets VALUES('a','s'),('b','s'),('foreign','other')");
  const first=await syncMediaReferences(['a']);
  db.prepare("INSERT INTO assignment_response_blobs(assignment_id,student_id,class_id,assignment_version,started_at,student_revision,updated_at,asset_set_signature,asset_set_pending_ids) VALUES('x','s','c','v',1,1,1,?,?)").run(first.signature,first.json);
  const rows=()=>db.prepare("SELECT asset_id FROM media_references WHERE source_type='assignment_response' ORDER BY asset_id").all().map(r=>r.asset_id);
  const save=(refs,rev)=>db.prepare("UPDATE assignment_response_blobs SET student_revision=student_revision+1,asset_set_signature=?,asset_set_pending_ids=CASE WHEN asset_set_signature IS NOT ? THEN ? ELSE NULL END WHERE assignment_id='x' AND student_id='s' AND student_revision=?").run(...referenceUpdateParams(refs),rev);
  assert.deepEqual(rows(),['a']);
  db.exec("CREATE TRIGGER no_insert BEFORE INSERT ON media_references BEGIN SELECT RAISE(ABORT,'unexpected insert'); END; CREATE TRIGGER no_delete BEFORE DELETE ON media_references BEGIN SELECT RAISE(ABORT,'unexpected delete'); END");
  assert.equal(save(first,1).changes,1);
  const changed=await syncMediaReferences(['b']);
  assert.equal(save(changed,1).changes,0);
  assert.throws(()=>save(changed,2),/unexpected/);
  assert.deepEqual(rows(),['a']);
  assert.equal(db.prepare("SELECT student_revision FROM assignment_response_blobs").get().student_revision,2);
  db.exec("DROP TRIGGER no_insert; DROP TRIGGER no_delete");
  const unowned=await syncMediaReferences(['b','foreign']);
  save(unowned,2);
  assert.deepEqual(rows(),['b']);
  assert.equal(db.prepare("SELECT asset_set_signature FROM assignment_response_blobs").get().asset_set_signature,null);
  db.exec("DELETE FROM assignment_response_blobs WHERE assignment_id='x'");
  assert.deepEqual(rows(),[]);
});
test('ready generations are unique, deleting generations do not block replacement',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(readFileSync(new URL('../../../migrations-personal/0127_class_blobs.sql',import.meta.url),'utf8'));
  db.exec(readFileSync(new URL('../../../migrations-personal/0129_class_blob_assets.sql',import.meta.url),'utf8'));
  const insert=db.prepare("INSERT INTO media_objects(id,digest_alg,digest,size,object_key,state,created_at,updated_at) VALUES(?,'sha256-chunks-10m-v1',?,1,?,?,1,1)");
  const digest='a'.repeat(64);
  insert.run('a',digest,'objects/a','ready');
  assert.throws(()=>insert.run('b',digest,'objects/b','ready'));
  db.exec("UPDATE media_objects SET state='deleting' WHERE id='a'");
  insert.run('b',digest,'objects/b','ready');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM media_objects WHERE state='ready'").get().n,1);
});
