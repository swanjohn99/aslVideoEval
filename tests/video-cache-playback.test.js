import {RECORD_SCHEMA_VERSION} from '../shared/classes-data/studio-records.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {gzipSync} from 'node:zlib';
import {CloudflareStorage} from '../web/cloudflare-storage.js';
import {handleLms, HttpError, serveMedia} from '../cloudflare/lms.js';
import {createPlaybackManager} from '../web/playback-manager.js';

test('uploads wait for module initialization rather than selecting legacy transport', async () => {
  const storage = Object.create(CloudflareStorage.prototype);
  let finish, enqueued = false;
  storage.mediaSession = {ready:new Promise(resolve => {finish = resolve;}), queueAvailable:false,
    enqueue:async () => {enqueued = true; return {pending:true,job_id:'local-job'};}};
  storage.lifecycle = {stageStudent:async () => {enqueued = true; return {pending:true,job_id:'local-job'};}};
  const request = storage.request('/api/student/submit', {body:new Blob(['video']),
    headers:{'X-Assignment-Id':'assignment'}});
  await Promise.resolve();
  assert.equal(enqueued, false);
  storage.mediaSession.queueAvailable = true;
  finish();
  assert.deepEqual(await request, {pending:true,job_id:'local-job'});
});

test('account changes during media initialization abort the upload', async () => {
  const storage = Object.create(CloudflareStorage.prototype);
  let finish;
  storage.mediaSession = {ready:new Promise(resolve => {finish = resolve;})};
  const pending = storage.waitForMediaQueue();
  storage.mediaSession = null;
  finish();
  await assert.rejects(pending, /account changed/);
});

test('all user-facing video players avoid direct /media streaming URLs', () => {
  const files = ['web/app.js', 'web/quiz-student.js', 'web/classes-data/response-inline-editor.js', 'web/unit-discussion.js', 'web/cloud-portal.js'];
  for (const file of files) {
    const source = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /(?:video|player|lessonVideo)\.src\s*=\s*['"`]\/media\//,
      file + ' should use a local blob URL instead of streaming media');
  }
});

test('concurrent playback requests share a single local download', async () => {
  const store = new CloudflareStorage();
  let downloads = 0;
  store.user={id:'teacher'};
  store.mediaSession={playbackManager:{},acquireUrl:async id=>{
    assert.equal(id,'asset-1');downloads++;
    return {url:'blob:local-video',release(){}};
  }};
  try {
    const urls = await Promise.all([store.cachedPlaybackUrl('asset-1'), store.cachedPlaybackUrl('asset-1')]);
    assert.deepEqual(urls, ['blob:local-video', 'blob:local-video']);
    assert.equal(downloads, 1);
  } finally {
    // Mock URLs in this test are not real object URLs.
    store.mediaUrls.clear();
    store.dispose();
  }
});


test('committed recording authorizes through the actual Worker route and reuses local bytes', async (t) => {
  const storage = Object.create(CloudflareStorage.prototype);
  const user = {id:'teacher-1'};
  const assetId = 'recording-1', version = 'recording-version';
  let signingRow = null, requests = 0, evictions = 0, assetQueries = 0;
  storage.evictMedia = async () => {evictions++;};
  const env = {
    DB: {
      prepare(sql) {
        let args = [];
        return {
          bind(...values) {args = values; return this;},
          async first() {
            if (sql.includes('SELECT v.*,o.object_key')) {
              assetQueries++;
              assert.match(sql, /NOT EXISTS\s*\(\s*SELECT 1 FROM media_workflows/);
              assert.equal(args[0], assetId);
              assert.equal(args[1], user.id);
              return {id:assetId, owner_id:user.id, object_key:'recording-object'};
            }
            if (sql.includes('SELECT private_jwk,public_jwk')) return signingRow;
            assert.fail('Unexpected SQL: ' + sql);
          },
          async run() {
            assert.match(sql, /INSERT OR IGNORE INTO offline_media_signing_keys/);
            signingRow = {private_jwk:args[0], public_jwk:args[1]};
            return {meta:{changes:1}};
          }
        };
      }
    },
    VIDEOS: {async head(key) {assert.equal(key, 'recording-object'); return {size:5};}}
  };
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    requests++;
    const url = new URL(path, 'https://studio.test');
    assert.equal(url.searchParams.get('version'), version);
    const req = new Request(url, options);
    try {return await handleLms(req, env, user, url.pathname);}
    catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return Response.json({error:error.message}, {status:error.status});
    }
  });
  const cached = new Blob(['video']);
  const manager = createPlaybackManager({
    store:{readBlob:async () => cached, saveLocal:async () => assert.fail('Should not rewrite local bytes')},
    getAccountId:() => user.id,
    authorize:asset => storage.authorizeMedia(asset.id, {version:asset.version}),
    download:async () => assert.fail('Should not download the just-recorded video')
  });
  try {
    assert.equal(await manager.resolveBlob({id:assetId, version, size:cached.size}), cached);
    assert.equal(requests, 1);
    assert.equal(assetQueries, 1);
    assert.equal(evictions, 0);
  } finally {manager.destroy();}
});

test('missing media permission route fails closed without falsely revoking the recording', async (t) => {
  const storage = Object.create(CloudflareStorage.prototype);
  let evictions = 0;
  storage.evictMedia = async () => {evictions++;};
  let status = 404;
  t.mock.method(globalThis, 'fetch', async () => status === 200
    ? Response.json({allowed:true, download_available:true}) : new Response(null, {status}));
  await assert.rejects(storage.authorizeMedia('recording-1'), {status:404});
  assert.equal(evictions, 0);
  // A valid response after the route becomes available must not need cache recovery.
  status = 200;
  assert.equal((await storage.authorizeMedia('recording-1')).allowed, true);
});

test('explicit media authorization denials still evict the cache', async (t) => {
  const storage = Object.create(CloudflareStorage.prototype);
  const evicted = [];
  storage.evictMedia = async id => {evicted.push(id);};
  let status = 401;
  t.mock.method(globalThis, 'fetch', async () => new Response(null, {status}));
  await assert.rejects(storage.authorizeMedia('recording-1'), {status:401});
  status = 403;
  await assert.rejects(storage.authorizeMedia('recording-2'), {status:403});
  assert.deepEqual(evicted, ['recording-1', 'recording-2']);
});


test('video and cache permission share one indexed asset authorization query', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE assets(id TEXT PRIMARY KEY, owner_id TEXT, archive_deleted_at INTEGER,
      media_object_id TEXT, mime TEXT, filename TEXT, size INTEGER, retention_deleted_at INTEGER);
    CREATE TABLE media_objects(id TEXT PRIMARY KEY,object_key TEXT,digest_alg TEXT,digest TEXT,state TEXT);
    INSERT INTO media_objects VALUES('physical','video-key','sha256-chunks-10m-v1','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','ready');
    CREATE TABLE teaching_library_entries(owner_id TEXT, current_revision_id TEXT);
    CREATE TABLE authored_revisions(id TEXT, video_asset_id TEXT, assignment_settings_json TEXT DEFAULT '{}');
    CREATE TABLE media_references(asset_id TEXT, source_id TEXT, source_type TEXT);
    CREATE TABLE attachment_upload_generations(id TEXT, released_at INTEGER, fenced_at INTEGER, expires_at INTEGER);
    CREATE TABLE class_blob_invitation_removals(class_id TEXT, user_id TEXT);
    CREATE TABLE class_blob_memberships(class_id TEXT, user_id TEXT);
    CREATE TABLE class_blobs(class_id TEXT, teacher_id TEXT, student_data BLOB, marked_for_deletion INTEGER, student_revision INTEGER DEFAULT 1);
    CREATE TABLE class_blob_assignment_restrictions(class_id TEXT, assignment_id TEXT, updated_at INTEGER);
    CREATE TABLE class_blob_assignment_grants(class_id TEXT, assignment_id TEXT, user_id TEXT, created_at INTEGER);
    CREATE TABLE media_workflows(asset_id TEXT, status TEXT);
    CREATE TABLE lesson_teacher_comment_blobs(class_id TEXT, lesson_id TEXT, teacher_id TEXT,
      comments_private INTEGER, teacher_comments_data BLOB);
    CREATE TABLE lesson_student_comment_blobs(class_id TEXT, lesson_id TEXT, student_id TEXT,
      student_comments_data BLOB, teacher_replies_data BLOB);
    CREATE TABLE assignment_response_blobs(assignment_id TEXT, student_id TEXT, locked INTEGER, class_id TEXT, submitted_data BLOB, published_feedback_data BLOB);
    CREATE TABLE offline_media_signing_keys(id INTEGER PRIMARY KEY, private_jwk TEXT, public_jwk TEXT);
    INSERT INTO assets VALUES ('clip','owner',NULL,'physical','video/mp4','clip.mp4',5,NULL);
    INSERT INTO authored_revisions(id,video_asset_id) VALUES ('revision','clip');
    INSERT INTO teaching_library_entries VALUES ('librarian','revision');
    INSERT INTO media_references VALUES ('clip','class','class');
    INSERT INTO class_blob_memberships VALUES ('class','student');
    INSERT INTO class_blobs(class_id, teacher_id, student_data, marked_for_deletion) VALUES ('class','teacher',X'01',0);
  `);
  db.exec('ALTER TABLE assets ADD COLUMN media_retired_at INTEGER; ALTER TABLE media_references ADD COLUMN expires_at INTEGER; ALTER TABLE media_references ADD COLUMN retired_at INTEGER;');
  db.exec(readFileSync(new URL('../migrations-personal/0134_media_workflows_asset_index.sql', import.meta.url), 'utf8'));
  const statements = [], storageCalls = [];
  const env = {
    DB: {
      prepare(sql) {
        statements.push(sql);
        let args = [];
        return {
          bind(...values) {args = values; return this;},
          async first() {return db.prepare(sql).get(...args) || null;},
          async all() {return {results:db.prepare(sql).all(...args)};},
          async run() {return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}};}
        };
      }
    },
    VIDEOS: {
      async head(key) {storageCalls.push(key); return {size:5,httpEtag:'"test"'};},
      async get(key, options) {
        storageCalls.push(key);
        const range = options?.range;
        return {size:5,httpEtag:'"test"',body:range ? 'video'.slice(range.offset,range.offset+range.length) : 'video'};
      },
      async put(key) {storageCalls.push(key);}
    }
  };
  const video = (user, id = 'clip') => serveMedia(new Request('https://studio.test/media/'+id,
    {headers:{Range:'bytes=1-3'}}),env,user);
  const permission = (user, id = 'clip') => {
    const path='/api/media/cached/'+id+'/permission';
    return handleLms(new Request('https://studio.test'+path+'?version=v1'),env,user,path);
  };
  const check = async (id, allowed, assetId = 'clip', direct = allowed) => {
    for (const endpoint of [video,permission]) {
      statements.length=0; storageCalls.length=0;
      if (allowed) {
        const response=await endpoint({id},assetId);
        assert.equal(response.status, endpoint===video ? 206 : 200);
        if (endpoint===video) {
          assert.equal(response.headers.get('Content-Range'),'bytes 1-3/5');
          assert.equal(await response.text(),'ide');
        }
        if (endpoint===permission) {
          const result=await response.json();
          assert.equal(result.allowed,true);
          assert.equal(result.digestAlg,'sha256-chunks-10m-v1');
          assert.equal(result.digest,'a'.repeat(64));
          assert.equal(result.size,5);
          assert.equal(result.grant.accountId,id);
          assert.equal(result.grant.version,'v1');
        }
      } else {
        await assert.rejects(endpoint({id},assetId),{status:403});
        assert.equal(storageCalls.length,0,'denied access must not touch R2');
      }
      const auth=statements.filter(sql=>sql.includes('SELECT v.*,o.object_key'));
      assert.equal(auth.length,1);
      assert.match(auth[0],/NOT EXISTS\s*\(\s*SELECT 1 FROM media_workflows/);
      assert.equal(statements.filter(sql=>sql.includes('FROM media_workflows')).length,direct?1:2);
      if (direct && endpoint!==permission) assert.equal(statements.length,1);
    }
  };
  for (const id of ['owner','librarian','teacher','student']) await check(id,true);
  await check('stranger',false);
  await check('owner',false,'missing');
  // A committed workflow, or no workflow, permits the existing visibility paths.
  db.exec("INSERT INTO media_workflows VALUES ('clip','committed'),('other','reserved')");
  await check('student',true);
  // Any unfinished workflow for this asset blocks every access path, even ownership.
  for (const status of ['reserved','uploading','bytes_complete','aborted']) {
    db.prepare('INSERT INTO media_workflows VALUES (?,?)').run('clip',status);
    for (const id of ['owner','librarian','teacher','student']) await check(id,false);
    db.prepare('DELETE FROM media_workflows WHERE asset_id=? AND status=?').run('clip',status);
  }
  db.exec("UPDATE assets SET archive_deleted_at=1 WHERE id='clip'");
  await check('owner',false);
  db.exec("UPDATE assets SET archive_deleted_at=NULL; UPDATE class_blobs SET student_data=NULL");
  await check('student',false);
  await check('teacher',true);
  db.exec("UPDATE class_blobs SET student_data=X'01',marked_for_deletion=1");
  await check('student',false);
  await check('teacher',false);
  db.exec("UPDATE class_blobs SET marked_for_deletion=0; DELETE FROM class_blob_memberships");
  await check('student',false);
  // Existing comment BLOBs, not class-wide asset references, grant playback.
  const gzip = value => gzipSync(JSON.stringify(value));
  const published = {publication_state:'published',starts_at:1000,ends_at:null};
  const classData = gzip({id:'class',...published,units:[{id:'unit',...published,items:[
    {id:'assignment',type:'assignment',...published},
    {id:'lesson',type:'lesson',...published}
  ]}]});
  db.prepare("UPDATE class_blobs SET student_data=?").run(classData);
  db.exec("INSERT INTO class_blob_memberships VALUES ('class','student'),('class','peer')");
  for(const [asset,owner] of [['submission','student'],['draft','student'],['unreferenced','student'],
    ['other-owned','peer'],['reply','teacher'],['instruction','teacher'],['public-video','student']]){
    db.prepare("INSERT INTO assets(id,owner_id,archive_deleted_at,media_object_id,mime,filename,size,retention_deleted_at) VALUES (?,?,NULL,'physical','video/mp4','clip.mp4',5,NULL)").run(asset,owner);
  }
  for(const id of ['submission','draft','unreferenced','other-owned','reply','instruction','public-video']){
    const scope=id==='reply'?'lesson_teacher_reply':id==='instruction'?'lesson_teacher_comment':'lesson_student_comment';
    const source=id==='instruction'?'assignment':JSON.stringify([id==='public-video'?'lesson':'assignment','student']);
    db.prepare('INSERT INTO media_references(asset_id,source_id,source_type) VALUES (?,?,?)').run(id,source,scope);
  }
  const comments = (...assets) => gzip({
    schemaVersion: RECORD_SCHEMA_VERSION,
    comments: assets.map(id => ({
      id, status: id === 'draft' ? 'draft' : 'published',
      content: {richText: [], videos: [{instanceId: 'placement-' + id, assetId: id}]}
    }))
  });
  const studentComments = comments('submission', 'draft', 'other-owned');
  db.prepare("INSERT INTO lesson_student_comment_blobs VALUES ('class','assignment','student',?,?)")
    .run(studentComments,comments('reply'));
  db.prepare("INSERT INTO lesson_teacher_comment_blobs VALUES ('class','assignment','teacher',0,?)")
    .run(comments('instruction'));
  db.prepare("INSERT INTO lesson_student_comment_blobs VALUES ('class','lesson','student',?,NULL)")
    .run(comments('public-video'));
  db.exec("INSERT INTO assignment_response_blobs(assignment_id,student_id,locked) VALUES ('assignment','student',0)");
  await check('teacher',true,'submission',false);
  db.exec("UPDATE assignment_response_blobs SET locked=1");
  await check('teacher',true,'submission',false);
  await check('student',true,'submission');
  await check('peer',false,'submission');
  await check('stranger',false,'submission');
  await check('teacher',false,'draft');
  await check('teacher',false,'unreferenced');
  await check('teacher',false,'other-owned');
  await check('student',true,'reply',false);
  await check('peer',false,'reply');
  await check('peer',true,'instruction',false);
  await check('peer',true,'public-video',false);
  db.exec("INSERT INTO lesson_teacher_comment_blobs VALUES ('class','lesson','teacher',1,NULL)");
  await check('peer',false,'public-video');
  db.exec("INSERT INTO media_workflows VALUES ('submission','uploading')");
  await check('teacher',false,'submission');
  db.exec("DELETE FROM media_workflows WHERE asset_id='submission'");
  db.exec("UPDATE assets SET archive_deleted_at=1 WHERE id='submission'");
  await check('teacher',false,'submission');
  db.exec("UPDATE assets SET archive_deleted_at=NULL WHERE id='submission'");
  db.exec("UPDATE class_blobs SET marked_for_deletion=1");
  await check('teacher',false,'submission');
  db.exec("UPDATE class_blobs SET marked_for_deletion=0; DELETE FROM class_blob_memberships WHERE user_id='student'");
  await check('student',false,'reply');
  await check('teacher',true,'submission',false); // teacher retains submitted work
  db.prepare("UPDATE lesson_student_comment_blobs SET student_comments_data=? WHERE lesson_id='assignment'")
    .run(comments());
  await check('teacher',false,'submission');
});
