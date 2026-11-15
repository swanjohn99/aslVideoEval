import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

test('first teacher Save permanently locks a submission; Replace propagates the lock to every student video', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('lock-teacher');
    const student = await app.account('lock-student');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'Lock class'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Unit'}}, 201);
    const first = await app.ok('/api/assignments', {cookie: teacher.cookie, body: {unit_id: unit.id, name: 'First', description: 'Video response'}}, 201);
    const second = await app.ok('/api/assignments', {cookie: teacher.cookie, body: {unit_id: unit.id, name: 'Second', description: 'Video response'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie, body: {emails: [student.email]}}, 201);
    const firstUpload = await app.upload(student, {kind: 'submission', assignment_id: first.id});
    await app.upload(student, {kind: 'submission', assignment_id: second.id});
    assert.equal((await app.ok('/api/student/replace-check', {cookie: student.cookie, method: 'POST'})).in_progress, false);
    assert.equal((await app.api('/api/teacher/review-in-progress', {cookie: student.cookie, body: {submission_id: firstUpload.upload_id}})).status, 403);
    await app.ok('/api/teacher/review-in-progress', {cookie: teacher.cookie, body: {submission_id: firstUpload.upload_id}});
    let workspace = await app.ok('/api/state?view=participating', {cookie: student.cookie});
    assert.equal(workspace.state.submissions.find(row => row.id === firstUpload.upload_id).in_progress_locked, true);
    assert.equal(workspace.state.submissions.find(row => row.assignment_id === second.id).in_progress_locked, false);
    assert.equal((await app.ok('/api/student/replace-check', {cookie: student.cookie, method: 'POST'})).in_progress, true);
    workspace = await app.ok('/api/state?view=participating', {cookie: student.cookie});
    assert.equal(workspace.state.submissions.every(row => row.in_progress_locked), true);
    assert.equal((await app.api('/api/uploads', {cookie: student.cookie, body: {
      kind: 'submission', assignment_id: second.id, filename: 'replace.mp4', mime: 'video/mp4',
      size: 12, metadata: {duration: 3, width: 160, height: 120}
    }})).status, 409);
    await assert.rejects(app.db.prepare('UPDATE submissions SET in_progress_locked=0 WHERE id=?').bind(firstUpload.upload_id).run());
    assert.equal((await app.ok('/api/student/replace-check', {cookie: student.cookie, method: 'POST'})).in_progress, true);
  } finally {await app.close();}
});
