import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {loadTeacherWorkspace,saveTeacherWorkspace} from '../cloudflare/teacher-workspaces.js';

const names=['0124_teacher_workspace_versioning.sql','0125_simplify_teacher_workspace_versioning.sql'];
const migrations=await Promise.all(names.map(name=>readFile(new URL('../migrations-personal/'+name,import.meta.url),'utf8')));
const compact=sql=>sql.replace(/--[^\n]*/g,'').replace(/\n/g,' ');
async function fixture(t,{simplified=true}={}){
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,
    script:'export default {async fetch(){return new Response("ok");}}',
    compatibilityDate:'2026-11-05',cf:false,host:'127.0.0.1',d1Databases:['DB']}));
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('DB');
  await db.exec(compact(migrations[0]));
  if(simplified)await db.exec(compact(migrations[1]));
  return db;
}
const bytes=(...values)=>new Uint8Array(values);
const request=(base_revision,save_id,...parts)=>({base_revision,save_id,parts:parts.length?parts:[bytes(1,2)]});

test('single-table saves replace all parts, remove surplus and isolate teachers',async t=>{
  const db=await fixture(t);
  assert.deepEqual(await loadTeacherWorkspace(db,'teacher'),{revision:0,last_save_id:null,updated_at:null,parts:[]});
  await saveTeacherWorkspace(db,'teacher',request(0,'first',bytes(1,2),bytes(3,4)),10);
  await saveTeacherWorkspace(db,'other',request(0,'first'),10);
  await saveTeacherWorkspace(db,'teacher',request(1,'second',bytes(5,6)),20);
  assert.deepEqual(await loadTeacherWorkspace(db,'teacher'),{revision:2,last_save_id:'second',updated_at:20,parts:[bytes(5,6)]});
  assert.equal((await loadTeacherWorkspace(db,'other')).revision,1);
  const tables=(await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'teacher_workspace%'").all()).results.map(x=>x.name);
  assert.deepEqual(tables,['teacher_workspaces']);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
});

test('only one concurrent first save or same-base replacement wins',async t=>{
  const db=await fixture(t);
  for(const base of [0,1]){
    const outcomes=await Promise.allSettled([
      saveTeacherWorkspace(db,'teacher',request(base,'a'+base,bytes(10))),
      saveTeacherWorkspace(db,'teacher',request(base,'b'+base,bytes(20)))
    ]);
    assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(outcomes.find(x=>x.status==='rejected').reason.code,'WORKSPACE_CHANGED');
    assert.equal((await loadTeacherWorkspace(db,'teacher')).revision,base+1);
  }
});

test('latest frozen retry succeeds; older retries conflict and never overwrite newer work',async t=>{
  const db=await fixture(t),first=request(0,'first',bytes(1,2));
  await saveTeacherWorkspace(db,'teacher',first,10);
  assert.deepEqual(await saveTeacherWorkspace(db,'teacher',first,99),{revision:1,save_id:'first'});
  assert.equal((await loadTeacherWorkspace(db,'teacher')).updated_at,10);
  await saveTeacherWorkspace(db,'teacher',request(1,'second',bytes(9)),20);
  await assert.rejects(saveTeacherWorkspace(db,'teacher',first),{code:'WORKSPACE_CHANGED'});
  assert.deepEqual((await loadTeacherWorkspace(db,'teacher')).parts,[bytes(9)]);
});

test('ambiguous successful response resolves using latest save ID without another write',async t=>{
  const db=await fixture(t);
  const uncertain={prepare:sql=>db.prepare(sql),batch:async statements=>{
    await db.batch(statements);throw new Error('response lost');
  }};
  assert.deepEqual(await saveTeacherWorkspace(uncertain,'teacher',request(0,'first')),{revision:1,save_id:'first'});
  assert.equal((await loadTeacherWorkspace(db,'teacher')).revision,1);
});

test('failure after part replacement rolls back all changes, including first save',async t=>{
  const db=await fixture(t);
  const broken={prepare:sql=>db.prepare(sql),batch:statements=>db.batch([...statements,
    db.prepare("UPDATE teacher_workspaces SET revision=99 WHERE teacher_id='teacher' AND part_number=0")
  ])};
  await assert.rejects(saveTeacherWorkspace(broken,'teacher',request(0,'first',bytes(8))),{code:'WORKSPACE_CHANGED'});
  assert.equal((await loadTeacherWorkspace(db,'teacher')).revision,0);
  await saveTeacherWorkspace(db,'teacher',request(0,'first',bytes(1),bytes(2)));
  await assert.rejects(saveTeacherWorkspace(broken,'teacher',request(1,'second',bytes(8))),{code:'WORKSPACE_CHANGED'});
  assert.deepEqual((await loadTeacherWorkspace(db,'teacher')).parts,[bytes(1),bytes(2)]);
});

test('follow-up migration preserves payload and transfers only the current save ID',async t=>{
  const db=await fixture(t,{simplified:false});
  await db.exec("INSERT INTO teacher_workspace_heads VALUES('teacher',2,1,20)");
  await db.exec("INSERT INTO teacher_workspaces VALUES('teacher',0,1,2,X'0102',20)");
  // Insert historical receipt fixtures before installing the old insert guard.
  await db.exec('DROP TRIGGER teacher_workspace_saves_revision_guard');
  await db.prepare('INSERT INTO teacher_workspace_saves VALUES(?,?,?,?,?,?)').bind('teacher','old','a'.repeat(64),0,1,10).run();
  await db.prepare('INSERT INTO teacher_workspace_saves VALUES(?,?,?,?,?,?)').bind('teacher','latest','b'.repeat(64),1,2,20).run();
  // Restore the historical guard, as on the deployed database.
  const trigger=migrations[0].slice(migrations[0].indexOf('CREATE TRIGGER'));
  await db.exec(compact(trigger));
  await db.exec(compact(migrations[1]));
  assert.deepEqual(await loadTeacherWorkspace(db,'teacher'),{revision:2,last_save_id:'latest',updated_at:20,parts:[bytes(1,2)]});
  await saveTeacherWorkspace(db,'teacher',request(2,'next'));
  assert.equal((await loadTeacherWorkspace(db,'teacher')).revision,3);
});

test('invalid saves are rejected before any writes and incomplete data is not returned',async t=>{
  const db=await fixture(t);
  await assert.rejects(saveTeacherWorkspace(db,'teacher',request(-1,'bad')),TypeError);
  await assert.rejects(saveTeacherWorkspace(db,'teacher',{base_revision:0,save_id:'bad',parts:[]}),TypeError);
  assert.equal((await loadTeacherWorkspace(db,'teacher')).revision,0);
  await saveTeacherWorkspace(db,'teacher',request(0,'first',bytes(1),bytes(2)));
  await db.exec("DELETE FROM teacher_workspaces WHERE part_number=1");
  await assert.rejects(loadTeacherWorkspace(db,'teacher'),/Incomplete saved workspace/);
});

test('ordinary saves need no separate read, head update or receipt insertion',async t=>{
  const db=await fixture(t),queries=[];
  const measured={prepare:sql=>{queries.push(sql);return db.prepare(sql);},batch:statements=>db.batch(statements)};
  await saveTeacherWorkspace(measured,'teacher',request(0,'first'));
  assert.equal(queries.length,2);
  assert.ok(queries[0].includes('ON CONFLICT'));
  assert.ok(queries[1].startsWith('DELETE'));
  assert.ok(queries.every(sql=>!sql.includes('SELECT')&&!sql.includes('teacher_workspace_heads')&&!sql.includes('teacher_workspace_saves')));
});
