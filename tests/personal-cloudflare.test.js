import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

test('personal accounts land in Review and keep teaching and participating classes separate', async () => {
  const app = await personalCloudflareFixture();
  try {
    const user = await app.account('both-roles'), owner = await app.account('owner'), classmate = await app.account('classmate');
    const taught = await app.ok('/api/classes', {cookie: user.cookie, body: {name: 'Taught ASL'}}, 201);
    const taughtUnit = await app.ok('/api/units', {cookie: user.cookie, body: {class_id: taught.id, title: 'Unit T'}}, 201);
    await app.ok('/api/assignments', {cookie: user.cookie, body: {unit_id: taughtUnit.id, title: 'Teach this'}}, 201);
    const enrolled = await app.ok('/api/classes', {cookie: owner.cookie, body: {name: 'Enrolled ASL'}}, 201);
    const enrolledUnit = await app.ok('/api/units', {cookie: owner.cookie, body: {class_id: enrolled.id, title: 'Unit S'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie: owner.cookie, body: {unit_id: enrolledUnit.id, title: 'Submit this'}}, 201);
    const second = await app.ok('/api/classes', {cookie: owner.cookie, body: {name: 'Enrolled ASL 2'}}, 201);
    const secondUnit = await app.ok('/api/units', {cookie: owner.cookie, body: {class_id: second.id, title: 'Unit S 2'}}, 201);
    const secondAssignment = await app.ok('/api/assignments', {cookie: owner.cookie, body: {unit_id: secondUnit.id, title: 'Submit this too'}}, 201);
    await app.ok(`/api/classes/${enrolled.id}/members`, {cookie: owner.cookie, body: {emails: [user.email, classmate.email]}}, 201);
    await app.ok(`/api/classes/${second.id}/members`, {cookie: owner.cookie, body: {emails: [user.email]}}, 201);

    const home = await app.api('/', {cookie: user.cookie, redirect: 'manual'});
    assert.equal(home.status, 302);
    assert.equal(new URL(home.headers.get('location')).pathname, '/studio');
    const login = await app.api('/login', {cookie: user.cookie, redirect: 'manual'});
    assert.equal(login.status, 302);
    assert.equal(new URL(login.headers.get('location')).pathname, '/studio');
    const dashboard = await app.ok('/api/lms/dashboard', {cookie: user.cookie});
    assert.deepEqual(dashboard.classes_teaching.map(row => row.name), ['Taught ASL']);
    assert.deepEqual(dashboard.classes_participating.map(row => row.name), ['Enrolled ASL', 'Enrolled ASL 2']);
    assert.equal(dashboard.classes_participating[0].units[0].assignments[0].submission, null);

    await app.upload(user, {kind: 'submission', assignment_id: assignment.id, filename: 'mine.mp4'});
    await app.upload(user, {kind: 'submission', assignment_id: secondAssignment.id, filename: 'mine-too.mp4'});
    await app.upload(classmate, {kind: 'submission', assignment_id: assignment.id, filename: 'theirs.mp4'});
    const student = await app.ok('/api/state?view=participating', {cookie: user.cookie});
    assert.equal(student.state.submissions.length, 2);
    assert.deepEqual(student.state.submissions.map(row => row.student_id), [user.id, user.id]);
    assert.deepEqual(student.state.submissions.map(row => row.context).sort(), ['Enrolled ASL › Unit S › Submit this', 'Enrolled ASL 2 › Unit S 2 › Submit this too'].sort());
    const teacher = await app.ok('/api/state?view=teaching', {cookie: owner.cookie});
    assert.equal(teacher.state.submissions.length, 3);
  } finally {await app.close();}
});

test('an evaluated video stays private until publication and then replaces the student entry', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('teacher'), student = await app.account('student');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'ASL'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie: teacher.cookie, body: {unit_id: unit.id, title: 'Video'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie, body: {emails: [student.email]}}, 201);
    await app.upload(student, {kind: 'submission', assignment_id: assignment.id, filename: 'original.mp4'});

    let workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    const review = workspace.state.submissions[0];
    review.status = 'Ready';
    review.feedback = [{id: 'feedback', start: 0, end: 1, note: 'Good work', clips: []}];
    await app.ok('/api/state?view=teaching', {cookie: teacher.cookie, body: {state: workspace.state, revision: workspace.revision, local_view: true}});
    workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    let saved = workspace.state.submissions[0];
    saved.status = 'Exported';
    saved.last_export = {id: 'export-one', filename: 'evaluated.mp4', storage: 'chrome', render_key: saved.render_key};
    await app.ok('/api/state?view=teaching', {cookie: teacher.cookie, body: {state: workspace.state, revision: workspace.revision, local_view: true}});
    workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    saved = workspace.state.submissions[0];
    const evaluated = await app.upload(teacher, {kind: 'evaluated', submission_id: saved.id, export_id: 'export-one', render_key: saved.render_key, filename: 'evaluated.mp4'});
    await app.ok('/api/teacher/submit-evaluated', {cookie: teacher.cookie, body: {submission_id: saved.id, upload_id: evaluated.upload_id}});

    let studentView = await app.ok('/api/state?view=participating', {cookie: student.cookie});
    assert.equal(studentView.state.submissions.length, 1);
    assert.equal(studentView.state.submissions[0].asset_id, saved.asset_id);
    assert.equal(studentView.assets.some(asset => asset.id === evaluated.asset.id), false);
    const privateMedia = await app.api(`/media/${evaluated.asset.id}`, {cookie: student.cookie});
    assert.equal(privateMedia.status, 403, await privateMedia.text());

    await app.ok('/api/teacher/publish', {cookie: teacher.cookie, body: {submission_id: saved.id}});
    studentView = await app.ok('/api/state?view=participating', {cookie: student.cookie});
    assert.equal(studentView.state.submissions.length, 1);
    assert.equal(studentView.state.submissions[0].asset_id, evaluated.asset.id);
    assert.equal(studentView.state.submissions[0].name, 'Class feedback');
    assert.equal((await app.api(`/media/${evaluated.asset.id}`, {cookie: student.cookie})).status, 200);
  } finally {await app.close();}
});
