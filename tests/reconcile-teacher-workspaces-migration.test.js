import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {MIGRATION_NAME,reconcileTeacherWorkspacesActiveMigration} from '../scripts/reconcile-teacher-workspaces-migration.mjs';
import {loadTeacherWorkspace,loadTeacherWorkspaceRevisions,saveTeacherWorkspace} from '../cloudflare/teacher-workspaces.js';

const m0124=await readFile(new URL('../migrations-personal/0124_teacher_workspace_versioning.sql',import.meta.url),'utf8');
const m0125=await readFile(new URL('../migrations-personal/0125_simplify_teacher_workspace_versioning.sql',import.meta.url),'utf8');
const m0126=await readFile(new URL('../migrations-personal/0126_teacher_workspaces_active.sql',import.meta.url),'utf8');

function sqliteD1(db){
  const makeStatement=(sql,params=[])=>({
    bind:(...next)=>makeStatement(sql,next),
    all:async()=>({results:db.prepare(sql).all(...params)}),
    first:async()=>db.prepare(sql).get(...params)??null,
    run:async()=>db.prepare(sql).run(...params),
    _sql:sql,_params:params
  });
  return {
    prepare:sql=>makeStatement(sql),
    batch:async statements=>{
      db.exec('BEGIN IMMEDIATE');
      try{
        const out=[];
        for(const s of statements){
          if(/^\s*SELECT/i.test(s._sql))out.push({results:db.prepare(s._sql).all(...s._params)});
          else out.push(db.prepare(s._sql).run(...s._params));
        }
        db.exec('COMMIT');
        return out;
      }catch(e){db.exec('ROLLBACK');throw e;}
    }
  };
}
const executor=db=>async sql=>/^\s*(SELECT|PRAGMA)/i.test(sql)?db.prepare(sql).all():(db.exec(sql),[]);

test('0124 -> 0125 -> 0126 upgrades cleanly, preserves active payloads, and enforces scoped triggers',async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec(m0124);
  db.exec("INSERT INTO teacher_workspace_heads VALUES('t1',1,1,100)");
  db.exec("INSERT INTO teacher_workspaces VALUES('t1',0,1,1,X'1f8b0800',100)");
  db.exec('DROP TRIGGER teacher_workspace_saves_revision_guard');
  db.exec("INSERT INTO teacher_workspace_saves VALUES('t1','save-1','"+'a'.repeat(64)+"',0,1,100)");
  db.exec(m0124.slice(m0124.indexOf('CREATE TRIGGER')));
  db.exec(m0125);
  db.exec(m0126);

  const d1=sqliteD1(db);
  const loaded=await loadTeacherWorkspace(d1,'t1',1);
  assert.equal(loaded.revision,1);
  assert.equal(loaded.last_save_id,'save-1');
  assert.deepEqual(loaded.parts,[new Uint8Array([0x1f,0x8b,0x08,0x00])]);
  assert.equal((await loadTeacherWorkspace(d1,'t1',0)).revision,0);

  // Independent saves, multipart replacement, shrinking surplus deletion, and revisions check
  await saveTeacherWorkspace(d1,'t1',1,{base_revision:1,save_id:'save-2',parts:[new Uint8Array([1,2]),new Uint8Array([3,4])]},200);
  await saveTeacherWorkspace(d1,'t1',0,{base_revision:0,save_id:'save-2',parts:[new Uint8Array([9,8,7])]},250);
  await saveTeacherWorkspace(d1,'t1',1,{base_revision:2,save_id:'save-3',parts:[new Uint8Array([5])]},300);
  assert.deepEqual((await loadTeacherWorkspace(d1,'t1',1)).parts,[new Uint8Array([5])]);
  assert.deepEqual((await loadTeacherWorkspace(d1,'t1',0)).parts,[new Uint8Array([9,8,7])]);
  assert.deepEqual(await loadTeacherWorkspaceRevisions(d1,'t1'),{
    active:{revision:3,updated_at:300,last_save_id:'save-3'},
    inactive:{revision:1,updated_at:250,last_save_id:'save-2'}
  });
  await assert.rejects(saveTeacherWorkspace(d1,'t1',1,{base_revision:1,save_id:'stale',parts:[new Uint8Array([6])]}),{code:'WORKSPACE_CHANGED'});
  db.close();
});

test('reconcile records 0126 on directly modified staging DB without modifying active or inactive rows',async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)');
  db.exec(m0124);db.exec(m0125);db.exec(m0126);
  db.exec("INSERT INTO d1_migrations (name) VALUES ('0124_teacher_workspace_versioning.sql'), ('0125_simplify_teacher_workspace_versioning.sql')");
  const d1=sqliteD1(db);
  await saveTeacherWorkspace(d1,'t1',1,{base_revision:0,save_id:'a1',parts:[new Uint8Array([1])]},10);
  await saveTeacherWorkspace(d1,'t1',0,{base_revision:0,save_id:'i1',parts:[new Uint8Array([2])]},20);

  const first=await reconcileTeacherWorkspacesActiveMigration(executor(db));
  assert.equal(first.action,'reconciled');
  const ledger=db.prepare('SELECT name FROM d1_migrations ORDER BY name').all().map(r=>r.name);
  assert.ok(ledger.includes(MIGRATION_NAME));
  assert.deepEqual((await loadTeacherWorkspace(d1,'t1',1)).parts,[new Uint8Array([1])]);
  assert.deepEqual((await loadTeacherWorkspace(d1,'t1',0)).parts,[new Uint8Array([2])]);

  const second=await reconcileTeacherWorkspacesActiveMigration(executor(db));
  assert.equal(second.action,'skip');
  db.close();
});

test('reconcile lets wrangler apply 0126 on an unmodified 0125 DB and fails closed on mismatched active schema',async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE)');
  db.exec(m0124);db.exec(m0125);
  db.exec("INSERT INTO d1_migrations (name) VALUES ('0124_teacher_workspace_versioning.sql'), ('0125_simplify_teacher_workspace_versioning.sql')");
  assert.equal((await reconcileTeacherWorkspacesActiveMigration(executor(db))).action,'apply');
  db.close();

  const broken=new DatabaseSync(':memory:');
  broken.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE)');
  broken.exec('CREATE TABLE teacher_workspaces (teacher_id TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, part_number INTEGER NOT NULL, PRIMARY KEY (teacher_id, part_number))');
  await assert.rejects(reconcileTeacherWorkspacesActiveMigration(executor(broken)),/do not match/);
  broken.close();
});
