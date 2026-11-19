import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleMiniflareFixture,seedLegacyLifecycleData} from './helpers/lifecycle-miniflare.mjs';

test('fresh D1 installs foundation inactive, including final 9999 migration',async t=>{
  const app=await lifecycleMiniflareFixture();t.after(()=>app.close());
  const policy=await app.db.prepare('SELECT * FROM lifecycle_policy').first();
  assert.equal(policy.active_protocol,1);
  assert.equal(policy.activated_at,null);
  const tables=(await app.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).results.map(x=>x.name);
  for(const name of ['submission_intents','review_media_bindings','review_publications','lifecycle_operations','timed_attempt_takes'])
    assert.ok(tables.includes(name),name);
  const users=(await app.db.prepare('PRAGMA table_info(users)').all()).results.map(x=>x.name);
  assert.ok(users.includes('microsoft_sub'));
});
test('legacy submissions, feedback, locks, publications and timed takes survive migration',async t=>{
  const app=await lifecycleMiniflareFixture({beforeFoundation:seedLegacyLifecycleData});t.after(()=>app.close());
  const db=app.db;
  const intent=await db.prepare("SELECT * FROM submission_intents WHERE id='submission'").first();
  assert.equal(intent.student_id,'student');
  assert.equal(intent.selected_asset_id,'asset');
  assert.equal(intent.status,'ready');
  assert.equal(intent.source,'legacy');
  const review=await db.prepare("SELECT * FROM submissions WHERE id='submission'").first();
  assert.equal(review.published,1);
  assert.equal(review.in_progress_locked,1);
  assert.equal(review.submission_locked,1);
  assert.equal(review.review_edit_revision,0,'old autosave does not imply Done');
  assert.match(review.review_json,/old/);
  const inbox=await db.prepare("SELECT * FROM assignment_inbox_reviews WHERE id='inbox'").first();
  assert.equal(inbox.published,1);
  assert.equal(inbox.review_edit_revision,0);
  const published=(await db.prepare("SELECT review_kind,status FROM review_publications ORDER BY review_kind").all()).results;
  assert.deepEqual(published.map(x=>x.status),['published','published']);
  const take=await db.prepare("SELECT * FROM timed_attempt_takes WHERE evaluation_attempt_id='attempt'").first();
  assert.equal(take.attempt_number,2);
  assert.equal(take.status,'completed');
});
test('pending final intents do not create invalid submissions; waiting publications are unique',async t=>{
  const app=await lifecycleMiniflareFixture({beforeFoundation:seedLegacyLifecycleData});t.after(()=>app.close());
  const db=app.db,n=1700000000000;
  await db.prepare('INSERT INTO media_workflows(id,owner_id,client_request_id,kind,destination_key,request_json,request_fingerprint,status,generation,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind('workflow','student2','w-request','submission','submission:assignment:student2','{}','f','reserved',1,n+1000,n,n).run();
  await db.prepare('INSERT INTO submission_intents(id,assignment_id,student_id,client_request_id,workflow_id,workflow_generation,source,status,submitted_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .bind('pending','assignment','student2','submit-request','workflow',1,'manual','pending_media',n,n,n).run();
  assert.equal(await db.prepare("SELECT * FROM submissions WHERE id='pending'").first(),null);
  await assert.rejects(db.prepare('INSERT INTO submission_intents(id,assignment_id,student_id,client_request_id,selected_asset_id,source,status,submitted_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .bind('duplicate','assignment','student2','other','asset','manual','ready',n,n,n).run());
  const publish=(id,status)=>db.prepare('INSERT INTO review_publications(id,review_kind,review_id,client_request_id,source_asset_id,review_edit_revision,frozen_snapshot_json,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .bind(id,'submission','submission',id,'asset',0,'{}',status,n,n).run();
  await publish('pub1','pending');
  await assert.rejects(publish('pub2','blocked'));
  await db.prepare("UPDATE review_publications SET status='cancelled' WHERE id='pub1'").run();
  await publish('pub2','blocked');
});
test('v2 bytes, part receipts and protocol activation cannot silently change',async t=>{
  const app=await lifecycleMiniflareFixture({beforeFoundation:seedLegacyLifecycleData});t.after(()=>app.close());
  const db=app.db,n=1700000000000;
  await db.prepare('INSERT INTO media_workflows(id,owner_id,client_request_id,kind,destination_key,request_json,request_fingerprint,status,generation,expires_at,created_at,updated_at,protocol_version,content_manifest_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind('v2','student','wf-v2','submission','submission:assignment:student','{}','fp','reserved',1,n+1000,n,n,2,'{"version":1}').run();
  await assert.rejects(db.prepare("UPDATE media_workflows SET content_manifest_json='changed' WHERE id='v2'").run());
  await db.prepare('INSERT INTO uploads(id,owner_id,kind,asset_id,object_key,multipart_id,filename,mime,size,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .bind('upload','student','submission','asset','key3','mp','clip.webm','video/webm',1,'{}',n).run();
  await db.prepare('INSERT INTO upload_parts(upload_id,part_number,etag,size,verified_sha256,verified_at) VALUES(?,?,?,?,?,?)')
    .bind('upload',1,'etag',1,'a'.repeat(64),n).run();
  await assert.rejects(db.prepare('UPDATE upload_parts SET verified_sha256=? WHERE upload_id=?').bind('b'.repeat(64),'upload').run());
  await db.prepare('UPDATE lifecycle_policy SET active_protocol=2,activated_at=? WHERE singleton=1').bind(n).run();
  await assert.rejects(db.prepare('UPDATE lifecycle_policy SET active_protocol=1 WHERE singleton=1').run());
});
