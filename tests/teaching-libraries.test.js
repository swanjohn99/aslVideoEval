import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleMiniflareFixture} from './helpers/lifecycle-miniflare.mjs';
import {isLibraryObject,videoRetentionStatus,DAY_MS} from '../cloudflare/video-retention.js';

test('saved lesson and assignment libraries permanently retain the same R2 object despite class expiry', async t => {
  const app = await lifecycleMiniflareFixture();
  t.after(()=>app.close());
  const db=app.db, now=Date.parse('2026-11-22T00:00:00Z');
  await db.prepare('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)')
    .bind('teacher','teacher@example.test','Teacher','salt','hash',1,now).run();
  await db.prepare('INSERT INTO classes(id,name,owner_id,created_at) VALUES(?,?,?,?)')
    .bind('class','Class','teacher',now).run();
  for(const id of ['unit-a','unit-b'])
    await db.prepare('INSERT INTO units(id,class_id,title,position) VALUES(?,?,?,?)')
      .bind(id,'class',id,0).run();
  const created=now-100*DAY_MS;
  await db.prepare('INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .bind('lesson-original','teacher','reference','media/shared.webm','shared.webm','video/webm',1024,created,created).run();
  const original=await db.prepare("SELECT * FROM assets WHERE id='lesson-original'").first();
  assert.equal((await videoRetentionStatus({DB:db},original,now)).expired,true);
  await db.prepare('INSERT INTO teaching_library_entries(id,owner_id,library_type,asset_id,title,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .bind('saved-lesson','teacher','unit','lesson-original','ASL lesson',now,now).run();
  assert.equal(await isLibraryObject({DB:db},'media/shared.webm'),true);
  const status=await videoRetentionStatus({DB:db},original,now);
  assert.equal(status.expired,false);
  assert.equal(status.library,true);

  // unit_feedback_videos has UNIQUE(asset_id), so each posting gets a D1
  // alias; every alias shares the same R2 object rather than copying bytes.
  for(const [index,unit] of ['unit-a','unit-b'].entries()) {
    const aliasId='unit-library:'+index;
    await db.prepare(`INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,metadata_json,created_at,updated_at)
      SELECT ?,owner_id,'unit_feedback',object_key,filename,mime,size,metadata_json,?,?
      FROM assets WHERE id='lesson-original'`).bind(aliasId,now,now).run();
    await db.prepare('INSERT INTO unit_feedback_videos(id,unit_id,asset_id,title,created_at) VALUES(?,?,?,?,?)')
      .bind('post-'+index,unit,aliasId,'Lesson',now).run();
  }
  const posted=(await db.prepare('SELECT f.asset_id,a.object_key FROM unit_feedback_videos f JOIN assets a ON a.id=f.asset_id').all()).results;
  assert.equal(posted.length,2);
  assert.notEqual(posted[0].asset_id,posted[1].asset_id);
  assert.equal(new Set(posted.map(item=>item.object_key)).size,1);

  // Library deletion removes the permanent exemption; the unit links remain.
  await db.prepare("DELETE FROM teaching_library_entries WHERE id='saved-lesson'").run();
  assert.equal(await isLibraryObject({DB:db},'media/shared.webm'),false);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM unit_feedback_videos').first()).n,2);
});

test('a single asset can back multiple uniquely titled lessons without allowing duplicate names or empty entries',async t=>{
  const app=await lifecycleMiniflareFixture();
  t.after(()=>app.close());
  const db=app.db, now=Date.now();
  await db.prepare('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)')
    .bind('owner','owner@example.test','Owner','salt','hash',1,now).run();
  await db.prepare('INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .bind('shared','owner','reference','media/shared.webm','shared.webm','video/webm',500,now,now).run();
  const insert='INSERT INTO teaching_library_entries(id,owner_id,library_type,asset_id,title,created_at,updated_at) VALUES(?,?,?,?,?,?,?)';
  await db.prepare(insert).bind('first','owner','unit','shared','Numbers lesson',now,now).run();
  await db.prepare(insert).bind('second','owner','unit','shared','Numbers practice',now,now).run();
  const rows=(await db.prepare('SELECT id,asset_id FROM teaching_library_entries WHERE owner_id=? ORDER BY id').bind('owner').all()).results;
  assert.deepEqual(rows.map(row=>row.id),['first','second']);
  assert.deepEqual(rows.map(row=>row.asset_id),['shared','shared']);
  await assert.rejects(db.prepare(insert).bind('duplicate','owner','unit','shared',' NUMBERS LESSON ',now,now).run());
  await assert.rejects(db.prepare(insert).bind('empty','owner','unit',null,'Empty lesson',now,now).run());
  // Titles are scoped to the selected teaching Library.
  await db.prepare(insert).bind('assignment','owner','assignment','shared','Numbers lesson',now,now).run();
});
