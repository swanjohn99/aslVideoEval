import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../cloudflare/personal-worker.js';
import {
  saveStudentResponse,
  saveTeacherFeedback,
  refreshLinkedFeedback,
  saveTeacherLessonComments,
  saveTeacherLessonReplies,
  setLessonCommentPrivacy,
  loadTeacherAssignmentResponses,
  loadTeacherStudentResponse
} from '../../cloudflare/response-comment-blobs.js';
import {gzipJson} from '../../cloudflare/gzip-json.js';
import {newEntityId} from '../../shared/classes-data/model.js';

const NOW = Date.UTC(2026, 9, 10, 12, 0, 0);
const START = Date.UTC(2026, 8, 1, 0, 0, 0);
const END = Date.UTC(2026, 11, 1, 23, 59, 0);
const LIMITS = {maxJsonBytes: 2_000_000, maxBlobBytes: 2_000_000, onTooLarge: () => Error('big')};

test('cloudflare/personal-worker.js redirects unauthenticated /library requests with query string', async () => {
  const db = {
    prepare() {
      return {
        bind() {
          return {
            async first() { return null; },
            async all() { return {results: []}; },
            async run() { return {meta: {changes: 0}}; }
          };
        }
      };
    }
  };
  const res = await worker.fetch(new Request('https://app.example/library?type=feedback'), {DB: db});
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), 'https://app.example/login?next=%2Flibrary%3Ftype%3Dfeedback');
});

test('cloudflare/response-comment-blobs.js covers updateComment, deleteCommentId, refreshLinkedFeedback, and teacher lesson comment/reply routes', async () => {
  const teacherId = newEntityId();
  const studentId = newEntityId();
  const classId = newEntityId();
  const assignId = newEntityId();
  const lessonId = newEntityId();
  const unitId = newEntityId();
  const respLibId = newEntityId();
  const studentVidInstId = newEntityId();
  const draftCommentId = newEntityId();
  const pubCommentId = newEntityId();
  const studentCommentId = newEntityId();

  const course = {
    id: classId,
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: START,
    ends_at: END,
    revision: 1,
    timezone: 'UTC',
    deadline_time: '23:59',
    tags: [],
    favorite: false,
    allow_video_comments: true,
    allow_text_comments: true,
    units: [{
      id: unitId,
      title: 'U1',
      publication_state: 'published',
      starts_at: START,
      ends_at: END,
      items: [
        {
          id: assignId,
          type: 'assignment',
          title: 'A1',
          publication_state: 'published',
          starts_at: START,
          ends_at: END,
          group_id: assignId,
          version: 1,
          predecessor_id: null,
          grace_days: 0,
          closes_at: END,
          close_origin: null,
          definition_revision: 'a'.repeat(64)
        },
        {
          id: lessonId,
          type: 'lesson',
          title: 'L1',
          publication_state: 'published',
          starts_at: START,
          ends_at: END
        }
      ]
    }]
  };

  const studentCourseBytes = await gzipJson(course, LIMITS);
  const respLibBytes = await gzipJson({
    id: respLibId,
    library_type: 'response',
    title: 'Handshape tip',
    tags: [],
    favorite: false,
    revision: 2,
    description: [{type: 'p', children: [{type: 'text', text: 'Keep fingers clear'}]}],
    asset_id: null
  }, LIMITS);

  const owner = {scope: 'class', classId, itemId: assignId, studentId};
  let responseRow = {
    assignment_id: assignId,
    student_id: studentId,
    class_id: classId,
    assignment_version: 'a'.repeat(64),
    student_revision: 1,
    teacher_revision: 1,
    last_student_request_id: 'init-req',
    last_teacher_request_id: 'init-treq',
    submitted_data: await gzipJson({
      schemaVersion: 2,
      comments: [
        {
          id: draftCommentId,
          owner,
          authorId: studentId,
          authorRole: 'student',
          purpose: 'writtenSubmission',
          parentId: null,
          videoInstanceId: null,
          timestampMs: null,
          status: 'draft',
          content: {richText: [{type: 'p', children: [{type: 'text', text: 'Draft 1'}]}], videos: []},
          createdAt: 1000,
          updatedAt: 1000
        },
        {
          id: pubCommentId,
          owner,
          authorId: studentId,
          authorRole: 'student',
          purpose: 'videoSubmission',
          parentId: null,
          videoInstanceId: null,
          timestampMs: null,
          status: 'published',
          content: {richText: [], videos: [{instanceId: studentVidInstId, assetId: 'asset-s1'}]},
          createdAt: 1000,
          updatedAt: 1000
        }
      ]
    }, LIMITS),
    teacher_feedback_data: await gzipJson({
      schemaVersion: 2,
      comments: [],
      annotations: [{
        id: newEntityId(),
        owner,
        authorId: teacherId,
        authorRole: 'teacher',
        purpose: 'timedFeedback',
        status: 'published',
        videoInstanceId: studentVidInstId,
        timestampMs: 500,
        responseLibraryId: respLibId,
        content: {richText: [{type: 'p', children: [{type: 'text', text: 'Old'}]}], videos: []},
        createdAt: 1000,
        updatedAt: 1000
      }]
    }, LIMITS),
    published_feedback_data: null,
    started_at: 1000,
    submitted_at: 1000,
    updated_at: 1000,
    feedback_library_links: JSON.stringify({[respLibId]: 1})
  };

  let teacherLessonRow = null;
  let studentLessonRow = {
    lesson_id: lessonId,
    student_id: studentId,
    class_id: classId,
    student_revision: 1,
    teacher_revision: 0,
    last_teacher_request_id: null,
    student_comments_data: await gzipJson({
      schemaVersion: 2,
      comments: [{
        id: studentCommentId,
        owner: {scope: 'class', classId, itemId: lessonId},
        authorId: studentId,
        authorRole: 'student',
        purpose: 'discussion',
        parentId: null,
        videoInstanceId: null,
        timestampMs: null,
        status: 'published',
        content: {richText: [{type: 'p', children: [{type: 'text', text: 'Question'}]}], videos: []},
        createdAt: 1000,
        updatedAt: 1000
      }]
    }, LIMITS),
    teacher_replies_data: null
  };

  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('FROM class_blob_memberships') && sql.includes('assignment_response_blobs')) {
                return {...responseRow, class_id: classId, teacher_id: teacherId, student_data: studentCourseBytes, teacher_data: studentCourseBytes, active: 1, assignment_accessible: 1, class_revision: 1};
              }
              if (sql.includes('FROM class_blobs') && sql.includes('teacher_id=?')) {
                return args.includes(teacherId) ? {class_id: classId, teacher_id: teacherId, teacher_data: studentCourseBytes, student_data: studentCourseBytes, active: 1} : null;
              }
              if (sql.includes('FROM class_blobs') && sql.includes('class_id=?')) {
                return {class_id: classId, teacher_id: teacherId, student_data: studentCourseBytes, teacher_data: studentCourseBytes, active: 1};
              }
              if (sql.includes('FROM class_blob_memberships')) return {user_id: studentId, class_id: classId, teacher_data: studentCourseBytes, assignment_accessible: 1, class_revision: 1};
              if (sql.includes('FROM class_blob_assignment_restrictions')) return null;
              if (sql.includes('FROM assignment_response_blobs')) return responseRow;
              if (sql.includes('FROM lesson_teacher_comment_blobs')) return teacherLessonRow;
              if (sql.includes('FROM lesson_student_comment_blobs')) return studentLessonRow;
              if (sql.includes('FROM assets')) return {id: args[0], owner_id: args[1]};
              if (sql.includes('FROM users')) return {id: studentId, display_name: 'Student One'};
              return null;
            },
            async all() {
              if (sql.includes('FROM assignment_response_blobs r JOIN class_blobs b')) {
                return {results: [{assignment_id: assignId, student_id: studentId, teacher_revision: responseRow.teacher_revision, teacher_id: teacherId}]};
              }
              if (sql.includes('FROM assignment_response_blobs')) {
                return {results: [{...responseRow, student_name: 'Student One'}]};
              }
              if (sql.includes('FROM library_blobs')) {
                return {results: [{entry_id: respLibId, revision: 2, data: respLibBytes}]};
              }
              return {results: []};
            },
            async run() {
              if (sql.includes('UPDATE assignment_response_blobs') && sql.includes('student_revision=?')) {
                responseRow = {...responseRow, submitted_data: args[0], student_revision: responseRow.student_revision + 1};
                return {meta: {changes: 1}};
              }
              if (sql.includes('UPDATE assignment_response_blobs') && sql.includes('teacher_revision=?')) {
                responseRow = {...responseRow, teacher_feedback_data: args[0], published_feedback_data: args[1], teacher_revision: responseRow.teacher_revision + 1};
                return {meta: {changes: 1}};
              }
              if (sql.includes('INSERT INTO lesson_teacher_comment_blobs')) {
                teacherLessonRow = {lesson_id: lessonId, class_id: classId, teacher_id: teacherId, revision: 1, last_request_id: args[3], comments_private: args[4], teacher_comments_data: args[5]};
                return {meta: {changes: 1}};
              }
              if (sql.includes('UPDATE lesson_teacher_comment_blobs')) {
                teacherLessonRow = {...teacherLessonRow, teacher_comments_data: args[0], revision: args[1], last_request_id: args[2], comments_private: args[3]};
                return {meta: {changes: 1}};
              }
              if (sql.includes('UPDATE lesson_student_comment_blobs')) {
                studentLessonRow = {...studentLessonRow, teacher_replies_data: args[0], teacher_revision: args[1], last_teacher_request_id: args[2]};
                return {meta: {changes: 1}};
              }
              return {meta: {changes: 1}};
            }
          };
        }
      };
    }
  };

  // saveStudentResponse: updateComment (draft) + deleteCommentId (draft) + published delete 403 + legacy quiz 400 + empty 400
  const upd = await saveStudentResponse(db, studentId, assignId, {
    class_id: classId,
    assignment_version: 'a'.repeat(64),
    expected_student_revision: 1,
    client_request_id: 'req-upd-1',
    patch: {
      updateComment: {
        id: draftCommentId,
        status: 'draft',
        content: {richText: [{type: 'p', children: [{type: 'text', text: 'Draft updated'}]}], videos: []}
      }
    }
  }, NOW);
  assert.equal(upd.student_revision, 2);

  await assert.rejects(() => saveStudentResponse(db, studentId, assignId, {
    class_id: classId, assignment_version: 'a'.repeat(64), expected_student_revision: 2, client_request_id: 'req-del-pub',
    patch: {deleteCommentId: pubCommentId}
  }, NOW), e => e.status === 403);

  await assert.rejects(() => saveStudentResponse(db, studentId, assignId, {
    class_id: classId, assignment_version: 'a'.repeat(64), expected_student_revision: 2, client_request_id: 'req-quiz-old',
    patch: {quiz: {}}
  }, NOW), e => e.status === 400);

  await assert.rejects(() => saveStudentResponse(db, studentId, assignId, {
    class_id: classId, assignment_version: 'a'.repeat(64), expected_student_revision: 2, client_request_id: 'req-empty',
    patch: {}
  }, NOW), e => e.status === 400);

  const del = await saveStudentResponse(db, studentId, assignId, {
    class_id: classId, assignment_version: 'a'.repeat(64), expected_student_revision: 2, client_request_id: 'req-del-draft',
    patch: {deleteCommentId: draftCommentId}
  }, NOW);
  assert.equal(del.student_revision, 3);

  // loadTeacherAssignmentResponses + loadTeacherStudentResponse
  const list = await loadTeacherAssignmentResponses(db, teacherId, assignId, classId);
  assert.equal(list.length, 1);
  const single = await loadTeacherStudentResponse(db, teacherId, assignId, studentId);
  assert.equal(single.student_id, studentId);

  // refreshLinkedFeedback + saveTeacherFeedback
  await refreshLinkedFeedback(db, teacherId, respLibId);
  assert.ok(responseRow.teacher_revision >= 2);
  await saveTeacherFeedback(db, teacherId, assignId, studentId, {
    expected_teacher_revision: responseRow.teacher_revision,
    client_request_id: 'treq-2'
  }, NOW);

  // saveTeacherLessonComments (empty -> update -> replay -> conflict)
  const tc1 = await saveTeacherLessonComments(db, teacherId, lessonId, {
    class_id: classId,
    expected_revision: 0,
    client_request_id: 'tc-req-1',
    comments: [],
    comments_private: true
  }, NOW);
  assert.equal(tc1.revision, 1);
  const tcReplay = await saveTeacherLessonComments(db, teacherId, lessonId, {
    class_id: classId, expected_revision: 0, client_request_id: 'tc-req-1', comments: []
  }, NOW);
  assert.equal(tcReplay.replayed, true);
  await assert.rejects(() => saveTeacherLessonComments(db, teacherId, lessonId, {
    class_id: classId, expected_revision: 0, client_request_id: 'tc-req-2', comments: []
  }, NOW), e => e.status === 409);

  // saveTeacherLessonReplies
  const reply = {
    id: newEntityId(),
    owner: {scope: 'class', classId, itemId: lessonId},
    authorId: teacherId,
    authorRole: 'teacher',
    purpose: 'discussion',
    parentId: studentCommentId,
    videoInstanceId: null,
    timestampMs: null,
    status: 'published',
    content: {richText: [{type: 'p', children: [{type: 'text', text: 'Good question'}]}], videos: []},
    createdAt: NOW,
    updatedAt: NOW
  };
  const repRes = await saveTeacherLessonReplies(db, teacherId, lessonId, studentId, {
    class_id: classId, expected_teacher_revision: 0, client_request_id: 'rep-1', replies: [reply]
  }, NOW);
  assert.equal(repRes.teacher_revision, 1);

  // setLessonCommentPrivacy
  const priv = await setLessonCommentPrivacy(db, teacherId, lessonId, classId, false, NOW);
  assert.equal(priv.comments_private, false);
});
