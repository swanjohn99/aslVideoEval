import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, gzip, now} from '../functional-authorization/fixture.mjs';
import {
  saveTeacherLibraryEntry,
  deleteTeacherLibraryEntry,
  loadTeacherLibraryEntry,
} from '../../cloudflare/library-blobs.js';

function seedVideo(db, id, ownerId) {
  const mediaId = `mo-${id}`;
  db.prepare(
    `INSERT INTO media_objects(id,digest_alg,digest,size,object_key,state,unreferenced_at,created_at,updated_at)
     VALUES(?,'sha256-chunks-10m-v1',?,512,?,'ready',NULL,?,?)`
  ).run(mediaId, 'c'.repeat(64), `objects/${id}.mp4`, now, now);
  db.prepare(
    `INSERT INTO assets(id,owner_id,kind,filename,mime,size,metadata_json,created_at,updated_at,media_object_id)
     VALUES(?,?,'teacher-model',?,'video/mp4',512,'{}',?,?,?)`
  ).run(id, ownerId, `${id}.mp4`, now, now, mediaId);
}

test('replaying a frozen Library create after deletion rejects with 409 without resurrecting', async t => {
  const {db, env} = fixture(t);
  seedVideo(db, 'vid-rg-del', 'teacher');
  const entryId = 'lib-rg-delete-retry';
  const frozenBytes = gzip({
    id: entryId,
    library_type: 'lesson',
    title: 'Greeting Lesson',
    tags: [],
    favorite: false,
    revision: 1,
    comments: [{
      id: 'c-inst-1',
      owner: {scope: 'library', entryId, libraryType: 'lesson', itemId: entryId},
      authorId: 'teacher',
      authorRole: 'teacher',
      purpose: 'instruction',
      status: 'published',
      content: {
        richText: [],
        videos: [{instanceId: 'vi-rg-del', assetId: 'vid-rg-del'}]
      },
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: 1000,
      updatedAt: 1000
    }],
  });

  await saveTeacherLibraryEntry(env.DB, 'teacher', entryId, {
    library_type: 'lesson',
    base_revision: 0,
    save_id: 'save-create-1',
    data: frozenBytes,
  }, now);
  await deleteTeacherLibraryEntry(env.DB, 'teacher', entryId, {
    base_revision: 1,
    save_id: 'save-delete-2',
  });

  const revBeforeReplay = db.prepare(
    'SELECT library_revision FROM teacher_sync_revisions WHERE teacher_id=?'
  ).get('teacher').library_revision;

  let replayError = null;
  try {
    await saveTeacherLibraryEntry(env.DB, 'teacher', entryId, {
      library_type: 'lesson',
      base_revision: 0,
      save_id: 'save-create-1',
      data: frozenBytes,
    }, now + 1000);
  } catch (error) {
    replayError = error;
  }

  assert.ok(
    replayError && replayError.status === 409 && replayError.code === 'WORKSPACE_CHANGED',
    'RED-GREEN: replaying a frozen Library create after deletion must reject with 409 WORKSPACE_CHANGED'
  );
  assert.equal(await loadTeacherLibraryEntry(env.DB, 'teacher', entryId), null);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM media_references WHERE source_type='library_blob' AND source_id=?").get(entryId).n,
    0
  );
  assert.equal(
    db.prepare('SELECT library_revision FROM teacher_sync_revisions WHERE teacher_id=?').get('teacher').library_revision,
    revBeforeReplay
  );
});
