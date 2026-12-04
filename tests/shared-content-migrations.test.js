import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {lifecycleMiniflareFixture} from './helpers/lifecycle-miniflare.mjs';
const migration='9999_zzzzzzzzz_shared_content.sql';
const sql=(await readFile(new URL('../migrations-personal/'+migration,import.meta.url),'utf8')).replace(/--[^\n]*/g,'').replace(/\n/g,' ');

test('reset migration is last and refuses populated targets before changing schema',async t=>{
 const files=(await readdir(new URL('../migrations-personal/',import.meta.url))).filter(x=>x.endsWith('.sql')).sort();
 assert.ok(files.indexOf(migration)<files.indexOf('9999_zzzzzzzzzz_assignment_replacements.sql'));
 const app=await lifecycleMiniflareFixture();t.after(()=>app.close());
 await app.db.exec("INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES('owner','o@example.test','Owner','s','h',1,1)");
 await assert.rejects(app.db.exec(sql),/malformed JSON/);
 assert.equal((await app.db.prepare('SELECT count(*) n FROM users').first()).n,1);
 assert.ok((await app.db.prepare('PRAGMA table_info(quiz_questions)').all()).results.some(x=>x.name==='assignment_id'));
});

test('fresh schema shares immutable authored content with owner-scoped live and pinned placements',async t=>{
 const app=await lifecycleMiniflareFixture({sharedContent:true});t.after(()=>app.close());const db=app.db;
 const run=q=>db.prepare(q).run();
 for(const id of ['owner','other','student']) await run(`INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES('${id}','${id}@example.test','Name','s','h',1,1)`);
 await run("INSERT INTO rich_text_attachments(id,owner_id,object_key,filename,size,created_at) VALUES('attachment:1','owner','key','file',1,1)");
 const nodes=JSON.stringify([{type:'attachment',id:'attachment:1'}]);
 await db.prepare('INSERT INTO rich_text_documents VALUES(?,?,?,?)').bind('doc','owner',nodes,1).run();
 await assert.rejects(db.prepare('INSERT INTO rich_text_documents VALUES(?,?,?,?)').bind('bad','other',nodes,1).run(),/Attachment/);
 await run("INSERT INTO quiz_sets VALUES('quiz','owner',1)");
 await run("INSERT INTO quiz_questions(id,quiz_set_id,at_seconds,question_type,prompt,created_at) VALUES('q','quiz',0,'open_ended','Why?',1)");
 for(const id of ['r1','r2']) await run(`INSERT INTO authored_revisions(id,owner_id,title,rich_text_document_id,quiz_set_id,created_at) VALUES('${id}','owner','${id}','doc','quiz',1)`);
 await assert.rejects(run("INSERT INTO authored_revisions(id,owner_id,title,rich_text_document_id,created_at) VALUES('bad','other','Bad','doc',1)"),/FOREIGN KEY/);
 await assert.rejects(run("INSERT INTO quiz_questions(id,quiz_set_id,at_seconds,question_type,prompt,position,created_at) VALUES('late','quiz',0,'open_ended','Late',1,1)"),/sealed/);
 for(const [table,id] of [['rich_text_documents','doc'],['quiz_sets','quiz'],['quiz_questions','q'],['authored_revisions','r1']]){
  await assert.rejects(run(`UPDATE ${table} SET id=id WHERE id='${id}'`),/immutable/);
  await assert.rejects(run(`DELETE FROM ${table} WHERE id='${id}'`),/immutable/);
 }
 await run("INSERT INTO teaching_library_entries(id,owner_id,library_type,current_revision_id,created_at,updated_at) VALUES('lib','owner','assignment','r1',1,1)");
 await run("INSERT INTO classes(id,name,owner_id,created_at) VALUES('c','Class','owner',1)");
 await run("INSERT INTO units(id,class_id,title) VALUES('u','c','Unit')");
 await run("INSERT INTO rich_text_documents VALUES('other-doc','other','[]',1)");
 await run("INSERT INTO authored_revisions(id,owner_id,title,rich_text_document_id,created_at) VALUES('other-revision','other','Other','other-doc',1)");
 await assert.rejects(run("UPDATE teaching_library_entries SET current_revision_id='other-revision' WHERE id='lib'"),/FOREIGN KEY/);
 await run("INSERT INTO unit_lessons(id,unit_id,base_title,pinned_revision_id,created_at,updated_at) VALUES('lesson','u','Compatibility','r1',1,1)");
 await assert.rejects(run("UPDATE unit_lessons SET pinned_revision_id='other-revision' WHERE id='lesson'"),/owner differs/);
 await assert.rejects(run("INSERT INTO assignments(id,unit_id,title,pinned_revision_id) VALUES('wrong','u','Wrong','other-revision')"),/owner differs/);
 await run("INSERT INTO assignments(id,unit_id,title,library_id) VALUES('a','u','Compatibility','lib')");
 await run("INSERT INTO assignments(id,unit_id,title,pinned_revision_id) VALUES('b','u','Compatibility','r1')");
 await run("UPDATE teaching_library_entries SET current_revision_id='r2' WHERE id='lib'");
 assert.equal((await db.prepare("SELECT pinned_revision_id FROM assignments WHERE id='b'").first()).pinned_revision_id,'r1');
 await assert.rejects(run("UPDATE assignments SET library_id='lib' WHERE id='b'"),/live or pinned/);
 await assert.rejects(run("UPDATE assignments SET library_id='missing' WHERE id='a'"),/FOREIGN KEY/);
 for(const id of ['a','b']) await run(`INSERT INTO quiz_answers VALUES('${id}','q','student','${id}',1)`);
 assert.equal((await db.prepare('SELECT count(*) n FROM quiz_answers').first()).n,2);
 await assert.rejects(run("INSERT INTO quiz_answers VALUES('a','q','student','duplicate',1)"),/UNIQUE/);
 assert.equal((await db.prepare('SELECT content_json FROM rich_text_documents').first()).content_json,nodes);
 assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
});

test('description deduplication migration indexes existing documents without changing owner scope or uniqueness',async t=>{
 const app=await lifecycleMiniflareFixture({sharedContent:true});t.after(()=>app.close());const db=app.db;
 const run=(q,...args)=>db.prepare(q).bind(...args).run();
 const lookup='SELECT id FROM rich_text_documents WHERE owner_id=? AND content_json=? LIMIT 1';
 const description=JSON.stringify([{type:'text',text:'Shared description'}]);
 await db.exec('DROP INDEX idx_rich_text_documents_owner_content');
 for(const owner of ['owner','other'])await run('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)',owner,owner+'@example.test',owner,'s','h',1,1);
 for(const [id,owner,json] of [['first','owner',description],['duplicate','owner',description],['foreign','other',description],['different','owner','[]']]){
  await run('INSERT INTO rich_text_documents(id,owner_id,content_json,created_at) VALUES(?,?,?,?)',id,owner,json,1);
 }
 const migrationSql=await readFile(new URL('../migrations-personal/9999_zzzzzzzzzzzzzzzzzzzz_rich_text_document_lookup.sql',import.meta.url),'utf8');
 const plan=async()=>(await db.prepare('EXPLAIN QUERY PLAN '+lookup).bind('owner',description).all()).results.map(row=>row.detail).join(' ');
 assert.match(await plan(),/SCAN rich_text_documents/);
 await db.exec(migrationSql.replace(/--[^\n]*/g,'').replace(/\n/g,' '));
 assert.match(await plan(),/SEARCH rich_text_documents USING (?:COVERING )?INDEX idx_rich_text_documents_owner_content \(owner_id=\? AND content_json=\?\)/);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM rich_text_documents').first()).n,4);
 const find=(owner,json)=>db.prepare(lookup).bind(owner,json).first();
 assert.ok(['first','duplicate'].includes((await find('owner',description)).id));
 assert.equal((await find('other',description)).id,'foreign');
 assert.equal((await find('owner','[]')).id,'different');
 assert.equal(await find('other','[]'),null);
 assert.equal(await find('owner','[{"type":"text","text":"Missing"}]'),null);
 await run('INSERT INTO rich_text_documents(id,owner_id,content_json,created_at) VALUES(?,?,?,?)','new-duplicate','owner',description,2);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM rich_text_documents WHERE owner_id=? AND content_json=?').bind('owner',description).first()).n,3);
 assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
});
