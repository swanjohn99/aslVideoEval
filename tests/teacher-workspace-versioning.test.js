import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {loadTeacherWorkspace,saveTeacherWorkspace} from '../cloudflare/teacher-workspaces.js';

const names=['0124_teacher_workspace_versioning.sql','0125_simplify_teacher_workspace_versioning.sql'];
const migrations=await Promise.all(names.map(name=>readFile(new URL('../migrations-personal/'+name,import.meta.url),'utf8')));
const compact=sql=>sql.replace(/--[^\n]*/g,'').replace(/\n/g,' ');
// Mirror the active/inactive schema already applied directly to staging.
// A deployment migration and its staging ledger entry are separate work.
async function installActiveSchema(db){
  await db.exec(compact(`
    DROP TRIGGER teacher_workspaces_first_revision;
    DROP TRIGGER teacher_workspaces_next_revision;
    ALTER TABLE teacher_workspaces RENAME TO teacher_workspaces_previous;
    CREATE TABLE teacher_workspaces (
      teacher_id TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
      part_number INTEGER NOT NULL, total_parts INTEGER NOT NULL, revision INTEGER NOT NULL,
      compressed_data BLOB NOT NULL, updated_at INTEGER NOT NULL, last_save_id TEXT,
      PRIMARY KEY(teacher_id,active,part_number)
    );
    INSERT INTO teacher_workspaces(teacher_id,active,part_number,total_parts,revision,compressed_data,updated_at,last_save_id)
      SELECT teacher_id,1,part_number,total_parts,revision,compressed_data,updated_at,last_save_id FROM teacher_workspaces_previous;
    DROP TABLE teacher_workspaces_previous;
    CREATE TRIGGER teacher_workspaces_first_revision BEFORE INSERT ON teacher_workspaces
    WHEN NEW.part_number=0 AND NOT EXISTS(SELECT 1 FROM teacher_workspaces WHERE teacher_id=NEW.teacher_id AND active=NEW.active AND part_number=0) AND NEW.revision<>1
    BEGIN SELECT RAISE(ABORT,'WORKSPACE_CHANGED'); END;
    CREATE TRIGGER teacher_workspaces_next_revision BEFORE UPDATE ON teacher_workspaces
    WHEN OLD.part_number=0 AND (NEW.revision<>OLD.revision+1 OR NEW.last_save_id=OLD.last_save_id)
    BEGIN SELECT RAISE(ABORT,'WORKSPACE_CHANGED'); END;
  `));
}
async function fixture(t,{simplified=true}={}){
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,
    script:'export default {async fetch(){return new Response("ok");}}',
    compatibilityDate:'2026-11-05',cf:false,host:'127.0.0.1',d1Databases:['DB']}));
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('DB');
  await db.exec(compact(migrations[0]));
  if(simplified){await db.exec(compact(migrations[1]));await installActiveSchema(db);}
  return db;
}
const bytes=(...values)=>new Uint8Array(values);
const request=(base_revision,save_id,...parts)=>({base_revision,save_id,parts:parts.length?parts:[bytes(1,2)]});

test('single-table saves replace all parts, remove surplus and isolate teachers',async t=>{
  const db=await fixture(t);
  assert.deepEqual(await loadTeacherWorkspace(db,'teacher',1),{revision:0,last_save_id:null,updated_at:null,parts:[]});
  await saveTeacherWorkspace(db,'teacher',1,request(0,'first',bytes(1,2),bytes(3,4)),10);
  await saveTeacherWorkspace(db,'other',1,request(0,'first'),10);
  await saveTeacherWorkspace(db,'teacher',1,request(1,'second',bytes(5,6)),20);
  assert.deepEqual(await loadTeacherWorkspace(db,'teacher',1),{revision:2,last_save_id:'second',updated_at:20,parts:[bytes(5,6)]});
  assert.equal((await loadTeacherWorkspace(db,'other',1)).revision,1);
  const tables=(await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'teacher_workspace%'").all()).results.map(x=>x.name);
  assert.deepEqual(tables,['teacher_workspaces']);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
});

test('only one concurrent first save or same-base replacement wins',async t=>{
  const db=await fixture(t);
  for(const base of [0,1]){
    const outcomes=await Promise.allSettled([
      saveTeacherWorkspace(db,'teacher',1,request(base,'a'+base,bytes(10))),
      saveTeacherWorkspace(db,'teacher',1,request(base,'b'+base,bytes(20)))
    ]);
    assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(outcomes.find(x=>x.status==='rejected').reason.code,'WORKSPACE_CHANGED');
    assert.equal((await loadTeacherWorkspace(db,'teacher',1)).revision,base+1);
  }
});

test('latest frozen retry succeeds; older retries conflict and never overwrite newer work',async t=>{
  const db=await fixture(t),first=request(0,'first',bytes(1,2));
  await saveTeacherWorkspace(db,'teacher',1,first,10);
  assert.deepEqual(await saveTeacherWorkspace(db,'teacher',1,first,99),{revision:1,save_id:'first'});
  assert.equal((await loadTeacherWorkspace(db,'teacher',1)).updated_at,10);
  await saveTeacherWorkspace(db,'teacher',1,request(1,'second',bytes(9)),20);
  await assert.rejects(saveTeacherWorkspace(db,'teacher',1,first),{code:'WORKSPACE_CHANGED'});
  assert.deepEqual((await loadTeacherWorkspace(db,'teacher',1)).parts,[bytes(9)]);
});

test('ambiguous successful response resolves using latest save ID without another write',async t=>{
  const db=await fixture(t);
  const uncertain={prepare:sql=>db.prepare(sql),batch:async statements=>{
    await db.batch(statements);throw new Error('response lost');
  }};
  assert.deepEqual(await saveTeacherWorkspace(uncertain,'teacher',1,request(0,'first')),{revision:1,save_id:'first'});
  assert.equal((await loadTeacherWorkspace(db,'teacher',1)).revision,1);
});

test('failure after part replacement rolls back all changes, including first save',async t=>{
  const db=await fixture(t);
  const broken={prepare:sql=>db.prepare(sql),batch:statements=>db.batch([...statements,
    db.prepare("UPDATE teacher_workspaces SET revision=99 WHERE teacher_id='teacher' AND active=1 AND part_number=0")
  ])};
  await assert.rejects(saveTeacherWorkspace(broken,'teacher',1,request(0,'first',bytes(8))),{code:'WORKSPACE_CHANGED'});
  assert.equal((await loadTeacherWorkspace(db,'teacher',1)).revision,0);
  await saveTeacherWorkspace(db,'teacher',1,request(0,'first',bytes(1),bytes(2)));
  await assert.rejects(saveTeacherWorkspace(broken,'teacher',1,request(1,'second',bytes(8))),{code:'WORKSPACE_CHANGED'});
  assert.deepEqual((await loadTeacherWorkspace(db,'teacher',1)).parts,[bytes(1),bytes(2)]);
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
  await installActiveSchema(db);
  assert.deepEqual(await loadTeacherWorkspace(db,'teacher',1),{revision:2,last_save_id:'latest',updated_at:20,parts:[bytes(1,2)]});
  await saveTeacherWorkspace(db,'teacher',1,request(2,'next'));
  assert.equal((await loadTeacherWorkspace(db,'teacher',1)).revision,3);
});

test('invalid saves are rejected before any writes and incomplete data is not returned',async t=>{
  const db=await fixture(t);
  await assert.rejects(saveTeacherWorkspace(db,'teacher',1,request(-1,'bad')),TypeError);
  await assert.rejects(saveTeacherWorkspace(db,'teacher',1,{base_revision:0,save_id:'bad',parts:[]}),TypeError);
  assert.equal((await loadTeacherWorkspace(db,'teacher',1)).revision,0);
  await saveTeacherWorkspace(db,'teacher',1,request(0,'first',bytes(1),bytes(2)));
  await db.exec("DELETE FROM teacher_workspaces WHERE active=1 AND part_number=1");
  await assert.rejects(loadTeacherWorkspace(db,'teacher',1),/Incomplete saved workspace/);
});

test('ordinary saves need no separate read, head update or receipt insertion',async t=>{
  const db=await fixture(t),queries=[];
  const measured={prepare:sql=>{queries.push(sql);return db.prepare(sql);},batch:statements=>db.batch(statements)};
  await saveTeacherWorkspace(measured,'teacher',1,request(0,'first'));
  assert.equal(queries.length,2);
  assert.ok(queries[0].includes('ON CONFLICT'));
  assert.ok(queries[1].startsWith('DELETE'));
  assert.ok(queries.every(sql=>!sql.includes('SELECT')&&!sql.includes('teacher_workspace_heads')&&!sql.includes('teacher_workspace_saves')));
});

test('active and inactive workspaces have independent revisions, parts, and retry IDs',async t=>{
  const db=await fixture(t);
  assert.equal((await loadTeacherWorkspace(db,'teacher',0)).revision,0);
  const archive=request(0,'same-id',bytes(7),bytes(8),bytes(9));
  await saveTeacherWorkspace(db,'teacher',0,archive,10);
  await saveTeacherWorkspace(db,'teacher',1,request(0,'same-id',bytes(1),bytes(2)),20);
  await saveTeacherWorkspace(db,'teacher',1,request(1,'active-next',bytes(3)),30);
  assert.deepEqual(await loadTeacherWorkspace(db,'teacher',0),{revision:1,last_save_id:'same-id',updated_at:10,parts:[bytes(7),bytes(8),bytes(9)]});
  assert.deepEqual(await loadTeacherWorkspace(db,'teacher',1),{revision:2,last_save_id:'active-next',updated_at:30,parts:[bytes(3)]});
  assert.deepEqual(await saveTeacherWorkspace(db,'teacher',0,archive,99),{revision:1,save_id:'same-id'});
  await assert.rejects(saveTeacherWorkspace(db,'teacher',1,request(0,'same-id')), {code:'WORKSPACE_CHANGED'});
  await saveTeacherWorkspace(db,'teacher',0,request(1,'archive-next',bytes(4)),40);
  assert.deepEqual((await loadTeacherWorkspace(db,'teacher',1)).parts,[bytes(3)]);
  assert.deepEqual((await loadTeacherWorkspace(db,'teacher',0)).parts,[bytes(4)]);
});

test('workspace active flag is required and must be the integer 0 or 1',async t=>{
  const db=await fixture(t);
  for(const active of [undefined,null,true,false,'1','0',-1,2]){
    await assert.rejects(loadTeacherWorkspace(db,'teacher',active),TypeError);
    await assert.rejects(saveTeacherWorkspace(db,'teacher',active,request(0,'invalid')),TypeError);
  }
  assert.equal((await db.prepare('SELECT count(*) AS count FROM teacher_workspaces').first()).count,0);
});
