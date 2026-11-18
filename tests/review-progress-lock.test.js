import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

test('regular replacements continue until Save and remain scoped to one assignment', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('lock-teacher'), student = await app.account('lock-student');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'Lock class'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Unit'}}, 201);
    const first = await app.ok('/api/assignments', {cookie: teacher.cookie, body: {unit_id: unit.id, name: 'First', description: 'Video response'}}, 201);
    const second = await app.ok('/api/assignments', {cookie: teacher.cookie, body: {unit_id: unit.id, name: 'Second', description: 'Video response'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie, body: {emails: [student.email]}}, 201);
    let current = await app.upload(student, {kind: 'submission', assignment_id: first.id});
    await app.upload(student, {kind: 'submission', assignment_id: second.id});
    const check = id => app.ok('/api/student/replace-check', {cookie: student.cookie, body: {assignment_id: id}});
    for (let n = 0; n < 3; n++) current = await app.upload(student, {kind: 'submission', assignment_id: first.id, filename: `take-${n}.mp4`});
    assert.equal((await check(first.id)).in_progress, false);
    assert.equal((await app.ok(`/api/student/re-record-check?assignment_id=${first.id}`, {cookie: student.cookie})).in_progress, false);
    const draft = (await app.ok('/api/state?view=teaching', {cookie: teacher.cookie})).state.submissions.find(row => row.assignment_id === first.id);
    assert.equal(draft.id, current.upload_id);
    const pending = await app.ok('/api/uploads', {cookie: student.cookie, body: {
      kind: 'submission', assignment_id: first.id, filename: 'draft.mp4', mime: 'video/mp4', size: 12,
      metadata: {duration: 3, width: 160, height: 120}
    }}, 201);
    await app.db.prepare('UPDATE submissions SET version=version+1 WHERE id=?').bind(draft.id).run();
    const bytes = new Uint8Array([0,0,0,24,102,116,121,112,109,112,52,50]);
    await app.ok(`/api/uploads/${pending.id}/parts/1`, {cookie: student.cookie, method: 'PUT', body: bytes, headers: {'Content-Length': String(bytes.length)}});
    await app.ok(`/api/uploads/${pending.id}/complete`, {cookie: student.cookie, method: 'POST'}, 201);
    const latest = (await app.ok('/api/state?view=teaching', {cookie: teacher.cookie})).state.submissions.find(row => row.assignment_id === first.id);
    assert.equal((await app.api('/api/teacher/review-in-progress', {cookie: teacher.cookie, body: {submission_id: latest.id, asset_id: draft.asset_id}})).status, 409);
    const stale = await app.ok('/api/uploads', {cookie: student.cookie, body: {
      kind: 'submission', assignment_id: first.id, filename: 'too-late.mp4', mime: 'video/mp4', size: 12,
      metadata: {duration: 3, width: 160, height: 120}
    }}, 201);
    await app.ok(`/api/uploads/${stale.id}/parts/1`, {cookie: student.cookie, method: 'PUT', body: bytes, headers: {'Content-Length': String(bytes.length)}});
    await app.ok('/api/teacher/review-in-progress', {cookie: teacher.cookie, body: {submission_id: latest.id, asset_id: latest.asset_id}});
    assert.equal((await app.api(`/api/uploads/${stale.id}/complete`, {cookie: student.cookie, method: 'POST'})).status, 409);
    assert.equal((await check(first.id)).in_progress, true);
    assert.equal((await check(second.id)).in_progress, false);
    await app.upload(student, {kind: 'submission', assignment_id: second.id});
    assert.equal((await app.api('/api/uploads', {cookie: student.cookie, body: {
      kind: 'submission', assignment_id: first.id, filename: 'blocked.mp4', mime: 'video/mp4', size: 12,
      metadata: {duration: 3, width: 160, height: 120}
    }})).status, 409);
    await assert.rejects(app.db.prepare('UPDATE submissions SET in_progress_locked=0 WHERE id=?').bind(latest.id).run());
  } finally {await app.close();}
});

test('legacy typing-generated In progress status is projected and normalized as unlocked', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('legacy-status-teacher'), student = await app.account('legacy-status-student');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'Status review class'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie: teacher.cookie,
      body: {unit_id: unit.id, name: 'Status review', description: 'Review a response'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie, body: {emails: [student.email]}}, 201);
    await app.upload(student, {kind: 'submission', assignment_id: assignment.id});
    const initial = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    const submission = initial.state.submissions.find(row => row.assignment_id === assignment.id);
    assert.equal(submission.status, 'Unreviewed');
    await app.db.prepare('UPDATE submissions SET review_json=? WHERE id=?').bind(
      JSON.stringify({status: 'In progress', feedback: []}), submission.id).run();
    const legacy = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    assert.equal(legacy.state.submissions[0].status, 'Unreviewed');
    assert.equal(legacy.state.submissions[0].in_progress_locked, false);
    assert.equal((await app.ok('/api/student/replace-check', {cookie: student.cookie,
      body: {assignment_id: assignment.id}})).in_progress, false);
    await app.ok('/api/state?view=teaching', {cookie: teacher.cookie,
      body: {state: legacy.state, revision: legacy.revision}});
    const saved = await app.db.prepare('SELECT review_json,in_progress_locked FROM submissions WHERE id=?')
      .bind(submission.id).first();
    assert.equal(JSON.parse(saved.review_json).status, 'Unreviewed');
    assert.equal(saved.in_progress_locked, 0);
    await app.ok('/api/teacher/review-in-progress', {cookie: teacher.cookie,
      body: {submission_id: submission.id, asset_id: submission.asset_id}});
    const locked = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    assert.equal(locked.state.submissions[0].status, 'In progress');
    assert.equal(locked.state.submissions[0].in_progress_locked, true);
  } finally {await app.close();}
});
