import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {
  loadStudentResponse,
  loadTeacherAssignmentResponses,
  saveStudentResponse,
  saveTeacherFeedback
} from '../../../cloudflare/response-comment-blobs.js';
import {createRichTextParagraph} from '../../../shared/classes-data/studio-records.js';
import {defaultAssessment} from '../../../shared/classes-data/instructional-content.js';
import {computeQuizCorrectness} from '../../../shared/classes-data/quiz-submission.js';
import {evaluateStudioPolicy} from '../../../shared/classes-data/studio-policy.js';

const migrations = await Promise.all([
  '0127_class_blobs.sql',
  '0128_class_blob_invitations.sql',
  '0129_class_blob_assets.sql',
  '0130_response_and_comment_blobs.sql',
  '0137_student_thread_reviews.sql',
  '0131_assignment_activity_index.sql',
  '0133_class_assignment_activity.sql',
  '0136_d1_read_efficiency_followup.sql',
  '0141_studio_comment_attachments.sql',
  '0140_student_visible_feedback_revision.sql',
  '9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzz_assignment_student_access.sql'
].map(name => readFile(new URL(`../../../migrations-personal/${name}`, import.meta.url), 'utf8')));

function d1(sqlDb) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          const stmt = sqlDb.prepare(sql);
          return {
            async first() { return stmt.get(...args) ?? null; },
            async all() { return {results: stmt.all(...args)}; },
            async run() {
              const res = stmt.run(...args);
              return {success: true, meta: {changes: res.changes}};
            }
          };
        }
      };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    }
  };
}

async function gzipJsonBytes(value) {
  const stream = new Blob([new TextEncoder().encode(JSON.stringify(value))])
    .stream()
    .pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function makeTeacherQuizReviewEnv() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, display_name TEXT, studio_view TEXT, onboarding_pending INTEGER DEFAULT 0);
    CREATE TABLE assets (id TEXT PRIMARY KEY, owner_id TEXT, status TEXT);
    CREATE TABLE rich_text_attachments (id TEXT PRIMARY KEY, owner_id TEXT, status TEXT);
  `);
  for (const sql of migrations) sqlite.exec(sql);
  sqlite.prepare('INSERT INTO users(id,email,display_name) VALUES (?,?,?)').run('teacher-1', 't@example.edu', 'Teacher');
  sqlite.prepare('INSERT INTO users(id,email,display_name) VALUES (?,?,?)').run('student-1', 's1@example.edu', 'Student One');
  sqlite.prepare('INSERT INTO assets(id,owner_id,status) VALUES (?,?,?)').run('fb-clip-1', 'teacher-1', 'ready');
  sqlite.prepare('INSERT INTO assets(id,owner_id,status) VALUES (?,?,?)').run('fb-clip-overall', 'teacher-1', 'ready');

  const owner = {scope: 'class', classId: 'c1', itemId: 'quiz-1'};
  const quizItem = {
    id: 'quiz-1',
    type: 'assignment',
    title: 'Signed Quiz',
    publication_state: 'published',
    starts_at: null,
    ends_at: null,
    group_id: 'g-quiz',
    version: 1,
    predecessor_id: null,
    grace_days: 0,
    closes_at: null,
    close_origin: null,
    definition_revision: 'rev1',
    quiz_mode: true,
    assessment: defaultAssessment('submission'),
    comments: [{
      id: 'inst-1',
      owner,
      authorId: 'teacher-1',
      authorRole: 'teacher',
      purpose: 'instruction',
      content: {richText: [], videos: [{instanceId: 'vid-1', assetId: 'asset-1'}]},
      status: 'published',
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: 1000,
      updatedAt: 1000
    }],
    annotations: [
      {
        id: 'q-mc',
        owner,
        authorId: 'teacher-1',
        authorRole: 'teacher',
        purpose: 'quizQuestion',
        videoInstanceId: 'vid-1',
        timestampMs: 2500,
        content: {richText: createRichTextParagraph('Identify the sign'), videos: []},
        question: {
          format: 'multiple_choice',
          options: [{id: 'opt-a', text: 'Hello'}, {id: 'opt-b', text: 'Thank you'}],
          correctOptionId: 'opt-a'
        },
        status: 'published',
        createdAt: 1000,
        updatedAt: 1000
      },
      {
        id: 'q-written',
        owner,
        authorId: 'teacher-1',
        authorRole: 'teacher',
        purpose: 'quizQuestion',
        videoInstanceId: 'vid-1',
        timestampMs: 6000,
        content: {richText: createRichTextParagraph('Describe the non-manual marker.'), videos: []},
        question: {format: 'written'},
        status: 'published',
        createdAt: 1000,
        updatedAt: 1000
      }
    ]
  };

  const courseDoc = {
    id: 'c1',
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: 1000,
    ends_at: null,
    timezone: 'UTC',
    deadline_time: '23:59',
    units: [{
      id: 'u1',
      title: 'Unit 1',
      publication_state: 'published',
      starts_at: null,
      ends_at: null,
      items: [quizItem]
    }]
  };

  const bytes = await gzipJsonBytes(courseDoc);
  sqlite.prepare(`
    INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at)
    VALUES ('c1','teacher-1',1,1,1,'save-1',?,?,0,1000)
  `).run(bytes, bytes);
  sqlite.prepare(`
    INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES ('m1','c1','s1@example.edu','student-1',1000)
  `).run();

  const db = d1(sqlite);
  // Student answers both questions and explicitly submits
  await saveStudentResponse(db, 'student-1', 'quiz-1', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 0, client_request_id: 'a1',
    patch: {quizAnswer: {questionId: 'q-mc', format: 'multiple_choice', selectedOptionId: 'opt-a', textAnswer: null, answeredAt: 2000}}
  }, 2000);
  await saveStudentResponse(db, 'student-1', 'quiz-1', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 1, client_request_id: 'a2',
    patch: {quizAnswer: {questionId: 'q-written', format: 'written', selectedOptionId: null, textAnswer: 'Raised eyebrows for yes/no question.', answeredAt: 2100}}
  }, 2100);
  await saveStudentResponse(db, 'student-1', 'quiz-1', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 2, client_request_id: 'submit-1',
    patch: {submitQuiz: true}
  }, 3000);

  return {db, quizItem};
}

test('teacher policy allows overall quiz feedback and written feedback editing, but blocks arbitrary timed feedback timestamps', () => {
  const policy = evaluateStudioPolicy({
    role: 'teacher',
    mode: 'evaluation',
    itemType: 'assignment',
    isPublished: true,
    hasAccess: true,
    isQuizAssignment: true
  });
  assert.equal(policy.can('addGeneralFeedback'), true);
  assert.equal(policy.can('editTimedFeedback'), true);
  assert.equal(policy.can('addTimedFeedback'), false);
});

test('teacher can save and publish written quiz feedback at fixed timestamp + overall text/video feedback, and student sees published feedback', async () => {
  const {db, quizItem} = await makeTeacherQuizReviewEnv();

  // Submitted quiz appears in teacher evaluation
  const list = await loadTeacherAssignmentResponses(db, 'teacher-1', 'quiz-1', 'c1');
  assert.equal(list.length, 1);

  // Automatic evaluation for MC
  const studentResp = await loadStudentResponse(db, 'student-1', 'quiz-1');
  assert.deepEqual(
    computeQuizCorrectness(quizItem, studentResp.submitted_data.quizAnswers),
    {'q-mc': {isCorrect: true}}
  );

  // Save written question feedback (text + video clip + privateNote) AND overall text + video feedback
  const saved = await saveTeacherFeedback(db, 'teacher-1', 'quiz-1', 'student-1', {
    expected_teacher_revision: 0,
    client_request_id: 'tf-1',
    teacher_feedback: {
      schemaVersion: 2,
      comments: [
        {
          id: 'gf-text',
          purpose: 'generalFeedback',
          parentId: 'quiz-1',
          content: {richText: createRichTextParagraph('Great overall work on this quiz!'), videos: []},
          status: 'draft',
          createdAt: 4000,
          updatedAt: 4000
        },
        {
          id: 'gf-video',
          purpose: 'generalFeedback',
          parentId: 'quiz-1',
          content: {richText: [], videos: [{instanceId: 'gf-vi-1', assetId: 'fb-clip-overall'}]},
          status: 'draft',
          createdAt: 4001,
          updatedAt: 4001
        }
      ],
      annotations: [
        {
          id: 'wf-1',
          purpose: 'timedFeedback',
          videoInstanceId: 'vid-1',
          timestampMs: 6000,
          questionId: 'q-written',
          content: {
            richText: createRichTextParagraph('Nice observation about eyebrows.'),
            videos: [{instanceId: 'wf-vi-1', assetId: 'fb-clip-1'}]
          },
          privateNote: 'Internal note for teacher only',
          status: 'draft',
          createdAt: 4002,
          updatedAt: 4002
        }
      ]
    },
    publish: true,
    publish_all: true
  }, 4010);

  assert.equal(saved.locked, true);
  assert.equal(saved.published_feedback_data.comments.length, 2);
  assert.equal(saved.published_feedback_data.annotations.length, 1);
  assert.equal(saved.published_feedback_data.annotations[0].questionId, 'q-written');
  assert.equal(saved.published_feedback_data.annotations[0].timestampMs, 6000);
  assert.equal('privateNote' in saved.published_feedback_data.annotations[0], false);

  // Student reads back published feedback with questionId preserved and privateNote stripped
  const afterStudent = await loadStudentResponse(db, 'student-1', 'quiz-1');
  assert.equal(afterStudent.published_feedback_data.comments.length, 2);
  assert.equal(afterStudent.published_feedback_data.annotations.length, 1);
  assert.equal(afterStudent.published_feedback_data.annotations[0].questionId, 'q-written');
  assert.equal('privateNote' in afterStudent.published_feedback_data.annotations[0], false);
});

test('server rejects manual feedback on multiple-choice questions and rejects tampered question timestamps or videos', async () => {
  const {db} = await makeTeacherQuizReviewEnv();

  // 1. Multiple-choice question cannot receive manual timedFeedback
  await assert.rejects(
    () => saveTeacherFeedback(db, 'teacher-1', 'quiz-1', 'student-1', {
      expected_teacher_revision: 0,
      client_request_id: 'tf-mc-bad',
      teacher_feedback: {
        schemaVersion: 2,
        comments: [],
        annotations: [{
          id: 'bad-mc-fb',
          purpose: 'timedFeedback',
          videoInstanceId: 'vid-1',
          timestampMs: 2500,
          questionId: 'q-mc',
          content: {richText: createRichTextParagraph('Manual MC feedback'), videos: []},
          status: 'draft',
          createdAt: 4100,
          updatedAt: 4100
        }]
      }
    }, 4100),
    err => err.code === 'INVALID_REQUEST' && err.status === 400
  );

  // 2. Tampered timestampMs on written question is rejected (timestamps are fixed and inherited)
  await assert.rejects(
    () => saveTeacherFeedback(db, 'teacher-1', 'quiz-1', 'student-1', {
      expected_teacher_revision: 0,
      client_request_id: 'tf-ts-bad',
      teacher_feedback: {
        schemaVersion: 2,
        comments: [],
        annotations: [{
          id: 'bad-ts-fb',
          purpose: 'timedFeedback',
          videoInstanceId: 'vid-1',
          timestampMs: 6500,
          questionId: 'q-written',
          content: {richText: createRichTextParagraph('Moved timestamp'), videos: []},
          status: 'draft',
          createdAt: 4200,
          updatedAt: 4200
        }]
      }
    }, 4200),
    err => err.code === 'INVALID_REQUEST' && err.status === 400
  );

  // 3. Wrong videoInstanceId on written question is rejected
  await assert.rejects(
    () => saveTeacherFeedback(db, 'teacher-1', 'quiz-1', 'student-1', {
      expected_teacher_revision: 0,
      client_request_id: 'tf-vid-bad',
      teacher_feedback: {
        schemaVersion: 2,
        comments: [],
        annotations: [{
          id: 'bad-vid-fb',
          purpose: 'timedFeedback',
          videoInstanceId: 'vid-wrong',
          timestampMs: 6000,
          questionId: 'q-written',
          content: {richText: createRichTextParagraph('Wrong video'), videos: []},
          status: 'draft',
          createdAt: 4300,
          updatedAt: 4300
        }]
      }
    }, 4300),
    err => err.code === 'INVALID_REQUEST' && err.status === 400
  );
});
