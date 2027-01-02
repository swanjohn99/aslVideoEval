import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadTeacherStudentResponse,
  saveTeacherFeedback,
  loadLessonComments,
  saveStudentResponse
} from '../../cloudflare/response-comment-blobs.js';
import {gzipJson} from '../../cloudflare/gzip-json.js';
import {newEntityId} from '../../shared/classes-data/model.js';

const gz = obj => gzipJson(obj, {maxJsonBytes: 1_000_000, maxBlobBytes: 1_000_000, onTooLarge: () => Error('big')});

test('cloudflare/response-comment-blobs.js covers unsubmitted quiz hide, feedback revision conflict, lesson comments backfill/invalid selection, and timed video attempt insert', async () => {
  const teacherId = newEntityId();
  const studentId = newEntityId();
  const classId = newEntityId();
  const quizAssignId = newEntityId();
  const videoAssignId = newEntityId();
  const lessonId = newEntityId();
  const assetId = newEntityId();
  const commentId = newEntityId();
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
          annotations: [{id: newEntityId(), purpose: 'quizQuestion', timestampMs: 1000, status: 'published', question: {prompt: 'Q', format: 'written'}}]
        },
        {
          id: videoAssignId,
          type: 'assignment',
          title: 'Timed Video',
          publication_state: 'published',
          assessment: {type: 'submission', response_mode: 'video', timed_recording: true, time_limit_seconds: 60, continuous_recording: true, max_attempts: 3},
          version: 1,
          definition_revision: 'a'.repeat(64)
        },
        {id: lessonId, type: 'lesson', title: 'Lesson 1', publication_state: 'published'}
      ]
    }]
  };
  const courseBytes = await gz(course);
  const studentCommentDoc = await gz({
    schemaVersion: 2,
    comments: [{
      id: commentId,
      owner: {scope: 'class', classId, itemId: lessonId},
      authorId: studentId,
      authorRole: 'student',
      purpose: 'discussion',
      status: 'published',
      content: {richText: [{type: 'p', children: [{type: 'text', text: 'Hello'}]}], videos: []},
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: 100,
      updatedAt: 100
    }]
  });

  // 1. loadTeacherStudentResponse hides unsubmitted quiz response (line 1105)
  const quizDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes('FROM assignment_response_blobs')) {
                return {
                  assignment_id: quizAssignId, student_id: studentId, class_id: classId,
                  assignment_version: 1, started_at: 100, submitted_at: null,
                  student_revision: 1, teacher_revision: 0, published_at: null, locked: 0,
                  submitted_data: null, teacher_feedback_data: null, published_feedback_data: null, updated_at: 100
                };
              }
              if (sql.includes('FROM class_blobs')) {
                return {teacher_id: teacherId, teacher_data: courseBytes, student_data: courseBytes, active: 1, marked_for_deletion: 0};
              }
              return null;
            }
          };
        }
      };
    }
  };
  assert.equal(await loadTeacherStudentResponse(quizDb, teacherId, quizAssignId, studentId), null);

  // 2. saveTeacherFeedback UPDATE changes=0 -> REVISION_CONFLICT (line 1390)
  const fbDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes('FROM assignment_response_blobs')) {
                return {
                  assignment_id: videoAssignId, student_id: studentId, class_id: classId,
                  assignment_version: 1, started_at: 100, submitted_at: 200,
                  student_revision: 1, teacher_revision: 1, last_teacher_request_id: 'old-req',
                  published_at: null, locked: 0, submitted_data: null, teacher_feedback_data: null,
                  published_feedback_data: null, updated_at: 200
                };
              }
              if (sql.includes('FROM class_blobs')) {
                return {teacher_id: teacherId, teacher_data: courseBytes, student_data: courseBytes, active: 1, marked_for_deletion: 0};
              }
              return null;
            },
            async all() { return {results: []}; },
            async run() { return {meta: {changes: 0}}; }
          };
        }
      };
    }
  };
  await assert.rejects(
    () => saveTeacherFeedback(fbDb, teacherId, videoAssignId, studentId, {
      expected_teacher_revision: 1,
      client_request_id: newEntityId(),
      comments: [],
      annotations: [],
      publish: false
    }, now),
    err => err.code === 'REVISION_CONFLICT'
  );

  // 3. loadLessonComments: invalid studentIds (line 1853) + backfill path (line 1473/1823) + includeTeacher=false
  let backfilled = 0;
  const lessonDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            sql,
            async first() {
              if (sql.includes('FROM class_blobs')) {
                return {teacher_id: teacherId, teacher_data: courseBytes, student_data: courseBytes, active: 1, marked_for_deletion: 0};
              }
              if (sql.includes('FROM lesson_teacher_comment_blobs')) {
                return {teacher_id: teacherId, teacher_revision: 1, comments_private: 0, teacher_comments_data: null};
              }
              return null;
            },
            async all() {
              if (sql.includes('FROM lesson_student_comment_blobs')) {
                return {
                  results: [{
                    student_id: studentId,
                    student_revision: 1,
                    teacher_revision: 0,
                    last_student_request_id: 'sr1',
                    last_teacher_request_id: 'tr1',
                    reviewed_at: null,
                    published_comment_count: null,
                    student_comments_data: studentCommentDoc,
                    teacher_replies_data: null
                  }]
                };
              }
              if (sql.includes('FROM users')) return {results: [{id: teacherId, display_name: 'Prof'}, {id: studentId, display_name: 'Stu'}]};
              return {results: []};
            }
          };
        }
      };
    },
    async batch(stmts) { backfilled += stmts.length; return stmts.map(() => ({meta: {changes: 1}})); }
  };
  await assert.rejects(
    () => loadLessonComments(lessonDb, teacherId, lessonId, classId, {studentIds: ['']}),
    err => err.code === 'INVALID_REQUEST'
  );
  const loaded = await loadLessonComments(lessonDb, teacherId, lessonId, classId, {includeTeacher: false});
  assert.equal(loaded.student_threads.length, 1);
  assert.equal(backfilled, 1);

  // 4. saveStudentResponse with continuous + timed video submission inserts submitted attempt row (lines 297, 306, 339, 347)
  let savedAttempt = false;
  const subDb = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql,
            args,
            async first() {
              if (sql.includes('FROM class_blob_memberships')) {
                return {user_id: studentId, assignment_id: null, teacher_data: courseBytes, student_data: courseBytes, assignment_accessible: 1};
              }
              if (sql.includes('FROM class_blobs')) {
                return {teacher_id: teacherId, teacher_data: courseBytes, student_data: courseBytes, active: 1, marked_for_deletion: 0};
              }
              if (sql.includes('FROM class_blob_assignment_restrictions')) return null;
              if (sql.includes('FROM class_blob_assignment_accommodations')) return null;
              if (sql.includes('FROM assets')) return {id: assetId, owner_id: studentId, status: 'ready', retired_at: null, metadata_json: JSON.stringify({duration_seconds: 20})};
              if (sql.includes('FROM assignment_response_blobs')) return null;
              return null;
            },
            async all() {
              if (sql.includes('FROM assets')) return {results: [{id: assetId}]};
              if (sql.includes('FROM class_blob_assignment_attempts')) return {results: []};
              return {results: []};
            },
            async run() {
              if (sql.includes('class_blob_assignment_attempts')) savedAttempt = true;
              return {meta: {changes: 1}};
            }
          };
        }
      };
    },
    async batch(stmts) {
      if (stmts.some(s => s.sql.includes('INSERT INTO class_blob_assignment_attempts'))) savedAttempt = true;
      return stmts.map(() => ({meta: {changes: 1}}));
    }
  };
  const saved = await saveStudentResponse(subDb, studentId, videoAssignId, {
    class_id: classId,
    assignment_version: 'a'.repeat(64),
    expected_student_revision: 0,
    client_request_id: newEntityId(),
    patch: {
      recordingSource: 'camera',
      appendComment: {
        id: newEntityId(),
        owner: {scope: 'class', classId, itemId: videoAssignId, studentId},
        authorId: studentId,
        authorRole: 'student',
        purpose: 'videoSubmission',
        status: 'published',
        content: {richText: [], videos: [{instanceId: newEntityId(), assetId}]},
        parentId: null,
        videoInstanceId: null,
        timestampMs: null,
        createdAt: now,
        updatedAt: now
      }
    }
  }, now);
  assert.equal(saved.student_revision, 1);
  assert.equal(savedAttempt, true);
});
