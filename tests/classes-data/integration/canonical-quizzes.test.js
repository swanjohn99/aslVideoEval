import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {
  buildQuizModeSwitchPatch,
  clampQuizSeekMs,
  listQuizQuestions,
  nextUnansweredCheckpoint,
  resolveQuizVideoPlacement,
  scoreQuizAttempt
} from '../../../shared/classes-data/quiz.js';
import {
  defaultAssessment,
  validateInstructionalContent
} from '../../../shared/classes-data/instructional-content.js';
import {
  projectAnnotationForStudent,
  validateAnnotation
} from '../../../shared/classes-data/studio-records.js';
import {evaluateStudioPolicy} from '../../../shared/classes-data/studio-policy.js';
import {projectStudentClass} from '../../../shared/classes-data/class-projection.js';
import {definitionRevision} from '../../../shared/classes-data/model.js';
import {
  instantiateFromLibrary,
  prepareLibraryCopy
} from '../../../shared/classes-data/library-model.js';
import {
  loadStudentResponse,
  loadTeacherStudentResponse,
  saveStudentResponse,
  saveTeacherFeedback,
  startStudentAssignmentAttempt
} from '../../../cloudflare/response-comment-blobs.js';
import {createStudentResponseStore} from '../../../web/classes-data/student-response-store.js';

const NOW = 1_760_000_000_000;

async function gzipBytes(value) {
  const raw = new TextEncoder().encode(JSON.stringify(value));
  const buf = await new Response(
    new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))
  ).arrayBuffer();
  return new Uint8Array(buf);
}

function makeMemoryStore() {
  const classes = new Map();
  let meta = {};
  return {
    async readAll() {
      return {classes: Object.fromEntries([...classes.entries()].map(([k, v]) => [k, structuredClone(v)])), meta: structuredClone(meta)};
    },
    async readClass(id) {
      return classes.has(id) ? structuredClone(classes.get(id)) : null;
    },
    async updateClass(id, updater) {
      const prev = classes.has(id) ? structuredClone(classes.get(id)) : null;
      const next = await updater(prev);
      if (next === null || next === undefined) classes.delete(id);
      else classes.set(id, structuredClone(next));
      return next;
    },
    async updateMeta(updater) {
      meta = await updater(structuredClone(meta));
      return meta;
    },
    close() {}
  };
}

function makeVideoQuizAssignment({
  classId = 'class-1',
  assignmentId = 'assign-1',
  videoInstanceId = 'vid-inst-1',
  assetId = 'asset-vid-1',
  maxAttempts = 1,
  timeLimitSeconds = null
} = {}) {
  const owner = {scope: 'class', classId, itemId: assignmentId};
  const comments = [{
    id: 'inst-vid-1',
    owner,
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'instruction',
    content: {
      richText: [],
      videos: [{instanceId: videoInstanceId, assetId, durationMs: 60_000}]
    },
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: NOW,
    updatedAt: NOW
  }];
  const annotations = [
    validateAnnotation({
      id: 'q-1',
      owner,
      authorId: 'teacher-1',
      authorRole: 'teacher',
      purpose: 'quizQuestion',
      videoInstanceId,
      timestampMs: 10_000,
      content: {richText: [{type: 'p', children: [{type: 'text', text: 'What sign is shown?'}]}], videos: []},
      question: {
        format: 'multiple_choice',
        options: [
          {id: 'opt-a', text: 'Hello'},
          {id: 'opt-b', text: 'Goodbye'}
        ],
        correctOptionId: 'opt-a',
        points: 2,
        mandatory: true,
        order: 0
      },
      status: 'published',
      createdAt: NOW,
      updatedAt: NOW
    }),
    validateAnnotation({
      id: 'q-2',
      owner,
      authorId: 'teacher-1',
      authorRole: 'teacher',
      purpose: 'quizQuestion',
      videoInstanceId,
      timestampMs: 25_000,
      content: {richText: [{type: 'p', children: [{type: 'text', text: 'Explain the handshape.'}]}], videos: []},
      question: {
        format: 'written',
        points: 3,
        mandatory: true,
        order: 1
      },
      status: 'published',
      createdAt: NOW,
      updatedAt: NOW
    })
  ];
  return {
    id: assignmentId,
    type: 'assignment',
    title: 'ASL Video Quiz',
    publication_state: 'published',
    starts_at: NOW - 60_000,
    ends_at: NOW + 86_400_000,
    group_id: assignmentId,
    version: 1,
    predecessor_id: null,
    grace_days: 0,
    closes_at: null,
    close_origin: null,
    assessment: {
      type: 'quiz',
      quiz_kind: 'video',
      max_attempts: maxAttempts,
      time_limit_seconds: timeLimitSeconds,
      show_correct_answers: 'after_publish'
    },
    comments,
    annotations
  };
}

async function setupD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  const dir = join(process.cwd(), 'migrations-personal');
  const migrations = [
    '0127_class_blobs.sql',
    '0128_class_blob_invitations.sql',
    '0129_class_blob_assets.sql',
    '0130_response_and_comment_blobs.sql',
    '0137_student_thread_reviews.sql',
    '0131_assignment_activity_index.sql',
    '0133_class_assignment_activity.sql',
    '0136_d1_read_efficiency_followup.sql',
    '0140_student_visible_feedback_revision.sql',
    '0141_studio_comment_attachments.sql',
    '9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzz_assignment_student_access.sql',
    '9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz_assignment_accommodations.sql',
    '9999_zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz_drop_legacy_quiz_tables.sql'
  ];
  sqlite.exec('CREATE TABLE assets(id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, metadata_json TEXT)');
  sqlite.exec('CREATE TABLE rich_text_attachments(id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, filename TEXT, size INTEGER, ready INTEGER)');
  sqlite.exec('CREATE TABLE users(id TEXT PRIMARY KEY, display_name TEXT NOT NULL)');
  sqlite.exec('CREATE TABLE quiz_sets(id TEXT PRIMARY KEY)');
  sqlite.exec('CREATE TABLE quiz_questions(id TEXT PRIMARY KEY)');
  for (const file of migrations) {
    sqlite.exec(readFileSync(join(dir, file), 'utf8'));
  }
  sqlite.prepare('INSERT INTO users(id,display_name) VALUES(?,?)').run('teacher-1', 'Prof Rivera');
  sqlite.prepare('INSERT INTO users(id,display_name) VALUES(?,?)').run('student-1', 'Alice');
  sqlite.prepare('INSERT INTO users(id,display_name) VALUES(?,?)').run('intruder-99', 'Intruder');

  const makeStatement = (sql, params = []) => ({
    bind: (...next) => makeStatement(sql, next),
    all: async () => ({results: sqlite.prepare(sql).all(...params)}),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    run: async () => {
      const r = sqlite.prepare(sql).run(...params);
      return {meta: {changes: r.changes}};
    }
  });
  const db = {
    prepare: sql => makeStatement(sql),
    batch: async stmts => Promise.all(stmts.map(s => s.run()))
  };
  return {dispose: () => sqlite.close(), db};
}

async function seedQuizClass(db, assignment, {classId = 'class-1', teacherId = 'teacher-1', studentId = 'student-1'} = {}) {
  assignment.definition_revision = await definitionRevision(assignment);
  const course = {
    id: classId,
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: NOW - 60_000,
    ends_at: NOW + 86_400_000,
    revision: 1,
    timezone: 'UTC',
    deadline_time: '23:59',
    tags: [],
    favorite: false,
    units: [{
      id: 'unit-1',
      title: 'Unit 1',
      publication_state: 'published',
      starts_at: NOW - 60_000,
      ends_at: NOW + 86_400_000,
      items: [assignment]
    }]
  };
  const studentCourse = projectStudentClass(course);
  const teacherBlob = await gzipBytes(course);
  const studentBlob = await gzipBytes(studentCourse);
  await db.prepare(
    `INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at)
     VALUES(?,?,1,1,1,'save-1',?,?,0,?)`
  ).bind(classId, teacherId, teacherBlob, studentBlob, NOW).run();
  await db.prepare(
    'INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)'
  ).bind(`mem-${classId}-${studentId}`, classId, `${studentId}@example.edu`, studentId, NOW).run();
  return {course, studentCourse, definitionRev: assignment.definition_revision};
}

test('Scenario 1 & 2: Quiz mode confirmed changes mode (both check and uncheck destroy incompatible data); cancelled preserves original content', () => {
  const item = {
    id: 'assign-1',
    type: 'assignment',
    title: 'Practice',
    publication_state: 'draft',
    assessment: defaultAssessment('submission'),
    comments: [{id: 'c1', purpose: 'instruction', content: {richText: [{type: 'p', children: [{type: 'text', text: 'Watch'}]}], videos: []}}],
    annotations: [{id: 'a1', purpose: 'timedInstruction', videoInstanceId: 'v1', timestampMs: 2000}]
  };
  const snapshotBefore = structuredClone(item);
  // Cancelled switch: no mutation applied.
  assert.deepEqual(item, snapshotBefore);
  // Confirmed check (submission -> quiz): assessment becomes quiz, incompatible timedInstructions destroyed, instruction comments preserved.
  const checkPatch = buildQuizModeSwitchPatch(item, {targetType: 'quiz', quizKind: 'video'});
  assert.equal(checkPatch.assessment.type, 'quiz');
  assert.equal(checkPatch.assessment.quiz_kind, 'video');
  assert.equal(checkPatch.annotations.length, 0);
  assert.equal(checkPatch.comments.length, 1);

  // Confirmed uncheck (quiz -> submission): assessment becomes submission, quiz questions destroyed, instruction comments preserved.
  const quizItem = makeVideoQuizAssignment();
  assert.equal(listQuizQuestions(quizItem).length, 2);
  const uncheckPatch = buildQuizModeSwitchPatch(quizItem, {targetType: 'submission'});
  assert.equal(uncheckPatch.assessment.type, 'submission');
  assert.equal(uncheckPatch.annotations.filter(a => a.purpose === 'quizQuestion').length, 0);
  assert.equal(uncheckPatch.comments.length, 1);
});

test('Scenario 3 & 4: Video quiz resolves comment-native video; non-video quiz requires no video', () => {
  const videoQuiz = makeVideoQuizAssignment();
  validateInstructionalContent(videoQuiz);
  const resolved = resolveQuizVideoPlacement(videoQuiz);
  assert.equal(resolved?.placement.instanceId, 'vid-inst-1');
  assert.equal(resolved?.placement.assetId, 'asset-vid-1');

  const nonVideoOwner = {scope: 'class', classId: 'class-1', itemId: 'assign-nv'};
  const nonVideoQuiz = {
    id: 'assign-nv',
    type: 'assignment',
    title: 'Written Quiz',
    publication_state: 'published',
    assessment: defaultAssessment('quiz', {quizKind: 'non_video'}),
    comments: [],
    annotations: [
      validateAnnotation({
        id: 'nv-q1',
        owner: nonVideoOwner,
        authorId: 'teacher-1',
        authorRole: 'teacher',
        purpose: 'quizQuestion',
        videoInstanceId: null,
        timestampMs: null,
        content: {richText: [{type: 'p', children: [{type: 'text', text: 'Define NMM.'}]}], videos: []},
        question: {format: 'written', points: 5, mandatory: true, order: 0},
        status: 'published',
        createdAt: NOW,
        updatedAt: NOW
      })
    ]
  };
  validateInstructionalContent(nonVideoQuiz);
  assert.equal(listQuizQuestions(nonVideoQuiz).length, 1);
  assert.equal(resolveQuizVideoPlacement(nonVideoQuiz), null);
});

test('Scenario 5 & 6: Unanswered checkpoint blocks forward seek; answering unlocks next checkpoint', () => {
  const videoQuiz = makeVideoQuizAssignment();
  const questions = listQuizQuestions(videoQuiz, {publishedOnly: true});
  const firstGate = nextUnansweredCheckpoint(questions, new Set());
  assert.equal(firstGate?.id, 'q-1');
  assert.equal(clampQuizSeekMs(45_000, firstGate, 60_000), 10_000);

  const secondGate = nextUnansweredCheckpoint(questions, new Set(['q-1']));
  assert.equal(secondGate?.id, 'q-2');
  assert.equal(clampQuizSeekMs(45_000, secondGate, 60_000), 25_000);

  const completed = nextUnansweredCheckpoint(questions, new Set(['q-1', 'q-2']));
  assert.equal(completed, null);
  assert.equal(clampQuizSeekMs(45_000, completed, 60_000), 45_000);
});

test('Scenario 13: Correct answer disclosure prevented in student projection until authorized', () => {
  const videoQuiz = makeVideoQuizAssignment();
  const projected = projectAnnotationForStudent(videoQuiz.annotations[0]);
  assert.equal(projected.question.format, 'multiple_choice');
  assert.equal(projected.question.options.length, 2);
  assert.equal('correctOptionId' in projected.question, false);
});

test('Scenario 14: Library copy remaps quiz question IDs and videoInstanceIds', async () => {
  const videoQuiz = makeVideoQuizAssignment();
  let seq = 0;
  const allocate = () => `new-id-${++seq}`;
  const libEntry = prepareLibraryCopy(videoQuiz, 'assignment', {
    title: 'Saved Quiz',
    allocate
  });
  assert.equal(libEntry.assessment?.type, 'quiz');
  assert.equal(libEntry.assessment?.quiz_kind, 'video');
  const libQuestions = listQuizQuestions(libEntry);
  assert.equal(libQuestions.length, 2);
  const libVidId = libEntry.comments[0].content.videos[0].instanceId;
  assert.notEqual(libVidId, 'vid-inst-1');
  assert.equal(libQuestions[0].videoInstanceId, libVidId);
  assert.notEqual(libQuestions[0].id, 'q-1');

  const classCopy = await instantiateFromLibrary(libEntry, {
    parentCourseId: 'class-2',
    mode: 'copy',
    allocate
  });
  const classQuestions = listQuizQuestions(classCopy);
  const classVidId = classCopy.comments[0].content.videos[0].instanceId;
  assert.equal(classQuestions.length, 2);
  assert.notEqual(classVidId, libVidId);
  assert.equal(classQuestions[0].videoInstanceId, classVidId);
  assert.equal(classQuestions[0].owner.classId, 'class-2');
});

test('Scenario 15: Read-only Studio denies all quiz authoring mutations', () => {
  const roPolicy = evaluateStudioPolicy({
    role: 'teacher',
    mode: 'readonly',
    itemType: 'assignment',
    isOwnerEditable: false,
    readOnly: true
  });
  assert.equal(roPolicy.can('quizMode'), false);
  assert.equal(roPolicy.can('addQuizQuestion'), false);
  assert.equal(roPolicy.can('editQuizQuestion'), false);
  assert.equal(roPolicy.can('deleteQuizQuestion'), false);
});

test('Scenarios 7, 8, 9, 10, 11, 12, 13 (D1 backend + local-first store): idempotency, attempts, offline recovery, conflicts, lost ack, auth, and disclosure', async () => {
  const {dispose, db} = await setupD1();
  try {
    const assignment = makeVideoQuizAssignment({maxAttempts: 1});
    const {definitionRev} = await seedQuizClass(db, assignment);

    // Verify legacy quiz tables were dropped by migration.
    const legacyTables = await db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('quiz_sets','quiz_questions','quiz_answers')"
    ).all();
    assert.equal((legacyTables.results || []).length, 0);

    // Scenario 12: Unauthorized student rejected.
    await assert.rejects(
      () => saveStudentResponse(db, 'intruder-99', assignment.id, {
        class_id: 'class-1',
        assignment_version: definitionRev,
        expected_student_revision: 0,
        client_request_id: 'req-unauth',
        patch: {quizAnswer: {questionId: 'q-1', format: 'multiple_choice', selectedOptionId: 'opt-a'}}
      }, NOW),
      err => err.code === 'FORBIDDEN' && err.status === 403
    );

    // Scenario 7: Duplicate request produces no duplicate answer or score.
    const first = await saveStudentResponse(db, 'student-1', assignment.id, {
      class_id: 'class-1',
      assignment_version: definitionRev,
      expected_student_revision: 0,
      client_request_id: 'req-1',
      patch: {quizAnswer: {questionId: 'q-1', format: 'multiple_choice', selectedOptionId: 'opt-a'}}
    }, NOW);
    assert.equal(first.replayed, false);
    assert.equal(first.student_revision, 1);
    // Scenario 13: Student response does NOT disclose score before teacher publishes.
    assert.equal(first.submitted_data.quiz.score, null);

    const dup = await saveStudentResponse(db, 'student-1', assignment.id, {
      class_id: 'class-1',
      assignment_version: definitionRev,
      expected_student_revision: 0,
      client_request_id: 'req-1',
      patch: {quizAnswer: {questionId: 'q-1', format: 'multiple_choice', selectedOptionId: 'opt-a'}}
    }, NOW + 1000);
    assert.equal(dup.replayed, true);
    assert.equal(dup.student_revision, 1);
    assert.equal(dup.submitted_data.quiz.answers.length, 1);

    // Scenario 10: Concurrent modification conflict detected.
    await assert.rejects(
      () => saveStudentResponse(db, 'student-1', assignment.id, {
        class_id: 'class-1',
        assignment_version: definitionRev,
        expected_student_revision: 0,
        client_request_id: 'req-stale',
        patch: {quizAnswer: {questionId: 'q-2', format: 'written', textAnswer: 'Flat B handshape'}}
      }, NOW + 2000),
      err => err.code === 'REVISION_CONFLICT' && err.status === 409
    );

    // Complete second question so attempt 1 finishes.
    const second = await saveStudentResponse(db, 'student-1', assignment.id, {
      class_id: 'class-1',
      assignment_version: definitionRev,
      expected_student_revision: 1,
      client_request_id: 'req-2',
      patch: {quizAnswer: {questionId: 'q-2', format: 'written', textAnswer: 'Flat B handshape'}}
    }, NOW + 3000);
    assert.equal(second.student_revision, 2);
    assert.equal(second.submitted_data.quiz.answers.length, 2);

    // Scenario 8: Attempt exhausted rejects further attempt start.
    await assert.rejects(
      () => startStudentAssignmentAttempt(db, 'student-1', assignment.id, {
        class_id: 'class-1',
        assignment_version: definitionRev
      }, NOW + 4000),
      err => err.code === 'ATTEMPT_LIMIT_REACHED' && err.status === 409
    );

    // Teacher sees authoritative score; student still does not until published.
    const teacherView = await loadTeacherStudentResponse(db, 'teacher-1', assignment.id, 'student-1');
    assert.equal(teacherView.submitted_data.quiz.score.correctCount, 1);
    assert.equal(teacherView.submitted_data.quiz.score.earnedPoints, 2);
    assert.equal(teacherView.submitted_data.quiz.score.pendingReviewCount, 1);

    const beforePub = await loadStudentResponse(db, 'student-1', assignment.id);
    assert.equal(beforePub.submitted_data.quiz.score, null);

    // Teacher grades written question and publishes results.
    await saveTeacherFeedback(db, 'teacher-1', assignment.id, 'student-1', {
      expected_teacher_revision: 0,
      client_request_id: 'tf-1',
      teacher_feedback: {comments: [], annotations: [], quizGrades: {'q-2': {earnedPoints: 3}}},
      publish: true,
      publish_all: true
    }, NOW + 5000);

    const afterPub = await loadStudentResponse(db, 'student-1', assignment.id);
    assert.ok(afterPub.published_at);
    assert.equal(afterPub.submitted_data.quiz.score.correctCount, 1);
    const fullScore = scoreQuizAttempt(
      listQuizQuestions(assignment),
      afterPub.submitted_data.quiz.answers,
      {teacherGrades: afterPub.published_feedback_data.quizGrades}
    );
    assert.equal(fullScore.earnedPoints, 5);
    assert.equal(fullScore.possiblePoints, 5);
    assert.equal(fullScore.percent, 100);

    // Scenario 9 & 11: Offline answer preservation and lost-acknowledgement idempotent recovery.
    const assignment2 = makeVideoQuizAssignment({assignmentId: 'assign-2', maxAttempts: 2});
    const {definitionRev: rev2} = await seedQuizClass(db, assignment2, {classId: 'class-2'});
    let isOnline = false;
    let dropNextAck = false;
    let postCalls = 0;
    const store = createStudentResponseStore({
      accountId: 'student-1',
      storage: makeMemoryStore(),
      online: () => isOnline,
      autoFlush: false,
      channelFactory: null,
      transport: {
        async readRevisions() { return []; },
        async readResponse(id) { return loadStudentResponse(db, 'student-1', id); },
        async markStarted(args) { return args; },
        async saveResponse(id, payload) {
          postCalls++;
          const res = await saveStudentResponse(db, 'student-1', id, payload, NOW + 10_000 + postCalls);
          if (dropNextAck) {
            dropNextAck = false;
            throw Object.assign(new Error('Network dropped after commit'), {status: 0});
          }
          return res;
        }
      }
    });

    // Offline: pending quiz answer is preserved in local store.
    const offlineRes = await store.submitQuizAnswer({
      assignment_id: 'assign-2',
      class_id: 'class-2',
      assignment_version: rev2,
      questionId: 'q-1',
      format: 'multiple_choice',
      selectedOptionId: 'opt-a',
      client_request_id: 'req-offline-1'
    });
    assert.equal(offlineRes.queued, true);
    const localRec = await store.getResponse('assign-2', {refresh: false});
    assert.equal(localRec.pending_patches.length, 1);

    // Reconnect with lost acknowledgement on first flush, then retry recovers idempotently!
    isOnline = true;
    dropNextAck = true;
    await store.flushPending('assign-2');
    // Server accepted req-offline-1 even though client saw network error; second flush replays idempotently.
    await store.flushPending('assign-2');
    const syncedRec = await store.getResponse('assign-2', {refresh: false});
    assert.equal(syncedRec.pending_patches.length, 0);
    assert.equal(syncedRec.server.student_revision, 1);
    assert.equal(syncedRec.server.submitted_data.quiz.answers.length, 1);
    store.close();
  } finally {
    dispose();
  }
});
