import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {canReadAssignmentVideo} from '../../cloudflare/response-comment-blobs.js';
import {RECORD_SCHEMA_VERSION} from '../../shared/classes-data/studio-records.js';

async function gzipJsonBytes(value) {
  const stream = new Blob([new TextEncoder().encode(JSON.stringify(value))])
    .stream()
    .pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function createSqliteD1(db) {
  return {
    prepare(sql) {
      return {
        bind(...params) {
          const stmt = db.prepare(sql);
          return {
            async first() {
              return stmt.get(...params) ?? null;
            },
            async all() {
              return {results: stmt.all(...params)};
            },
            async run() {
              return stmt.run(...params);
            }
          };
        }
      };
    }
  };
}

function createAssignmentAuthDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE class_blobs (
      class_id TEXT PRIMARY KEY,
      teacher_id TEXT NOT NULL,
      marked_for_deletion INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1,
      student_revision INTEGER NOT NULL DEFAULT 1,
      data BLOB,
      student_data BLOB
    );
    CREATE TABLE class_blob_memberships (
      class_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      PRIMARY KEY (class_id, user_id)
    );
    CREATE TABLE class_blob_invitation_removals (
      class_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      PRIMARY KEY (class_id, user_id)
    );
    CREATE TABLE assignment_student_access (
      class_id TEXT NOT NULL,
      assignment_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      PRIMARY KEY (class_id, assignment_id, student_id)
    );
    CREATE TABLE class_blob_assignment_restrictions (
      class_id TEXT NOT NULL,
      assignment_id TEXT NOT NULL,
      PRIMARY KEY (class_id, assignment_id)
    );
    CREATE TABLE class_blob_assignment_grants (
      class_id TEXT NOT NULL,
      assignment_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      PRIMARY KEY (class_id, assignment_id, user_id)
    );
    CREATE TABLE assignment_response_blobs (
      class_id TEXT NOT NULL,
      assignment_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      submitted_data BLOB,
      teacher_feedback_data BLOB,
      published_feedback_data BLOB,
      PRIMARY KEY (class_id, assignment_id, student_id)
    );
    CREATE TABLE media_references (
      asset_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      retired_at INTEGER,
      expires_at INTEGER
    );
  `);
  return {raw: db, d1: createSqliteD1(db)};
}

test('1. Removed legacy modules and obsolete foreground/comment-queue paths stay absent', async () => {
  const removed = [
    '../web/assignment-draft-controls.js',
    '../web/assignment-response-policy.js',
    '../web/ordinary-submission-contract.js',
    '../web/student-class-preferences.js'
  ];
  for (const rel of removed) {
    assert.equal(existsSync(new URL(rel, import.meta.url)), false, `${rel} should remain removed`);
  }

  const mediaSessionSource = await readFile(new URL('../../web/media-session.js', import.meta.url), 'utf8');
  assert.doesNotMatch(mediaSessionSource, /\benqueueComment\s*\(/);
  assert.doesNotMatch(mediaSessionSource, /\bcommentQueueAvailable\b/);

  const discussionSource = await readFile(new URL('../../web/unit-discussion.js', import.meta.url), 'utf8');
  const saveFnMatch = discussionSource.match(/async function savePendingComposerVideo\([\s\S]*?\n {2}\}/);
  assert.ok(saveFnMatch, 'savePendingComposerVideo should exist');
  assert.doesNotMatch(saveFnMatch[0], /awaitSynced/, 'savePendingComposerVideo must not block on foreground awaitSynced');
});

test('2. Embedded Studio timed-instruction button wires acceptVideo so it uses local-first acceptance instead of studioMediaIntents', async () => {
  const discussionSource = await readFile(new URL('../../web/unit-discussion.js', import.meta.url), 'utf8');
  const handlerMatch = discussionSource.match(/function openEmbeddedFeedbackEditor\(\)[\s\S]*?\n {2}\}/);
  assert.ok(handlerMatch, 'openEmbeddedFeedbackEditor helper should exist');
  assert.match(
    handlerMatch[0],
    /onAcceptTimedInstructionVideo/,
    'embedded timed-instruction button must wire onAcceptTimedInstructionVideo into teacherEvaluation.open'
  );
  assert.match(
    handlerMatch[0],
    /acceptVideo:\s*\(\{file:\s*videoFile,\s*annotation\}\)\s*=>\s*onAcceptTimedInstructionVideo/,
    'embedded timed-instruction button must pass acceptVideo callback to avoid legacy studioMediaIntents fallback'
  );
});

test('3. Cross-account assignment video authorization: student submission -> teacher playback, published feedback -> student playback, and denials', async () => {
  const {raw, d1} = createAssignmentAuthDb();
  const classData = await gzipJsonBytes({
    id: 'class-1',
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: 1000,
    ends_at: null,
    units: [{
      id: 'unit-1',
      title: 'Unit 1',
      publication_state: 'published',
      starts_at: 1000,
      ends_at: null,
      items: [{
        id: 'assign-1',
        type: 'assignment',
        title: 'Assignment 1',
        publication_state: 'published',
        starts_at: 1000,
        ends_at: null
      }]
    }]
  });

  raw.prepare('INSERT INTO class_blobs (class_id, teacher_id, marked_for_deletion, revision, student_revision, data, student_data) VALUES (?, ?, 0, 1, 1, ?, ?)')
    .run('class-1', 'teacher-1', classData, classData);
  raw.prepare('INSERT INTO class_blob_memberships (class_id, user_id) VALUES (?, ?)')
    .run('class-1', 'student-a');
  raw.prepare('INSERT INTO class_blob_memberships (class_id, user_id) VALUES (?, ?)')
    .run('class-1', 'student-b');

  const submittedDoc = await gzipJsonBytes({
    schemaVersion: RECORD_SCHEMA_VERSION,
    comments: [{
      id: 'sub-1',
      owner: {scope: 'class', classId: 'class-1', itemId: 'assign-1', studentId: 'student-a'},
      authorId: 'student-a',
      authorRole: 'student',
      purpose: 'videoSubmission',
      content: {richText: [], videos: [{instanceId: 'vi-1', assetId: 'asset-sub-1'}]},
      status: 'published',
      createdAt: 1000,
      updatedAt: 1000
    }],
    annotations: []
  });

  const draftFeedbackDoc = await gzipJsonBytes({
    schemaVersion: RECORD_SCHEMA_VERSION,
    comments: [],
    annotations: [{
      id: 'fb-draft-1',
      owner: {scope: 'class', classId: 'class-1', itemId: 'assign-1', studentId: 'student-a'},
      authorId: 'teacher-1',
      authorRole: 'teacher',
      purpose: 'timedFeedback',
      videoInstanceId: 'vi-1',
      timestampMs: 800,
      content: {richText: [], videos: [{instanceId: 'vi-draft', assetId: 'asset-fb-draft'}]},
      status: 'draft',
      createdAt: 2000,
      updatedAt: 2000
    }]
  });

  const publishedFeedbackDoc = await gzipJsonBytes({
    schemaVersion: RECORD_SCHEMA_VERSION,
    comments: [],
    annotations: [{
      id: 'fb-pub-1',
      owner: {scope: 'class', classId: 'class-1', itemId: 'assign-1', studentId: 'student-a'},
      authorId: 'teacher-1',
      authorRole: 'teacher',
      purpose: 'timedFeedback',
      videoInstanceId: 'vi-1',
      timestampMs: 1000,
      content: {richText: [], videos: [{instanceId: 'vi-pub', assetId: 'asset-fb-pub'}]},
      status: 'published',
      createdAt: 3000,
      updatedAt: 3000
    }, {
      id: 'ann-pub-1',
      owner: {scope: 'class', classId: 'class-1', itemId: 'assign-1', studentId: 'student-a'},
      authorId: 'teacher-1',
      authorRole: 'teacher',
      purpose: 'timedFeedback',
      videoInstanceId: 'vi-1',
      timestampMs: 1200,
      content: {richText: [], videos: [{instanceId: 'vi-timed', assetId: 'asset-fb-timed'}]},
      status: 'published',
      createdAt: 3100,
      updatedAt: 3100
    }]
  });

  raw.prepare(`
    INSERT INTO assignment_response_blobs
      (class_id, assignment_id, student_id, submitted_data, teacher_feedback_data, published_feedback_data)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('class-1', 'assign-1', 'student-a', submittedDoc, draftFeedbackDoc, publishedFeedbackDoc);

  const sourceId = JSON.stringify(['assign-1', 'student-a']);
  raw.prepare('INSERT INTO media_references (asset_id, source_type, source_id, retired_at, expires_at) VALUES (?, ?, ?, NULL, NULL)')
    .run('asset-sub-1', 'assignment_response', sourceId);
  raw.prepare('INSERT INTO media_references (asset_id, source_type, source_id, retired_at, expires_at) VALUES (?, ?, ?, NULL, NULL)')
    .run('asset-fb-pub', 'assignment_published_feedback', sourceId);
  raw.prepare('INSERT INTO media_references (asset_id, source_type, source_id, retired_at, expires_at) VALUES (?, ?, ?, NULL, NULL)')
    .run('asset-fb-timed', 'assignment_published_feedback', sourceId);
  // Draft feedback asset has no published reference (even if mistakenly referenced, it is not in published_feedback_data).
  raw.prepare('INSERT INTO media_references (asset_id, source_type, source_id, retired_at, expires_at) VALUES (?, ?, ?, NULL, NULL)')
    .run('asset-fb-draft', 'assignment_published_feedback', sourceId);

  const subAsset = {id: 'asset-sub-1', owner_id: 'student-a'};
  assert.equal(await canReadAssignmentVideo(d1, 'teacher-1', subAsset), true, 'authorized teacher can play student submission video');
  assert.equal(await canReadAssignmentVideo(d1, 'teacher-other', subAsset), false, 'unrelated teacher is denied');
  assert.equal(await canReadAssignmentVideo(d1, 'student-b', subAsset), false, 'unrelated student is denied');

  const pubFeedbackAsset = {id: 'asset-fb-pub', owner_id: 'teacher-1'};
  const timedFeedbackAsset = {id: 'asset-fb-timed', owner_id: 'teacher-1'};
  const draftFeedbackAsset = {id: 'asset-fb-draft', owner_id: 'teacher-1'};

  assert.equal(await canReadAssignmentVideo(d1, 'student-a', pubFeedbackAsset), true, 'owning student can play published general feedback video');
  assert.equal(await canReadAssignmentVideo(d1, 'student-a', timedFeedbackAsset), true, 'owning student can play published timed feedback video');
  assert.equal(await canReadAssignmentVideo(d1, 'student-a', draftFeedbackAsset), false, 'student cannot play unpublished draft feedback video');
  assert.equal(await canReadAssignmentVideo(d1, 'student-b', pubFeedbackAsset), false, 'unrelated student cannot play another student feedback video');

  // Revoked/retired media reference denies access.
  raw.prepare('UPDATE media_references SET retired_at = 5000 WHERE asset_id = ?').run('asset-sub-1');
  assert.equal(await canReadAssignmentVideo(d1, 'teacher-1', subAsset), false, 'retired submission media reference is denied');

  // Soft-deleted class denies access even for active published feedback reference.
  raw.prepare('UPDATE class_blobs SET marked_for_deletion = 1 WHERE class_id = ?').run('class-1');
  assert.equal(await canReadAssignmentVideo(d1, 'student-a', pubFeedbackAsset), false, 'deleted class denies feedback playback');
});
