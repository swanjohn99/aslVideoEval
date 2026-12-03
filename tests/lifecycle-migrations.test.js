import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleMiniflareFixture,seedLegacyLifecycleData} from './helpers/lifecycle-miniflare.mjs';
import {replacementDestination,replacementNotAllowed,setReplacementNotAllowed,replacementAllowedSQL} from '../cloudflare/media-replacement-locks.js';
import {createVideoLifecycleService,VIDEO_LIFECYCLE_EVENTS} from '../cloudflare/media-lifecycle-events.js';

test('schedule migration resets active content while preserving archived schedules and guards',async t=>{
  const n=1700000000000;
  const app=await lifecycleMiniflareFixture({beforeFoundation:seedLegacyLifecycleData,
    beforeScheduling:async db=>{
      await db.prepare("UPDATE classes SET starts_at=?,ends_at=?,timing_revision=4 WHERE id='class'").bind(n,n+10000).run();
      await db.prepare("UPDATE units SET starts_at=? WHERE id='unit'").bind(n+1000).run();
      for(const [id,archivedAt] of [['active',null],['archived',n]]){
        // Insert historical schedules with their archive marker: existing guards must stay enabled.
        await db.prepare('INSERT INTO assignments(id,unit_id,title,position,release_at,closes_at,timing_revision,extra_time_seconds,archived_at) VALUES(?,?,?,?,?,?,?,?,?)')
          .bind(id+'-assignment','unit',id,1,n+2000,n+9000,7,10,archivedAt).run();
        await db.prepare('INSERT INTO unit_lessons(id,unit_id,base_title,starts_at,created_at,updated_at,archived_at) VALUES(?,?,?,?,?,?,?)')
          .bind(id+'-lesson','unit',id,n+3000,n,n,archivedAt).run();
      }
    }});
  t.after(()=>app.close());
  const db=app.db;
  assert.deepEqual(await db.prepare("SELECT release_at,closes_at,schedule_starts_at,timing_revision,archived_at FROM assignments WHERE id='archived-assignment'").first(),
    {release_at:n+2000,closes_at:n+9000,schedule_starts_at:null,timing_revision:7,archived_at:n});
  assert.deepEqual(await db.prepare("SELECT release_at,closes_at,schedule_starts_at,timing_revision,archived_at FROM assignments WHERE id='active-assignment'").first(),
    {release_at:null,closes_at:null,schedule_starts_at:null,timing_revision:8,archived_at:null});
  assert.deepEqual(await db.prepare("SELECT starts_at,archived_at FROM unit_lessons WHERE id='archived-lesson'").first(),
    {starts_at:n+3000,archived_at:n});
  assert.deepEqual(await db.prepare("SELECT starts_at,archived_at FROM unit_lessons WHERE id='active-lesson'").first(),
    {starts_at:null,archived_at:null});
  assert.deepEqual(await db.prepare("SELECT starts_at,ends_at,timing_revision FROM classes WHERE id='class'").first(),
    {starts_at:null,ends_at:null,timing_revision:5});
  assert.equal((await db.prepare("SELECT starts_at FROM units WHERE id='unit'").first()).starts_at,null);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM submissions WHERE assignment_id='assignment'").first()).n,1);
  await assert.rejects(db.prepare("UPDATE assignments SET title='Changed' WHERE id='archived-assignment'").run(),/Assignment is archived/);
  await assert.rejects(db.prepare("UPDATE unit_lessons SET base_title='Changed' WHERE id='archived-lesson'").run(),/Lesson is archived/);
});

test('fresh D1 installs lifecycle v2 active, including final 9999 migration',async t=>{
  const app=await lifecycleMiniflareFixture();t.after(()=>app.close());
  const policy=await app.db.prepare('SELECT * FROM lifecycle_policy').first();
  assert.equal(policy.active_protocol,2);
  assert.ok(policy.activated_at);
  const tables=(await app.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).results.map(x=>x.name);
  for(const name of ['submission_intents','review_media_bindings','review_publications','lifecycle_operations','timed_attempt_takes','media_lifecycle_events'])
    assert.ok(tables.includes(name),name);
  const users=(await app.db.prepare('PRAGMA table_info(users)').all()).results.map(x=>x.name);
  assert.ok(users.includes('microsoft_sub'));
});

test('invitation migration backfills existing classes and preserves memberships and submissions',async t=>{
  const snapshot=async db=>{
    const results=await Promise.all([
      db.prepare('SELECT * FROM classes ORDER BY id').all(),
      db.prepare('SELECT * FROM class_memberships ORDER BY id').all(),
      db.prepare('SELECT * FROM submissions ORDER BY id').all(),
    ]);
    return results.map(result=>result.results);
  };
  let before;
  const app=await lifecycleMiniflareFixture({sharedContent:true,
    beforeClassInvitations:async db=>{
      const existingRows=[
        `INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES
          ('teacher','teacher@example.test','Teacher','s','h',1,1),('student','student@example.test','Student','s','h',1,1)`,
        `INSERT INTO classes(id,name,owner_id,created_at) VALUES ('class','Class','teacher',1),('other','Other','teacher',1)`,
        `INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES
          ('active','class','student@example.test','student',1),('pending','other','pending@example.test',NULL,2)`,
        `INSERT INTO units(id,class_id,title,position) VALUES ('unit','class','Unit',0)`,
        `INSERT INTO assignments(id,unit_id,title,position) VALUES ('assignment','unit','Assignment',0)`,
        `INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,created_at) VALUES
          ('asset','student','submission','key','clip.webm','video/webm',20,1)`,
        `INSERT INTO submissions(id,assignment_id,participant_id,asset_id,render_key,created_at)
          VALUES ('submission','assignment','student','asset','render',1)`,
      ];
      await db.batch(existingRows.map(sql=>db.prepare(sql)));
      before=await snapshot(db);
    }});
  t.after(()=>app.close());
  const db=app.db;
  assert.deepEqual(await snapshot(db),before);
  assert.deepEqual((await db.prepare('SELECT * FROM class_invitation_removals').all()).results,[]);

  const readInvitations=async()=>(await db.prepare('SELECT class_id,code FROM class_invitations ORDER BY class_id').all()).results;
  const invitations=await readInvitations();
  assert.deepEqual(invitations.map(row=>row.class_id),['class','other']);
  for(const {code} of invitations) assert.match(code,/^[0-9a-f]{32}$/);
  assert.notEqual(invitations[0].code,invitations[1].code);
  await db.prepare("UPDATE classes SET name='Renamed' WHERE id='class'").run();
  assert.deepEqual(await readInvitations(),invitations);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
});

test('fresh D1 generates invitation codes for new classes and constrains removal records',async t=>{
  const app=await lifecycleMiniflareFixture({sharedContent:true});
  t.after(()=>app.close());
  const db=app.db;
  await db.prepare(`INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES
    ('owner','owner@example.test','Owner','s','h',1,1),('student','student@example.test','Student','s','h',1,1)`).run();
  await db.prepare(`INSERT INTO classes(id,name,owner_id,created_at) VALUES
    ('first','First','owner',1),('second','Second','owner',1)`).run();
  const invitations=(await db.prepare('SELECT class_id,code FROM class_invitations ORDER BY class_id').all()).results;
  assert.deepEqual(invitations.map(row=>row.class_id),['first','second']);
  for(const {code} of invitations) assert.match(code,/^[0-9a-f]{32}$/);
  await assert.rejects(db.prepare("UPDATE class_invitations SET code=? WHERE class_id='second'").bind(invitations[0].code).run(),/UNIQUE constraint/);

  const recordRemoval=(classId,userId)=>db.prepare('INSERT INTO class_invitation_removals(class_id,user_id) VALUES(?,?)').bind(classId,userId).run();
  await assert.rejects(recordRemoval('missing','student'),/FOREIGN KEY constraint/);
  await assert.rejects(recordRemoval('first','missing'),/FOREIGN KEY constraint/);
  await recordRemoval('first','student');
  await assert.rejects(recordRemoval('first','student'),/UNIQUE constraint/);
  await recordRemoval('second','student');
  await db.prepare("DELETE FROM classes WHERE id='first'").run();
  assert.equal(await db.prepare("SELECT code FROM class_invitations WHERE class_id='first'").first(),null);
  assert.equal(await db.prepare("SELECT user_id FROM class_invitation_removals WHERE class_id='first'").first(),null);
  await db.prepare("DELETE FROM users WHERE id='student'").run();
  assert.equal(await db.prepare("SELECT user_id FROM class_invitation_removals WHERE class_id='second'").first(),null);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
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
  // Historical student activity must lock teacher instructional video
  // even when the lock table is installed after the first upload.
  const assignmentLock=await db.prepare(
    "SELECT * FROM media_replacement_locks WHERE destination_key='assignment:assignment'"
  ).first();
  assert.equal(assignmentLock.trigger_kind,'existing_student_upload');
  const assignmentEvent=await db.prepare(
    "SELECT * FROM media_lifecycle_events WHERE destination_key='assignment:assignment' AND event_type='REPLACEMENT_NOT_ALLOWED'"
  ).first();
  assert.equal(assignmentEvent.trigger_kind,assignmentLock.trigger_kind);
  assert.equal(assignmentEvent.occurred_at,assignmentLock.locked_at);
  const studentLockEvent=await db.prepare(
    "SELECT * FROM media_lifecycle_events WHERE destination_key='submission:assignment:student' AND event_type='REPLACEMENT_NOT_ALLOWED'"
  ).first();
  assert.equal(studentLockEvent.trigger_kind,'legacy_review_lock');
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
  await assert.rejects(db.prepare('UPDATE lifecycle_policy SET active_protocol=1 WHERE singleton=1').run());
});


test('universal video replacement locks are durable, idempotent and irreversible',async t=>{
  const app=await lifecycleMiniflareFixture();t.after(()=>app.close());
  const key=replacementDestination('assignment','lesson-1');
  const submissionKey=replacementDestination('submission','lesson-1','student-1');
  assert.notEqual(key,submissionKey);
  const lifecycle=createVideoLifecycleService({DB:app.db});
  assert.equal(lifecycle.events.REPLACEMENT_NOT_ALLOWED,'REPLACEMENT_NOT_ALLOWED');
  assert.equal(await lifecycle.isReplacementLocked(key),false);
  assert.equal(await replacementNotAllowed({DB:app.db},key),false);
  const firstLock=await lifecycle.lockReplacement({destinationKey:key,triggerKind:'manual',triggeredBy:'teacher'});
  const repeatedLock=await lifecycle.lockReplacement({destinationKey:key,triggerKind:'timer',triggeredBy:'cron'});
  assert.equal(firstLock.newly_locked,true);
  assert.equal(repeatedLock.newly_locked,false);
  const firstEvents=await lifecycle.listEvents(key);
  assert.equal(firstEvents.length,1);
  assert.equal(firstEvents[0].event_type,VIDEO_LIFECYCLE_EVENTS.REPLACEMENT_NOT_ALLOWED);
  assert.equal(firstEvents[0].trigger_kind,'manual');
  assert.equal(firstEvents[0].actor_id,'teacher');
  assert.equal(firstEvents[0].workflow_id,null);
  assert.equal(firstEvents[0].generation,null);
  await assert.rejects(app.db.prepare('UPDATE media_lifecycle_events SET trigger_kind=? WHERE id=?')
    .bind('timer',firstEvents[0].id).run());
  await assert.rejects(app.db.prepare('DELETE FROM media_lifecycle_events WHERE id=?')
    .bind(firstEvents[0].id).run());
  await assert.rejects(app.db.prepare(
    'INSERT INTO media_lifecycle_events(event_type,destination_key,occurred_at) VALUES(?,?,?)'
  ).bind(VIDEO_LIFECYCLE_EVENTS.REPLACEMENT_NOT_ALLOWED,'unlocked:ghost',1).run());
  assert.equal(await replacementNotAllowed({DB:app.db},key),true);
  const stored=await app.db.prepare('SELECT * FROM media_replacement_locks WHERE destination_key=?').bind(key).first();
  assert.equal(stored.trigger_kind,'manual');
  assert.equal(firstEvents[0].occurred_at,stored.locked_at);
  const libraryKey=replacementDestination('library','video-123');
  assert.equal(libraryKey,'library:video-123');
  // Future interfaces and direct authorized D1 writers get the same event,
  // even if they bypass the convenience helper.
  await app.db.prepare(
    'INSERT OR IGNORE INTO media_replacement_locks(destination_key,locked_at,trigger_kind,triggered_by) VALUES(?,?,?,?)'
  ).bind(libraryKey,1234,'timer',null).run();
  const libraryEvent=(await lifecycle.listEvents(libraryKey))[0];
  assert.equal(libraryEvent.event_type,VIDEO_LIFECYCLE_EVENTS.REPLACEMENT_NOT_ALLOWED);
  assert.equal(libraryEvent.trigger_kind,'timer');
  assert.equal(libraryEvent.actor_id,null);
  assert.equal(libraryEvent.occurred_at,1234);
  const noOp=await setReplacementNotAllowed({DB:app.db},{destinationKey:libraryKey,triggerKind:'manual'});
  assert.equal(noOp.newly_locked,false);
  assert.equal((await lifecycle.listEvents(libraryKey)).length,1);
  // One reusable backend statement also works for any future destination,
  // while a failed business-rule predicate leaves neither a lock nor event.
  const futureKey=replacementDestination('unit_video','unit-clip');
  await app.db.batch([lifecycle.lockStatement({
    destinationKey:futureKey,triggerKind:'future_rule',triggeredBy:'teacher',
    acceptedSql:'1=0'
  })]);
  assert.equal(await lifecycle.isReplacementLocked(futureKey),false);
  assert.equal((await lifecycle.listEvents(futureKey)).length,0);
  await app.db.batch([lifecycle.lockStatement({
    destinationKey:futureKey,triggerKind:'future_rule',triggeredBy:'teacher',
    acceptedSql:'1=1'
  })]);
  assert.equal(await lifecycle.isReplacementLocked(futureKey),true);
  assert.equal((await lifecycle.listEvents(futureKey)).length,1);
  await assert.rejects(app.db.prepare('DELETE FROM media_replacement_locks WHERE destination_key=?').bind(key).run());
  await assert.rejects(app.db.prepare('UPDATE media_replacement_locks SET trigger_kind=? WHERE destination_key=?').bind('unlocked',key).run());
  await app.db.prepare('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)')
    .bind('teacher','teacher@example.test','Teacher','s','h',1,1).run();
  await app.db.prepare('INSERT INTO classes(id,name,owner_id,created_at) VALUES(?,?,?,?)').bind('course','Course','teacher',1).run();
  await app.db.prepare('INSERT INTO units(id,class_id,title,position) VALUES(?,?,?,?)').bind('unit','course','Unit',0).run();
  await app.db.prepare('INSERT INTO assignments(id,unit_id,title,position) VALUES(?,?,?,?)').bind('lesson-1','unit','Lesson',0).run();
  const update=await app.db.prepare('UPDATE assignments SET video_asset_id=? WHERE id=? AND '+replacementAllowedSQL('?'))
    .bind('asset-new','lesson-1',key).run();
  assert.equal(update.meta.changes,0);
  const same=await app.db.prepare('SELECT video_asset_id FROM assignments WHERE id=?').bind('lesson-1').first();
  assert.equal(same.video_asset_id,null);
});
