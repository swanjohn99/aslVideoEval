import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {
  saveStudentResponse,
  saveTeacherFeedback,
  loadTeacherAssignmentResponses,
  loadTeacherStudentResponse,
  loadStudentResponse
} from '../../../cloudflare/response-comment-blobs.js';
import {createTeacherFeedbackStore} from '../../../web/teacher-feedback-controller.js';
import {createMemoryClassStorage} from '../../../web/classes-data/workspace-store.js';
import {acceptTeacherGeneralFeedbackVideo} from '../../../web/unit-discussion.js';
import {
  RECORD_SCHEMA_VERSION,
  createRichTextParagraph,
  deriveQuizAnswerStatus,
  projectAnnotationForStudent
} from '../../../shared/classes-data/studio-records.js';
import {defaultAssessment} from '../../../shared/classes-data/instructional-content.js';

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
        bind(...params) {
          const bound = params.map(v => (v === undefined ? null : v));
          return {
            _sql: sql,
            _params: bound,
            async first() { return sqlDb.prepare(sql).get(...bound) ?? null; },
            async all() { return {results: sqlDb.prepare(sql).all(...bound)}; },
            async run() {
              const info = sqlDb.prepare(sql).run(...bound);
              return {meta: {changes: info.changes}};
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
  const {gzipSync} = await import('node:zlib');
  return new Uint8Array(gzipSync(Buffer.from(JSON.stringify(value), 'utf8')));
}

async function makeReviewEnv() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, display_name TEXT);
    CREATE TABLE assets (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, mime_type TEXT, size_bytes INTEGER);
    CREATE TABLE rich_text_attachments (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, asset_id TEXT, filename TEXT);
    INSERT INTO users(id, email, display_name) VALUES
      ('teacher-1', 't@example.edu', 'Teacher One'),
      ('student-1', 's1@example.edu', 'Alice'),
      ('student-2', 's2@example.edu', 'Bob');
  `);
  for (const sql of migrations) sqlite.exec(sql);

  const quizOwner = {scope: 'class', classId: 'c1', itemId: 'a-quiz'};
  const ordOwner = {scope: 'class', classId: 'c1', itemId: 'a-ord'};
  const q1 = {
    id: 'q1',
    owner: quizOwner,
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'quizQuestion',
    videoInstanceId: 'vid-1',
    timestampMs: 3000,
    content: {richText: createRichTextParagraph('First sign at 3s?'), videos: []},
    question: {
      format: 'multiple_choice',
      options: [{id: 'opt-a', text: 'Hello'}, {id: 'opt-b', text: 'Thanks'}],
      correctOptionId: 'opt-a'
    },
    status: 'published',
    createdAt: 1000,
    updatedAt: 1000
  };
  const q2SameTs = {
    id: 'q2',
    owner: quizOwner,
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'quizQuestion',
    videoInstanceId: 'vid-1',
    timestampMs: 3000,
    content: {richText: createRichTextParagraph('Second question at same 3s timestamp?'), videos: []},
    question: {format: 'written'},
    status: 'published',
    createdAt: 1001,
    updatedAt: 1001
  };
  const q3SecondVideo = {
    id: 'q3',
    owner: quizOwner,
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'quizQuestion',
    videoInstanceId: 'vid-2',
    timestampMs: 5000,
    content: {richText: createRichTextParagraph('Video 2 question without key?'), videos: []},
    question: {
      format: 'multiple_choice',
      options: [{id: 'opt-x', text: 'Option X'}, {id: 'opt-y', text: 'Option Y'}],
      correctOptionId: null
    },
    status: 'published',
    createdAt: 1002,
    updatedAt: 1002
  };

  const courseDoc = {
    id: 'c1',
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: 1000,
    ends_at: 9999999999999,
    units: [{
      id: 'u1',
      title: 'Unit 1',
      publication_state: 'published',
      starts_at: 1000,
      ends_at: 9999999999999,
      items: [
        {
          id: 'a-quiz',
          type: 'assignment',
          title: 'Multi-Video Quiz',
          publication_state: 'published',
          starts_at: 1000,
          ends_at: 9999999999999,
          closes_at: 9999999999999,
          definition_revision: 'rev1',
          quiz_mode: true,
          assessment: defaultAssessment('submission'),
          comments: [
            {
              id: 'ic-1',
              owner: quizOwner,
              authorId: 'teacher-1',
              authorRole: 'teacher',
              purpose: 'instruction',
              content: {richText: [], videos: [{instanceId: 'vid-1', assetId: 'asset-v1'}]},
              status: 'published',
              parentId: null,
              videoInstanceId: null,
              timestampMs: null,
              createdAt: 1000,
              updatedAt: 1000
            },
            {
              id: 'ic-2',
              owner: quizOwner,
              authorId: 'teacher-1',
              authorRole: 'teacher',
              purpose: 'instruction',
              content: {richText: [], videos: [{instanceId: 'vid-2', assetId: 'asset-v2'}]},
              status: 'published',
              parentId: null,
              videoInstanceId: null,
              timestampMs: null,
              createdAt: 1001,
              updatedAt: 1001
            }
          ],
          annotations: [q1, q2SameTs, q3SecondVideo]
        },
        {
          id: 'a-ord',
          type: 'assignment',
          title: 'Ordinary Assignment',
          publication_state: 'published',
          starts_at: 1000,
          ends_at: 9999999999999,
          closes_at: 9999999999999,
          definition_revision: 'rev1',
          assessment: defaultAssessment('submission'),
          comments: [{
            id: 'ic-ord',
            owner: ordOwner,
            authorId: 'teacher-1',
            authorRole: 'teacher',
            purpose: 'instruction',
            content: {richText: createRichTextParagraph('Submit your response'), videos: []},
            status: 'published',
            parentId: null,
            videoInstanceId: null,
            timestampMs: null,
            createdAt: 1000,
            updatedAt: 1000
          }],
          annotations: []
        }
      ]
    }]
  };

  const bytes = await gzipJsonBytes(courseDoc);
  sqlite.prepare(`
    INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at)
    VALUES ('c1','teacher-1',1,1,1,'save-1',?,?,0,1000)
  `).run(bytes, bytes);
  sqlite.prepare(`
    INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES
      ('m1','c1','s1@example.edu','student-1',1000),
      ('m2','c1','s2@example.edu','student-2',1000)
  `).run();

  return {db: d1(sqlite), sqlite, q1, q2SameTs, q3SecondVideo};
}

test('deriveQuizAnswerStatus handles correct, incorrect, written review, keyless MC, and unanswered without grading fields', async () => {
  const {q1, q2SameTs, q3SecondVideo} = await makeReviewEnv();

  const correct = deriveQuizAnswerStatus(q1, {questionId: 'q1', format: 'multiple_choice', selectedOptionId: 'opt-a'});
  assert.equal(correct.status, 'correct');
  assert.equal(correct.studentAnswerText, 'Hello');
  assert.equal(correct.correctAnswerText, 'Hello');

  const incorrect = deriveQuizAnswerStatus(q1, {questionId: 'q1', format: 'multiple_choice', selectedOptionId: 'opt-b'});
  assert.equal(incorrect.status, 'incorrect');
  assert.equal(incorrect.studentAnswerText, 'Thanks');
  assert.equal(incorrect.correctAnswerText, 'Hello');

  const unanswered = deriveQuizAnswerStatus(q1, null);
  assert.equal(unanswered.status, 'unanswered');
  assert.equal(unanswered.studentAnswerText, null);
  assert.equal(unanswered.correctAnswerText, 'Hello');

  const written = deriveQuizAnswerStatus(q2SameTs, {questionId: 'q2', format: 'written', textAnswer: 'Palm facing outward'});
  assert.equal(written.status, 'review_required');
  assert.equal(written.studentAnswerText, 'Palm facing outward');
  assert.equal(written.correctAnswerText, null);

  const keylessMc = deriveQuizAnswerStatus(q3SecondVideo, {questionId: 'q3', format: 'multiple_choice', selectedOptionId: 'opt-x'});
  assert.equal(keylessMc.status, 'review_required');
  assert.equal(keylessMc.studentAnswerText, 'Option X');
  assert.equal(keylessMc.correctAnswerText, null);

  // Answer-key confidentiality in student projection
  const studentQ1 = projectAnnotationForStudent(q1);
  assert.equal('correctOptionId' in studentQ1.question, false);
});

test('teacher quiz feedback supports question-specific (multi-video, same-timestamp) and overall feedback with student isolation, draft confidentiality, publication/republication, and immutable student answers', async () => {
  const {db} = await makeReviewEnv();

  // Student 1 answers q1 and q2 (still in progress — q3 unanswered)
  await saveStudentResponse(db, 'student-1', 'a-quiz', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 0, client_request_id: 's1-r1',
    patch: {quizAnswer: {questionId: 'q1', format: 'multiple_choice', selectedOptionId: 'opt-a', textAnswer: null, answeredAt: 2000}}
  }, 2000);
  await saveStudentResponse(db, 'student-1', 'a-quiz', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 1, client_request_id: 's1-r2',
    patch: {quizAnswer: {questionId: 'q2', format: 'written', selectedOptionId: null, textAnswer: 'Wave gently.', answeredAt: 2100}}
  }, 2100);

  const s1Owner = {scope: 'class', classId: 'c1', itemId: 'a-quiz', studentId: 'student-1'};
  const s2Owner = {scope: 'class', classId: 'c1', itemId: 'a-quiz', studentId: 'student-2'};

  // Defect A guard: teacher can review in-progress quiz, but cannot save feedback until student finishes all questions
  const inProgressTeacherView = await loadTeacherStudentResponse(db, 'teacher-1', 'a-quiz', 'student-1');
  assert.equal(inProgressTeacherView.submitted_at, null);
  assert.equal(inProgressTeacherView.submitted_data.quizAnswers.length, 2);
  await assert.rejects(
    () => saveTeacherFeedback(db, 'teacher-1', 'a-quiz', 'student-1', {
      expected_teacher_revision: 0,
      client_request_id: 'tf-premature',
      publish: false,
      teacher_feedback: {
        schemaVersion: RECORD_SCHEMA_VERSION,
        comments: [{
          id: 'gf-premature',
          owner: s1Owner,
          authorId: 'teacher-1',
          authorRole: 'teacher',
          purpose: 'generalFeedback',
          content: {richText: createRichTextParagraph('Too early'), videos: []},
          status: 'draft',
          parentId: null,
          videoInstanceId: null,
          timestampMs: null,
          createdAt: 2150,
          updatedAt: 2150
        }],
        annotations: []
      }
    }, 2150),
    err => err.code === 'QUIZ_IN_PROGRESS' && err.status === 409
  );

  // Student 1 can still answer the 3rd question and complete the quiz!
  const s1Complete = await saveStudentResponse(db, 'student-1', 'a-quiz', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 2, client_request_id: 's1-r3',
    patch: {quizAnswer: {questionId: 'q3', format: 'multiple_choice', selectedOptionId: 'opt-x', textAnswer: null, answeredAt: 2180}}
  }, 2180);
  assert.equal(s1Complete.submitted_at, 2180);

  // Student 2 answers all 3 questions (q1 incorrect, q2 written, q3 on second video vid-2)
  await saveStudentResponse(db, 'student-2', 'a-quiz', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 0, client_request_id: 's2-r1',
    patch: {quizAnswer: {questionId: 'q1', format: 'multiple_choice', selectedOptionId: 'opt-b', textAnswer: null, answeredAt: 2200}}
  }, 2200);
  await saveStudentResponse(db, 'student-2', 'a-quiz', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 1, client_request_id: 's2-r2',
    patch: {quizAnswer: {questionId: 'q2', format: 'written', selectedOptionId: null, textAnswer: 'Fast wave.', answeredAt: 2250}}
  }, 2250);
  await saveStudentResponse(db, 'student-2', 'a-quiz', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 2, client_request_id: 's2-r3',
    patch: {quizAnswer: {questionId: 'q3', format: 'multiple_choice', selectedOptionId: 'opt-y', textAnswer: null, answeredAt: 2300}}
  }, 2300);

  const list = await loadTeacherAssignmentResponses(db, 'teacher-1', 'a-quiz', 'c1');
  assert.equal(list.length, 2);

  // Teacher saves DRAFT overall feedback + DRAFT question-specific feedback (same timestamp q1 & q2 + privateNote) for student-1
  const draftSave = await saveTeacherFeedback(db, 'teacher-1', 'a-quiz', 'student-1', {
    expected_teacher_revision: 0,
    client_request_id: 'tf-1',
    publish: false,
    teacher_feedback: {
      schemaVersion: RECORD_SCHEMA_VERSION,
      comments: [{
        id: 'gf-1',
        owner: s1Owner,
        authorId: 'teacher-1',
        authorRole: 'teacher',
        purpose: 'generalFeedback',
        content: {richText: createRichTextParagraph('Great progress overall!'), videos: []},
        status: 'draft',
        parentId: null,
        videoInstanceId: null,
        timestampMs: null,
        createdAt: 3000,
        updatedAt: 3000
      }],
      annotations: [
        {
          id: 'qf-1',
          owner: s1Owner,
          authorId: 'teacher-1',
          authorRole: 'teacher',
          purpose: 'timedFeedback',
          videoInstanceId: 'vid-1',
          timestampMs: 3000,
          questionId: 'q1',
          content: {richText: createRichTextParagraph('Nice handshape on Q1.'), videos: []},
          privateNote: 'Internal note for Q1',
          status: 'draft',
          createdAt: 3000,
          updatedAt: 3000
        },
        {
          id: 'qf-2',
          owner: s1Owner,
          authorId: 'teacher-1',
          authorRole: 'teacher',
          purpose: 'timedFeedback',
          videoInstanceId: 'vid-1',
          timestampMs: 3000,
          questionId: 'q2',
          content: {richText: createRichTextParagraph('Good explanation on Q2.'), videos: []},
          status: 'draft',
          createdAt: 3000,
          updatedAt: 3000
        }
      ]
    }
  }, 3000);
  assert.equal(draftSave.teacher_revision, 1);

  // Draft confidentiality: student-1 sees no published feedback yet
  const s1BeforePublish = await loadStudentResponse(db, 'student-1', 'a-quiz');
  assert.equal(s1BeforePublish.published_feedback_data, null);

  // Publish student-1 feedback
  const pubSave = await saveTeacherFeedback(db, 'teacher-1', 'a-quiz', 'student-1', {
    expected_teacher_revision: 1,
    client_request_id: 'tf-2',
    publish: true,
    publish_all: true
  }, 3100);
  assert.equal(pubSave.teacher_revision, 2);
  assert.equal(pubSave.published_at, 3100);

  // Student-1 sees published overall + question-specific feedback without privateNote
  const s1AfterPublish = await loadStudentResponse(db, 'student-1', 'a-quiz');
  assert.equal(s1AfterPublish.published_feedback_data.comments.length, 1);
  assert.equal(s1AfterPublish.published_feedback_data.comments[0].parentId, null);
  assert.equal(s1AfterPublish.published_feedback_data.annotations.length, 2);
  assert.deepEqual(
    s1AfterPublish.published_feedback_data.annotations.map(a => a.questionId).sort(),
    ['q1', 'q2']
  );
  assert.equal('privateNote' in s1AfterPublish.published_feedback_data.annotations[0], false);

  // Student isolation: student-2 sees ZERO of student-1's feedback
  const s2Isolated = await loadStudentResponse(db, 'student-2', 'a-quiz');
  assert.equal(s2Isolated.published_feedback_data, null);

  // Teacher gives feedback on video 2 (vid-2 / q3) for student-2
  const s2Fb = await saveTeacherFeedback(db, 'teacher-1', 'a-quiz', 'student-2', {
    expected_teacher_revision: 0,
    client_request_id: 'tf-s2-1',
    publish: true,
    publish_all: true,
    teacher_feedback: {
      schemaVersion: RECORD_SCHEMA_VERSION,
      comments: [],
      annotations: [{
        id: 'qf-s2-3',
        owner: s2Owner,
        authorId: 'teacher-1',
        authorRole: 'teacher',
        purpose: 'timedFeedback',
        videoInstanceId: 'vid-2',
        timestampMs: 5000,
        questionId: 'q3',
        content: {richText: createRichTextParagraph('Review video 2 carefully.'), videos: []},
        status: 'published',
        createdAt: 3200,
        updatedAt: 3200
      }]
    }
  }, 3200);
  assert.equal(s2Fb.published_feedback_data.annotations[0].videoInstanceId, 'vid-2');
  assert.equal(s2Fb.published_feedback_data.annotations[0].questionId, 'q3');

  // Edit and republish student-1 feedback while keeping student answers immutable
  const repub = await saveTeacherFeedback(db, 'teacher-1', 'a-quiz', 'student-1', {
    expected_teacher_revision: 2,
    client_request_id: 'tf-3',
    publish: true,
    publish_all: true,
    teacher_feedback: {
      schemaVersion: RECORD_SCHEMA_VERSION,
      comments: [{
        ...pubSave.teacher_feedback_data.comments[0],
        content: {richText: createRichTextParagraph('Updated overall feedback!'), videos: []}
      }],
      annotations: pubSave.teacher_feedback_data.annotations
    }
  }, 3300);
  assert.equal(repub.teacher_revision, 3);
  const s1TeacherView = await loadTeacherStudentResponse(db, 'teacher-1', 'a-quiz', 'student-1');
  assert.equal(s1TeacherView.submitted_data.quizAnswers.length, 3);
  assert.equal(s1TeacherView.submitted_data.quizAnswers[0].selectedOptionId, 'opt-a');
  assert.equal(s1TeacherView.submitted_data.quizAnswers[1].textAnswer, 'Wave gently.');
  assert.equal(s1TeacherView.submitted_data.comments.length, 0); // No artificial submission Comments
  assert.equal(s1TeacherView.published_feedback_data.comments[0].content.richText[0].children[0].text, 'Updated overall feedback!');

  // Validation guards: reject unknown questionId or mismatched timestamp
  await assert.rejects(
    () => saveTeacherFeedback(db, 'teacher-1', 'a-quiz', 'student-1', {
      expected_teacher_revision: 3,
      client_request_id: 'tf-bad',
      teacher_feedback: {
        schemaVersion: RECORD_SCHEMA_VERSION,
        comments: [],
        annotations: [{
          id: 'qf-bad',
          owner: s1Owner,
          authorId: 'teacher-1',
          authorRole: 'teacher',
          purpose: 'timedFeedback',
          videoInstanceId: 'vid-1',
          timestampMs: 9999,
          questionId: 'q1',
          content: {richText: createRichTextParagraph('Wrong ts'), videos: []},
          status: 'draft',
          createdAt: 3400,
          updatedAt: 3400
        }]
      }
    }, 3400),
    err => err.status === 400
  );
});

test('offline teacher feedback recovery persists quiz feedback locally and synchronizes on reconnect', async () => {
  const {db} = await makeReviewEnv();
  await saveStudentResponse(db, 'student-1', 'a-quiz', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 0, client_request_id: 's1-off-1',
    patch: {quizAnswer: {questionId: 'q1', format: 'multiple_choice', selectedOptionId: 'opt-a', textAnswer: null, answeredAt: 2000}}
  }, 2000);
  await saveStudentResponse(db, 'student-1', 'a-quiz', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 1, client_request_id: 's1-off-2',
    patch: {quizAnswer: {questionId: 'q2', format: 'written', selectedOptionId: null, textAnswer: 'Wave.', answeredAt: 2050}}
  }, 2050);
  await saveStudentResponse(db, 'student-1', 'a-quiz', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 2, client_request_id: 's1-off-3',
    patch: {quizAnswer: {questionId: 'q3', format: 'multiple_choice', selectedOptionId: 'opt-x', textAnswer: null, answeredAt: 2100}}
  }, 2100);

  let isOnline = false;
  const feedbackStore = createTeacherFeedbackStore({
    accountId: 'teacher-1',
    storage: createMemoryClassStorage(),
    online: () => isOnline,
    sendFeedback: (identity, payload) =>
      saveTeacherFeedback(db, 'teacher-1', identity.assignmentId, identity.studentId, payload, 4000)
  });

  const s1Owner = {scope: 'class', classId: 'c1', itemId: 'a-quiz', studentId: 'student-1'};
  const offlineReceipt = await feedbackStore.upsertTimedFeedback({
    classId: 'c1',
    assignmentId: 'a-quiz',
    studentId: 'student-1',
    annotation: {
      id: 'qf-offline-1',
      owner: s1Owner,
      authorId: 'teacher-1',
      authorRole: 'teacher',
      purpose: 'timedFeedback',
      videoInstanceId: 'vid-1',
      timestampMs: 3000,
      questionId: 'q1',
      content: {richText: createRichTextParagraph('Offline quiz feedback'), videos: []},
      status: 'published',
      createdAt: 3900,
      updatedAt: 3900
    },
    publish: true,
    expectedRevision: 0
  });
  assert.equal(offlineReceipt.queued, true);
  assert.equal(offlineReceipt.state.projected.annotations.length, 1);

  // Reconnect and flush
  isOnline = true;
  await feedbackStore.flushPending();

  const s1StudentView = await loadStudentResponse(db, 'student-1', 'a-quiz');
  assert.equal(s1StudentView.published_feedback_data.annotations.length, 1);
  assert.equal(s1StudentView.published_feedback_data.annotations[0].questionId, 'q1');
  feedbackStore.close();
});

test('ordinary assignment evaluation regression: generalFeedback requires submission parentId and rejects questionId', async () => {
  const {db} = await makeReviewEnv();
  const ordOwner = {scope: 'class', classId: 'c1', itemId: 'a-ord', studentId: 'student-1'};
  await saveStudentResponse(db, 'student-1', 'a-ord', {
    class_id: 'c1', assignment_version: 'rev1', expected_student_revision: 0, client_request_id: 'ord-s1',
    patch: {
      appendComment: {
        id: 'sub-1',
        owner: ordOwner,
        authorId: 'student-1',
        authorRole: 'student',
        purpose: 'writtenSubmission',
        content: {richText: createRichTextParagraph('My ordinary written answer'), videos: []},
        status: 'published',
        parentId: null,
        videoInstanceId: null,
        timestampMs: null,
        createdAt: 2000,
        updatedAt: 2000
      }
    }
  }, 2000);

  // Valid ordinary generalFeedback with parentId = 'sub-1' succeeds
  const ok = await saveTeacherFeedback(db, 'teacher-1', 'a-ord', 'student-1', {
    expected_teacher_revision: 0,
    client_request_id: 'ord-tf-1',
    publish: true,
    publish_all: true,
    teacher_feedback: {
      schemaVersion: RECORD_SCHEMA_VERSION,
      comments: [{
        id: 'ord-gf-1',
        owner: ordOwner,
        authorId: 'teacher-1',
        authorRole: 'teacher',
        purpose: 'generalFeedback',
        content: {richText: createRichTextParagraph('Nice essay!'), videos: []},
        status: 'published',
        parentId: 'sub-1',
        videoInstanceId: null,
        timestampMs: null,
        createdAt: 2500,
        updatedAt: 2500
      }],
      annotations: []
    }
  }, 2500);
  assert.equal(ok.published_feedback_data.comments[0].parentId, 'sub-1');

  // Ordinary assignment still rejects generalFeedback with parentId: null
  await assert.rejects(
    () => saveTeacherFeedback(db, 'teacher-1', 'a-ord', 'student-1', {
      expected_teacher_revision: 1,
      client_request_id: 'ord-tf-bad',
      teacher_feedback: {
        schemaVersion: RECORD_SCHEMA_VERSION,
        comments: [{
          id: 'ord-gf-bad',
          owner: ordOwner,
          authorId: 'teacher-1',
          authorRole: 'teacher',
          purpose: 'generalFeedback',
          content: {richText: createRichTextParagraph('Orphan feedback'), videos: []},
          status: 'draft',
          parentId: null,
          videoInstanceId: null,
          timestampMs: null,
          createdAt: 2600,
          updatedAt: 2600
        }],
        annotations: []
      }
    }, 2600),
    err => err.status === 400
  );
});

test('acceptTeacherGeneralFeedbackVideo allows parentId: null for overall quiz video feedback but still requires parentId for ordinary assignments', async () => {
  const file = new Blob(['video-bytes'], {type: 'video/webm'});
  file.name = 'overall-quiz-feedback.webm';
  const savedComments = [];
  const fakeStorage = {
    async saveVideo() { return {id: 'asset-fb-vid-1', job_id: 'job-1'}; }
  };
  const fakeFeedbackStore = {
    async upsertGeneralFeedback({comment}) {
      savedComments.push(comment);
      return {queued: true, state: {projected: {comments: [comment], annotations: []}}};
    }
  };

  // Quiz assignment with parentId: null succeeds
  const result = await acceptTeacherGeneralFeedbackVideo({
    file,
    storage: fakeStorage,
    feedbackStore: fakeFeedbackStore,
    userId: 'teacher-1',
    selected: {id: 'a-quiz', class_id: 'c1', is_assignment: true, quiz_mode: true},
    studentId: 'student-1',
    parentId: null
  });
  assert.equal(result.comment.purpose, 'generalFeedback');
  assert.equal(result.comment.parentId, null);
  assert.equal(savedComments.length, 1);

  // Ordinary assignment with parentId: null still fails
  await assert.rejects(
    () => acceptTeacherGeneralFeedbackVideo({
      file,
      storage: fakeStorage,
      feedbackStore: fakeFeedbackStore,
      userId: 'teacher-1',
      selected: {id: 'a-ord', class_id: 'c1', is_assignment: true},
      studentId: 'student-1',
      parentId: null
    }),
    /General feedback requires a student submission target/
  );
});
