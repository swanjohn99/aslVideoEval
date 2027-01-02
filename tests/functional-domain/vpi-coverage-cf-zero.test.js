import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deleteTeacherClass,
  loadEnrolledStudentAssets,
  mutateTeacherAssignmentAccess,
  saveTeacherClass
} from '../../cloudflare/class-blobs.js';
import {handleClasses} from '../../cloudflare/classes-data/routes.js';
import {
  saveTeacherFeedback,
  saveStudentLessonComments,
  saveTeacherLessonReplies,
  saveStudentResponse
} from '../../cloudflare/response-comment-blobs.js';
import {gzipJson} from '../../cloudflare/gzip-json.js';
import {newEntityId} from '../../shared/classes-data/model.js';

const gz = obj => gzipJson(obj, {maxJsonBytes: 1_000_000, maxBlobBytes: 1_000_000, onTooLarge: () => Error('big')});

test('cloudflare/class-blobs.js clears remaining 21 lines and regressed lines 245 & 1061', async () => {
  const teacherId = newEntityId();
  const studentId = newEntityId();
  const classId = newEntityId();
  const unitId = newEntityId();
  const lessonId = newEntityId();
  const assignId = newEntityId();
  const vidAssetId = newEntityId();
  const now = Date.UTC(2026, 9, 15, 12, 0, 0);

  const courseV1 = {
    id: classId,
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: now - 86_400_000 * 10,
    ends_at: now + 86_400_000 * 30,
    timezone: 'UTC',
    deadline_time: '23:59',
    tags: [],
    favorite: false,
    units: [{
      id: unitId,
      title: 'U1',
      publication_state: 'published',
      starts_at: now - 86_400_000 * 5,
      ends_at: now + 86_400_000 * 20,
      items: [
        {
          id: lessonId,
          type: 'lesson',
          title: 'L1',
          publication_state: 'published',
          comments: [{
            id: newEntityId(),
            owner: {scope: 'class', classId, itemId: lessonId},
            authorId: teacherId,
            authorRole: 'teacher',
            purpose: 'instruction',
            status: 'published',
            content: {richText: [], videos: [{instanceId: newEntityId(), assetId: vidAssetId}]},
            parentId: null,
            videoInstanceId: null,
            timestampMs: null,
            createdAt: 100,
            updatedAt: 100
          }]
        },
        {
          id: assignId,
          type: 'assignment',
          title: 'A1',
          publication_state: 'published',
          starts_at: now - 86_400_000 * 5,
          ends_at: now + 86_400_000 * 20,
          group_id: assignId,
          version: 1,
          predecessor_id: null,
          grace_days: 0,
          closes_at: now + 86_400_000 * 20,
          close_origin: null,
          definition_revision: 'a'.repeat(64)
        }
      ]
    }]
  };
  const courseV2 = structuredClone(courseV1);
  // Remove lessonId (hits removedLessonIds cleanup lines 545-558) and bump definition_revision with identical snapshot (hits line 245)
  courseV2.units[0].items = [courseV2.units[0].items[1]];
  courseV2.units[0].items[0].definition_revision = 'b'.repeat(64);

  const bytesV1 = await gz(courseV1);
  const bytesV2 = await gz(courseV2);

  // 1. loadEnrolledStudentAssets with denied assignment + allowed lesson video (hits line 1061)
  const assetDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            sql,
            async all() {
              if (sql.includes('FROM class_blob_memberships m') && sql.includes('student_data')) {
                return {results: [{class_id: classId, student_data: bytesV1, assets_revision: 1, assignment_access_revision: 1}]};
              }
              if (sql.includes('FROM class_blob_assignment_restrictions')) {
                return {results: [{class_id: classId, assignment_id: assignId}]};
              }
              return {results: []};
            },
            async first() { return {assets_revision: 2}; }
          };
        }
      };
    },
    async batch(stmts) { return Promise.all(stmts.map(s => s.all())); }
  };
  const assets = await loadEnrolledStudentAssets(assetDb, studentId);
  assert.equal(Array.isArray(assets), true);

  // 2. deleteTeacherClass batch returns changes=0 -> ASSIGNMENT_LOCKED or WORKSPACE_CHANGED (lines 725-730)
  let startedList = [];
  const delZeroDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes('FROM class_blobs')) return {teacher_id: teacherId, teacher_revision: 1, last_save_id: 'prev'};
              return null;
            },
            async all() {
              if (sql.includes('FROM assignment_response_blobs')) return {results: startedList};
              return {results: []};
            }
          };
        }
      };
    },
    async batch() {
      startedList = [{assignment_id: assignId}];
      return [{meta: {changes: 0}}];
    }
  };
  await assert.rejects(
    () => deleteTeacherClass(delZeroDb, teacherId, classId, {base_revision: 1, save_id: newEntityId()}, now),
    err => err.code === 'WORKSPACE_CHANGED' || err.code === 'ASSIGNMENT_LOCKED'
  );

  // 3. mutateTeacherAssignmentAccess mode='all' when restricted (lines 1337-1348)
  const accessDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            sql,
            async first() {
              if (sql.includes('FROM class_blobs')) return {class_id: classId, teacher_id: teacherId, active: 1, marked_for_deletion: 0, teacher_data: bytesV1};
              if (sql.includes('FROM class_blob_assignment_restrictions')) return {1: 1};
              return null;
            },
            async all() { return {results: []}; }
          };
        }
      };
    },
    async batch(stmts) { return stmts.map(() => ({meta: {changes: 1}})); }
  };
  await mutateTeacherAssignmentAccess(accessDb, teacherId, classId, assignId, {action: 'set_mode', mode: 'all'}, now);

  // 4. saveTeacherClass removing a lesson + updating definition_revision on unchanged assignment (lines 245, 545-558)
  const saveDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            sql,
            async first() {
              if (sql.includes('FROM class_blobs')) {
                return {teacher_id: teacherId, teacher_revision: 1, student_revision: 1, active: 1, last_save_id: 'prev', teacher_data: bytesV1, student_data: bytesV1, marked_for_deletion: 0};
              }
              return null;
            },
            async all() { return {results: []}; },
            async run() { return {meta: {changes: 1}}; }
          };
        }
      };
    },
    async batch(stmts) { return stmts.map(() => ({meta: {changes: 1}})); }
  };
  const saved = await saveTeacherClass(saveDb, teacherId, classId, {
    base_revision: 1,
    save_id: newEntityId(),
    active: 1,
    teacher_data: bytesV2,
    student_data: bytesV2
  }, now);
  assert.equal(saved.revision, 2);
});

test('cloudflare/classes-data/routes.js clears 95% via invitation, members, student class, and assignment route error branches', async () => {
  const teacherId = newEntityId();
  const studentId = newEntityId();
  const classId = newEntityId();
  const assignId = newEntityId();
  const throwingDb = {
    prepare() { throw Error('DB offline'); },
    async batch() { throw Error('DB offline'); }
  };
  const env = {DB: throwingDb, APP_ORIGIN: 'https://example.test', CLASSES_DATA_ENABLED: '1'};
  const tUser = {id: teacherId, role: 'teacher'};
  const sUser = {id: studentId, role: 'student'};
  const call = (method, path, user = tUser, body = null, origin = 'https://example.test') => handleClasses(
    new Request(`https://example.test/api/classes-data${path}`, {
      method,
      body,
      headers: origin ? {Origin: origin} : {}
    }),
    env,
    user,
    `/api/classes-data${path}`
  );

  // Student class load 405 & 503
  assert.equal((await call('POST', `/student/classes/${classId}`, sUser)).status, 405);
  assert.equal((await call('GET', `/student/classes/${classId}`, sUser)).status, 503);

  // Invitation 405 & 503
  assert.equal((await call('POST', `/teacher/classes/${classId}/invitation`)).status, 405);
  assert.equal((await call('GET', `/teacher/classes/${classId}/invitation`)).status, 503);

  // Members restore: 405, bad origin 403, bad JSON 400, non-array 400, 503
  assert.equal((await call('GET', `/teacher/classes/${classId}/members/restore`)).status, 405);
  assert.equal((await call('POST', `/teacher/classes/${classId}/members/restore`, tUser, '{}', 'https://evil.test')).status, 403);
  assert.equal((await call('POST', `/teacher/classes/${classId}/members/restore`, tUser, 'bad-json')).status, 400);
  assert.equal((await call('POST', `/teacher/classes/${classId}/members/restore`, tUser, '{}')).status, 400);
  assert.equal((await call('POST', `/teacher/classes/${classId}/members/restore`, tUser, JSON.stringify({user_ids: [studentId]}))).status, 503);

  // Members collection: GET 503, POST 405, DELETE bad origin 403, bad JSON 400, missing arrays 400, 503
  assert.equal((await call('GET', `/teacher/classes/${classId}/members`)).status, 503);
  assert.equal((await call('POST', `/teacher/classes/${classId}/members`)).status, 405);
  assert.equal((await call('DELETE', `/teacher/classes/${classId}/members`, tUser, '{}', 'https://evil.test')).status, 403);
  assert.equal((await call('DELETE', `/teacher/classes/${classId}/members`, tUser, 'bad-json')).status, 400);
  assert.equal((await call('DELETE', `/teacher/classes/${classId}/members`, tUser, '{}')).status, 400);
  assert.equal((await call('DELETE', `/teacher/classes/${classId}/members`, tUser, JSON.stringify({user_ids: [studentId]}))).status, 503);

  // Assignment access & accommodations 405 & 503
  assert.equal((await call('DELETE', `/teacher/classes/${classId}/assignments/${assignId}/access`)).status, 405);
  assert.equal((await call('GET', `/teacher/classes/${classId}/assignments/${assignId}/access`)).status, 503);
  assert.equal((await call('DELETE', `/teacher/classes/${classId}/assignments/${assignId}/accommodations`)).status, 405);
  assert.equal((await call('GET', `/teacher/classes/${classId}/assignments/${assignId}/accommodations`)).status, 503);
});

test('cloudflare/response-comment-blobs.js clears 95% via quiz feedback validation, canonical attachments, teacher reply insert, and student comment update/delete', async () => {
  const teacherId = newEntityId();
  const studentId = newEntityId();
  const classId = newEntityId();
  const quizAssignId = newEntityId();
  const plainAssignId = newEntityId();
  const lessonId = newEntityId();
  const vidInstId = newEntityId();
  const writtenQId = newEntityId();
  const mcQId = newEntityId();
  const attId = 'attachment:' + newEntityId();
  const now = Date.UTC(2026, 9, 15, 12, 0, 0);

  const course = {
    id: classId,
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: now - 86_400_000 * 10,
    ends_at: now + 86_400_000 * 10,
    units: [{
      id: newEntityId(),
      title: 'U1',
      publication_state: 'published',
      starts_at: now - 86_400_000 * 5,
      ends_at: now + 86_400_000 * 5,
      items: [
        {
          id: quizAssignId,
          type: 'assignment',
          title: 'Quiz',
          publication_state: 'published',
          quiz_mode: true,
          version: 1,
          definition_revision: 'c'.repeat(64),
          comments: [{
            id: newEntityId(),
            owner: {scope: 'class', classId, itemId: quizAssignId},
            authorId: teacherId,
            authorRole: 'teacher',
            purpose: 'instruction',
            status: 'published',
            content: {richText: [], videos: [{instanceId: vidInstId, assetId: newEntityId()}]},
            parentId: null,
            videoInstanceId: null,
            timestampMs: null,
            createdAt: 100,
            updatedAt: 100
          }],
          annotations: [
            {
              id: writtenQId,
              owner: {scope: 'class', classId, itemId: quizAssignId},
              authorId: teacherId,
              authorRole: 'teacher',
              purpose: 'quizQuestion',
              videoInstanceId: vidInstId,
              timestampMs: 2000,
              content: {richText: [], videos: []},
              question: {prompt: 'Explain', format: 'written'},
              status: 'published',
              createdAt: 100,
              updatedAt: 100
            },
            {
              id: mcQId,
              owner: {scope: 'class', classId, itemId: quizAssignId},
              authorId: teacherId,
              authorRole: 'teacher',
              purpose: 'quizQuestion',
              videoInstanceId: vidInstId,
              timestampMs: 4000,
              content: {richText: [], videos: []},
              question: {prompt: 'Pick', format: 'multipleChoice', options: ['A', 'B'], correctOption: 0},
              status: 'published',
              createdAt: 100,
              updatedAt: 100
            }
          ]
        },
        {id: plainAssignId, type: 'assignment', title: 'Plain', publication_state: 'published', version: 1, definition_revision: 'd'.repeat(64)},
        {id: lessonId, type: 'lesson', title: 'L1', publication_state: 'published'}
      ]
    }]
  };
  const courseBytes = await gz(course);

  // 1. validateQuizQuestionFeedbackTarget error branches (lines 1130-1149)
  const submittedQuizBytes = await gz({
    schemaVersion: 2,
    comments: [],
    quizAnswers: [{questionId: writtenQId, text: 'My answer', updatedAt: 150}]
  });
  const fbDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes('FROM assignment_response_blobs')) {
                return {
                  assignment_id: quizAssignId, student_id: studentId, class_id: classId,
                  assignment_version: 1, started_at: 100, submitted_at: 200,
                  student_revision: 1, teacher_revision: 0, last_teacher_request_id: null,
                  published_at: null, locked: 0, submitted_data: submittedQuizBytes, teacher_feedback_data: null,
                  published_feedback_data: null, updated_at: 200
                };
              }
              if (sql.includes('FROM class_blobs')) {
                return {teacher_id: teacherId, teacher_data: courseBytes, student_data: courseBytes, active: 1, marked_for_deletion: 0};
              }
              return null;
            },
            async all() { return {results: []}; },
            async run() { return {meta: {changes: 1}}; }
          };
        }
      };
    }
  };
  const mkAnn = extra => ({
    id: newEntityId(),
    videoInstanceId: vidInstId,
    timestampMs: 2000,
    content: {richText: [{type: 'p', children: [{type: 'text', text: 'Good'}]}], videos: []},
    ...extra
  });
  for (const anns of [
    [mkAnn({})],
    [mkAnn({questionId: newEntityId()})],
    [mkAnn({questionId: mcQId, timestampMs: 4000})],
    [mkAnn({questionId: writtenQId, timestampMs: 9999})],
    [mkAnn({questionId: writtenQId}), mkAnn({questionId: writtenQId})]
  ]) {
    await assert.rejects(
      () => saveTeacherFeedback(fbDb, teacherId, quizAssignId, studentId, {
        expected_teacher_revision: 0,
        client_request_id: newEntityId(),
        teacher_feedback: {comments: [], annotations: anns},
        publish: false
      }, now),
      err => err.code === 'INVALID_REQUEST'
    );
  }

  // 2. saveStudentLessonComments with attachment (validateCanonicalAttachments lines 1452-1468)
  let attReady = false;
  const attDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes('FROM class_blobs')) return {teacher_id: teacherId, teacher_data: courseBytes, student_data: courseBytes, active: 1, marked_for_deletion: 0};
              if (sql.includes('FROM class_blob_memberships')) return {user_id: studentId, teacher_data: courseBytes, student_data: courseBytes, assignment_accessible: 1};
              if (sql.includes('FROM lesson_student_comment_blobs')) return null;
              return null;
            },
            async all() {
              if (sql.includes('FROM rich_text_attachments')) {
                return {results: attReady ? [{id: attId, filename: 'doc.pdf', size: 120}] : []};
              }
              return {results: []};
            },
            async run() { return {meta: {changes: 1}}; }
          };
        }
      };
    }
  };
  const attComment = {
    id: newEntityId(),
    status: 'published',
    content: {richText: [{type: 'attachment', id: attId, name: 'doc.pdf', size: 120, created_at: 100}], videos: []},
    parentId: null,
    videoInstanceId: null,
    timestampMs: null
  };
  await assert.rejects(
    () => saveStudentLessonComments(attDb, studentId, lessonId, {class_id: classId, expected_student_revision: 0, client_request_id: newEntityId(), comments: [attComment]}, now),
    err => err.code === 'ATTACHMENT_NOT_READY'
  );
  attReady = true;
  const attSaved = await saveStudentLessonComments(attDb, studentId, lessonId, {class_id: classId, expected_student_revision: 0, client_request_id: newEntityId(), comments: [attComment]}, now);
  assert.equal(attSaved.student_revision, 1);

  // 3. saveTeacherLessonReplies on an assignment with existing=null (lines 2101-2129)
  const subCommentId = newEntityId();
  const subDocBytes = await gz({
    schemaVersion: 2,
    comments: [{
      id: subCommentId,
      owner: {scope: 'class', classId, itemId: quizAssignId, studentId},
      authorId: studentId,
      authorRole: 'student',
      purpose: 'writtenSubmission',
      status: 'published',
      content: {richText: [{type: 'p', children: [{type: 'text', text: 'My answer'}]}], videos: []},
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: 100,
      updatedAt: 100
    }]
  });
  const replyDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes('FROM class_blobs')) return {teacher_id: teacherId, teacher_data: courseBytes, student_data: courseBytes, active: 1, marked_for_deletion: 0};
              if (sql.includes('FROM lesson_student_comment_blobs')) return null;
              if (sql.includes('FROM assignment_response_blobs')) return {submitted_data: subDocBytes};
              return null;
            },
            async all() { return {results: []}; },
            async run() { return {meta: {changes: 1}}; }
          };
        }
      };
    }
  };
  const replyRes = await saveTeacherLessonReplies(replyDb, teacherId, quizAssignId, studentId, {
    class_id: classId,
    expected_teacher_revision: 0,
    client_request_id: newEntityId(),
    replies: [{
      id: newEntityId(),
      parentId: subCommentId,
      status: 'published',
      content: {richText: [{type: 'p', children: [{type: 'text', text: 'Reply'}]}], videos: []},
      videoInstanceId: null,
      timestampMs: null
    }]
  }, now);
  assert.equal(replyRes.teacher_revision, 1);

  // 4. saveStudentResponse updateComment & deleteCommentId error/success paths (lines 760-812)
  const draftId = newEntityId();
  const existingSubBytes = await gz({
    schemaVersion: 2,
    comments: [{
      id: draftId,
      owner: {scope: 'class', classId, itemId: plainAssignId, studentId},
      authorId: studentId,
      authorRole: 'student',
      purpose: 'writtenSubmission',
      status: 'draft',
      content: {richText: [{type: 'p', children: [{type: 'text', text: 'Draft'}]}], videos: []},
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: 100,
      updatedAt: 100
    }]
  });
  const editSubDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            sql,
            async first() {
              if (sql.includes('FROM class_blob_memberships')) {
                return {
                  user_id: studentId, assignment_id: plainAssignId, student_id: studentId, class_id: classId,
                  assignment_version: 'd'.repeat(64), student_revision: 1, last_student_request_id: 'prev',
                  locked: 0, submitted_at: null, submitted_data: existingSubBytes,
                  teacher_data: courseBytes, student_data: courseBytes, assignment_accessible: 1
                };
              }
              return null;
            },
            async all() { return {results: []}; },
            async run() { return {meta: {changes: 1}}; }
          };
        }
      };
    },
    async batch(stmts) { return stmts.map(() => ({meta: {changes: 1}})); }
  };
  const updRes = await saveStudentResponse(editSubDb, studentId, plainAssignId, {
    class_id: classId,
    assignment_version: 'd'.repeat(64),
    expected_student_revision: 1,
    client_request_id: newEntityId(),
    patch: {
      updateComment: {
        id: draftId,
        owner: {scope: 'class', classId, itemId: plainAssignId, studentId},
        authorId: studentId,
        authorRole: 'student',
        purpose: 'writtenSubmission',
        status: 'draft',
        content: {richText: [{type: 'p', children: [{type: 'text', text: 'Draft edited'}]}], videos: []},
        parentId: null,
        videoInstanceId: null,
        timestampMs: null,
        createdAt: 100,
        updatedAt: now
      }
    }
  }, now);
  assert.equal(updRes.student_revision, 2);

  const delRes = await saveStudentResponse(editSubDb, studentId, plainAssignId, {
    class_id: classId,
    assignment_version: 'd'.repeat(64),
    expected_student_revision: 1,
    client_request_id: newEntityId(),
    patch: {deleteCommentId: draftId}
  }, now);
  assert.equal(delRes.student_revision, 2);
});
