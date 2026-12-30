import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {
  loadStudentResponse,
  loadStudentResponseRevisions,
  loadTeacherAssignmentResponses,
  loadTeacherStudentResponse,
  saveStudentResponse,
  saveTeacherFeedback
} from '../../../cloudflare/response-comment-blobs.js';
import {loadParticipation} from '../../../cloudflare/assignment-sync.js';
import {createMemoryClassStorage} from '../../../web/classes-data/workspace-store.js';
import {createStudentResponseStore} from '../../../web/classes-data/student-response-store.js';
import {
  createRichTextParagraph,
  projectAnnotationForStudent
} from '../../../shared/classes-data/studio-records.js';
import {defaultAssessment} from '../../../shared/classes-data/instructional-content.js';
import {
  computeQuizLifecycleState,
  evaluateQuizCompletion
} from '../../../shared/classes-data/quiz-submission.js';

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

async function makeMultiVideoQuizEnv() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, display_name TEXT, studio_view TEXT, onboarding_pending INTEGER DEFAULT 0);
    CREATE TABLE assets (id TEXT PRIMARY KEY, owner_id TEXT, status TEXT);
    CREATE TABLE rich_text_attachments (id TEXT PRIMARY KEY, owner_id TEXT, status TEXT);
  `);
  for (const sql of migrations) sqlite.exec(sql);
  sqlite.prepare('INSERT INTO users(id,email,display_name) VALUES (?,?,?)').run('teacher-1', 't@example.edu', 'Teacher');
  sqlite.prepare('INSERT INTO users(id,email,display_name) VALUES (?,?,?)').run('student-1', 's1@example.edu', 'Student One');
  sqlite.prepare('INSERT INTO users(id,email,display_name) VALUES (?,?,?)').run('student-2', 's2@example.edu', 'Student Two');

  const quizOwner = {scope: 'class', classId: 'c1', itemId: 'quiz-1'};
  const ordOwner = {scope: 'class', classId: 'c1', itemId: 'ord-1'};
  const quizItem = {
    id: 'quiz-1',
    type: 'assignment',
    title: 'Multi-Video Quiz',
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
    comments: [
      {
        id: 'inst-v1',
        owner: quizOwner,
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
      },
      {
        id: 'inst-v2',
        owner: quizOwner,
        authorId: 'teacher-1',
        authorRole: 'teacher',
        purpose: 'instruction',
        content: {richText: [], videos: [{instanceId: 'vid-2', assetId: 'asset-2'}]},
        status: 'published',
        parentId: null,
        videoInstanceId: null,
        timestampMs: null,
        createdAt: 1001,
        updatedAt: 1001
      }
    ],
    annotations: [
      {
        id: 'q-mc-keyed',
        owner: quizOwner,
        authorId: 'teacher-1',
        authorRole: 'teacher',
        purpose: 'quizQuestion',
        videoInstanceId: 'vid-1',
        timestampMs: 2000,
        content: {richText: createRichTextParagraph('Which sign?'), videos: []},
        question: {
          format: 'multiple_choice',
          options: [{id: 'opt-a', text: 'Hello'}, {id: 'opt-b', text: 'Thanks'}],
          correctOptionId: 'opt-a'
        },
        status: 'published',
        createdAt: 1000,
        updatedAt: 1000
      },
      {
        id: 'q-mc-neutral',
        owner: quizOwner,
        authorId: 'teacher-1',
        authorRole: 'teacher',
        purpose: 'quizQuestion',
        videoInstanceId: 'vid-1',
        timestampMs: 5000,
        content: {richText: createRichTextParagraph('Pick preference'), videos: []},
        question: {
          format: 'multiple_choice',
          options: [{id: 'opt-x', text: 'Left'}, {id: 'opt-y', text: 'Right'}],
          correctOptionId: null
        },
        status: 'published',
        createdAt: 1000,
        updatedAt: 1000
      },
      {
        id: 'q-written',
        owner: quizOwner,
        authorId: 'teacher-1',
        authorRole: 'teacher',
        purpose: 'quizQuestion',
        videoInstanceId: 'vid-2',
        timestampMs: 3000,
        content: {richText: createRichTextParagraph('Explain the movement.'), videos: []},
        question: {format: 'written'},
        status: 'published',
        createdAt: 1000,
        updatedAt: 1000
      },
      {
        id: 'q-draft',
        owner: quizOwner,
        authorId: 'teacher-1',
        authorRole: 'teacher',
        purpose: 'quizQuestion',
        videoInstanceId: 'vid-2',
        timestampMs: 6000,
        content: {richText: createRichTextParagraph('Draft question'), videos: []},
        question: {format: 'written'},
        status: 'draft',
        createdAt: 1000,
        updatedAt: 1000
      }
    ]
  };

  const ordinaryItem = {
    id: 'ord-1',
    type: 'assignment',
    title: 'Ordinary Assignment',
    publication_state: 'published',
    starts_at: null,
    ends_at: null,
    group_id: 'g-ord',
    version: 1,
    predecessor_id: null,
    grace_days: 0,
    closes_at: null,
    close_origin: null,
    definition_revision: 'ord-rev1',
    assessment: defaultAssessment('submission'),
    comments: [{
      id: 'ord-inst-1',
      owner: ordOwner,
      authorId: 'teacher-1',
      authorRole: 'teacher',
      purpose: 'instruction',
      content: {richText: createRichTextParagraph('Write a summary.'), videos: []},
      status: 'published',
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: 1000,
      updatedAt: 1000
    }],
    annotations: []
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
      items: [quizItem, ordinaryItem]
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
  sqlite.prepare(`
    INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES ('m2','c1','s2@example.edu','student-2',1000)
  `).run();

  return {db: d1(sqlite), sqlite, quizItem, ordinaryItem};
}

test('partial and final answers do not auto-submit; whitespace written answers rejected; explicit submit succeeds only when complete', async () => {
  const {db, quizItem} = await makeMultiVideoQuizEnv();

  // Draft question is excluded from required count (3 published across 2 videos)
  const initialCompletion = evaluateQuizCompletion(quizItem, []);
  assert.equal(initialCompletion.totalQuestions, 3);
  assert.equal(initialCompletion.isComplete, false);

  // Explicit submit with 0 answers rejected with 400 QUIZ_INCOMPLETE
  await assert.rejects(
    () => saveStudentResponse(db, 'student-1', 'quiz-1', {
      class_id: 'c1',
      assignment_version: 'rev1',
      expected_student_revision: 0,
      client_request_id: 'req-empty-submit',
      patch: {submitQuiz: true}
    }, 2000),
    err => err.code === 'QUIZ_INCOMPLETE' && err.status === 400 && err.missing_question_ids.length === 3
  );

  // Empty and whitespace-only written answers rejected
  for (const badText of ['', '   ', '\n\t  ']) {
    await assert.rejects(
      () => saveStudentResponse(db, 'student-1', 'quiz-1', {
        class_id: 'c1',
        assignment_version: 'rev1',
        expected_student_revision: 0,
        client_request_id: `req-bad-written-${badText.length}`,
        patch: {
          quizAnswer: {
            questionId: 'q-written',
            format: 'written',
            selectedOptionId: null,
            textAnswer: badText,
            answeredAt: 2050
          }
        }
      }, 2050),
      err => err.code === 'INVALID_REQUEST' && err.status === 400
    );
  }

  // Answer video 1 questions -> partial answers do not submit
  const r1 = await saveStudentResponse(db, 'student-1', 'quiz-1', {
    class_id: 'c1',
    assignment_version: 'rev1',
    expected_student_revision: 0,
    client_request_id: 'req-a1',
    patch: {quizAnswer: {questionId: 'q-mc-keyed', format: 'multiple_choice', selectedOptionId: 'opt-b', textAnswer: null, answeredAt: 2100}}
  }, 2100);
  assert.equal(r1.started_at, 2100);
  assert.equal(r1.submitted_at, null);
  assert.equal(r1.quiz_correctness, undefined);

  const r2 = await saveStudentResponse(db, 'student-1', 'quiz-1', {
    class_id: 'c1',
    assignment_version: 'rev1',
    expected_student_revision: 1,
    client_request_id: 'req-a2',
    patch: {quizAnswer: {questionId: 'q-mc-neutral', format: 'multiple_choice', selectedOptionId: 'opt-x', textAnswer: null, answeredAt: 2200}}
  }, 2200);
  assert.equal(r2.submitted_at, null);

  // Incomplete submission rejected (video 2 question still missing)
  await assert.rejects(
    () => saveStudentResponse(db, 'student-1', 'quiz-1', {
      class_id: 'c1',
      assignment_version: 'rev1',
      expected_student_revision: 2,
      client_request_id: 'req-incomplete-submit',
      patch: {submitQuiz: true}
    }, 2250),
    err => err.code === 'QUIZ_INCOMPLETE' && err.status === 400 && err.missing_question_ids.includes('q-written')
  );

  // Answer final published question on video 2 -> STILL does NOT auto-submit
  const r3 = await saveStudentResponse(db, 'student-1', 'quiz-1', {
    class_id: 'c1',
    assignment_version: 'rev1',
    expected_student_revision: 2,
    client_request_id: 'req-a3',
    patch: {quizAnswer: {questionId: 'q-written', format: 'written', selectedOptionId: null, textAnswer: 'Smooth palm movement.', answeredAt: 2300}}
  }, 2300);
  assert.equal(r3.started_at, 2100);
  assert.equal(r3.submitted_at, null);
  assert.equal(r3.quiz_correctness, undefined);
  assert.equal(r3.submitted_data.quizAnswers.length, 3);

  // Lifecycle state is now ready_to_submit
  const readyLifecycle = computeQuizLifecycleState({itemOrAnnotations: quizItem, server: r3});
  assert.equal(readyLifecycle.state, 'ready_to_submit');
  assert.equal(readyLifecycle.isComplete, true);

  // Correctness confidentiality before submission (loadStudentResponse & projectAnnotationForStudent)
  const preSubmitLoad = await loadStudentResponse(db, 'student-1', 'quiz-1');
  assert.equal(preSubmitLoad.submitted_at, null);
  assert.equal(preSubmitLoad.quiz_correctness, undefined);
  const projectedQ = projectAnnotationForStudent(quizItem.annotations[0]);
  assert.equal('correctOptionId' in projectedQ.question, false);

  // Explicit submission succeeds using authoritative server time
  const submitted = await saveStudentResponse(db, 'student-1', 'quiz-1', {
    class_id: 'c1',
    assignment_version: 'rev1',
    expected_student_revision: 3,
    client_request_id: 'req-submit',
    patch: {submitQuiz: true}
  }, 5000);
  assert.equal(submitted.started_at, 2100);
  assert.equal(submitted.submitted_at, 5000);
  assert.equal(submitted.student_revision, 4);
  assert.equal(submitted.replayed, false);

  // Correctness available after submission: keyed MC returns isCorrect only (no correctOptionId),
  // keyless MC and written remain neutral (omitted), no scores.
  assert.deepEqual(submitted.quiz_correctness, {'q-mc-keyed': {isCorrect: false}});
  assert.equal('correctOptionId' in submitted.quiz_correctness['q-mc-keyed'], false);
  assert.equal('q-mc-neutral' in submitted.quiz_correctness, false);
  assert.equal('q-written' in submitted.quiz_correctness, false);

  // Duplicate submission is idempotent (same and different client_request_id)
  const dupSameId = await saveStudentResponse(db, 'student-1', 'quiz-1', {
    class_id: 'c1',
    assignment_version: 'rev1',
    expected_student_revision: 3,
    client_request_id: 'req-submit',
    patch: {submitQuiz: true}
  }, 6000);
  assert.equal(dupSameId.replayed, true);
  assert.equal(dupSameId.submitted_at, 5000);
  assert.deepEqual(dupSameId.quiz_correctness, {'q-mc-keyed': {isCorrect: false}});

  const dupNewId = await saveStudentResponse(db, 'student-1', 'quiz-1', {
    class_id: 'c1',
    assignment_version: 'rev1',
    expected_student_revision: 4,
    client_request_id: 'req-submit-dup-2',
    patch: {submitQuiz: true}
  }, 6500);
  assert.equal(dupNewId.replayed, true);
  assert.equal(dupNewId.submitted_at, 5000);
  assert.equal(dupNewId.student_revision, 4);

  // Additional answers after submission are rejected
  await assert.rejects(
    () => saveStudentResponse(db, 'student-1', 'quiz-1', {
      class_id: 'c1',
      assignment_version: 'rev1',
      expected_student_revision: 4,
      client_request_id: 'req-post-submit-ans',
      patch: {quizAnswer: {questionId: 'q-mc-keyed', format: 'multiple_choice', selectedOptionId: 'opt-a', textAnswer: null, answeredAt: 7000}}
    }, 7000),
    err => err.code === 'QUIZ_ALREADY_SUBMITTED' && err.status === 409
  );
});

test('teacher visibility hides unsubmitted quizzes, blocks feedback/locking, and preserves started assignment protection', async () => {
  const {db, sqlite} = await makeMultiVideoQuizEnv();

  // Student 1 answers all questions WITHOUT submitting
  await saveStudentResponse(db, 'student-1', 'quiz-1', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 0, client_request_id: 's1-1',
    patch: {quizAnswer: {questionId: 'q-mc-keyed', format: 'multiple_choice', selectedOptionId: 'opt-a', textAnswer: null, answeredAt: 2000}}
  }, 2000);
  await saveStudentResponse(db, 'student-1', 'quiz-1', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 1, client_request_id: 's1-2',
    patch: {quizAnswer: {questionId: 'q-mc-neutral', format: 'multiple_choice', selectedOptionId: 'opt-y', textAnswer: null, answeredAt: 2100}}
  }, 2100);
  await saveStudentResponse(db, 'student-1', 'quiz-1', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 2, client_request_id: 's1-3',
    patch: {quizAnswer: {questionId: 'q-written', format: 'written', selectedOptionId: null, textAnswer: 'Done answering.', answeredAt: 2200}}
  }, 2200);

  // Teacher cannot see student-1 in response list or individual response retrieval
  const teacherListBefore = await loadTeacherAssignmentResponses(db, 'teacher-1', 'quiz-1', 'c1');
  assert.equal(teacherListBefore.length, 0);
  const teacherItemBefore = await loadTeacherStudentResponse(db, 'teacher-1', 'quiz-1', 'student-1');
  assert.equal(teacherItemBefore, null);

  // Teacher cannot save feedback or lock unsubmitted quiz
  await assert.rejects(
    () => saveTeacherFeedback(db, 'teacher-1', 'quiz-1', 'student-1', {
      expected_teacher_revision: 0,
      client_request_id: 'tf-unsubmitted',
      teacher_feedback: {schemaVersion: 2, comments: [], annotations: []},
      publish: false
    }, 2500),
    err => err.code === 'QUIZ_NOT_SUBMITTED' && err.status === 409
  );
  const rowBefore = sqlite.prepare('SELECT locked, submitted_at FROM assignment_response_blobs WHERE assignment_id=? AND student_id=?').get('quiz-1', 'student-1');
  assert.equal(rowBefore.locked, 0);
  assert.equal(rowBefore.submitted_at, null);

  // Assignment protection & activity index STILL count student-1 as started!
  const [participation] = await loadParticipation(db, 'teacher-1', 'c1', ['quiz-1']);
  assert.equal(participation.retained, true);
  assert.deepEqual(participation.started, ['student-1']);
  assert.deepEqual(participation.submitted, []);
  const actRow = sqlite.prepare('SELECT activity_json FROM class_assignment_activity WHERE class_id=?').get('c1');
  const activity = JSON.parse(actRow.activity_json);
  assert.deepEqual(activity['quiz-1'], [1, 0]);

  // Now student-1 explicitly submits
  await saveStudentResponse(db, 'student-1', 'quiz-1', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 3, client_request_id: 's1-submit',
    patch: {submitQuiz: true}
  }, 3000);

  const actRowAfter = sqlite.prepare('SELECT activity_json FROM class_assignment_activity WHERE class_id=?').get('c1');
  const activityAfter = JSON.parse(actRowAfter.activity_json);
  assert.deepEqual(activityAfter['quiz-1'], [1, 1]);

  // Teacher NOW receives student-1's submitted quiz (and not student-2 who hasn't started)
  const teacherListAfter = await loadTeacherAssignmentResponses(db, 'teacher-1', 'quiz-1', 'c1');
  assert.equal(teacherListAfter.length, 1);
  assert.equal(teacherListAfter[0].student_id, 'student-1');
  assert.equal(teacherListAfter[0].submitted_at, 3000);

  const teacherItemAfter = await loadTeacherStudentResponse(db, 'teacher-1', 'quiz-1', 'student-1');
  assert.ok(teacherItemAfter);
  assert.equal(teacherItemAfter.submitted_at, 3000);
  assert.equal(teacherItemAfter.submitted_data.quizAnswers.length, 3);
});

test('offline answer and submission causal ordering, refresh recovery, duplicate prevention, and lost acknowledgement', async () => {
  const {db, quizItem} = await makeMultiVideoQuizEnv();
  const storage = createMemoryClassStorage();
  let isOnline = false;
  let dropNextSubmitAck = false;
  const serverOps = [];

  const transport = {
    async readRevisions(classId) {
      return loadStudentResponseRevisions(db, 'student-1', {class_id: classId});
    },
    async readResponse(assignmentId) {
      return loadStudentResponse(db, 'student-1', assignmentId);
    },
    async saveResponse(assignmentId, payload) {
      serverOps.push(Object.keys(payload.patch)[0]);
      const receipt = await saveStudentResponse(db, 'student-1', assignmentId, payload, 9000 + serverOps.length * 10);
      if (dropNextSubmitAck && payload.patch.submitQuiz === true) {
        dropNextSubmitAck = false;
        throw new Error('Simulated network drop after server commit');
      }
      return receipt;
    }
  };

  const store1 = createStudentResponseStore({
    accountId: 'student-1',
    storage,
    online: () => isOnline,
    autoFlush: false,
    transport
  });

  // Answer all 3 questions and explicitly submit while OFFLINE
  await store1.submitQuizAnswer({
    assignment_id: 'quiz-1', class_id: 'c1', assignment_version: 'rev1',
    quizAnswer: {questionId: 'q-mc-keyed', format: 'multiple_choice', selectedOptionId: 'opt-a', textAnswer: null, answeredAt: 1000}
  });
  await store1.submitQuizAnswer({
    assignment_id: 'quiz-1', class_id: 'c1', assignment_version: 'rev1',
    quizAnswer: {questionId: 'q-mc-neutral', format: 'multiple_choice', selectedOptionId: 'opt-x', textAnswer: null, answeredAt: 1100}
  });
  await store1.submitQuizAnswer({
    assignment_id: 'quiz-1', class_id: 'c1', assignment_version: 'rev1',
    quizAnswer: {questionId: 'q-written', format: 'written', selectedOptionId: null, textAnswer: 'Offline answer', answeredAt: 1200}
  });
  const firstSubmitQueued = await store1.submitQuiz({
    assignment_id: 'quiz-1', class_id: 'c1', assignment_version: 'rev1'
  });
  assert.equal(firstSubmitQueued.queued, true);

  // Duplicate offline submitQuiz is deduplicated (never queues a second submitQuiz)
  const dupSubmitQueued = await store1.submitQuiz({
    assignment_id: 'quiz-1', class_id: 'c1', assignment_version: 'rev1'
  });
  assert.equal(dupSubmitQueued.deduped, true);
  assert.equal(dupSubmitQueued.client_request_id, firstSubmitQueued.client_request_id);

  // Additional answer after local submitQuiz is rejected locally
  await assert.rejects(
    () => store1.submitQuizAnswer({
      assignment_id: 'quiz-1', class_id: 'c1', assignment_version: 'rev1',
      quizAnswer: {questionId: 'q-mc-keyed', format: 'multiple_choice', selectedOptionId: 'opt-b', textAnswer: null, answeredAt: 1300}
    }),
    err => err.code === 'QUIZ_ALREADY_SUBMITTED'
  );

  // Teacher still sees nothing while pending locally
  assert.equal((await loadTeacherAssignmentResponses(db, 'teacher-1', 'quiz-1', 'c1')).length, 0);

  // Simulate Studio refresh: close store1 and open store2 over the same storage
  store1.close();
  const store2 = createStudentResponseStore({
    accountId: 'student-1',
    storage,
    online: () => isOnline,
    autoFlush: false,
    transport
  });

  const recoveredLocal = await store2.getResponse('quiz-1', {refresh: false});
  assert.equal(recoveredLocal.pending_patches.length, 4);
  const localLifecycle = computeQuizLifecycleState({
    itemOrAnnotations: quizItem,
    server: recoveredLocal.server,
    pendingPatches: recoveredLocal.pending_patches
  });
  assert.equal(localLifecycle.state, 'submitting_local');

  // Reconnect with a simulated lost acknowledgement on submitQuiz
  isOnline = true;
  dropNextSubmitAck = true;
  await store2.flushPending('quiz-1');

  // All 3 quizAnswers + submitQuiz were sent in strict causal order
  assert.deepEqual(serverOps, ['quizAnswer', 'quizAnswer', 'quizAnswer', 'submitQuiz']);

  // Because submitQuiz ack was lost, it is still pending locally with attempted=true
  const afterDrop = await store2.getResponse('quiz-1', {refresh: false});
  assert.equal(afterDrop.pending_patches.length, 1);
  assert.equal(afterDrop.pending_patches[0].patch.submitQuiz, true);
  assert.equal(afterDrop.pending_patches[0].attempted, true);

  // Next sync() fetches server state, detects lost-ack receipt, clears queue, and surfaces correctness!
  await store2.sync('c1');
  const finalRecord = await store2.getResponse('quiz-1', {refresh: false});
  assert.equal(finalRecord.pending_patches.length, 0);
  assert.ok(finalRecord.server.submitted_at != null);
  assert.deepEqual(finalRecord.server.quiz_correctness, {'q-mc-keyed': {isCorrect: true}});
  assert.equal(
    computeQuizLifecycleState({itemOrAnnotations: quizItem, server: finalRecord.server, pendingPatches: finalRecord.pending_patches}).state,
    'submitted'
  );
  store2.close();
});

test('ordinary assignment submission, teacher visibility, and feedback locking remain unchanged (regression)', async () => {
  const {db} = await makeMultiVideoQuizEnv();
  const saved = await saveStudentResponse(db, 'student-1', 'ord-1', {
    class_id: 'c1',
    assignment_version: 'ord-rev1',
    expected_student_revision: 0,
    client_request_id: 'ord-req-1',
    patch: {
      appendComment: {
        id: 'sub-ord-1',
        purpose: 'writtenSubmission',
        content: {richText: createRichTextParagraph('My ordinary response'), videos: []},
        parentId: null,
        videoInstanceId: null,
        timestampMs: null
      }
    }
  }, 4000);
  assert.equal(saved.submitted_at, 4000);
  assert.equal(saved.quiz_correctness, undefined);

  const teacherList = await loadTeacherAssignmentResponses(db, 'teacher-1', 'ord-1', 'c1');
  assert.equal(teacherList.length, 1);
  assert.equal(teacherList[0].student_id, 'student-1');

  const feedback = await saveTeacherFeedback(db, 'teacher-1', 'ord-1', 'student-1', {
    expected_teacher_revision: 0,
    client_request_id: 'ord-fb-1',
    teacher_feedback: {
      schemaVersion: 2,
      comments: [{
        id: 'fb-1',
        purpose: 'generalFeedback',
        parentId: 'sub-ord-1',
        content: {richText: createRichTextParagraph('Nice work!'), videos: []},
        status: 'published',
        createdAt: 4100,
        updatedAt: 4100
      }],
      annotations: []
    },
    publish: true,
    publish_all: true
  }, 4100);
  assert.equal(feedback.locked, true);
});

test('failed explicit submission preserves student answers and submission intent in review[] for recovery', async () => {
  const {db, quizItem} = await makeMultiVideoQuizEnv();
  const storage = createMemoryClassStorage();
  const store = createStudentResponseStore({
    accountId: 'student-1',
    storage,
    online: () => true,
    autoFlush: false,
    transport: {
      async readRevisions(classId) {
        return loadStudentResponseRevisions(db, 'student-1', {class_id: classId});
      },
      async readResponse(assignmentId) {
        return loadStudentResponse(db, 'student-1', assignmentId);
      },
      async saveResponse(assignmentId, payload) {
        return saveStudentResponse(db, 'student-1', assignmentId, payload, 8000);
      }
    }
  });

  // Only answer 1 of 3 questions, then attempt submitQuiz (simulating stale/incomplete submission)
  await store.submitQuizAnswer({
    assignment_id: 'quiz-1', class_id: 'c1', assignment_version: 'rev1',
    quizAnswer: {questionId: 'q-mc-keyed', format: 'multiple_choice', selectedOptionId: 'opt-a', textAnswer: null, answeredAt: 7000}
  });
  await store.submitQuiz({
    assignment_id: 'quiz-1', class_id: 'c1', assignment_version: 'rev1'
  });
  const res = await store.flushPending('quiz-1');
  assert.equal(res.rejected.length, 1);
  assert.equal(res.rejected[0].error.code, 'QUIZ_INCOMPLETE');

  // Answer is preserved on server; failed submitQuiz intent is preserved in review[]
  const record = await store.getResponse('quiz-1', {refresh: false});
  assert.equal(record.server.submitted_data.quizAnswers.length, 1);
  assert.equal(record.server.submitted_at, null);
  assert.equal(record.review.length, 1);
  assert.equal(record.review[0].kind, 'Quiz submission');
  assert.equal(record.review[0].patch.submitQuiz, true);
  const lifecycle = computeQuizLifecycleState({
    itemOrAnnotations: quizItem,
    server: record.server,
    pendingPatches: record.pending_patches,
    review: record.review
  });
  assert.equal(lifecycle.state, 'in_progress');
  assert.ok(lifecycle.failedSubmitReview);
  store.close();
});

