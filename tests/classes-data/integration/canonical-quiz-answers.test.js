import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {saveStudentResponse} from '../../../cloudflare/response-comment-blobs.js';
import {createMemoryClassStorage} from '../../../web/classes-data/workspace-store.js';
import {createStudentResponseStore} from '../../../web/classes-data/student-response-store.js';
import {applyInstructionalPatch} from '../../../web/classes-data/classes-instructional-patch.js';
import {patchLibraryEntryContent} from '../../../web/classes-data/library-instructional-patch.js';
import {createRichTextParagraph} from '../../../shared/classes-data/studio-records.js';
import {defaultAssessment, validateInstructionalContent} from '../../../shared/classes-data/instructional-content.js';
import {instantiateFromLibrary} from '../../../shared/classes-data/library-model.js';
import {definitionRevision, validateSingleClass} from '../../../shared/classes-data/model.js';
import {applyCommand} from '../../../web/classes-data/render-model.js';
import {mountAuthoringQuiz} from '../../../web/studio-authoring-quiz.js';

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

async function makeQuizEnv() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, display_name TEXT, studio_view TEXT, onboarding_pending INTEGER DEFAULT 0);
    CREATE TABLE assets (id TEXT PRIMARY KEY, owner_id TEXT, status TEXT);
    CREATE TABLE rich_text_attachments (id TEXT PRIMARY KEY, owner_id TEXT, status TEXT);
  `);
  for (const sql of migrations) sqlite.exec(sql);
  sqlite.prepare('INSERT INTO users(id,email,display_name) VALUES (?,?,?)').run('teacher-1', 't@example.edu', 'Teacher');
  sqlite.prepare('INSERT INTO users(id,email,display_name) VALUES (?,?,?)').run('student-1', 's@example.edu', 'Student');

  const owner = {scope: 'class', classId: 'c1', itemId: 'a1'};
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
      items: [{
        id: 'a1',
        type: 'assignment',
        title: 'Video Quiz 1',
        publication_state: 'published',
        starts_at: null,
        ends_at: null,
        group_id: 'g1',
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
            id: 'q1',
            owner,
            authorId: 'teacher-1',
            authorRole: 'teacher',
            purpose: 'quizQuestion',
            videoInstanceId: 'vid-1',
            timestampMs: 3000,
            content: {richText: createRichTextParagraph('First sign?'), videos: []},
            question: {format: 'multiple_choice', options: [{id: 'opt-a', text: 'Hello'}, {id: 'opt-b', text: 'Thanks'}], correctOptionId: 'opt-a'},
            status: 'published',
            createdAt: 1000,
            updatedAt: 1000
          },
          {
            id: 'q2',
            owner,
            authorId: 'teacher-1',
            authorRole: 'teacher',
            purpose: 'quizQuestion',
            videoInstanceId: 'vid-1',
            timestampMs: 7000,
            content: {richText: createRichTextParagraph('Explain the movement.'), videos: []},
            question: {format: 'written'},
            status: 'published',
            createdAt: 1000,
            updatedAt: 1000
          }
        ]
      }]
    }]
  };

  const bytes = await gzipJsonBytes(courseDoc);
  sqlite.prepare(`
    INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at)
    VALUES ('c1','teacher-1',1,1,1,'save-1',?,?,0,1000)
  `).run(bytes, bytes);
  sqlite.prepare(`
    INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES ('m1','c1','s@example.edu','student-1',1000)
  `).run();

  return {db: d1(sqlite), sqlite};
}

test('quiz_mode persists on assignment patches before any quizQuestion exists', () => {
  const classItem = {id: 'a1', type: 'assignment', comments: [], annotations: []};
  applyInstructionalPatch(classItem, {comments: [], annotations: [], quiz_mode: true});
  assert.equal(classItem.quiz_mode, true);
  applyInstructionalPatch(classItem, {comments: [], annotations: [], quiz_mode: false});
  assert.equal(Object.hasOwn(classItem, 'quiz_mode'), false);

  const libDoc = {id: 'a1', library_type: 'assignment', title: 'Quiz', comments: [], annotations: []};
  const enabled = patchLibraryEntryContent(libDoc, {comments: [], annotations: [], quiz_mode: true});
  assert.equal(enabled.quiz_mode, true);
  const disabled = patchLibraryEntryContent(enabled, {comments: [], annotations: [], quiz_mode: false});
  assert.equal(Object.hasOwn(disabled, 'quiz_mode'), false);
});

test('saveStudentResponse locks quiz answers, requires explicit submitQuiz to set submitted_at, enforces 4000-char limit, and blocks ordinary submissions', async () => {
  const {db} = await makeQuizEnv();

  // 1. First checkpoint answer sets started_at but leaves submitted_at null (2 published questions total).
  const first = await saveStudentResponse(db, 'student-1', 'a1', {
    class_id: 'c1',
    assignment_version: 'rev1',
    expected_student_revision: 0,
    client_request_id: 'req-1',
    patch: {
      quizAnswer: {
        questionId: 'q1',
        format: 'multiple_choice',
        selectedOptionId: 'opt-a',
        textAnswer: null,
        answeredAt: 2000
      }
    }
  }, 2000);
  assert.equal(first.started_at, 2000);
  assert.equal(first.submitted_at, null);
  assert.equal(first.submitted_data.quizAnswers.length, 1);
  assert.equal(first.submitted_data.quizAnswers[0].locked, true);

  // 2. Re-submitting an answer for the same question is rejected with 409 QUIZ_ANSWER_LOCKED.
  await assert.rejects(
    () => saveStudentResponse(db, 'student-1', 'a1', {
      class_id: 'c1',
      assignment_version: 'rev1',
      expected_student_revision: 1,
      client_request_id: 'req-overwrite',
      patch: {
        quizAnswer: {
          questionId: 'q1',
          format: 'multiple_choice',
          selectedOptionId: 'opt-b',
          textAnswer: null,
          answeredAt: 2500
        }
      }
    }, 2500),
    err => err.code === 'QUIZ_ANSWER_LOCKED' && err.status === 409
  );

  // 3. Ordinary written submission on a canonical quiz assignment is denied by policy.
  await assert.rejects(
    () => saveStudentResponse(db, 'student-1', 'a1', {
      class_id: 'c1',
      assignment_version: 'rev1',
      expected_student_revision: 1,
      client_request_id: 'req-ordinary',
      patch: {
        appendComment: {
          id: 'sub-1',
          purpose: 'writtenSubmission',
          content: {richText: createRichTextParagraph('Not allowed'), videos: []},
          parentId: null,
          videoInstanceId: null,
          timestampMs: null
        }
      }
    }, 2600),
    err => err.code === 'FORBIDDEN' && err.status === 403
  );

  // 4. Written answer exceeding 4000 characters is rejected.
  await assert.rejects(
    () => saveStudentResponse(db, 'student-1', 'a1', {
      class_id: 'c1',
      assignment_version: 'rev1',
      expected_student_revision: 1,
      client_request_id: 'req-too-long',
      patch: {
        quizAnswer: {
          questionId: 'q2',
          format: 'written',
          selectedOptionId: null,
          textAnswer: 'x'.repeat(4001),
          answeredAt: 2700
        }
      }
    }, 2700),
    err => err.code === 'INVALID_REQUEST' && err.status === 400
  );

  // 5. Answering the final checkpoint leaves submitted_at null until explicit submission.
  const second = await saveStudentResponse(db, 'student-1', 'a1', {
    class_id: 'c1',
    assignment_version: 'rev1',
    expected_student_revision: 1,
    client_request_id: 'req-2',
    patch: {
      quizAnswer: {
        questionId: 'q2',
        format: 'written',
        selectedOptionId: null,
        textAnswer: 'Palm outward with gentle wave.',
        answeredAt: 3000
      }
    }
  }, 3000);
  assert.equal(second.started_at, 2000);
  assert.equal(second.submitted_at, null);
  assert.equal(second.submitted_data.quizAnswers.length, 2);

  // 6. Explicit submission sets submitted_at using authoritative server time.
  const finalized = await saveStudentResponse(db, 'student-1', 'a1', {
    class_id: 'c1',
    assignment_version: 'rev1',
    expected_student_revision: 2,
    client_request_id: 'req-3',
    patch: {submitQuiz: true}
  }, 3500);
  assert.equal(finalized.started_at, 2000);
  assert.equal(finalized.submitted_at, 3500);
  assert.equal(finalized.submitted_data.quizAnswers.length, 2);
});

test('studentResponseStore.submitQuizAnswer validates 4000-char limit locally and persists quizAnswer through sync', async () => {
  const {db} = await makeQuizEnv();
  const storage = createMemoryClassStorage();
  const store = createStudentResponseStore({
    ownerId: 'student-1',
    storage,
    online: () => true,
    transport: {
      async fetchResponse() { return null; },
      async saveResponse(assignmentId, payload) {
        return saveStudentResponse(db, 'student-1', assignmentId, payload, 4000);
      }
    }
  });

  await assert.rejects(
    () => store.submitQuizAnswer({
      assignment_id: 'a1',
      class_id: 'c1',
      assignment_version: 'rev1',
      quizAnswer: {
        questionId: 'q2',
        format: 'written',
        selectedOptionId: null,
        textAnswer: 'a'.repeat(4001),
        answeredAt: 4000
      }
    }),
    err => err.code === 'INVALID_REQUEST'
  );

  await store.submitQuizAnswer({
    assignment_id: 'a1',
    class_id: 'c1',
    assignment_version: 'rev1',
    quizAnswer: {
      questionId: 'q1',
      format: 'multiple_choice',
      selectedOptionId: 'opt-a',
      textAnswer: null,
      answeredAt: 4000
    }
  });
  await store.flushPending('a1');

  const record = await store.getResponse('a1', {refresh: false});
  assert.equal(record.server.submitted_data.quizAnswers.length, 1);
  assert.equal(record.server.submitted_data.quizAnswers[0].selectedOptionId, 'opt-a');
  assert.equal(record.server.submitted_at, null);
  store.close();
});

test('instantiateFromLibrary preserves empty quiz_mode on copied and linked assignments', async () => {
  const libAssignment = {
    id: 'lib-a1',
    library_type: 'assignment',
    title: 'Empty Quiz Template',
    revision: 1,
    tags: [],
    favorite: false,
    expected_response_format: 'choice',
    quiz_mode: true,
    comments: [{
      id: 'lc1',
      owner: {scope: 'library', libraryType: 'assignment', entryId: 'lib-a1', itemId: 'lib-a1'},
      authorId: 'teacher-1',
      authorRole: 'teacher',
      purpose: 'instruction',
      content: {richText: [], videos: [{instanceId: 'lvi1', assetId: 'asset-v1'}]},
      status: 'published',
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: 1000,
      updatedAt: 1000
    }]
  };
  let seq = 1;
  const allocate = () => `occ-${seq++}`;
  const copied = await instantiateFromLibrary(libAssignment, {
    parentCourseId: 'c1',
    mode: 'copy',
    allocate
  });
  const linked = await instantiateFromLibrary(libAssignment, {
    parentCourseId: 'c1',
    mode: 'link',
    allocate
  });
  assert.equal(copied.quiz_mode, true);
  assert.equal(linked.quiz_mode, true);
});

test('empty quiz assignments can be saved as draft but cannot be published until a published question exists', () => {
  const baseAssignment = {
    id: 'a-draft',
    type: 'assignment',
    title: 'Draft Quiz',
    publication_state: 'draft',
    quiz_mode: true,
    assessment: defaultAssessment('submission'),
    comments: [],
    annotations: []
  };
  // Allowed as draft with 0 questions
  assert.doesNotThrow(() => validateInstructionalContent(baseAssignment));

  // Blocked when published with 0 questions
  const expectedMsg = /A published quiz must have at least one published question\. Add a question, turn off Quiz mode, or change the assignment to Draft\./;
  assert.throws(
    () => validateInstructionalContent({...baseAssignment, publication_state: 'published'}),
    expectedMsg
  );

  // Still blocked when published with only a draft question
  assert.throws(
    () => validateInstructionalContent({
      ...baseAssignment,
      publication_state: 'published',
      annotations: [{id: 'q1', purpose: 'quizQuestion', status: 'draft'}]
    }),
    expectedMsg
  );

  // Allowed when published with at least one published quizQuestion
  assert.doesNotThrow(() => validateInstructionalContent({
    ...baseAssignment,
    publication_state: 'published',
    annotations: [{id: 'q1', purpose: 'quizQuestion', status: 'published'}]
  }));

  // Published quiz -> disable Quiz mode (and remove questions) saves as ordinary assignment
  assert.doesNotThrow(() => validateInstructionalContent({
    ...baseAssignment,
    publication_state: 'published',
    quiz_mode: false,
    annotations: []
  }));
});

test('saveStudentResponse rejects ordinary submissions whenever quiz_mode is enabled even with zero questions', async () => {
  const {db, sqlite} = await makeQuizEnv();
  const course = {
    id: 'c2',
    title: 'ASL 2',
    publication_state: 'published',
    starts_at: 1000,
    ends_at: 9999999999999,
    units: [{
      id: 'u2',
      title: 'Unit 2',
      publication_state: 'published',
      starts_at: 1000,
      ends_at: 9999999999999,
      items: [{
        id: 'a-empty-quiz',
        type: 'assignment',
        title: 'Empty Quiz Mode Assignment',
        publication_state: 'published',
        starts_at: 1000,
        ends_at: 9999999999999,
        closes_at: 9999999999999,
        definition_revision: 'rev1',
        quiz_mode: true,
        comments: [],
        annotations: [],
        assessment: defaultAssessment('submission')
      }]
    }]
  };
  const teacherBlob = await gzipJsonBytes(course);
  sqlite.prepare(`
    INSERT INTO class_blobs(class_id,teacher_id,active,teacher_revision,student_revision,last_save_id,teacher_data,student_data,marked_for_deletion,updated_at)
    VALUES ('c2','teacher-1',1,1,1,'save-2',?,?,0,1000)
  `).run(teacherBlob, teacherBlob);
  sqlite.prepare(`
    INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES ('m2','c2','s@example.edu','student-1',1000)
  `).run();

  await assert.rejects(
    () => saveStudentResponse(db, 'student-1', 'a-empty-quiz', {
      class_id: 'c2',
      assignment_version: 'rev1',
      expected_student_revision: 0,
      client_request_id: 'req-ord',
      patch: {
        appendComment: {
          id: 's1',
          owner: {scope: 'class', classId: 'c2', itemId: 'a-empty-quiz', studentId: 'student-1'},
          authorId: 'student-1',
          authorRole: 'student',
          purpose: 'writtenSubmission',
          content: {richText: [createRichTextParagraph('Ordinary submission')], videos: []},
          status: 'published',
          parentId: null,
          videoInstanceId: null,
          timestampMs: null,
          createdAt: 2000,
          updatedAt: 2000
        }
      }
    }, 2000),
    err => err.status === 403
  );
});

async function makeValidatedClassWithAssignment({publicationState = 'draft', quizMode = true, annotations = []} = {}) {
  const start = 1767225600000;
  const end = start + 30 * 86400000;
  const owner = {scope: 'class', classId: 'c-pub', itemId: 'a-pub'};
  const item = {
    id: 'a-pub',
    type: 'assignment',
    title: 'Quiz Assignment',
    publication_state: publicationState,
    starts_at: start,
    ends_at: end,
    closes_at: end,
    group_id: 'g-pub',
    version: 1,
    predecessor_id: null,
    grace_days: 0,
    close_origin: 'scheduled',
    comments: [{
      id: 'ic-1',
      owner,
      authorId: 'teacher-1',
      authorRole: 'teacher',
      purpose: 'instruction',
      content: {richText: [], videos: [{instanceId: 'vi-1', assetId: 'asset-v1'}]},
      status: 'published',
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: start,
      updatedAt: start
    }],
    ...(annotations.length ? {annotations} : {}),
    ...(quizMode ? {quiz_mode: true} : {}),
    assessment: defaultAssessment('submission'),
    definition_revision: ''
  };
  item.definition_revision = await definitionRevision(item);
  return {
    id: 'c-pub',
    title: 'ASL 101',
    revision: 1,
    publication_state: publicationState,
    starts_at: start,
    ends_at: end,
    timezone: 'UTC',
    deadline_time: '23:59',
    tags: [],
    favorite: false,
    units: [{
      id: 'u-pub',
      title: 'Unit 1',
      publication_state: publicationState,
      starts_at: start,
      ends_at: end,
      items: [item]
    }]
  };
}

test('Classes lifecycle publish and publish_all block empty draft quizzes with required message', async () => {
  const expectedMsg = /A published quiz must have at least one published question\. Add a question, turn off Quiz mode, or change the assignment to Draft\./;
  const draftCourse = await makeValidatedClassWithAssignment({publicationState: 'draft', quizMode: true, annotations: []});
  const workspace = {schema_version: 2, classes: [draftCourse]};

  assert.throws(
    () => applyCommand(workspace, {type: 'lifecycle', target_id: 'a-pub', operation: 'publish'}),
    expectedMsg
  );
  assert.throws(
    () => applyCommand(workspace, {type: 'lifecycle', target_id: 'c-pub', operation: 'publish_all'}),
    expectedMsg
  );
});

test('applyInstructionalPatch + validateSingleClass blocks deleting last published question on published quiz but allows disabling Quiz mode', async () => {
  const expectedMsg = /A published quiz must have at least one published question\. Add a question, turn off Quiz mode, or change the assignment to Draft\./;
  const owner = {scope: 'class', classId: 'c-pub', itemId: 'a-pub'};
  const publishedQ = {
    id: 'q-pub-1',
    owner,
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'quizQuestion',
    videoInstanceId: 'vi-1',
    timestampMs: 2000,
    content: {richText: createRichTextParagraph('What sign is this?'), videos: []},
    question: {format: 'written'},
    status: 'published',
    createdAt: 1767225600000,
    updatedAt: 1767225600000
  };

  // Published quiz -> delete last published question -> blocked on class save validation
  const courseDelete = await makeValidatedClassWithAssignment({
    publicationState: 'published',
    quizMode: true,
    annotations: [publishedQ]
  });
  const itemDelete = courseDelete.units[0].items[0];
  applyInstructionalPatch(itemDelete, {comments: itemDelete.comments, annotations: [], quiz_mode: true});
  itemDelete.definition_revision = await definitionRevision(itemDelete);
  await assert.rejects(() => validateSingleClass(courseDelete, {validateSchedule: false}), expectedMsg);

  // Published quiz -> disable Quiz mode and remove questions -> allowed as ordinary assignment
  const courseDisable = await makeValidatedClassWithAssignment({
    publicationState: 'published',
    quizMode: true,
    annotations: [publishedQ]
  });
  const itemDisable = courseDisable.units[0].items[0];
  applyInstructionalPatch(itemDisable, {comments: itemDisable.comments, annotations: [], quiz_mode: false});
  itemDisable.definition_revision = await definitionRevision(itemDisable);
  await assert.doesNotReject(() => validateSingleClass(courseDisable, {validateSchedule: false}));
  assert.equal('quiz_mode' in itemDisable, false);
});

test('mountAuthoringQuiz allows in-session Quiz mode toggle on published assignment without immediate failing save', async () => {
  const listeners = new Map();
  const makeNode = tag => ({
    tagName: tag.toUpperCase(),
    className: '',
    textContent: '',
    type: '',
    checked: false,
    disabled: false,
    hidden: false,
    title: '',
    dataset: {},
    children: [],
    append(...nodes) { this.children.push(...nodes); },
    setAttribute() {},
    remove() {},
    addEventListener(event, fn) { listeners.set(event, fn); }
  });
  const headerHost = makeNode('div');
  const doc = {createElement: makeNode};
  const root = {
    ownerDocument: doc,
    querySelector: sel => (sel === '[data-authoring-stage-meta]' ? headerHost : null)
  };
  const stage = {ownerDocument: doc, querySelector: () => null};
  let updateCalls = 0;
  let syncCalls = 0;
  let lastMessage = '';
  const origConfirm = globalThis.confirm;
  globalThis.confirm = () => true;
  try {
    const publishedItem = {
      id: 'a-pub',
      is_assignment: true,
      publication_state: 'published',
      comments: [],
      annotations: []
    };
    const quiz = mountAuthoringQuiz({
      root,
      stage,
      entry: publishedItem,
      readOnly: false,
      isLocked: () => false,
      getItem: () => publishedItem,
      updateInstruction: async () => { updateCalls += 1; },
      discussion: {
        hasInstructionVideo: () => true,
        evaluationPanel: {close() {}},
        syncQuizMode: () => { syncCalls += 1; }
      },
      report: msg => { lastMessage = msg; }
    });
    const checkbox = headerHost.children[0].children[0].children[0];
    const onChange = listeners.get('change');
    assert.ok(onChange);

    // Enabling Quiz mode on a published assignment with 0 questions stays in-session (no immediate save)
    checkbox.checked = true;
    await onChange();
    assert.equal(quiz.isQuizMode(), true);
    assert.equal(updateCalls, 0);
    assert.equal(syncCalls, 1);
    assert.match(lastMessage, /Add and publish a question/);

    // Disabling Quiz mode before saving reverts locally without calling updateInstruction
    checkbox.checked = false;
    await onChange();
    assert.equal(quiz.isQuizMode(), false);
    assert.equal(updateCalls, 0);
    assert.equal(syncCalls, 2);
  } finally {
    globalThis.confirm = origConfirm;
  }
});
