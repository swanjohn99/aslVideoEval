import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

test('teacher bulk inbox videos join the normal review workflow but stay private', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('inbox-teacher');
    const student = await app.account('inbox-student');
    const other = await app.account('inbox-other');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'ASL'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Practice'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie: teacher.cookie,
      body: {unit_id: unit.id, name: 'Practice video', description: 'Upload a response'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie, body: {emails: [student.email]}}, 201);
    const requestBody = {kind: 'assignment_inbox', assignment_id: assignment.id, filename: 'fallback.mp4',
      size: 12, metadata: {duration: 3, width: 160, height: 120}};
    assert.equal((await app.api('/api/uploads', {cookie: student.cookie, body: requestBody})).status, 403);
    assert.equal((await app.api('/api/uploads', {cookie: other.cookie, body: requestBody})).status, 403);
    const first = await app.upload(teacher, {...requestBody, filename: 'offline-1.mp4'});
    const second = await app.upload(teacher, {...requestBody, filename: 'offline-2.mp4'});
    assert.equal((await app.api(`/media/${first.asset.id}`, {cookie: student.cookie})).status, 403);
    assert.equal((await app.api(`/media/${first.asset.id}`, {cookie: other.cookie})).status, 403);
    assert.equal((await app.api(`/media/${first.asset.id}`, {cookie: teacher.cookie})).status, 200);
    assert.equal((await app.api(`/api/assignments/${assignment.id}/generic-videos`, {cookie: student.cookie})).status, 403);
    const participating = await app.ok('/api/state?view=participating', {cookie: student.cookie});
    assert.equal(participating.state.submissions.length, 0);
    assert.equal(participating.assets.some(asset => asset.id === first.asset.id), false);
    let workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    const generic = workspace.state.submissions.filter(row => row.generic);
    assert.equal(generic.length, 2);
    assert.deepEqual(generic.map(row => row.name).sort(), ['offline-1.mp4', 'offline-2.mp4']);
    assert.equal(generic.every(row => row.assignment_id === assignment.id && row.status === 'Unreviewed'), true);
    generic[0].status = 'In progress';
    workspace.state.submissions.find(row => row.id === generic[0].id).status = 'In progress';
    const saved = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie, body: {
      state: workspace.state, revision: workspace.revision,
    }});
    assert.ok(saved.revision > workspace.revision);
    workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    assert.equal(workspace.state.submissions.find(row => row.id === generic[0].id).status, 'In progress');
  } finally {await app.close();}
});
