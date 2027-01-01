import test from 'node:test';
import assert from 'node:assert/strict';
import {assignment, courseFor, fixture, gzip, now, saveCourse} from './fixture.mjs';
import {createRichTextParagraph, projectAnnotationForStudent, validateAnnotation} from '../../shared/classes-data/studio-records.js';
import {feedbackDocument, hasPublicFeedback} from '../../web/teacher-feedback-controller.js';

function timedFeedback(id, values) {
  return {
    id, owner: {scope: 'class', classId: 'course', itemId: 'original', studentId: 'alice'},
    authorId: 'teacher', authorRole: 'teacher', purpose: 'timedFeedback',
    videoInstanceId: 'student-video', timestampMs: 2000,
    content: {richText: [], videos: []}, status: 'draft', createdAt: now, updatedAt: now,
    ...values
  };
}

test('teacher draft restoration retains note-only feedback without making it publishable', () => {
  const record = timedFeedback('note-only', {privateNote: 'Discuss the next practice step.'});
  assert.deepEqual(feedbackDocument({annotations: [record]}).annotations, [record]);
  assert.equal(hasPublicFeedback({annotations: [record]}), false);
  const validated = validateAnnotation(record);
  assert.equal(validated.privateNote, record.privateNote);
  assert.equal(projectAnnotationForStudent({...validated, status: 'published'}), null);
  assert.throws(() => validateAnnotation({...record, purpose: 'timedInstruction'}), /private notes/i);
});

test('teacher feedback saves and reloads private notes while student data and archives omit them', async t => {
  const {db, env, users, enroll, call} = fixture(t);
  const item = await assignment({assessment: {type: 'submission', response_mode: 'video', continuous_recording: false, timed_recording: false, time_limit_seconds: null, max_attempts: null}});
  await saveCourse(env, courseFor(item));
  enroll('alice');
  const owner = {scope: 'class', classId: 'course', itemId: 'original', studentId: 'alice'};
  const submitted = {
    schemaVersion: 2, comments: [{
      id: 'student-submission', owner, authorId: 'alice', authorRole: 'student', purpose: 'videoSubmission',
      content: {richText: [], videos: [{instanceId: 'student-video', assetId: 'student-asset'}]},
      parentId: null, videoInstanceId: null, timestampMs: null, status: 'published', createdAt: now, updatedAt: now
    }]
  };
  db.prepare(`INSERT INTO assignment_response_blobs
    (assignment_id,student_id,class_id,assignment_version,started_at,submitted_at,student_revision,submitted_data,updated_at)
    VALUES ('original','alice','course',?,?,?,1,?,?)`).run(item.definition_revision, now, now, gzip(submitted), now);

  const published = timedFeedback('returned', {
    private_note: 'This is the legacy teacher note.',
    content: {richText: createRichTextParagraph('Practice this sign.'), videos: []}
  });
  const draft = timedFeedback('note-only', {privateNote: 'A second private draft.'});
  const saved = await call('/teacher/responses/original/alice/feedback', users.teacher, {
    method: 'POST', body: {
      expected_teacher_revision: 0, client_request_id: 'save-private-timed-feedback',
      teacher_feedback: {schemaVersion: 2, comments: [], annotations: [published, draft]},
      publish: true, publish_ids: ['returned']
    }
  });
  assert.equal(saved.status, 200, await saved.clone().text());

  const reopened = await call('/teacher/responses/original/alice?class_id=course', users.teacher);
  assert.equal(reopened.status, 200);
  const teacher = (await reopened.json()).response.teacher_feedback_data.annotations;
  assert.deepEqual(teacher.map(a => [a.id, a.privateNote]), [
    ['returned', published.private_note], ['note-only', draft.privateNote]
  ]);
  assert.equal(Object.hasOwn(teacher[0], 'private_note'), false);

  const studentResponse = await call('/student/responses/original?class_id=course');
  assert.equal(studentResponse.status, 200);
  const student = await studentResponse.json();
  const visible = student.response.published_feedback_data.annotations;
  assert.deepEqual(visible.map(record => record.id), ['returned']);
  assert.deepEqual(visible[0].content.richText, published.content.richText);
  for (const note of [published.private_note, draft.privateNote]) assert.ok(!JSON.stringify(student).includes(note));

  const archive = await call('/student/classes/course/archive-manifest?instructions=0');
  assert.equal(archive.status, 503);
  assert.equal((await archive.json()).error.code, 'ARCHIVE_DEFERRED');
});
