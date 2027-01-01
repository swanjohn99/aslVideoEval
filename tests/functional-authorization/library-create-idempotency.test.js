import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, gzip, decode, now} from './fixture.mjs';
import {handleClasses} from '../../cloudflare/classes-data/routes.js';
import {
  saveTeacherLibraryEntry,
  deleteTeacherLibraryEntry,
  loadTeacherLibraryEntry,
} from '../../cloudflare/library-blobs.js';

function seedVideo(db, id, ownerId, digestChar) {
  const mediaId = `mo-${id}`;
  db.prepare(
    `INSERT INTO media_objects(id,digest_alg,digest,size,object_key,state,unreferenced_at,created_at,updated_at)
     VALUES(?,'sha256-chunks-10m-v1',?,512,?,'ready',NULL,?,?)`
  ).run(mediaId, digestChar.repeat(64), `objects/${id}.mp4`, now, now);
  db.prepare(
    `INSERT INTO assets(id,owner_id,kind,filename,mime,size,metadata_json,created_at,updated_at,media_object_id)
     VALUES(?,?,'teacher-model',?,'video/mp4',512,'{}',?,?,?)`
  ).run(id, ownerId, `${id}.mp4`, now, now, mediaId);
}

function seedAttachment(db, id, ownerId, digestChar) {
  const mediaId = `mo-${id}`;
  db.prepare(
    `INSERT INTO media_objects(id,digest_alg,digest,size,object_key,state,unreferenced_at,created_at,updated_at)
     VALUES(?,'sha256-chunks-10m-v1',?,256,?,'ready',NULL,?,?)`
  ).run(mediaId, digestChar.repeat(64), `objects/${id}.pdf`, now, now);
  db.prepare(
    `INSERT INTO rich_text_attachments(id,owner_id,filename,size,created_at,ready,media_object_id)
     VALUES(?,?,'notes.pdf',256,?,1,?)`
  ).run(id, ownerId, now, mediaId);
}

function canonicalLibraryComment(entryId, libraryType, {text = 'Watch carefully', asset_id = null, attachmentId = null} = {}) {
  const children = [{type: 'text', text}];
  if (attachmentId) children.push({type: 'attachment', id: attachmentId, name: 'notes.pdf', size: 256, created_at: now});
  return {
    id: `c-${entryId}`,
    owner: {scope: 'library', libraryType, entryId, itemId: entryId},
    authorId: 'teacher',
    authorRole: 'teacher',
    purpose: 'instruction',
    content: {
      richText: asset_id ? [] : [{type: 'p', children}],
      videos: asset_id ? [{instanceId: `vi-${entryId}`, assetId: asset_id}] : []
    },
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: now,
    updatedAt: now
  };
}

function lessonDoc(id, {title = 'Fingerspelling Intro', asset_id = null, description = 'Watch carefully', attachmentId = null, revision = 1} = {}) {
  return {
    id,
    library_type: 'lesson',
    title,
    tags: ['asl1'],
    favorite: false,
    revision,
    comments: [canonicalLibraryComment(id, 'lesson', {text: description, asset_id, attachmentId})],
  };
}

function assignmentDoc(id, {title = 'Fingerspelling Quiz', asset_id = null, revision = 1} = {}) {
  return {
    id,
    library_type: 'assignment',
    title,
    tags: [],
    favorite: false,
    revision,
    comments: [canonicalLibraryComment(id, 'assignment', {text: 'Submit response', asset_id})],
    expected_response_format: 'written',
  };
}

function putLibraryRoute(env, user, entryId, {libraryType, baseRevision, saveId, bytes}) {
  const url = new URL(`/api/classes-data/teacher/library/${encodeURIComponent(entryId)}`, env.APP_ORIGIN);
  const headers = new Headers({
    Origin: env.APP_ORIGIN,
    'Content-Type': 'application/octet-stream',
    'X-Library-Type': libraryType,
    'X-Base-Revision': String(baseRevision),
    'X-Save-Id': saveId,
  });
  return handleClasses(new Request(url, {method: 'PUT', headers, body: bytes}), env, user, url.pathname);
}

function deleteLibraryRoute(env, user, entryId, {baseRevision, saveId}) {
  const url = new URL(`/api/classes-data/teacher/library/${encodeURIComponent(entryId)}`, env.APP_ORIGIN);
  const headers = new Headers({
    Origin: env.APP_ORIGIN,
    'X-Base-Revision': String(baseRevision),
    'X-Save-Id': saveId,
  });
  return handleClasses(new Request(url, {method: 'DELETE', headers}), env, user, url.pathname);
}

test('replaying the same frozen create request is idempotent without duplicate rows or media references', async t => {
  const {db, env, users} = fixture(t);
  seedVideo(db, 'vid-idem', 'teacher', '1');
  const entryId = 'lib-idem-1';
  const frozenBytes = gzip(lessonDoc(entryId, {asset_id: 'vid-idem'}));

  const first = await putLibraryRoute(env, users.teacher, entryId, {
    libraryType: 'lesson',
    baseRevision: 0,
    saveId: 'save-idem-1',
    bytes: frozenBytes,
  });
  assert.equal(first.status, 200, await first.clone().text());
  const firstBody = await first.json();
  assert.deepEqual(firstBody, {
    entry_id: entryId,
    library_type: 'lesson',
    revision: 1,
    save_id: 'save-idem-1',
    updated_at: now,
  });

  const revAfterFirst = db.prepare('SELECT library_revision FROM teacher_sync_revisions WHERE teacher_id=?').get('teacher').library_revision;
  const mediaAfterFirst = db.prepare("SELECT asset_id FROM media_references WHERE source_type='library_blob' AND source_id=?").all(entryId).map(r => r.asset_id);
  assert.deepEqual(mediaAfterFirst, ['vid-idem']);

  // Simulate lost acknowledgement: exact same frozen request replayed.
  const replay = await putLibraryRoute(env, users.teacher, entryId, {
    libraryType: 'lesson',
    baseRevision: 0,
    saveId: 'save-idem-1',
    bytes: frozenBytes,
  });
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), firstBody);

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM library_blobs WHERE entry_id=?').get(entryId).n, 1);
  assert.deepEqual(
    db.prepare("SELECT asset_id FROM media_references WHERE source_type='library_blob' AND source_id=?").all(entryId).map(r => r.asset_id),
    ['vid-idem']
  );
  assert.equal(
    db.prepare('SELECT library_revision FROM teacher_sync_revisions WHERE teacher_id=?').get('teacher').library_revision,
    revAfterFirst
  );
});

test('colliding create operations with a different save_id, type, or owner are rejected without overwrite', async t => {
  const {db, env, users} = fixture(t);
  seedVideo(db, 'vid-owner-a', 'teacher', '2');
  seedVideo(db, 'vid-owner-b', 'other-teacher', '3');
  const entryId = 'lib-collision-1';
  const originalBytes = gzip(lessonDoc(entryId, {title: 'Original Entry', asset_id: 'vid-owner-a'}));

  const created = await putLibraryRoute(env, users.teacher, entryId, {
    libraryType: 'lesson',
    baseRevision: 0,
    saveId: 'save-orig-1',
    bytes: originalBytes,
  });
  assert.equal(created.status, 200);

  // Different save_id on same entry_id by same owner -> 409 WORKSPACE_CHANGED.
  const diffSave = await putLibraryRoute(env, users.teacher, entryId, {
    libraryType: 'lesson',
    baseRevision: 0,
    saveId: 'save-other-op',
    bytes: gzip(lessonDoc(entryId, {title: 'Attempted Overwrite', asset_id: 'vid-owner-a'})),
  });
  assert.equal(diffSave.status, 409);
  assert.equal((await diffSave.json()).error.code, 'WORKSPACE_CHANGED');

  // Same save_id and owner, but mismatched library_type -> 409 WORKSPACE_CHANGED.
  const diffType = await putLibraryRoute(env, users.teacher, entryId, {
    libraryType: 'assignment',
    baseRevision: 0,
    saveId: 'save-orig-1',
    bytes: gzip(assignmentDoc(entryId, {title: 'Wrong Type Replay', asset_id: 'vid-owner-a'})),
  });
  assert.equal(diffType.status, 409);
  assert.equal((await diffType.json()).error.code, 'WORKSPACE_CHANGED');

  // Different owner attempting same entry_id & save_id with own media -> 409 WORKSPACE_CHANGED.
  const otherOwner = await putLibraryRoute(env, users['other-teacher'], entryId, {
    libraryType: 'lesson',
    baseRevision: 0,
    saveId: 'save-orig-1',
    bytes: gzip(lessonDoc(entryId, {title: 'Other Owner Hijack', asset_id: 'vid-owner-b'})),
  });
  assert.equal(otherOwner.status, 409);
  assert.equal((await otherOwner.json()).error.code, 'WORKSPACE_CHANGED');

  // Original row and media references remain untouched.
  const stored = await loadTeacherLibraryEntry(env.DB, 'teacher', entryId);
  assert.equal(stored.revision, 1);
  assert.equal(stored.library_type, 'lesson');
  assert.equal(decode(stored.data).title, 'Original Entry');
  assert.deepEqual(
    db.prepare("SELECT asset_id FROM media_references WHERE source_type='library_blob' AND source_id=?").all(entryId).map(r => r.asset_id),
    ['vid-owner-a']
  );
});

test('replaying a frozen create after a later edit rejects with 409 and preserves the newer revision', async t => {
  const {db, env, users} = fixture(t);
  seedVideo(db, 'vid-v1', 'teacher', '4');
  seedVideo(db, 'vid-v2', 'teacher', '5');
  const entryId = 'lib-edited-1';
  const createBytes = gzip(lessonDoc(entryId, {title: 'V1 Title', asset_id: 'vid-v1', revision: 1}));
  const editBytes = gzip(lessonDoc(entryId, {title: 'V2 Edited Title', asset_id: 'vid-v2', revision: 2}));

  assert.equal((await putLibraryRoute(env, users.teacher, entryId, {
    libraryType: 'lesson',
    baseRevision: 0,
    saveId: 'save-v1',
    bytes: createBytes,
  })).status, 200);

  assert.equal((await putLibraryRoute(env, users.teacher, entryId, {
    libraryType: 'lesson',
    baseRevision: 1,
    saveId: 'save-v2',
    bytes: editBytes,
  })).status, 200);

  const revBeforeReplay = db.prepare('SELECT library_revision FROM teacher_sync_revisions WHERE teacher_id=?').get('teacher').library_revision;

  const replay = await putLibraryRoute(env, users.teacher, entryId, {
    libraryType: 'lesson',
    baseRevision: 0,
    saveId: 'save-v1',
    bytes: createBytes,
  });
  assert.equal(replay.status, 409);
  assert.equal((await replay.json()).error.code, 'WORKSPACE_CHANGED');

  const stored = await loadTeacherLibraryEntry(env.DB, 'teacher', entryId);
  assert.equal(stored.revision, 2);
  assert.equal(decode(stored.data).title, 'V2 Edited Title');
  assert.deepEqual(
    db.prepare("SELECT asset_id FROM media_references WHERE source_type='library_blob' AND source_id=?").all(entryId).map(r => r.asset_id),
    ['vid-v2']
  );
  assert.equal(
    db.prepare('SELECT library_revision FROM teacher_sync_revisions WHERE teacher_id=?').get('teacher').library_revision,
    revBeforeReplay
  );
});

test('replaying a frozen create after deletion rejects with 409 without resurrection or media re-registration', async t => {
  const {db, env, users} = fixture(t);
  seedVideo(db, 'vid-del', 'teacher', '6');
  const entryId = 'lib-deleted-1';
  const createBytes = gzip(lessonDoc(entryId, {title: 'Deleted Entry', asset_id: 'vid-del'}));

  assert.equal((await putLibraryRoute(env, users.teacher, entryId, {
    libraryType: 'lesson',
    baseRevision: 0,
    saveId: 'save-del-create',
    bytes: createBytes,
  })).status, 200);

  assert.equal((await deleteLibraryRoute(env, users.teacher, entryId, {
    baseRevision: 1,
    saveId: 'save-del-remove',
  })).status, 200);

  const revAfterDelete = db.prepare('SELECT library_revision FROM teacher_sync_revisions WHERE teacher_id=?').get('teacher').library_revision;

  // Replay of exact original create fails with 409 and does not resurrect.
  const replay = await putLibraryRoute(env, users.teacher, entryId, {
    libraryType: 'lesson',
    baseRevision: 0,
    saveId: 'save-del-create',
    bytes: createBytes,
  });
  assert.equal(replay.status, 409);
  assert.equal((await replay.json()).error.code, 'WORKSPACE_CHANGED');

  // New save_id reusing the deleted entry_id also fails with 409.
  const reuse = await putLibraryRoute(env, users.teacher, entryId, {
    libraryType: 'lesson',
    baseRevision: 0,
    saveId: 'save-del-new-op',
    bytes: createBytes,
  });
  assert.equal(reuse.status, 409);
  assert.equal((await reuse.json()).error.code, 'WORKSPACE_CHANGED');

  assert.equal(await loadTeacherLibraryEntry(env.DB, 'teacher', entryId), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM library_blobs WHERE entry_id=?').get(entryId).n, 0);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM media_references WHERE source_type='library_blob' AND source_id=?").get(entryId).n,
    0
  );
  assert.equal(
    db.prepare('SELECT library_revision FROM teacher_sync_revisions WHERE teacher_id=?').get('teacher').library_revision,
    revAfterDelete
  );

  // Deleting the owning user cascades cleanly without trigger foreign-key errors.
  const tempEntry = 'lib-cascade-1';
  await saveTeacherLibraryEntry(env.DB, 'other-teacher', tempEntry, {
    library_type: 'lesson',
    base_revision: 0,
    save_id: 'save-cascade-1',
    data: gzip(lessonDoc(tempEntry)),
  }, now);
  assert.doesNotThrow(() => {
    db.prepare('DELETE FROM users WHERE id=?').run('other-teacher');
  });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM library_deleted_entries WHERE entry_id=?').get(tempEntry).n, 0);
});

test('create and replay preserve owner, media, and nested link authorization checks', async t => {
  const {db, env, users} = fixture(t);
  seedVideo(db, 'vid-private', 'teacher', '7');
  seedAttachment(db, 'attachment:00000000-0000-4000-8000-000000000001', 'teacher', '8');
  const linkedLessonId = 'lib-linked-target';

  await saveTeacherLibraryEntry(env.DB, 'teacher', linkedLessonId, {
    library_type: 'lesson',
    base_revision: 0,
    save_id: 'save-target-1',
    data: gzip(lessonDoc(linkedLessonId)),
  }, now);

  // Another teacher cannot create a Library entry referencing teacher's video.
  const foreignVideo = await putLibraryRoute(env, users['other-teacher'], 'lib-foreign-vid', {
    libraryType: 'lesson',
    baseRevision: 0,
    saveId: 'save-foreign-vid',
    bytes: gzip(lessonDoc('lib-foreign-vid', {asset_id: 'vid-private'})),
  });
  assert.equal(foreignVideo.status, 403);
  assert.equal((await foreignVideo.json()).error.code, 'FORBIDDEN');

  // Another teacher cannot create a Library entry referencing teacher's attachment.
  const foreignAttachment = await putLibraryRoute(env, users['other-teacher'], 'lib-foreign-att', {
    libraryType: 'lesson',
    baseRevision: 0,
    saveId: 'save-foreign-att',
    bytes: gzip(lessonDoc('lib-foreign-att', {attachmentId: 'attachment:00000000-0000-4000-8000-000000000001'})),
  });
  assert.equal(foreignAttachment.status, 403, await foreignAttachment.clone().text());
  assert.equal((await foreignAttachment.json()).error.code, 'FORBIDDEN');

  // Deleting a nested link target causes create/replay referencing it to fail with 403.
  await deleteTeacherLibraryEntry(env.DB, 'teacher', linkedLessonId, {
    base_revision: 1,
    save_id: 'delete-target-1',
  });
  const unitWithDeletedLink = {
    id: 'lib-unit-dead-link',
    library_type: 'unit',
    title: 'Unit With Deleted Link',
    tags: [],
    favorite: false,
    revision: 1,
    items: [{
      id: 'slot-1',
      slot_id: 'slot-1',
      type: 'lesson',
      title: 'Deleted Target',
      library_id: linkedLessonId,
      reuse_mode: 'link',
      source: {mode: 'link', library_id: linkedLessonId},
    }],
  };
  const deadLink = await putLibraryRoute(env, users.teacher, 'lib-unit-dead-link', {
    libraryType: 'unit',
    baseRevision: 0,
    saveId: 'save-dead-link',
    bytes: gzip(unitWithDeletedLink),
  });
  assert.equal(deadLink.status, 403);
  assert.equal((await deadLink.json()).error.code, 'FORBIDDEN');
});
