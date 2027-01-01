// Local Miniflare only. Use the same projections, checks and revision updates as Studio.
import {readFile} from 'node:fs/promises';
import {saveTeacherClass} from '../../cloudflare/class-blobs.js';
import {
  saveStudentLessonComments, saveTeacherLessonReplies, setLessonCommentPrivacy,
  saveStudentResponse, saveTeacherFeedback, setStudentThreadReview,
} from '../../cloudflare/response-comment-blobs.js';
import {definitionRevision} from '../../shared/classes-data/model.js';
import * as assessments from '../../shared/classes-data/instructional-content.js';
import {scheduleDate, scheduleTimestamp} from '../../shared/classes-data/schedule-dates.js';
import {scheduledFinalSubmission} from '../../shared/classes-data/scheduling.js';
import {computeContentFingerprint, DIGEST_ALG, hashChunk} from '../../shared/media-fingerprint.js';
import {encodeClass} from '../../web/classes-data/workspace-compression-worker.js';

// Prototype shares the reviewed dev server with main but uses Studio records
// instead of the older assessment and comment documents.
const legacy = 'legacyAssessmentFields' in assessments;
const DAY = 86_400_000;
const titles = ['ASL 101 • Morning', 'ASL 102 • Afternoon',
  'Storytelling and Perspectives in American Sign Language', 'Conversation Lab'];
const topics = ['Movement', 'Locations', 'Directions', 'Rhythm', 'Storytelling'];
const lessons = ['Watch closely', 'Compare perspectives', 'Practice together', 'Reflect'];
const assignments = ['Describe the movement', 'Mirror the pattern', 'Explain your choices', 'Partner practice', 'Check your understanding'];
const names = ['Avery', 'Sam', 'Riley', 'Taylor', 'Casey', 'Robin', 'Drew', 'Morgan'];
const surnames = ['Rivera', 'Bell', 'Chen', 'Hassan-Williams'];
const content = (text, videos = []) => ({
  richText: text ? [{type: 'p', children: [{type: 'text', text}]}] : [], videos,
});

async function roster(db, {timezone = 'UTC', deadline = '17:00'}, now) {
  const teachers = ['demo-teacher-1', 'demo-teacher-2'];
  const students = Array.from({length: 32}, (_, i) => 'demo-student-' + (i + 1));
  const add = (id, slug, name, view) => db.prepare(`
    INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at,studio_view,
      default_schedule_timezone,default_submission_deadline_time,submission_defaults_pending,onboarding_pending)
    VALUES(?,?,?,'','',?,?,?,?,?,0,0)
  `).bind(id, slug + '@local.test', name, now, now, view, timezone, deadline);
  await db.batch([
    add(teachers[0], 'teacher', 'Alex Park', 'teaching'),
    add(students[0], 'student', 'Avery Rivera', 'participating'),
    add(teachers[1], 'teacher2', 'Jamie Brooks', 'teaching'),
    ...students.slice(1).map((id, i) => add(id, 'student' + (i + 2),
      names[(i + 1) % names.length] + ' ' + surnames[Math.floor((i + 1) / names.length)], 'participating')),
  ]);
  return {teachers, students};
}

async function seedMedia(db, bucket, teachers, students, now) {
  for (const [index, direction] of ['right', 'left'].entries()) {
    const bytes = await readFile(new URL(direction + '.webm', import.meta.url));
    const digest = await computeContentFingerprint({totalBytes: bytes.length, partHashes: [await hashChunk(bytes)]});
    const id = '00000000-0000-4000-8000-00000000000' + index;
    const key = 'objects/' + id;
    await bucket.put(key, bytes, {httpMetadata: {contentType: 'video/webm'}});
    const owners = [...teachers, ...students.filter((_, i) => i % 2 === index)];
    await db.batch([
      db.prepare(`INSERT INTO media_objects(id,digest_alg,digest,size,object_key,state,created_at,updated_at)
        VALUES(?,?,?,?,?,'ready',?,?)`).bind(id, DIGEST_ALG, digest, bytes.length, key, now, now),
      ...owners.map(owner => db.prepare(`INSERT INTO assets(id,owner_id,kind,media_object_id,filename,mime,size,metadata_json,created_at)
        VALUES(?,?,?,?,?,'video/webm',?,?,?)`).bind(owner + '-' + direction, owner,
        teachers.includes(owner) ? 'reference' : 'submission', id, direction + '.webm', bytes.length,
        JSON.stringify({duration: 5, width: 480, height: 270}), now)),
    ]);
  }
}

function record(id, classId, itemId, authorId, purpose, body, now, authorRole = 'teacher') {
  if (legacy) return {id, body: body.richText[0]?.children[0].text ?? '', status: 'published', created_at: now};
  return {
    id, owner: {scope: 'class', classId, itemId}, authorId, authorRole, purpose, content: body,
    status: 'published', parentId: null, videoInstanceId: null, timestampMs: null, createdAt: now, updatedAt: now,
  };
}

async function makeUnit(course, teacher, index, now) {
  const unit = {id: course.id + '-u' + (index + 1), title: topics[index], publication_state: 'published',
    starts_at: course.starts_at, ends_at: null, items: []};
  const direction = index % 2 ? 'left' : 'right';
  for (const [i, title] of [...lessons, ...assignments].entries()) {
    const a = i - lessons.length + 1;
    const id = unit.id + (a > 0 ? '-a' + a : '-l' + (i + 1));
    const video = {assetId: teacher + '-' + direction, instanceId: id + '-clip', title: 'Motion study'};
    const instruction = record(id + '-intro', course.id, id, teacher, 'instruction',
      content('Watch the circle. Where does it start and how does its speed change?'), course.starts_at);
    const item = {id, title, type: a > 0 ? 'assignment' : 'lesson', publication_state: 'published',
      starts_at: course.starts_at, ends_at: null, comments: [instruction]};
    if (legacy) item.asset_id = video.assetId;
    else item.comments.unshift({...instruction, id: id + '-video', content: content('', [video])});
    unit.items.push(item);
    if (a <= 0) {
      item.comments_private = i === 1;
      continue;
    }
    const date = scheduleDate(now + [5, -2, -8, 14, 7][a - 1] * DAY, course.timezone);
    const due = scheduleTimestamp(date, course.timezone, true, course.deadline_time);
    const grace = a === 2 ? 7 : 0;
    Object.assign(item, {
      group_id: id, version: 1, predecessor_id: null, grace_days: grace, close_origin: null,
      starts_at: a === 4 ? now + 3 * DAY : course.starts_at, ends_at: due,
      closes_at: scheduledFinalSubmission(due, grace, course.timezone), assessment: assessments.defaultAssessment(),
    });
    const quiz = a === 5 && course.id !== 'c3';
    if (quiz && legacy) {
      item.assessment = {...assessments.defaultAssessment('quiz'), questions: [{
        id: id + '-question', type: 'multiple_choice', timestamp_ms: 2500,
        question: 'Which way is the circle moving?', choices: ['Left', 'Right'], correct_choice: direction === 'left' ? 0 : 1,
      }]};
    } else if (quiz) {
      item.quiz_mode = true;
      const question = record(id + '-question', course.id, id, teacher, 'quizQuestion',
        content('Which way is the circle moving?'), course.starts_at);
      delete question.parentId;
      item.annotations = [{...question, videoInstanceId: video.instanceId, timestampMs: 2500,
        question: {format: 'multiple_choice', options: [{id: 'left', text: 'Left'}, {id: 'right', text: 'Right'}],
          correctOptionId: direction}}];
    }
    item.definition_revision = await definitionRevision(item);
  }
  return unit;
}

async function discussion(db, teacher, students, lesson, now) {
  const class_id = 'c1';
  if (lesson.comments_private) await setLessonCommentPrivacy(db, teacher, lesson.id, class_id, true, now);
  for (const [i, student] of students.slice(0, 2).entries()) {
    const id = lesson.id + '-thread-' + i;
    const comment = record(id, class_id, lesson.id, student, 'discussion',
      content(i ? 'It slows down near the edge.' : 'Should I mirror the movement?'), now, 'student');
    await saveStudentLessonComments(db, student, lesson.id, {
      class_id, expected_student_revision: 0, client_request_id: id, comments: [comment],
    }, now);
    const reply = record(id + '-reply', class_id, lesson.id, teacher, 'discussion',
      content(i ? 'Good observation!' : 'Yes, try it from the opposite side.'), now + 1000);
    await saveTeacherLessonReplies(db, teacher, lesson.id, student, {
      class_id, expected_teacher_revision: 0, client_request_id: reply.id, replies: [legacy ? {...reply, target_comment_id: id} : {...reply, parentId: id}],
    }, now + 1000);
  }
}

async function submit(db, teacher, student, item, index, reviewed, now) {
  const id = item.id + '-' + student;
  const video = {instanceId: id + '-clip', assetId: student + (index % 2 ? '-left' : '-right')};
  let revision = 0;
  async function append(purpose, body) {
    const comment = {id: id + purpose, purpose, content: body, parentId: null, videoInstanceId: null, timestampMs: null};
    const patch = purpose === 'writtenSubmission'
      ? {written: {text: body.richText[0].children[0].text}}
      : {video: {asset_id: video.assetId, recording_source: 'camera'}};
    await saveStudentResponse(db, student, item.id, {
      class_id: 'c1', assignment_version: item.definition_revision, expected_student_revision: revision++,
      client_request_id: comment.id, patch: legacy ? patch : {appendComment: comment},
    }, now);
  }
  // Studio tracks Review done on the participant's discussion thread separately from feedback.
  const comment = record(id + '-reflection', 'c1', item.id, student, 'discussion',
    content(['I practiced this twice.', 'I tried mirroring the prompt.', 'The change in speed was tricky.'][index % 3]), now, 'student');
  const comments = [comment];
  if (legacy && index % 3 !== 2) comments.push({id: video.instanceId, asset_id: video.assetId, created_at: now});
  await saveStudentLessonComments(db, student, item.id, {
    class_id: 'c1', assignment_version: item.definition_revision,
    expected_student_revision: 0, client_request_id: comment.id, comments,
  }, now);
  if (reviewed) {
    await setStudentThreadReview(db, teacher, item.id, student, {
      class_id: 'c1', expected_student_revision: 1, done: true,
    }, now + 1000);
  }
  if (index % 3 !== 1) await append('writtenSubmission', content('The circle moves fastest as it crosses the center.'));
  if (index % 3 === 2) return;
  await append('videoSubmission', content('', [video]));
  if (!reviewed) return;
  const note = 'Good pacing here. Hold the final position a little longer.';
  if (legacy) {
    await saveTeacherLessonReplies(db, teacher, item.id, student, {
      class_id: 'c1', expected_teacher_revision: 0, client_request_id: id + '-note',
      evaluation: {target_comment_id: video.instanceId, feedback: [
        {id: id + '-note', start: 2, end: 2, note, status: 'published', clips: []},
      ]},
    }, now + 1000);
    return;
  }
  const feedback = {id: id + '-note', purpose: 'timedFeedback', videoInstanceId: video.instanceId,
    timestampMs: 2000, content: content(note),
    status: 'published', createdAt: now + 1000, updatedAt: now + 1000};
  await saveTeacherFeedback(db, teacher, item.id, student, {
    expected_teacher_revision: 0, client_request_id: feedback.id, publish: true, publish_all: true,
    teacher_feedback: {schemaVersion: 2, comments: [], annotations: [feedback]},
  }, now + 1000);
}

export async function seedClassroom(db, bucket, defaults) {
  await db.prepare('CREATE TABLE IF NOT EXISTS demo_seed (complete INTEGER NOT NULL)').run();
  const seed = await db.prepare('SELECT complete FROM demo_seed').first();
  if (seed?.complete) return;
  if (seed) throw Error('Demo initialization was interrupted. Run npm run dev -- --demo --fresh to rebuild.');
  await db.prepare('INSERT INTO demo_seed VALUES(0)').run();
  const now = Date.now();
  const {teachers, students} = await roster(db, defaults, now);
  await seedMedia(db, bucket, teachers, students, now);
  for (const [i, title] of titles.entries()) {
    const teacher = teachers[i === 2 ? 1 : 0];
    const course = {id: 'c' + (i + 1), title, publication_state: 'published', revision: 1,
      starts_at: now - 30 * DAY, ends_at: now + 90 * DAY, timezone: defaults.timezone ?? 'UTC', deadline_time: defaults.deadline ?? '17:00',
      tags: [], favorite: i === 0, units: []};
    if (i < 3) {
      for (const j of topics.keys()) course.units.push(await makeUnit(course, teacher, j, now));
    }
    const encoded = await encodeClass(course, now);
    await saveTeacherClass(db, teacher, course.id, {
      base_revision: 0, save_id: course.id, active: encoded.active, teacher_data: encoded.teacher_bytes,
      student_data: encoded.student_bytes, student_asset_ids: encoded.student_asset_ids,
      student_asset_signature: encoded.student_asset_signature,
    }, now);
    if (!course.units.length) continue;
    await db.batch(students.map(student => db.prepare(`INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at)
      SELECT ?,?,email,id,? FROM users WHERE id=?`).bind(course.id + '-' + student, course.id, course.starts_at, student)));
    if (i !== 0) continue;
    const [publicLesson, privateLesson,,, partial, pending, complete] = course.units[0].items;
    await discussion(db, teacher, students, publicLesson, now - DAY);
    await discussion(db, teacher, students, privateLesson, now - DAY);
    for (const [n, student] of students.entries()) {
      await submit(db, teacher, student, partial, n, n < 8, now - DAY);
      if (n < 5) await submit(db, teacher, student, pending, n, false, now - 4 * DAY);
      if (n < 2) await submit(db, teacher, student, complete, n, true, now - 10 * DAY);
    }
  }
  await db.prepare('UPDATE demo_seed SET complete=1').run();
}
