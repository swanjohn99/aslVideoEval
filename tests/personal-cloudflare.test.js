import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

test('personal accounts land in Review and keep teaching and participating classes separate', async () => {
  const app = await personalCloudflareFixture();
  try {
    const user = await app.account('both-roles'), owner = await app.account('owner'), classmate = await app.account('classmate');
    const taught = await app.ok('/api/classes', {cookie: user.cookie, body: {name: 'Taught ASL'}}, 201);
    const taughtUnit = await app.ok('/api/units', {cookie: user.cookie, body: {class_id: taught.id, title: 'Unit T'}}, 201);
    await app.ok('/api/assignments', {cookie: user.cookie, body: {unit_id: taughtUnit.id, name: 'Teach this', description: 'Teaching prompt'}}, 201);
    const enrolled = await app.ok('/api/classes', {cookie: owner.cookie, body: {name: 'Enrolled ASL'}}, 201);
    const enrolledUnit = await app.ok('/api/units', {cookie: owner.cookie, body: {class_id: enrolled.id, title: 'Unit S'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie: owner.cookie, body: {unit_id: enrolledUnit.id, name: 'Submit this', description: 'First prompt'}}, 201);
    const second = await app.ok('/api/classes', {cookie: owner.cookie, body: {name: 'Enrolled ASL 2'}}, 201);
    const secondUnit = await app.ok('/api/units', {cookie: owner.cookie, body: {class_id: second.id, title: 'Unit S 2'}}, 201);
    const secondAssignment = await app.ok('/api/assignments', {cookie: owner.cookie, body: {unit_id: secondUnit.id, name: 'Submit this too', description: 'Second prompt'}}, 201);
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
    await app.db.prepare('UPDATE submissions SET created_at=? WHERE assignment_id=? AND participant_id=?').bind(1000, assignment.id, user.id).run();
    await app.upload(user, {kind: 'submission', assignment_id: secondAssignment.id, filename: 'mine-too.mp4'});
    await app.db.prepare('UPDATE submissions SET created_at=? WHERE assignment_id=? AND participant_id=?').bind(2000, secondAssignment.id, user.id).run();
    await app.upload(classmate, {kind: 'submission', assignment_id: assignment.id, filename: 'theirs.mp4'});
    let student = await app.ok('/api/state?view=participating', {cookie: user.cookie});
    assert.equal(student.state.submissions.length, 2);
    assert.deepEqual(student.state.submissions.map(row => row.student_id), [user.id, user.id]);
    assert.deepEqual(student.state.submissions.map(row => row.assignment_id), [secondAssignment.id, assignment.id]);
    assert.deepEqual(student.state.submissions.map(row => row.activity_at), [2000, 1000]);
    assert.deepEqual(student.state.submissions.map(row => row.context).sort(), ['Enrolled ASL › Unit S › Submit this', 'Enrolled ASL 2 › Unit S 2 › Submit this too'].sort());
    await app.upload(user, {kind: 'submission', assignment_id: assignment.id, filename: 'mine-replaced.mp4'});
    await app.db.prepare('UPDATE submissions SET created_at=? WHERE assignment_id=? AND participant_id=?').bind(3000, assignment.id, user.id).run();
    student = await app.ok('/api/state?view=participating', {cookie: user.cookie});
    assert.deepEqual(student.state.submissions.map(row => row.assignment_id), [assignment.id, secondAssignment.id]);
    assert.deepEqual(student.state.submissions.map(row => row.activity_at), [3000, 2000]);
    const teacher = await app.ok('/api/state?view=teaching', {cookie: owner.cookie});
    assert.equal(teacher.state.submissions.length, 3);
  } finally {await app.close();}
});

test('submission and assignment media are available only to the teacher and enrolled participant', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('media-teacher'), student = await app.account('media-student');
    const outsider = await app.account('media-outsider');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'Media class'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Media unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie: teacher.cookie,
      body: {unit_id: unit.id, name: 'Media assignment', description: 'Record a short video.'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie, body: {emails: [student.email]}}, 201);
    const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);
    const assignmentVideo = await app.upload(teacher, {kind: 'assignment', assignment_id: assignment.id}, bytes);
    await app.upload(student, {kind: 'submission', assignment_id: assignment.id}, bytes);
    const source = await app.db.prepare('SELECT asset_id FROM submissions WHERE assignment_id=?').bind(assignment.id).first();
    const teacherWorkspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    const studentWorkspace = await app.ok('/api/state?view=participating', {cookie: student.cookie});
    assert.equal(teacherWorkspace.state.assignments[0].video_asset_id, assignmentVideo.asset.id);
    assert.equal(studentWorkspace.state.assignments[0].video_asset_id, assignmentVideo.asset.id);
    for (const assetId of [assignmentVideo.asset.id, source.asset_id]) {
      for (const actor of [teacher, student]) {
        const media = await app.api(`/media/${assetId}`, {cookie: actor.cookie});
        assert.equal(media.status, 200);
        assert.deepEqual(new Uint8Array(await media.arrayBuffer()), bytes);
        const head = await app.api(`/media/${assetId}`, {cookie: actor.cookie, method: 'HEAD'});
        assert.equal(head.status, 200);
        assert.equal(head.headers.get('Content-Length'), String(bytes.length));
        const range = await app.api(`/media/${assetId}`, {cookie: actor.cookie, headers: {Range: 'bytes=4-7'}});
        assert.equal(range.status, 206);
        assert.equal(range.headers.get('Content-Range'), `bytes 4-7/${bytes.length}`);
        assert.deepEqual(new Uint8Array(await range.arrayBuffer()), bytes.slice(4, 8));
      }
      assert.equal((await app.api(`/media/${assetId}`, {cookie: outsider.cookie})).status, 403);
    }
  } finally {await app.close();}
});

test('publishing replaces the original video and retains no archive copy', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('teacher'), student = await app.account('student');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'ASL'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie: teacher.cookie, body: {unit_id: unit.id, name: 'Video', description: 'First prompt'}}, 201);
    const newerAssignment = await app.ok('/api/assignments', {cookie: teacher.cookie, body: {unit_id: unit.id, name: 'Newer video', description: 'Second prompt'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie, body: {emails: [student.email]}}, 201);
    await app.upload(student, {kind: 'submission', assignment_id: assignment.id, filename: 'original.mp4'});
    await app.db.prepare('UPDATE submissions SET created_at=? WHERE assignment_id=?').bind(1000, assignment.id).run();
    await app.upload(student, {kind: 'submission', assignment_id: newerAssignment.id, filename: 'newer.mp4'});
    await app.db.prepare('UPDATE submissions SET created_at=? WHERE assignment_id=?').bind(2000, newerAssignment.id).run();

    let workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    const review = workspace.state.submissions.find(item => item.assignment_id === assignment.id);
    review.status = 'Ready';
    review.feedback = [{id: 'feedback', start: 0, end: 1, note: 'Good work', clips: []}];
    await app.ok('/api/state?view=teaching', {cookie: teacher.cookie, body: {state: workspace.state, revision: workspace.revision, local_view: true}});
    workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    let saved = workspace.state.submissions.find(item => item.assignment_id === assignment.id);
    saved.preview_enabled = true;
    await app.ok('/api/state?view=teaching', {cookie: teacher.cookie, body: {state: workspace.state, revision: workspace.revision, local_view: true}});
    workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    saved = workspace.state.submissions.find(item => item.assignment_id === assignment.id);
    assert.equal(saved.preview_enabled, true);
    const originalAssetId = saved.asset_id;
    const evaluated = await app.upload(teacher, {kind: 'evaluated', submission_id: saved.id, render_key: saved.render_key, filename: 'evaluated.mp4'});

    let studentView = await app.ok('/api/state?view=participating', {cookie: student.cookie});
    assert.equal(studentView.state.submissions.length, 2);
    assert.deepEqual(studentView.state.submissions.map(item => item.assignment_id), [newerAssignment.id, assignment.id]);
    assert.equal(studentView.state.submissions.find(item => item.assignment_id === assignment.id).asset_id, originalAssetId);
    assert.equal(studentView.assets.some(asset => asset.id === evaluated.asset.id), false);
    const privateMedia = await app.api(`/media/${evaluated.asset.id}`, {cookie: student.cookie});
    assert.equal(privateMedia.status, 403, await privateMedia.text());

    const missingUpload = await app.api('/api/teacher/publish', {cookie: teacher.cookie, body: {submission_id: saved.id}});
    assert.equal(missingUpload.status, 400);
    await app.ok('/api/teacher/publish', {cookie: teacher.cookie, body: {submission_id: saved.id, upload_id: evaluated.upload_id}});
    const publishedAt = (await app.db.prepare('SELECT published_at FROM submissions WHERE id=?').bind(saved.id).first()).published_at;
    assert.ok(publishedAt > 0);
    await app.ok('/api/teacher/publish', {cookie: teacher.cookie, body: {submission_id: saved.id, upload_id: evaluated.upload_id}});
    assert.equal((await app.db.prepare('SELECT published_at FROM submissions WHERE id=?').bind(saved.id).first()).published_at, publishedAt);
    studentView = await app.ok('/api/state?view=participating', {cookie: student.cookie});
    assert.equal(studentView.state.submissions.length, 2);
    assert.equal(studentView.state.submissions[0].assignment_id, assignment.id);
    assert.equal(studentView.state.submissions[0].asset_id, evaluated.asset.id);
    assert.equal(studentView.state.submissions[0].name, 'Class feedback');
    assert.equal(studentView.state.submissions[0].activity_at, publishedAt);
    assert.equal((await app.api(`/media/${evaluated.asset.id}`, {cookie: student.cookie})).status, 200);
    assert.equal((await app.api(`/media/${evaluated.asset.id}`, {cookie: student.cookie, method: 'HEAD'})).status, 200);
    assert.equal((await app.api(`/media/${evaluated.asset.id}`, {cookie: student.cookie, headers: {Range: 'bytes=0-3'}})).status, 206);
    assert.equal((await app.api(`/media/${originalAssetId}`, {cookie: student.cookie})).status, 403);
    const active = await app.db.prepare('SELECT asset_id,published_asset_id FROM submissions WHERE id=?').bind(saved.id).first();
    assert.equal(active.asset_id, evaluated.asset.id);
    assert.equal(active.published_asset_id, evaluated.asset.id);
    const archives = await app.db.prepare("SELECT COUNT(*) AS count FROM assets WHERE object_key LIKE 'Archive/%'").first();
    assert.equal(archives.count, 0);
    const missingOriginal = await app.db.prepare('SELECT id FROM assets WHERE id=?').bind(originalAssetId).first();
    assert.equal(missingOriginal, null);
  } finally {await app.close();}
});

test('an evaluated upload is rejected when feedback changes during rendering', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('stale-teacher'), student = await app.account('stale-student');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'ASL'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie: teacher.cookie, body: {unit_id: unit.id, name: 'Video', description: 'Sign an introduction'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie, body: {emails: [student.email]}}, 201);
    await app.upload(student, {kind: 'submission', assignment_id: assignment.id, filename: 'original.mp4'});
    let workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    const review = workspace.state.submissions[0];
    review.feedback = [{id: 'feedback', start: 0, end: 1, note: 'Original note', clips: []}];
    await app.ok('/api/state?view=teaching', {cookie: teacher.cookie, body: {state: workspace.state, revision: workspace.revision}});
    workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    const source = workspace.state.submissions[0];
    const upload = await app.ok('/api/uploads', {cookie: teacher.cookie, body: {kind: 'evaluated', submission_id: source.id,
      render_key: source.render_key, filename: 'evaluated.mp4', mime: 'video/mp4', size: 11,
      metadata: {duration: 3, width: 160, height: 120}}}, 201);
    const bytes = new Uint8Array([0,0,0,24,102,116,121,112,109,112,52]);
    await app.ok(`/api/uploads/${upload.id}/parts/1`, {cookie: teacher.cookie, method: 'PUT', body: bytes, headers: {'Content-Length': String(bytes.length)}});
    source.feedback[0].note = 'Changed while rendering';
    await app.ok('/api/state?view=teaching', {cookie: teacher.cookie, body: {state: workspace.state, revision: workspace.revision}});
    const complete = await app.api(`/api/uploads/${upload.id}/complete`, {cookie: teacher.cookie, method: 'POST'});
    assert.equal(complete.status, 409);
    assert.equal((await app.ok('/api/state?view=participating', {cookie: student.cookie})).state.submissions[0].published, false);
  } finally {await app.close();}
});
