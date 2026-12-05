import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';

const migration=await readFile(new URL('../migrations-personal/0124_teacher_workspace_versioning.sql',import.meta.url),'utf8');
const sql=migration.replace(/--[^\n]*/g,'').replace(/\n/g,' ');
const payloadDDL=`CREATE TABLE teacher_workspaces (
  teacher_id TEXT NOT NULL, part_number INTEGER NOT NULL, total_parts INTEGER NOT NULL,
  revision INTEGER NOT NULL, compressed_data BLOB NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY(teacher_id,part_number))`;
async function fixture(t){
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,
    script:'export default {async fetch(){return new Response("ok");}}',
    compatibilityDate:'2026-11-05',cf:false,host:'127.0.0.1',d1Databases:['DB']}));
  t.after(()=>mf.dispose());
  return mf.getD1Database('DB');
}
const hash='a'.repeat(64);
function save(db,{teacher='teacher',id='save-1',base=0,parts=["X'0102'"],fail=false}={}){
  const next=base+1;
  return db.batch([
    db.prepare('INSERT INTO teacher_workspace_heads VALUES(?,0,0,1) ON CONFLICT(teacher_id) DO NOTHING').bind(teacher),
    db.prepare('INSERT INTO teacher_workspace_saves VALUES(?,?,?,?,?,1)').bind(teacher,id,hash,base,next),
    db.prepare('DELETE FROM teacher_workspaces WHERE teacher_id=?').bind(teacher),
    ...parts.map((blob,i)=>db.prepare(`INSERT INTO teacher_workspaces VALUES(?,?,?,?,${blob},1)`).bind(teacher,i,parts.length,next)),
    db.prepare('UPDATE teacher_workspace_heads SET revision=?,total_parts=?,updated_at=1 WHERE teacher_id=?').bind(next,parts.length,teacher),
    ...(fail?[db.prepare('INSERT INTO teacher_workspace_saves VALUES(?,?,?,?,?,1)').bind(teacher,'bad',hash,99,100)]:[])
  ]);
}

test('fresh migration supports full replacement, stale-save rollback, retry receipts and teacher isolation',async t=>{
  const db=await fixture(t);await db.exec(sql);
  await save(db,{parts:["X'0102'","X'0304'"]});
  await save(db,{teacher:'other'});
  await save(db,{id:'save-2',base:1,parts:["X'0506'"]});
  assert.deepEqual((await db.prepare('SELECT part_number,total_parts,revision,hex(compressed_data) AS bytes FROM teacher_workspaces WHERE teacher_id=?').bind('teacher').all()).results,
    [{part_number:0,total_parts:1,revision:2,bytes:'0506'}]);
  await assert.rejects(save(db,{id:'stale',base:1}),/WORKSPACE_CHANGED/);
  assert.equal(await db.prepare("SELECT revision FROM teacher_workspace_heads WHERE teacher_id='teacher'").first('revision'),2);
  assert.equal(await db.prepare("SELECT hex(compressed_data) AS bytes FROM teacher_workspaces WHERE teacher_id='teacher'").first('bytes'),'0506');
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM teacher_workspace_saves WHERE save_id='stale'").first('n'),0);
  assert.equal(await db.prepare("SELECT revision FROM teacher_workspace_heads WHERE teacher_id='other'").first('revision'),1);
  // A lost-response retry reads the original receipt even after another save.
  assert.deepEqual(await db.prepare("SELECT request_hash,revision FROM teacher_workspace_saves WHERE teacher_id='teacher' AND save_id='save-1'").first(),{request_hash:hash,revision:1});
  await assert.rejects(save(db,{id:'save-1',base:2}),/UNIQUE constraint/);
  assert.equal(await db.prepare("SELECT revision FROM teacher_workspace_heads WHERE teacher_id='teacher'").first('revision'),2);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
});

test('later statement failure rolls back receipt, parts and head, including first-save initialization',async t=>{
  const db=await fixture(t);await db.exec(sql);
  await assert.rejects(save(db,{fail:true}),/WORKSPACE_CHANGED/);
  for(const table of ['teacher_workspaces','teacher_workspace_heads','teacher_workspace_saves'])
    assert.equal(await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first('n'),0);
  await save(db);
  await assert.rejects(save(db,{id:'save-2',base:1,parts:["X'ffff'"],fail:true}),/WORKSPACE_CHANGED/);
  assert.equal(await db.prepare('SELECT revision FROM teacher_workspace_heads').first('revision'),1);
  assert.equal(await db.prepare('SELECT hex(compressed_data) AS bytes FROM teacher_workspaces').first('bytes'),'0102');
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM teacher_workspace_saves').first('n'),1);
});

test('migration backfills existing multipart workspace without changing payload bytes',async t=>{
  const db=await fixture(t);await db.exec(payloadDDL.replace(/\n/g,' '));
  await db.exec("INSERT INTO teacher_workspaces VALUES('teacher',0,2,12,X'0102',10),('teacher',1,2,12,X'0304',10)");
  await db.exec(sql);
  assert.deepEqual(await db.prepare('SELECT * FROM teacher_workspace_heads').first(),{teacher_id:'teacher',revision:12,total_parts:2,updated_at:10});
  assert.deepEqual((await db.prepare('SELECT hex(compressed_data) AS bytes FROM teacher_workspaces ORDER BY part_number').all()).results,[{bytes:'0102'},{bytes:'0304'}]);
  await save(db,{base:12});
  assert.equal(await db.prepare('SELECT revision FROM teacher_workspace_heads').first('revision'),13);
});

test('migration rejects incomplete existing workspace instead of backfilling a misleading head',async t=>{
  const db=await fixture(t);await db.exec(payloadDDL.replace(/\n/g,' '));
  await db.exec("INSERT INTO teacher_workspaces VALUES('teacher',0,2,12,X'0102',10)");
  await assert.rejects(db.exec(sql),/CHECK constraint/);
  assert.equal(await db.prepare('SELECT hex(compressed_data) AS bytes FROM teacher_workspaces').first('bytes'),'0102');
});
