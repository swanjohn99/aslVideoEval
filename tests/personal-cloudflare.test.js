import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

test('assignment upload completion retries never restore an older prompt video', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('assignment-retry-teacher');
    const course = await app.ok('/api/classes', {cookie:teacher.cookie, body:{name:'Retry class'}}, 201);
    const unit = await app.ok('/api/units', {cookie:teacher.cookie, body:{class_id:course.id,title:'Unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie:teacher.cookie, body:{unit_id:unit.id,name:'Prompt',description:'Prompt'},}, 201);
    const earlier = await app.upload(teacher,{kind:'assignment',assignment_id:assignment.id,filename:'earlier.mp4'});
    const latest = await app.upload(teacher,{kind:'assignment',assignment_id:assignment.id,filename:'latest.mp4'});
    await app.ok(`/api/uploads/${earlier.upload_id}/complete`,{cookie:teacher.cookie,method:'POST'},201);
    const row=await app.db.prepare('SELECT video_asset_id FROM assignments WHERE id=?').bind(assignment.id).first();
    assert.equal(row.video_asset_id,latest.asset.id);
  } finally {await app.close();}
});

test('private-only review edits do not change the version and publish without rendering', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher=await app.account('private-note-teacher'),student=await app.account('private-note-student');
    const course=await app.ok('/api/classes',{cookie:teacher.cookie,body:{name:'Private notes'}},201);
    const unit=await app.ok('/api/units',{cookie:teacher.cookie,body:{class_id:course.id,title:'Unit'}},201);
    const assignment=await app.ok('/api/assignments',{cookie:teacher.cookie,body:{unit_id:unit.id,name:'Prompt',description:'Prompt'}},201);
    await app.ok(`/api/classes/${course.id}/members`,{cookie:teacher.cookie,body:{emails:[student.email]}},201);
    await app.upload(student,{kind:'submission',assignment_id:assignment.id});
    let w=await app.ok('/api/state?view=teaching',{cookie:teacher.cookie});
    const item=w.state.submissions[0]; item.correction={asset_id:(await app.upload(teacher,{kind:'correction',filename:'feedback.mp4'})).asset.id}; item.feedback=[];
    await app.ok('/api/state?view=teaching',{cookie:teacher.cookie,body:{state:w.state,revision:w.revision}});
    w=await app.ok('/api/state?view=teaching',{cookie:teacher.cookie});
    const saved=w.state.submissions[0]; const version=saved.review_version; saved.private_note='Teacher only';
    await app.ok('/api/state?view=teaching',{cookie:teacher.cookie,body:{state:w.state,revision:w.revision}});
    const ready=await app.ok('/api/state?view=teaching',{cookie:teacher.cookie});
    const current=ready.state.submissions[0];
    assert.equal(current.review_version,version);
    const notLocked=await app.api('/api/teacher/publish',{cookie:teacher.cookie,body:{submission_id:current.id}});
    assert.equal(notLocked.status,409);
    await app.ok('/api/teacher/review-in-progress',{cookie:teacher.cookie,
      body:{submission_id:current.id,asset_id:current.asset_id}});
    await app.ok('/api/teacher/publish',{cookie:teacher.cookie,body:{submission_id:current.id}});
    const studentReview=(await app.ok('/api/state?view=participating',{cookie:student.cookie})).state.submissions[0];
    assert.equal(studentReview.published,true);
    assert.equal(studentReview.correction.asset_id,current.correction.asset_id);
    assert.equal(JSON.stringify(studentReview).includes('Teacher only'),false);
  } finally {await app.close();}
});
import {scheduledCleanup} from '../cloudflare/lms.js';

test('unit feedback supports multiple videos, shared timeline comments, moderation and revoked access', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('discussion-teacher'), student = await app.account('discussion-student');
    const peer = await app.account('discussion-peer'), outsider = await app.account('discussion-outsider');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'Discussion class'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Unit without assignments'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie, body: {emails: [student.email, peer.email]}}, 201);
    const first = await app.upload(teacher, {kind: 'unit_feedback', unit_id: unit.id, title: 'First example'});
    const second = await app.upload(teacher, {kind: 'unit_feedback', unit_id: unit.id, title: 'Second example'});
    await app.ok(`/api/uploads/${first.upload_id}/complete`, {cookie: teacher.cookie, method: 'POST'}, 201);
    const studentWorkspace = await app.ok('/api/state?view=participating', {cookie: student.cookie});
    assert.equal(studentWorkspace.unit_videos.some(video => video.id === first.upload_id), true);
    assert.equal(studentWorkspace.assets.some(asset => asset.id === first.asset.id), true);
    assert.equal((await app.ok('/api/state?view=teaching', {cookie: teacher.cookie})).unit_videos.every(video => video.unit_id === unit.id), true);
    assert.deepEqual((await app.ok('/api/state?view=participating', {cookie: outsider.cookie})).unit_videos, []);
    let list = await app.ok(`/api/units/${unit.id}/feedback`, {cookie: student.cookie});
    assert.deepEqual(list.videos.map(video => video.title).sort(), ['First example', 'Second example']);
    assert.equal(list.can_post_videos, false);
    assert.equal(list.videos[0].duration, 3);
    const teacherDashboard = await app.ok('/api/lms/dashboard', {cookie: teacher.cookie});
    assert.equal(teacherDashboard.classes_teaching[0].units[0].feedback_video_count, 2);
    const videoId = first.upload_id, commentPath = `/api/feedback/videos/${videoId}/comments`;
    assert.equal((await app.api(`/media/${first.asset.id}`, {cookie: peer.cookie, headers: {Range: 'bytes=0-3'}})).status, 206);
    assert.equal((await app.api(`/media/${first.asset.id}`, {cookie: outsider.cookie})).status, 403);
    assert.equal((await app.api(`/api/units/${unit.id}/feedback`, {cookie: outsider.cookie})).status, 403);
    assert.equal((await app.api(commentPath, {cookie: outsider.cookie})).status, 403);
    assert.equal((await app.api(commentPath)).status, 401);
    assert.equal((await app.api('/api/uploads', {cookie: student.cookie, body: {kind: 'unit_feedback', unit_id: unit.id,
      title: 'Not allowed', filename: 'test.mp4', size: 12, metadata: {duration: 3, width: 160, height: 120}}})).status, 403);
    const late = await app.ok(commentPath, {cookie: student.cookie, body: {timestamp: 2.75, body: 'What changes here?'}}, 201);
    await app.ok(commentPath, {cookie: teacher.cookie, body: {timestamp: 0.25, body: 'Notice the handshape.'}}, 201);
    for (const body of [{timestamp: -1, body: 'Bad'}, {timestamp: 3.01, body: 'Bad'}, {timestamp: '1', body: 'Bad'},
      {timestamp: null, body: 'Bad'}, {timestamp: 1, body: ' '}, {timestamp: 1, body: 'x'.repeat(5001)}]) {
      assert.equal((await app.api(commentPath, {cookie: student.cookie, body})).status, 400);
    }
    const discussion = await app.ok(commentPath, {cookie: peer.cookie});
    assert.deepEqual(discussion.comments.map(comment => comment.timestamp), [0.25, 2.75]);
    assert.equal(discussion.comments[0].is_teacher, true);
    assert.equal(discussion.comments[1].can_delete, false);
    assert.equal(discussion.comments[1].author_name, 'discussion-student');
    assert.deepEqual((await app.ok(`/api/feedback/videos/${second.upload_id}/comments`, {cookie: student.cookie})).comments, []);
    list = await app.ok(`/api/units/${unit.id}/feedback`, {cookie: student.cookie});
    assert.equal(list.videos.find(video => video.id === videoId).comment_count, 2);
    assert.equal((await app.api(`${commentPath}/${late.id}`, {cookie: peer.cookie, method: 'DELETE'})).status, 403);
    await app.ok(`${commentPath}/${late.id}`, {cookie: student.cookie, method: 'DELETE'});
    const moderated = await app.ok(commentPath, {cookie: peer.cookie, body: {timestamp: 1, body: 'Please remove'}}, 201);
    await app.ok(`${commentPath}/${moderated.id}`, {cookie: teacher.cookie, method: 'DELETE'});
    assert.equal((await app.api(`/api/feedback/videos/${videoId}`, {cookie: student.cookie, method: 'DELETE'})).status, 403);
    const membership = await app.db.prepare('SELECT id FROM class_memberships WHERE class_id=? AND user_id=?').bind(course.id, student.id).first();
    await app.ok(`/api/classes/${course.id}/members/${membership.id}`, {cookie: teacher.cookie, method: 'DELETE'});
    assert.equal((await app.api(commentPath, {cookie: student.cookie})).status, 403);
    assert.equal((await app.api(commentPath, {cookie: student.cookie, body: {timestamp: 0, body: 'Revoked'}})).status, 403);
    assert.equal((await app.api(`/media/${first.asset.id}`, {cookie: student.cookie, method: 'HEAD'})).status, 403);
    await app.ok(`/api/feedback/videos/${videoId}`, {cookie: teacher.cookie, method: 'DELETE'});
    assert.equal((await app.api(`/media/${first.asset.id}`, {cookie: teacher.cookie})).status, 403);
    assert.equal((await app.api(`/api/uploads/${videoId}/complete`, {cookie: teacher.cookie, method: 'POST'})).status, 409);
    assert.equal((await app.db.prepare('SELECT COUNT(*) AS count FROM unit_feedback_comments WHERE video_id=?').bind(videoId).first()).count, 0);
    // Units without assignment submissions can be deleted; videos and discussions cascade and queue objects for cleanup.
    await app.ok(`/api/units/${unit.id}`, {cookie: teacher.cookie, method: 'DELETE'});
    assert.equal((await app.db.prepare('SELECT COUNT(*) AS count FROM object_deletions').first()).count, 2);
    await scheduledCleanup({DB: app.db, VIDEOS: await app.mf.getR2Bucket('VIDEOS')});
    assert.equal((await app.db.prepare("SELECT COUNT(*) AS count FROM assets WHERE kind='unit_feedback'").first()).count, 0);
  } finally {await app.close();}
});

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
    const legacyFeedback = await app.api('/feedback?class=class-1&unit=unit-1&video=video-1', {cookie: user.cookie, redirect: 'manual'});
    assert.equal(legacyFeedback.status, 302);
    const legacyTarget = new URL(legacyFeedback.headers.get('location'));
    assert.equal(legacyTarget.pathname, '/studio');
    assert.equal(legacyTarget.searchParams.get('view'), 'participating');
    assert.equal(legacyTarget.searchParams.get('unit_video'), 'video-1');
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
        assert.equal(media.status, 200, await media.clone().text());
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

test('logical publication preserves student media and exposes only selected feedback clips', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('teacher'), student = await app.account('student'), outsider = await app.account('outsider');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'ASL'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie: teacher.cookie, body: {unit_id: unit.id, name: 'Video', description: 'Sign an introduction'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie, body: {emails: [student.email]}}, 201);
    await app.upload(student, {kind: 'submission', assignment_id: assignment.id, filename: 'original.mp4'});
    const used = await app.upload(teacher, {kind: 'correction', filename: 'selected.mp4'});
    const unused = await app.upload(teacher, {kind: 'correction', filename: 'private.mp4'});

    let workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    const review = workspace.state.submissions[0];
    const originalAssetId = review.asset_id;
    review.status = 'Ready';
    review.feedback = [{id: 'feedback', start: 0, end: 1, buffer_seconds: 5, note: 'Improve your handshape', private_note: 'Private rubric',
      clips: [{id: 'clip', asset_id: used.asset.id, library_id: 'chosen', title: 'Signed demonstration',
        overlay: {x: .2, y: .1, size: .4}}]}];
    workspace.state.library = [
      {id: 'chosen', asset_id: used.asset.id, title: 'Chosen clip', description: 'Practice this handshape'},
      {id: 'secret', asset_id: unused.asset.id, title: 'Other students only', description: 'Private shelf item'},
    ];
    const notSaved = await app.api('/api/teacher/publish', {cookie: teacher.cookie, body: {submission_id: review.id}});
    assert.equal(notSaved.status, 409);
    await app.ok('/api/state?view=teaching', {cookie: teacher.cookie, body: {state: workspace.state, revision: workspace.revision}});
    workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    const saved = workspace.state.submissions[0];
    assert.equal((await app.api(`/media/${used.asset.id}`, {cookie: student.cookie})).status, 403);
    await app.ok('/api/teacher/review-in-progress', {cookie: teacher.cookie,
      body: {submission_id: saved.id, asset_id: saved.asset_id}});
    const locked = (await app.ok('/api/state?view=teaching', {cookie: teacher.cookie})).state.submissions[0];
    assert.equal(locked.in_progress_locked, true);
    assert.equal(locked.preview_enabled, undefined);
    assert.equal((await app.ok('/api/student/replace-check', {cookie: student.cookie,
      body: {assignment_id: assignment.id}})).in_progress, true);
    const publish = await app.ok('/api/teacher/publish', {cookie: teacher.cookie, body: {submission_id: saved.id}});
    assert.equal(publish.asset_id, originalAssetId);
    assert.equal(publish.playback_mode, 'timeline');
    const publishedAt = (await app.db.prepare('SELECT published_at FROM submissions WHERE id=?').bind(saved.id).first()).published_at;
    await app.ok('/api/teacher/publish', {cookie: teacher.cookie, body: {submission_id: saved.id}});
    assert.equal((await app.db.prepare('SELECT published_at FROM submissions WHERE id=?').bind(saved.id).first()).published_at, publishedAt);

    const studentView = await app.ok('/api/state?view=participating', {cookie: student.cookie});
    const published = studentView.state.submissions[0];
    assert.equal(published.published, true);
    assert.equal(published.preview_enabled, undefined);
    assert.equal(published.asset_id, originalAssetId);
    assert.equal(published.name, 'Class feedback');
    assert.equal(published.feedback[0].buffer_seconds, 5);
    assert.equal(published.feedback[0].clips[0].subtitle, 'Practice this handshape');
    assert.deepEqual(published.feedback[0].clips[0].overlay, {x: .2, y: .1, size: .4});
    assert.equal(published.feedback[0].private_note, undefined);
    assert.deepEqual(studentView.state.library, []);
    assert.equal(studentView.assets.some(asset => asset.id === used.asset.id), true);
    assert.equal(studentView.assets.some(asset => asset.id === unused.asset.id), false);
    assert.equal(JSON.stringify(studentView).includes('Private shelf item'), false);
    for (const id of [originalAssetId, used.asset.id]) {
      assert.equal((await app.api(`/media/${id}`, {cookie: student.cookie})).status, 200);
      assert.equal((await app.api(`/media/${id}`, {cookie: outsider.cookie})).status, 403);
    }
    assert.equal((await app.api(`/media/${unused.asset.id}`, {cookie: student.cookie})).status, 403);
    const row = await app.db.prepare('SELECT asset_id,published_asset_id FROM submissions WHERE id=?').bind(saved.id).first();
    assert.equal(row.asset_id, originalAssetId);
    assert.equal(row.published_asset_id, null);
    assert.ok(await app.db.prepare('SELECT id FROM assets WHERE id=?').bind(originalAssetId).first());
    assert.equal((await app.api('/api/uploads', {cookie: student.cookie, body: {kind: 'submission', assignment_id: assignment.id,
      filename: 'late.mp4', mime: 'video/mp4', size: 12, metadata: {duration: 3, width: 160, height: 120}}})).status, 409);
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

test('timed evaluations enforce one idempotent start, authorized upload and teacher reset', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('timed-teacher'), student = await app.account('timed-student');
    const outsider = await app.account('timed-outsider');
    const course = await app.ok('/api/classes', {cookie:teacher.cookie, body:{name:'Timed class'}}, 201);
    const unit = await app.ok('/api/units', {cookie:teacher.cookie, body:{class_id:course.id,title:'Timed unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie:teacher.cookie,
      body:{unit_id:unit.id,name:'Timed assignment',description:'Respond once.'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie:teacher.cookie, body:{emails:[student.email]}}, 201);
    const teacherVideo = await app.upload(teacher, {kind:'assignment',assignment_id:assignment.id});
    await app.ok(`/api/assignments/${assignment.id}`, {cookie:teacher.cookie, method:'PATCH',
      body:{name:'Timed assignment',description:'Respond once.',extra_time_seconds:5}});

    const studentDashboard = await app.ok('/api/lms/dashboard', {cookie:student.cookie});
    const timed = studentDashboard.classes_participating[0].units[0].assignments[0];
    assert.equal(timed.extra_time_seconds, 5);
    assert.equal(timed.video_asset_id, teacherVideo.asset.id);
    assert.equal(timed.evaluation_attempt, null);
    assert.equal((await app.api('/api/uploads', {cookie:student.cookie, body:{kind:'submission',assignment_id:assignment.id,
      filename:'bypass.mp4',mime:'video/mp4',size:12,metadata:{duration:3,width:160,height:120}}})).status, 409);
    assert.equal((await app.api(`/api/assignments/${assignment.id}/evaluation-attempts`, {cookie:outsider.cookie,
      body:{request_id:'outsider-start'}})).status, 403);

    const path = `/api/assignments/${assignment.id}/evaluation-attempts`;
    const first = await app.ok(path, {cookie:student.cookie, body:{request_id:'student-start'}}, 201);
    const retry = await app.ok(path, {cookie:student.cookie, body:{request_id:'student-start'}}, 201);
    assert.equal(retry.attempt.id, first.attempt.id);
    assert.equal(first.attempt.teacher_asset_id, teacherVideo.asset.id);
    assert.equal(first.attempt.extra_time_seconds, 5);
    assert.equal((await app.api(path, {cookie:student.cookie, body:{request_id:'second-start'}})).status, 409);
    let attempts = await app.ok(path, {cookie:teacher.cookie});
    assert.deepEqual(attempts.attempts.map(row => [row.email,row.status]), [[student.email,'started']]);

    await app.upload(student, {kind:'submission',assignment_id:assignment.id,evaluation_attempt_id:first.attempt.id});
    attempts = await app.ok(path, {cookie:teacher.cookie});
    assert.equal(attempts.attempts[0].status, 'submitted');
    assert.equal((await app.api('/api/uploads', {cookie:student.cookie, body:{kind:'submission',assignment_id:assignment.id,
      evaluation_attempt_id:first.attempt.id,filename:'again.mp4',mime:'video/mp4',size:12,
      metadata:{duration:3,width:160,height:120}}})).status, 409);
    await app.ok(`${path}/${first.attempt.id}`, {cookie:teacher.cookie, method:'DELETE'});
    assert.deepEqual((await app.ok(path, {cookie:teacher.cookie})).attempts, []);
    const fresh = await app.ok(path, {cookie:student.cookie, body:{request_id:'reset-start'}}, 201);
    assert.notEqual(fresh.attempt.id, first.attempt.id);
    const staleUpload = await app.ok('/api/uploads', {cookie:student.cookie, body:{kind:'submission',assignment_id:assignment.id,
      evaluation_attempt_id:fresh.attempt.id,filename:'stale.mp4',mime:'video/mp4',size:12,
      metadata:{duration:3,width:160,height:120}}}, 201);
    await app.ok(`${path}/${fresh.attempt.id}`, {cookie:teacher.cookie, method:'DELETE'});
    assert.equal((await app.api(`/api/uploads/${staleUpload.id}/complete`, {cookie:student.cookie, method:'POST'})).status, 409);
  } finally {await app.close();}
});

test('timed attempts replace started and submitted recordings up to the configured limit', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('repeat-teacher'), student = await app.account('repeat-student');
    const course = await app.ok('/api/classes', {cookie:teacher.cookie, body:{name:'Repeat class'}}, 201);
    const unit = await app.ok('/api/units', {cookie:teacher.cookie, body:{class_id:course.id,title:'Repeat unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie:teacher.cookie,
      body:{unit_id:unit.id,name:'Repeat assignment',description:'Respond.'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie:teacher.cookie, body:{emails:[student.email]}}, 201);
    await app.upload(teacher, {kind:'assignment',assignment_id:assignment.id});
    await app.ok(`/api/assignments/${assignment.id}`, {cookie:teacher.cookie, method:'PATCH',
      body:{name:'Repeat assignment',description:'Respond.',extra_time_seconds:2,max_attempts:3}});
    const path = `/api/assignments/${assignment.id}/evaluation-attempts`;
    const first = await app.ok(path, {cookie:student.cookie, body:{request_id:'first'}}, 201);
    const stale = await app.ok('/api/uploads', {cookie:student.cookie, body:{kind:'submission',assignment_id:assignment.id,
      evaluation_attempt_id:first.attempt.id,filename:'stale.mp4',mime:'video/mp4',size:12,
      metadata:{duration:3,width:160,height:120}}}, 201);
    const second = await app.ok(path, {cookie:student.cookie, body:{request_id:'second'}}, 201);
    assert.equal(second.attempt.attempt_count, 2);
    assert.notEqual(second.attempt.id, first.attempt.id);
    assert.equal((await app.api(`/api/uploads/${stale.id}/complete`, {cookie:student.cookie, method:'POST'})).status, 409);
    await app.upload(student, {kind:'submission',assignment_id:assignment.id,evaluation_attempt_id:second.attempt.id});
    const priorAssetId = (await app.ok('/api/state?view=participating', {cookie:student.cookie})).state.submissions[0].asset_id;
    const third = await app.ok(path, {cookie:student.cookie, body:{request_id:'third'}}, 201);
    assert.equal(third.attempt.attempt_count, 3);
    assert.ok(third.removed_asset_ids.includes(priorAssetId));
    assert.equal((await app.ok('/api/state?view=participating', {cookie:student.cookie})).state.submissions.length, 0);
    assert.equal((await app.api(path, {cookie:student.cookie, body:{request_id:'fourth'}})).status, 409);
    assert.equal((await app.ok(path, {cookie:student.cookie, body:{request_id:'third'}}, 201)).attempt.id, third.attempt.id);
  } finally {await app.close();}
});


test('timestamped video quizzes hide answer keys and persist sequential student answers', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('quiz-teacher');
    const student = await app.account('quiz-student');
    const outsider = await app.account('quiz-outsider');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name:'Quiz class'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie,
      body: {class_id:course.id,title:'Unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie: teacher.cookie,
      body: {unit_id:unit.id,name:'Video quiz',description:'Answer as you watch.'}}, 201);
    await app.ok('/api/classes/' + course.id + '/members', {cookie: teacher.cookie,body:{emails:[student.email]}},201);
    await app.upload(teacher, {kind:'assignment',assignment_id:assignment.id});
    const endpoint = '/api/assignments/' + assignment.id + '/quiz';
    assert.equal((await app.api(endpoint, {cookie:outsider.cookie})).status,403);
    assert.equal((await app.api(endpoint)).status,401);
    assert.equal((await app.api(endpoint+'/questions', {cookie:student.cookie,body:{
      at_seconds:1,question_type:'open_ended',prompt:'No permission'
    }})).status,403);
    assert.equal((await app.api(endpoint+'/questions', {cookie:teacher.cookie,body:{
      at_seconds:8,question_type:'open_ended',prompt:'Outside the video'
    }})).status,400);
    const first = await app.ok(endpoint+'/questions', {cookie:teacher.cookie,body:{
      at_seconds:1,question_type:'multiple_choice',prompt:'What do you see?',
      options:['A','B'],correct_option:1
    }},201);
    const second = await app.ok(endpoint+'/questions', {cookie:teacher.cookie,body:{
      at_seconds:2,question_type:'open_ended',prompt:'Explain the final sign.'
    }},201);
    const ownerQuiz = await app.ok(endpoint,{cookie:teacher.cookie});
    assert.equal(ownerQuiz.questions[0].correct_option,1);
    const studentQuiz = await app.ok(endpoint,{cookie:student.cookie});
    assert.equal(studentQuiz.questions[0].correct_option,undefined);
    assert.equal(studentQuiz.questions[0].answer_count,undefined);
    assert.equal(studentQuiz.questions.length,2);
    const tree=await app.ok('/api/lms/dashboard',{cookie:student.cookie});
    assert.equal(tree.classes_participating[0].units[0].assignments[0].quiz_question_count,2);
    assert.equal(tree.classes_participating[0].units[0].assignments[0].quiz_latest_activity_at, undefined);
    const initiallyUnanswered = await app.ok('/api/lms/dashboard', {cookie:teacher.cookie});
    assert.equal(initiallyUnanswered.classes_teaching[0].units[0].assignments[0].quiz_latest_activity_at, 0);
    assert.equal(initiallyUnanswered.classes_teaching[0].units[0].assignments[0].quiz_respondent_count, 0);
    assert.equal((await app.api(endpoint+'/answers',{cookie:student.cookie,body:{
      question_id:second.id,answer:'Skip ahead'
    }})).status,409);
    assert.equal((await app.api(endpoint+'/answers',{cookie:student.cookie,body:{
      question_id:first.id,answer:9
    }})).status,400);
    await app.ok(endpoint+'/answers',{cookie:student.cookie,body:{question_id:first.id,answer:0}},201);
    assert.equal((await app.api(endpoint+'/answers',{cookie:student.cookie,body:{
      question_id:first.id,answer:1
    }})).status,409);
    assert.equal((await app.api(endpoint+'/questions/'+first.id,{cookie:teacher.cookie,method:'DELETE'})).status,409);
    await app.ok(endpoint+'/answers',{cookie:student.cookie,body:{question_id:second.id,answer:'An explanation'}},201);
    assert.deepEqual((await app.ok(endpoint,{cookie:student.cookie})).answered_question_ids.sort(),[first.id,second.id].sort());
    const teacherDashboard = await app.ok('/api/lms/dashboard', {cookie:teacher.cookie});
    const quizSummary = teacherDashboard.classes_teaching[0].units[0].assignments[0];
    assert.equal(quizSummary.quiz_respondent_count, 1);
    const latestAnswer = await app.db.prepare('SELECT MAX(answered_at) AS latest FROM quiz_answers WHERE participant_id=?').bind(student.id).first();
    assert.equal(quizSummary.quiz_latest_activity_at, latestAnswer.latest);
    const stored=await app.db.prepare('SELECT answer FROM quiz_answers WHERE question_id=? AND participant_id=?').bind(first.id,student.id).first();
    assert.equal(stored.answer,'0');
    // Teacher answer sheet uses personal-account email identities, not legacy usernames.
    assert.equal((await app.api(endpoint+'/answers',{cookie:student.cookie,method:'GET'})).status,403);
    assert.equal((await app.api(endpoint+'/answers',{cookie:outsider.cookie,method:'GET'})).status,403);
    const sheet = await app.ok(endpoint+'/answers',{cookie:teacher.cookie,method:'GET'});
    assert.equal(sheet.students.length,1);
    assert.ok(sheet.students[0].name);
    assert.equal(sheet.students[0].correct,0);
    assert.equal(sheet.students[0].wrong,1);
    assert.equal(sheet.students[0].ungraded,1);
    assert.equal(sheet.students[0].answers.find(a=>a.question_id===first.id).correct,false);
    assert.equal(sheet.students[0].answers.find(a=>a.question_id===second.id).correct,null);
  } finally {await app.close();}
});

test('unit discussion comment videos have member-only playback and are deleted with the comment', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('video-comment-teacher');
    const student = await app.account('video-comment-student');
    const peer = await app.account('video-comment-peer');
    const outsider = await app.account('video-comment-outsider');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'Video commentary'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Conversation'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie, body: {emails: [student.email, peer.email]}}, 201);
    const source = await app.upload(teacher, {kind: 'unit_feedback', unit_id: unit.id, title: 'Teacher demonstration'});
    const other = await app.upload(teacher, {kind: 'unit_feedback', unit_id: unit.id, title: 'Another demonstration'});
    const commentsPath = `/api/feedback/videos/${source.upload_id}/comments`;
    const asset = await app.upload(student, {kind: 'unit_comment', feedback_video_id: source.upload_id});
    const stored = await app.db.prepare('SELECT state,feedback_video_id FROM uploads WHERE asset_id=?').bind(asset.asset.id).first();
    assert.equal(stored.state, 'complete');
    assert.equal(stored.feedback_video_id, source.upload_id);
    assert.equal((await app.api(`/media/${asset.asset.id}`, {cookie: peer.cookie})).status, 403);
    assert.equal((await app.api('/api/uploads', {cookie: outsider.cookie, body: {kind: 'unit_comment',
      feedback_video_id: source.upload_id, filename: 'attachment.mp4', size: 12,
      metadata: {duration: 3, width: 160, height: 120}}})).status, 403);
    assert.equal((await app.api(`/api/feedback/videos/${other.upload_id}/comments`, {cookie: student.cookie,
      body: {timestamp: 1, body: 'Wrong video', asset_id: asset.asset.id}})).status, 409);
    assert.equal((await app.api(commentsPath, {cookie: peer.cookie,
      body: {timestamp: 1, body: 'Not my upload', asset_id: asset.asset.id}})).status, 409);
    const posted = await app.ok(commentsPath, {cookie: student.cookie,
      body: {timestamp: 1, body: '', asset_id: asset.asset.id}}, 201);
    const list = await app.ok(commentsPath, {cookie: teacher.cookie});
    assert.equal(list.comments[0].asset_id, asset.asset.id);
    assert.equal(list.comments[0].body, 'Video feedback');
    assert.equal((await app.db.prepare('SELECT state FROM uploads WHERE asset_id=?').bind(asset.asset.id).first()).state, 'attached');
    assert.equal((await app.api(`/media/${asset.asset.id}`, {cookie: teacher.cookie, headers: {Range: 'bytes=0-3'}})).status, 206);
    assert.equal((await app.api(`/media/${asset.asset.id}`, {cookie: peer.cookie, method: 'HEAD'})).status, 200);
    assert.equal((await app.api(`/media/${asset.asset.id}`, {cookie: outsider.cookie, method: 'HEAD'})).status, 403);
    assert.equal((await app.api(commentsPath, {cookie: student.cookie,
      body: {timestamp: 2, body: 'Duplicated media', asset_id: asset.asset.id}})).status, 409);
    await app.ok(`${commentsPath}/${posted.id}`, {cookie: teacher.cookie, method: 'DELETE'});
    assert.equal((await app.api(`/media/${asset.asset.id}`, {cookie: student.cookie})).status, 403);
    const queued = await app.db.prepare('SELECT object_key FROM object_deletions WHERE object_key=(SELECT object_key FROM assets WHERE id=?)')
      .bind(asset.asset.id).first();
    assert.ok(queued, 'Deleted comment media should be queued for R2 cleanup');
    const withoutVideo = await app.ok(commentsPath, {cookie: student.cookie, body: {timestamp: 1, body: 'Text still works'}}, 201);
    assert.ok(withoutVideo.id);
  } finally {await app.close();}
});

test('separate timed submissions retain the original prompt, stay private, and coexist with legacy combined files', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('timed-teacher');
    const student = await app.account('timed-student');
    const legacy = await app.account('timed-legacy');
    const stranger = await app.account('timed-stranger');
    const course = await app.ok('/api/classes', {cookie: teacher.cookie, body: {name: 'Timed class'}}, 201);
    const unit = await app.ok('/api/units', {cookie: teacher.cookie, body: {class_id: course.id, title: 'Timed unit'}}, 201);
    const assignment = await app.ok('/api/assignments', {cookie: teacher.cookie,
      body: {unit_id: unit.id, name: 'Timed prompt', description: 'Watch, then respond.'}}, 201);
    await app.ok(`/api/classes/${course.id}/members`, {cookie: teacher.cookie,
      body: {emails: [student.email, legacy.email]}}, 201);
    const original = await app.upload(teacher, {kind: 'assignment', assignment_id: assignment.id});
    await app.db.prepare('UPDATE assignments SET extra_time_seconds=10, max_attempts=2 WHERE id=?').bind(assignment.id).run();

    const claimed = await app.ok(`/api/assignments/${assignment.id}/evaluation-attempts`, {
      cookie: student.cookie, body: {request_id: crypto.randomUUID()}}, 201);
    assert.equal(claimed.attempt.teacher_asset_id, original.asset.id);
    const bad = await app.api('/api/uploads', {cookie: student.cookie, body: {
      kind: 'submission', assignment_id: assignment.id, evaluation_attempt_id: claimed.attempt.id,
      evaluation_manifest: {version: 2, format: 'separate', teacher_asset_id: 'other', teacher_start_offset_seconds: .4},
      filename: 'invalid.mp4', size: 12, metadata: {duration: 3, width: 160, height: 120}}});
    assert.equal(bad.status, 409);
    await app.upload(student, {kind: 'submission', assignment_id: assignment.id,
      evaluation_attempt_id: claimed.attempt.id, recording_source: 'recorded',
      evaluation_manifest: {version: 2, format: 'separate', teacher_asset_id: original.asset.id,
        teacher_start_offset_seconds: .327}});
    const teacherView = (await app.ok('/api/state?view=teaching', {cookie: teacher.cookie})).state.submissions[0];
    const studentView = (await app.ok('/api/state?view=participating', {cookie: student.cookie})).state.submissions[0];
    for (const view of [teacherView, studentView]) {
      assert.equal(view.timed_playback.format, 'separate');
      assert.equal(view.timed_playback.teacher_asset_id, original.asset.id);
      assert.equal(view.timed_playback.teacher_duration, 3);
      assert.equal(view.timed_playback.teacher_start_offset_seconds, .327);
    }
    // Publishing feedback is only a D1 transition; it must not replace the
    // student recording or discard the shared prompt association.
    const workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    const submission = workspace.state.submissions[0];
    submission.correction = {asset_id: (await app.upload(teacher, {kind: 'correction', filename: 'teacher-note.mp4'})).asset.id};
    await app.ok('/api/state?view=teaching', {cookie: teacher.cookie,
      body: {state: workspace.state, revision: workspace.revision}});
    await app.ok('/api/teacher/review-in-progress', {cookie: teacher.cookie,
      body: {submission_id: submission.id, asset_id: submission.asset_id}});
    await app.ok('/api/teacher/publish', {cookie: teacher.cookie, body: {submission_id: submission.id}});
    const published = (await app.ok('/api/state?view=participating', {cookie: student.cookie})).state.submissions[0];
    assert.equal(published.published, true);
    assert.equal(published.asset_id, studentView.asset_id);
    assert.equal(published.timed_playback.teacher_asset_id, original.asset.id);

    const updatedPrompt = await app.upload(teacher, {kind: 'assignment', assignment_id: assignment.id, filename: 'new.mp4'});
    assert.notEqual(updatedPrompt.asset.id, original.asset.id);
    const reloaded = await app.ok('/api/state?view=participating', {cookie: student.cookie});
    assert.ok(reloaded.assets.some(asset => asset.id === original.asset.id));
    assert.equal((await app.api(`/media/${original.asset.id}`, {cookie: student.cookie})).status, 200);
    assert.equal((await app.api(`/media/${original.asset.id}`, {cookie: teacher.cookie})).status, 200);
    assert.equal((await app.api(`/media/${original.asset.id}`, {cookie: stranger.cookie})).status, 403);
    await app.db.prepare('DELETE FROM class_memberships WHERE class_id=? AND user_id=?').bind(course.id, student.id).run();
    assert.equal((await app.api(`/media/${original.asset.id}`, {cookie: student.cookie})).status, 403);


    // Old client combined-media uploads still display as ordinary single videos.
    const oldAttempt = await app.ok(`/api/assignments/${assignment.id}/evaluation-attempts`, {
      cookie: legacy.cookie, body: {request_id: crypto.randomUUID()}}, 201);
    await app.upload(legacy, {kind: 'submission', assignment_id: assignment.id,
      evaluation_attempt_id: oldAttempt.attempt.id, recording_source: 'recorded'});
    const old = (await app.ok('/api/state?view=participating', {cookie: legacy.cookie})).state.submissions[0];
    assert.equal(old.timed_playback, null);
  } finally {await app.close();}
});
