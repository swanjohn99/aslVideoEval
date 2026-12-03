import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleMiniflareFixture} from './helpers/lifecycle-miniflare.mjs';
import {replacementPolicy,projectReplacementPolicies} from '../cloudflare/assignment-replacements.js';
test('mandatory floor survives a subsequent accept-existing replacement',async t=>{
 const app=await lifecycleMiniflareFixture({sharedContent:true});t.after(()=>app.close());const db=app.db;
 const run=(q,...a)=>db.prepare(q).bind(...a).run();
 for(const id of ['teacher','student'])await run('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)',id,id+'@example.test',id,'s','h',1,1);
 await run("INSERT INTO classes(id,name,owner_id,created_at) VALUES('c','Class','teacher',1)");
 await run("INSERT INTO units(id,class_id,title,position) VALUES('u','c','Unit',0)");
 await run("INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES('m','c','student@example.test','student',1)");
 await run("INSERT INTO assignments(id,unit_id,title,release_at) VALUES('root','u','Original',1)");
 await run("INSERT INTO assignment_groups(id,unit_id) VALUES('root','u')");
 await run("UPDATE assignments SET replacement_group_id='root' WHERE id='root'");
 await run("INSERT INTO assignment_participation VALUES('root','student',1,'writing')");
 for(const [id,seq,policy] of [['a',1,'accept_existing'],['b',2,'require_updated'],['d',3,'accept_existing']])await run('INSERT INTO assignments(id,unit_id,title,release_at,replacement_group_id,replacement_sequence,replacement_policy,replacement_effective_at) VALUES(?,?,?,?,?,?,?,?)',id,'u',id,1,'root',seq,policy,1);
 assert.equal((await replacementPolicy({DB:db},'root','student')).applicable_assignment_id,'d');
 await run("INSERT INTO assignment_participation VALUES('b','student',2,'writing')");
 assert.equal((await replacementPolicy({DB:db},'d','student')).applicable_assignment_id,'b');
 // Resolve two unrelated standalone assignments, every version of a replacement
 // group, and a pending version in one request. Compare with the authoritative view.
 await run("INSERT INTO assignments(id,unit_id,title,release_at) VALUES('solo','u','Solo',1),('solo2','u','Solo 2',1),('draft','u','Draft',NULL)");
 await run("INSERT INTO assignments(id,unit_id,title,release_at,replacement_group_id,replacement_sequence,replacement_policy,replacement_effective_at) VALUES('future','u','Future',1,'root',4,'require_updated',?)",Date.now()+86400000);
 const ids=['root','a','b','d','future','solo','solo2','draft','missing','solo'];
 const queries=[];
 const tracked={DB:db,sharedContent:true,rawContentDB:{prepare(sql){return {bind(...args){queries.push({sql,args});return db.prepare(sql).bind(...args);}};}}};
 const policies=await projectReplacementPolicies(tracked,ids,'student');
 assert.equal(queries.length,1,'all requested groups must be resolved in one statement');
 assert.equal(policies.size,8);
 for(const id of new Set(ids.filter(id=>id!=='missing'))){
  const expected=await db.prepare(`SELECT t.assignment_id FROM assignments a
   JOIN assignment_active_heads h ON COALESCE(h.replacement_group_id,h.id)=COALESCE(a.replacement_group_id,a.id)
   JOIN assignment_student_targets t ON t.head_id=h.id AND t.student_id=? WHERE a.id=?`).bind('student',id).first();
  assert.equal(policies.get(id).applicable_assignment_id,expected?.assignment_id??null,id);
 }
 assert.equal(policies.get('solo').can_respond,true);
 assert.equal(policies.get('draft').history_only,true);
 assert.equal(policies.get('future').applicable_assignment_id,'b');
 assert.equal(policies.get('root').next_change_at,policies.get('future').next_change_at);
 assert.ok(policies.get('root').next_change_at>Date.now());
 const absent=await projectReplacementPolicies({DB:db,sharedContent:true},['root','solo'],'not-a-member');
 assert.equal(absent.get('root').applicable_assignment_id,null);
 assert.equal(absent.get('solo').can_respond,false);
 assert.equal((await projectReplacementPolicies(tracked,[],'student')).size,0);
 assert.equal(queries.length,1);
 const {sql,args}=queries[0];
 const plan=(await db.prepare('EXPLAIN QUERY PLAN '+sql).bind(...args).all()).results.map(row=>row.detail).join('\n');
 assert.match(plan,/SEARCH .*assignment_group_sequence.*replacement_group_id=\?/i);
 assert.doesNotMatch(plan,/\bSCAN (?:a|assignments)\b/i,'requested assignments must not require a full assignment scan');
 await assert.rejects(run("DELETE FROM assignments WHERE id='root'"),/history|participation/);
});
