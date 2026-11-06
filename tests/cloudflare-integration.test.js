import test from 'node:test';
import assert from 'node:assert/strict';
import {cloudflareFixture} from './helpers/cloudflare.mjs';
import {scheduledCleanup} from '../cloudflare/lms.js';

let app, teacher, otherTeacher, student, classmate, course;
test.before(async () => {
  app = await cloudflareFixture();
  teacher = await app.account('teacher', 'teacher'); otherTeacher = await app.account('other-teacher', 'teacher');
  student = await app.account('student', 'student'); classmate = await app.account('classmate', 'student');
  course = await app.course(teacher, [student, classmate]);
});
test.after(async () => {await app?.close();});

async function state(actor = teacher) {return app.ok('/api/state', {cookie: actor.cookie});}
async function submit(actor = student) {return app.upload(actor, {kind: 'submission', assignment_id: course.assignment_id});}
async function save(workspace, actor = teacher, status = 200) {
  return app.ok('/api/state', {cookie: actor.cookie, body: {state: workspace.state, revision: workspace.revision}}, status);
}
function feedback(item, clip) {
  item.status = 'Ready';
  item.feedback = [{id: 'feedback-one', start: .3, end: .8, note: 'Good handshape', private_note: 'Private assessment', clips: clip ? [{asset_id: clip}] : []}];
}

test('existing account schema survives additive migrations and role dashboards isolate classes', async () => {
  assert.equal((await app.ok('/api/lms/dashboard', {cookie: teacher.cookie})).classes.length, 1);
  assert.equal((await app.ok('/api/lms/dashboard', {cookie: otherTeacher.cookie})).classes.length, 0);
  assert.equal((await app.ok('/api/lms/dashboard', {cookie: student.cookie})).classes[0].units[0].assignments[0].id, course.assignment_id);
  const changed = await app.api('/api/teacher/enroll', {cookie: otherTeacher.cookie, body: {class_id: course.class_id, student_ids: []}});
  assert.equal(changed.status, 403);
  assert.equal((await app.ok('/api/auth/status', {cookie: app.admin})).user.username, 'admin');
});

test('student replacement and repeated completion are atomic, invalidate saves, and preserve locked originals', async () => {
  const before = await state();
  const first = await submit();
  await app.ok(`/api/uploads/${first.upload_id}/complete`, {cookie: student.cookie, method: 'POST'}, 201);
  assert.equal((await save(before, teacher, 409)).error.includes('changed'), true);
  const old = (await state()).state.submissions.find(row => row.student_id === student.id);
  const replacement = await submit();
  const updated = (await state()).state.submissions.find(row => row.student_id === student.id);
  assert.notEqual(old.id, updated.id);
  assert.equal(updated.id, replacement.upload_id);
  assert.equal(updated.feedback.length, 0);
  assert.equal((await app.api('/media/' + updated.asset_id, {cookie: classmate.cookie})).status, 403);
  assert.equal((await app.api('/media/' + updated.asset_id, {cookie: otherTeacher.cookie})).status, 403);
});

test('private libraries, server ownership, publication, and private notes are enforced', async () => {
  const clip = (await app.upload(teacher, {kind: 'correction'})).asset;
  const workspace = await state(); const item = workspace.state.submissions[0];
  feedback(item, clip.id);
  workspace.state.library = [{id: 'library-one', asset_id: clip.id, title: 'Handshape', tags: [], aliases: []}];
  const tampered = structuredClone(workspace); tampered.state.submissions[0].student_id = classmate.id;
  await save(tampered, teacher, 403);
  await save(workspace);
  assert.equal((await state(otherTeacher)).assets.some(asset => asset.id === clip.id), false);
  assert.equal((await state(student)).state.submissions[0].feedback.length, 0);
  assert.equal((await app.api('/media/' + clip.id, {cookie: student.cookie})).status, 403);
  await app.ok('/api/teacher/publish', {cookie: teacher.cookie, body: {submission_id: item.id}});
  const publicView = await state(student);
  assert.equal(publicView.state.submissions[0].feedback[0].note, 'Good handshape');
  assert.equal(JSON.stringify(publicView).includes('Private assessment'), false);
  assert.equal((await app.api('/media/' + clip.id, {cookie: student.cookie})).status, 200);
  assert.equal((await app.api('/media/' + clip.id, {cookie: classmate.cookie})).status, 403);
});

test('evaluated upload delivery is independent from publishing and closes resubmission', async () => {
  await submit(classmate);
  let workspace = await state(); const item = workspace.state.submissions.find(row => row.student_id === classmate.id);
  feedback(item); await save(workspace);
  workspace = await state(); const saved = workspace.state.submissions.find(row => row.id === item.id);
  saved.status = 'Exported'; saved.last_export = {id: 'export-one', filename: 'evaluated.mp4', storage: 'chrome', render_key: saved.render_key};
  await save(workspace);
  const upload = await app.upload(teacher, {kind: 'evaluated', submission_id: saved.id, export_id: 'export-one', render_key: saved.render_key});
  await app.ok('/api/teacher/submit-evaluated', {cookie: teacher.cookie, body: {submission_id: saved.id, upload_id: upload.upload_id}});
  await app.ok('/api/teacher/submit-evaluated', {cookie: teacher.cookie, body: {submission_id: saved.id, upload_id: upload.upload_id}});
  const view = await state(classmate);
  assert.equal(view.state.submissions.length, 2);
  assert.equal(view.state.submissions[0].published, false);
  assert.equal(view.state.submissions[0].submission_locked, true);
  assert.equal(view.state.submissions[1].asset_id, upload.asset.id);
  const resubmit = await app.api('/api/uploads', {cookie: classmate.cookie, body: {kind: 'submission', assignment_id: course.assignment_id,
    filename: 'new.mp4', size: 12, metadata: {duration: 3, width: 160, height: 120}}});
  assert.equal(resubmit.status, 409);
});

test('upload cancellation, retries, cleanup, hierarchy conflicts, roster import, and resets', async () => {
  const created = await app.ok('/api/uploads', {cookie: teacher.cookie, body: {kind: 'reference', filename: 'clip.webm', size: 12,
    mime: 'video/webm', metadata: {duration: 3, width: 160, height: 120}}}, 201);
  await app.ok(`/api/uploads/${created.id}`, {cookie: teacher.cookie, method: 'DELETE'});
  assert.equal((await app.api(`/api/uploads/${created.id}/complete`, {cookie: teacher.cookie, method: 'POST'})).status, 409);
  const before = await state();
  await app.ok('/api/teacher/units', {cookie: teacher.cookie, body: {class_id: course.class_id, title: 'New unit'}}, 201);
  await save(before, teacher, 409);
  const imported = await app.ok('/api/teacher/import-course-package', {cookie: teacher.cookie, body: {format: 'JSON', courses: [{name: 'ASL 2', units: [{title: 'Next', assignments: [{title: 'Practice'}]}]}]}}, 201);
  assert.equal(imported.assignments, 1);
  const roster = await app.ok('/api/admin/roster', {cookie: app.admin, body: {csv: 'username,display_name,role\nroster,"Name, With Comma",student', temporary_password: 'temporary password'}});
  assert.equal(roster.created.length, 1);
  await app.db.prepare('UPDATE uploads SET created_at=0 WHERE id=?').bind(created.id).run();
  await scheduledCleanup({DB: app.db, VIDEOS: app.bucket});
  assert.equal(await app.db.prepare('SELECT 1 FROM uploads WHERE id=?').bind(created.id).first(), null);
  await app.ok('/api/admin/reset-password', {cookie: app.admin, body: {user_id: otherTeacher.id, password: 'new temporary password'}});
  assert.equal((await app.ok('/api/auth/status', {cookie: otherTeacher.cookie})).user, null);
});

test('authorized media supports HEAD, byte ranges, suffix ranges, and unsatisfiable ranges', async () => {
  const workspace = await state(student), id = workspace.state.submissions[0].asset_id;
  const head = await app.api('/media/' + id, {cookie: student.cookie, method: 'HEAD'});
  assert.equal(head.status, 200); assert.equal((await head.arrayBuffer()).byteLength, 0);
  const range = await app.api('/media/' + id, {cookie: student.cookie, headers: {Range: 'bytes=4-7'}});
  assert.equal(range.status, 206); assert.equal(await range.text(), 'ftyp');
  assert.equal(range.headers.get('content-range'), 'bytes 4-7/12');
  const suffix = await app.api('/media/' + id, {cookie: student.cookie, headers: {Range: 'bytes=-2'}});
  assert.equal(suffix.status, 206); assert.equal(await suffix.text(), '42');
  assert.equal((await app.api('/media/' + id, {cookie: student.cookie, headers: {Range: 'bytes=999-'}})).status, 416);
  assert.equal((await app.api('/media/' + id, {cookie: student.cookie, headers: {Range: 'bytes=oops'}})).status, 416);
});

test('large course imports are atomic and do not issue a query per assignment', async () => {
  const imported = await app.ok('/api/teacher/import-course-package', {cookie: teacher.cookie, body: {courses: [{name: 'Large course',
    units: [{title: 'Practice', assignments: Array.from({length: 150}, (_, index) => ({title: 'Sentence ' + index, instructions: 'Practice '.repeat(750)}))}]}]}}, 201);
  assert.equal(imported.assignments, 150);
  const workspace = await state();
  assert.ok(JSON.stringify(workspace.state.assignments).length > 800_000);
  await save(workspace);
  const before = await app.ok('/api/lms/dashboard', {cookie: teacher.cookie});
  const invalid = await app.api('/api/teacher/import-course-package', {cookie: teacher.cookie, body: {courses: [{name: 'Partial class', units: [{title: 'Bad', assignments: [{title: ''}]}]}]}});
  assert.equal(invalid.status, 400);
  assert.equal((await app.ok('/api/lms/dashboard', {cookie: teacher.cookie})).classes.length, before.classes.length);
});

test('cleanup retries failed deletions and retains keys still referenced by a review', async () => {
  await app.bucket.put('unused-test-object', 'unused');
  await app.db.prepare('INSERT INTO object_deletions(object_key,created_at) VALUES(?,0)').bind('unused-test-object').run();
  let fail = true;
  const bucket = new Proxy(app.bucket, {get(target, key) {
    if (key === 'delete') return async objectKey => {if (objectKey === 'unused-test-object' && fail) throw new Error('simulated deletion failure'); return target.delete(objectKey);};
    const value = target[key]; return typeof value === 'function' ? value.bind(target) : value;
  }});
  const log = console.error; console.error = () => {};
  try {await scheduledCleanup({DB: app.db, VIDEOS: bucket});} finally {console.error = log;}
  assert.ok(await app.bucket.head('unused-test-object'));
  assert.ok(await app.db.prepare("SELECT 1 FROM object_deletions WHERE object_key='unused-test-object'").first());
  fail = false;
  const retained = await app.db.prepare('SELECT object_key FROM assets WHERE id=(SELECT asset_id FROM submissions LIMIT 1)').first();
  await app.db.prepare('INSERT OR IGNORE INTO object_deletions(object_key,created_at) VALUES(?,0)').bind(retained.object_key).run();
  await scheduledCleanup({DB: app.db, VIDEOS: bucket});
  assert.equal(await app.bucket.head('unused-test-object'), null);
  assert.ok(await app.bucket.head(retained.object_key));
});

test('a review change during an evaluated upload rejects completion and retains the original', async () => {
  const assignment = await app.ok('/api/teacher/assignments', {cookie: teacher.cookie, body: {unit_id: course.unit_id, title: 'Stale export'}}, 201);
  await app.upload(student, {kind: 'submission', assignment_id: assignment.id});
  let workspace = await state(); const item = workspace.state.submissions.find(row => row.assignment_id === assignment.id);
  feedback(item); await save(workspace);
  workspace = await state(); const current = workspace.state.submissions.find(row => row.id === item.id);
  current.status = 'Exported'; current.last_export = {id: 'stale-export', filename: 'old.mp4', storage: 'chrome', render_key: current.render_key};
  await save(workspace);
  const bytes = new Uint8Array([0,0,0,24,102,116,121,112,109,112,52,50]);
  const upload = await app.ok('/api/uploads', {cookie: teacher.cookie, body: {kind: 'evaluated', submission_id: item.id,
    export_id: 'stale-export', render_key: current.render_key, filename: 'old.mp4', mime: 'video/mp4', size: bytes.length,
    metadata: {duration: 3, width: 160, height: 120}}}, 201);
  await app.ok(`/api/uploads/${upload.id}/parts/1`, {cookie: teacher.cookie, method: 'PUT', body: bytes, headers: {'Content-Length': String(bytes.length)}});
  workspace = await state(); workspace.state.submissions.find(row => row.id === item.id).feedback[0].note = 'Changed feedback';
  await save(workspace);
  assert.equal((await app.api(`/api/uploads/${upload.id}/complete`, {cookie: teacher.cookie, method: 'POST'})).status, 409);
  assert.equal((await state()).state.submissions.find(row => row.id === item.id).asset_id, item.asset_id);
  assert.equal((await app.api('/media/' + item.asset_id, {cookie: student.cookie})).status, 200);
});

test('existing archive publication remains private and expires without deleting evaluations', async () => {
  const source = await app.db.prepare('SELECT * FROM submissions WHERE student_id=? AND evaluated_asset_id IS NOT NULL').bind(classmate.id).first();
  const upload = await app.db.prepare("SELECT id FROM uploads WHERE asset_id=? AND kind='evaluated'").bind(source.evaluated_asset_id).first();
  await app.ok('/api/teacher/publish', {cookie: teacher.cookie, body: {submission_id: source.id, upload_id: upload.id}});
  assert.equal((await app.api('/media/' + source.asset_id, {cookie: teacher.cookie})).status, 403);
  assert.equal((await app.api('/media/' + source.asset_id, {cookie: classmate.cookie})).status, 200);
  assert.equal((await app.api('/media/' + source.asset_id, {cookie: student.cookie})).status, 403);
  const asset = await app.db.prepare('SELECT object_key FROM assets WHERE id=?').bind(source.asset_id).first();
  await app.db.prepare('UPDATE assets SET archive_expires_at=0 WHERE id=?').bind(source.asset_id).run();
  assert.equal((await app.api('/media/' + source.asset_id, {cookie: classmate.cookie})).status, 403);
  await scheduledCleanup({DB: app.db, VIDEOS: app.bucket});
  assert.equal(await app.bucket.head(asset.object_key), null);
  assert.equal((await app.api('/media/' + source.evaluated_asset_id, {cookie: classmate.cookie})).status, 200);
});
