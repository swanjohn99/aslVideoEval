import {reviewFingerprint} from '../web/review-version.js';

const DAY = 86400000;
const MAX_VIDEO = 2 * 1024 ** 3;
const PART_SIZE = 10 * 1024 ** 2;
const uid = () => crypto.randomUUID();
const json = (data, status = 200) => Response.json(data, {status, headers: {'Cache-Control': 'private, no-store'}});
const parse = value => JSON.parse(value || '{}');
const rows = async statement => (await statement.all()).results;
const statement = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);
const first = (env, sql, ...args) => statement(env, sql, ...args).first();
const run = (env, sql, ...args) => statement(env, sql, ...args).run();
const changes = result => result.meta.changes;
export class HttpError extends Error {
  constructor(message, status = 400) {super(message); this.status = status;}
}
function requireRole(user, role) {
  if (user.role !== role) throw new HttpError(`${role === 'teacher' ? 'Teacher' : 'Student'} access is required.`, 403);
}
function text(value, maximum = 200, required = true) {
  if (typeof value !== 'string' || value.length > maximum || (required && !value.trim())) throw new HttpError('A required field is missing or too long.');
  return value.trim();
}
const filename = value => text(value, 255).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '_');
function metadata(value) {
  const result = {};
  for (const key of ['duration', 'width', 'height']) {
    const number = Number(value?.[key]);
    if (!Number.isFinite(number) || number <= 0 || number > (key === 'duration' ? 86400 : 16384)) throw new HttpError('The video has invalid duration or dimensions.');
    result[key] = number;
  }
  return result;
}
function assetView(asset) {
  return {...parse(asset.metadata_json), id: asset.id, name: asset.filename, original: asset.filename,
    filename: asset.filename, kind: asset.kind, size: asset.size, mime: asset.mime};
}
async function teacherState(env, userId) {
  await run(env, 'INSERT OR IGNORE INTO teacher_states(user_id) VALUES(?)', userId);
  return first(env, 'SELECT * FROM teacher_states WHERE user_id=?', userId);
}
async function assignmentFor(env, user, id) {
  const assignment = await first(env, `SELECT a.*,u.class_id,c.teacher_id FROM assignments a
    JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE a.id=?`, id);
  if (!assignment || (user.role === 'teacher' ? assignment.teacher_id !== user.id
    : user.role !== 'student' || !await first(env, 'SELECT 1 FROM enrollments WHERE class_id=? AND student_id=?', assignment.class_id, user.id))) {
    throw new HttpError('You do not have access to this assignment.', 403);
  }
  return assignment;
}
async function teacherSubmission(env, user, id) {
  requireRole(user, 'teacher');
  const submission = await first(env, 'SELECT * FROM submissions WHERE id=?', id);
  if (!submission) throw new HttpError('This submission is no longer available.', 409);
  await assignmentFor(env, user, submission.assignment_id);
  return submission;
}
async function visibleAssets(env, user) {
  if (user.role === 'teacher') return rows(statement(env, `SELECT DISTINCT v.* FROM assets v WHERE
    (v.owner_id=? AND v.archive_expires_at IS NULL AND v.kind IN ('correction','reference','evaluated')) OR
    EXISTS(SELECT 1 FROM submissions s JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id
      JOIN classes c ON c.id=u.class_id WHERE c.teacher_id=? AND
      ((s.asset_id=v.id AND s.published=0) OR s.published_asset_id=v.id))`, user.id, user.id));
  requireRole(user, 'student');
  return rows(statement(env, `SELECT DISTINCT v.* FROM assets v JOIN submissions s ON s.asset_id=v.id OR s.published_asset_id=v.id
    JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id JOIN enrollments e ON e.class_id=u.class_id
    WHERE s.student_id=? AND e.student_id=? AND (s.published_asset_id=v.id OR
      (s.asset_id=v.id AND (s.published=0 OR v.archive_expires_at>?)))`, user.id, user.id, Date.now()));
}
function submissionView(row, user, assets) {
  const review = parse(row.review_json);
  const published = !!row.published;
  const base = {id: row.id, assignment_id: row.assignment_id, student_id: row.student_id,
    name: user.role === 'student' ? published ? 'Teacher evaluated' : 'Your upload' : row.student_name,
    asset_id: published ? row.published_asset_id : row.asset_id,
    status: published ? 'Published' : review.status || 'Unreviewed', position: review.position || 0,
    feedback: [], published, submission_locked: published, read_only: published || user.role === 'student',
    render_key: row.render_key, review_version: row.version};
  if (user.role === 'teacher' && !published) return {...review, ...base, feedback: review.feedback || []};
  if (user.role === 'student') {
    const source = assets.get(row.asset_id);
    base.archive_expires_at = source?.archive_expires_at || null;
  }
  return base;
}
async function classTree(env, user) {
  const classes = await rows(user.role === 'teacher'
    ? statement(env, 'SELECT * FROM classes WHERE teacher_id=? ORDER BY name', user.id)
    : statement(env, 'SELECT c.* FROM classes c JOIN enrollments e ON e.class_id=c.id WHERE e.student_id=? ORDER BY c.name', user.id));
  for (const course of classes) {
    delete course.teacher_id;
    course.student_ids = user.role === 'teacher' ? (await rows(statement(env, 'SELECT student_id FROM enrollments WHERE class_id=?', course.id))).map(item => item.student_id) : undefined;
    course.units = await rows(statement(env, 'SELECT * FROM units WHERE class_id=? ORDER BY position,title', course.id));
    for (const unit of course.units) {
      unit.assignments = await rows(statement(env, 'SELECT * FROM assignments WHERE unit_id=? ORDER BY position,title', unit.id));
      if (user.role === 'student') for (const assignment of unit.assignments) {
        const source = await first(env, `SELECT s.*,v.archive_expires_at,v.filename AS original_filename,
          (SELECT filename FROM assets WHERE id=s.published_asset_id) AS evaluated_filename FROM submissions s JOIN assets v ON v.id=s.asset_id
          WHERE s.assignment_id=? AND s.student_id=?`, assignment.id, user.id);
        assignment.submission = source ? {id: source.id, asset_id: source.published ? source.published_asset_id : source.asset_id,
          original_asset_id: source.published ? null : source.asset_id,
          evaluated_asset_id: source.published_asset_id, published: !!source.published, locked: !!source.published,
          status: source.published ? 'Published' : 'Submitted',
          filename: source.published ? source.evaluated_filename : source.original_filename,
          archive_filename: source.published && source.archive_expires_at > Date.now() ? source.original_filename : null,
          archive_asset_id: source.published && source.archive_expires_at > Date.now() ? source.asset_id : null,
          archive_expires_at: source.published && source.archive_expires_at > Date.now() ? source.archive_expires_at : null} : null;
      }
    }
  }
  return classes;
}
export async function dashboard(env, user) {
  const publicUser = {id: user.id, username: user.username, display_name: user.display_name, role: user.role, must_change_password: !!user.must_change_password};
  if (!['teacher', 'student'].includes(user.role)) throw new HttpError('School account access is required.', 403);
  return {user: publicUser, classes: await classTree(env, user),
    ...(user.role === 'teacher' ? {students: await rows(statement(env, "SELECT id,username,display_name FROM users WHERE role='student' ORDER BY display_name"))} : {})};
}
export async function workspace(env, user) {
  const tree = await classTree(env, user);
  const assignments = tree.flatMap(course => course.units.flatMap(unit => unit.assignments.map(({submission, ...assignment}) => assignment)));
  const records = await visibleAssets(env, user);
  const map = new Map(records.map(asset => [asset.id, asset]));
  const saved = user.role === 'teacher' ? await teacherState(env, user.id) : null;
  const sources = await rows(statement(env, `SELECT s.*,usr.display_name AS student_name FROM submissions s
    JOIN users usr ON usr.id=s.student_id JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id
    JOIN classes c ON c.id=u.class_id WHERE ${user.role === 'teacher' ? 'c.teacher_id=?' : 's.student_id=? AND EXISTS(SELECT 1 FROM enrollments e WHERE e.class_id=c.id AND e.student_id=s.student_id)'}`, user.id));
  const submissions = sources.flatMap(source => {
    const active = submissionView(source, user, map);
    const original = map.get(source.asset_id);
    if (user.role !== 'student' || !source.published || !(original?.archive_expires_at > Date.now())) return [active];
    return [active, {...active, id: `${source.id}-archive`, asset_id: source.asset_id, name: 'Archive · your upload',
      status: 'Archived', is_archive: true, archive_expires_at: original.archive_expires_at}];
  });
  return {revision: saved?.revision || 0, state: {assignments, submissions,
    library: saved ? parse(saved.library_json) : [], session: {scale: 1, countdown: 3, gamepad: {}, shortcuts: {},
      assignment_id: assignments[0]?.id || null, submission_id: submissions[0]?.id || null, feedback_id: null,
      ...parse(saved?.session_json), source_folder: ''}}, assets: records.map(assetView),
    capabilities: {cloudflare: true, r2: !!env.VIDEOS, tracking: false, cleanup: false, delete_library: false,
      open_folder: false, ffmpeg: false, ffprobe: false}, r2_hierarchy: true, source_folder: '', output_folder: 'Chrome local storage',
    categories: ['General feedback', 'Handshape', 'Orientation', 'Location', 'Movement', 'Facial marker', 'Grammar', 'Use of space', 'Sentence meaning', 'Fluency'],
    purposes: ['Correction', 'Practice suggestion', 'Question', 'Strength'], not_submitted: []};
}
function validFeedback(review, assets, originalId) {
  if (!Array.isArray(review.feedback) || review.feedback.length > 1000) throw new HttpError('Invalid feedback.');
  if (!['Unreviewed', 'In progress', 'Ready', 'Exported'].includes(review.status)) throw new HttpError('Invalid review status.');
  const duration = assetView(assets.get(originalId)).duration;
  const available = id => {
    const asset = assets.get(id);
    if (!asset || !['correction', 'reference'].includes(asset.kind)) throw new HttpError('A feedback video is unavailable.', 403);
  };
  for (const row of review.feedback) {
    text(row.id); text(row.note || '', 20000, false); text(row.private_note || '', 20000, false);
    if (![row.start, row.end].every(value => Number.isFinite(value) && value >= 0 && value <= duration + .2) || row.end < row.start) throw new HttpError('Invalid feedback timestamps.');
    if (!Array.isArray(row.clips) || row.clips.length > 1) throw new HttpError('A feedback section can contain one video.');
    for (const clip of row.clips) available(clip.asset_id);
  }
  if (review.correction) available(review.correction.asset_id);
}
async function saveWorkspace(env, user, body) {
  requireRole(user, 'teacher');
  const current = await teacherState(env, user.id), state = body.state;
  if (body.revision !== current.revision) throw new HttpError('This workspace changed. Reload before saving or publishing.', 409);
  if (!state || !Array.isArray(state.submissions) || !Array.isArray(state.library) || state.library.length > 5000) throw new HttpError('Invalid review workspace.');
  const records = await visibleAssets(env, user), assets = new Map(records.map(asset => [asset.id, asset]));
  const media = new Map(records.map(asset => [asset.id, assetView(asset)]));
  for (const entry of state.library) {
    text(entry.id); text(entry.title); text(entry.description || '', 20000, false);
    const asset = assets.get(entry.asset_id);
    if (!asset || asset.owner_id !== user.id || !['reference','correction'].includes(asset.kind)) throw new HttpError('A library video is unavailable.', 403);
  }
  const existing = await rows(statement(env, `SELECT s.* FROM submissions s JOIN assignments a ON a.id=s.assignment_id
    JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.teacher_id=?`, user.id));
  const byId = new Map(existing.map(row => [row.id, row]));
  if (state.submissions.length !== existing.length || new Set(state.submissions.map(row => row.id)).size !== existing.length) throw new HttpError('Submissions changed. Reload the assignment.', 409);
  const token = uid(), revision = current.revision + 1;
  const batch = [statement(env, `UPDATE teacher_states SET revision=?,library_json=?,session_json=?,write_token=? WHERE user_id=? AND revision=?`,
    revision, JSON.stringify(state.library), JSON.stringify(state.session || {}), token, user.id, current.revision)];
  for (const review of state.submissions) {
    const source = byId.get(review.id);
    if (!source || review.assignment_id !== source.assignment_id || review.asset_id !== (source.published ? source.published_asset_id : source.asset_id)) throw new HttpError('The submission changed. Reload the assignment.', 409);
    if (source.published) continue;
    validFeedback(review, assets, source.asset_id);
    const renderKey = await reviewFingerprint(review, media, state.library);
    const safe = {status: review.status, feedback: review.feedback, correction: review.correction,
      position: Number.isFinite(review.position) ? review.position : 0, private_note: review.private_note || '',
      last_export: review.last_export, export_count: Number(review.export_count) || 0};
    // A browser can save its local export locator, but cannot publish or replace
    // server-owned identity, ownership, source, or publication fields via /state.
    if (safe.last_export && (safe.last_export.render_key !== renderKey || safe.last_export.storage !== 'chrome')) safe.last_export = null;
    batch.push(statement(env, `UPDATE submissions SET review_json=?,render_key=?,version=version+1 WHERE id=? AND published=0
      AND EXISTS(SELECT 1 FROM teacher_states WHERE user_id=? AND write_token=?)`, JSON.stringify(safe), renderKey, source.id, user.id, token));
  }
  const result = await env.DB.batch(batch);
  if (!changes(result[0])) throw new HttpError('This workspace changed. Reload before saving.', 409);
  return json({revision});
}
async function startUpload(env, user, body) {
  if (!env.VIDEOS) throw new HttpError('The private R2 bucket binding VIDEOS is not configured.', 503);
  const kind = body.kind;
  if (!['submission','correction','reference','evaluated'].includes(kind)) throw new HttpError('Invalid video kind.');
  if (!Number.isSafeInteger(body.size) || body.size < 1 || body.size > MAX_VIDEO) throw new HttpError('Choose a video no larger than 2 GB.');
  const details = metadata(body.metadata), id = uid(), assetId = uid();
  let name = filename(body.filename), assignment = null, source = null;
  if (kind === 'submission') {
    requireRole(user, 'student');
    assignment = await assignmentFor(env, user, body.assignment_id);
    source = await first(env, 'SELECT * FROM submissions WHERE assignment_id=? AND student_id=?', assignment.id, user.id);
    if (source?.published) throw new HttpError('This assignment is closed for submissions.', 409);
    const suffix = name.match(/\.[a-zA-Z0-9]{1,10}$/)?.[0] || '.mp4';
    name = filename(`${user.display_name}_${user.username}`.slice(0, 220) + suffix);
  } else {
    requireRole(user, 'teacher');
    if (kind === 'evaluated') {
      source = await teacherSubmission(env, user, body.submission_id);
      if (source.published) return json({published: true, submission_id: source.id, asset_id: source.published_asset_id});
      assignment = await assignmentFor(env, user, source.assignment_id);
      const saved = parse(source.review_json), last = saved.last_export;
      const feedback = saved.feedback || [];
      const complete = feedback.every(row => row.note?.trim() || row.clips?.length);
      const hasContent = feedback.some(row => row.note?.trim() || row.clips?.length) || saved.correction?.asset_id;
      if (!last || last.id !== body.export_id || last.render_key !== source.render_key || body.render_key !== source.render_key || !name.toLowerCase().endsWith('.mp4') || saved.status !== 'Exported' || !complete || !hasContent) throw new HttpError('Export the current completed review before publishing.', 409);
    }
  }
  const prefix = assignment ? `classes/${assignment.class_id}/units/${assignment.unit_id}/assignments/${assignment.id}/${kind === 'evaluated' ? 'evaluated' : 'submissions'}/${source?.id || user.id}` : `teachers/${user.id}/${kind}`;
  const key = `${prefix}/${id}-${name}`;
  const mime = kind === 'evaluated' ? 'video/mp4' : String(body.mime || 'video/mp4').split(';')[0];
  if (!/^video\/[a-zA-Z0-9.+-]+$/.test(mime)) throw new HttpError('A video file is required.');
  const multipart = await env.VIDEOS.createMultipartUpload(key, {httpMetadata: {contentType: mime}});
  try {
    await run(env, `INSERT INTO uploads(id,owner_id,kind,assignment_id,submission_id,asset_id,object_key,multipart_id,filename,mime,size,metadata_json,render_key,source_asset_id,expected_version,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, user.id, kind, assignment?.id || null, source?.id || null, assetId, key,
    multipart.uploadId, name, mime, body.size, JSON.stringify(details), kind === 'evaluated' ? source.render_key : null,
    source?.asset_id || null, source?.version ?? null, Date.now());
  } catch (error) {await multipart.abort().catch(() => {}); throw error;}
  return json({id, part_size: PART_SIZE}, 201);
}
async function ownedUpload(env, user, id) {
  const upload = await first(env, 'SELECT * FROM uploads WHERE id=? AND owner_id=?', id, user.id);
  if (!upload) throw new HttpError('This upload is unavailable.', 404);
  if (upload.assignment_id) await assignmentFor(env, user, upload.assignment_id);
  if (upload.state === 'aborted') throw new HttpError('This upload was cancelled.', 409);
  return upload;
}
function insertAsset(env, upload) {
  return statement(env, `INSERT OR IGNORE INTO assets(id,owner_id,kind,object_key,filename,mime,size,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
    upload.asset_id, upload.owner_id, upload.kind, upload.object_key, upload.filename, upload.mime, upload.size, upload.metadata_json, Date.now());
}
async function attachStudent(env, user, upload) {
  const assignment = await assignmentFor(env, user, upload.assignment_id);
  await teacherState(env, assignment.teacher_id);
  const key = await reviewFingerprint({id: upload.id, asset_id: upload.asset_id, feedback: []},
    new Map([[upload.asset_id, {...parse(upload.metadata_json), id: upload.asset_id}]]), []);
  const guard = 'EXISTS(SELECT 1 FROM submissions WHERE id=? AND asset_id=?)';
  const batch = [insertAsset(env, upload), statement(env, `INSERT INTO submissions(id,assignment_id,student_id,asset_id,render_key,created_at)
    SELECT ?,?,?,?,?,? WHERE ${upload.submission_id
    ? 'EXISTS(SELECT 1 FROM submissions WHERE id=? AND published=0 AND version=?)'
    : 'NOT EXISTS(SELECT 1 FROM submissions WHERE assignment_id=? AND student_id=?)'}
    ON CONFLICT(assignment_id,student_id) DO UPDATE SET id=excluded.id,asset_id=excluded.asset_id,render_key=excluded.render_key,
      review_json='{}',version=submissions.version+1,published=0,published_asset_id=NULL,publish_id=NULL,created_at=excluded.created_at
      WHERE submissions.published=0 AND submissions.id=? AND submissions.version=?`,
  upload.id, upload.assignment_id, user.id, upload.asset_id, key, Date.now(),
  ...(upload.submission_id ? [upload.submission_id, upload.expected_version] : [upload.assignment_id, user.id]),
  upload.submission_id || '', upload.expected_version ?? -1),
  statement(env, `UPDATE teacher_states SET revision=revision+1 WHERE user_id=? AND changes()=1`, assignment.teacher_id),
  statement(env, `UPDATE uploads SET state='attached' WHERE id=? AND ${guard}`, upload.id, upload.id, upload.asset_id)];
  if (upload.source_asset_id) batch.push(statement(env, `INSERT OR IGNORE INTO object_deletions(object_key,created_at)
    SELECT object_key,? FROM assets WHERE id=? AND ${guard}`, Date.now(), upload.source_asset_id, upload.id, upload.asset_id));
  await env.DB.batch(batch);
  if (!await first(env, 'SELECT 1 FROM submissions WHERE id=? AND asset_id=?', upload.id, upload.asset_id)) throw new HttpError('This submission changed during upload. Reload and retry.', 409);
  return json(await dashboard(env, user), 201);
}
async function uploadRoute(req, env, user, path) {
  if (path === '/api/uploads' && req.method === 'POST') return startUpload(env, user, await req.json());
  const match = path.match(/^\/api\/uploads\/([^/]+)(?:\/(complete|parts\/([0-9]+)))?$/);
  if (!match) return null;
  if (!env.VIDEOS) throw new HttpError('R2 storage is unavailable.', 503);
  const upload = await ownedUpload(env, user, match[1]);
  if (!match[2] && req.method === 'GET') return json({id: upload.id, state: upload.state, kind: upload.kind,
    submission_id: upload.submission_id, render_key: upload.render_key, asset_id: upload.asset_id});
  const multipart = env.VIDEOS.resumeMultipartUpload(upload.object_key, upload.multipart_id);
  if (match[3] && req.method === 'PUT') {
    if (upload.state !== 'pending') throw new HttpError('The upload is already complete.', 409);
    const number = Number(match[3]), count = Math.ceil(upload.size / PART_SIZE);
    if (!Number.isInteger(number) || number < 1 || number > count) throw new HttpError('Invalid upload part.');
    const expected = number === count ? upload.size - (count - 1) * PART_SIZE : PART_SIZE;
    if (Number(req.headers.get('Content-Length')) !== expected) throw new HttpError('The upload part has an incorrect size.');
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength !== expected) throw new HttpError('The upload was interrupted. Retry this part.');
    if (upload.kind === 'evaluated' && number === 1 && new TextDecoder().decode(bytes.slice(4, 8)) !== 'ftyp') throw new HttpError('Publish requires an exported MP4.');
    const part = await multipart.uploadPart(number, bytes);
    await run(env, `INSERT INTO upload_parts(upload_id,part_number,etag,size) VALUES(?,?,?,?)
      ON CONFLICT(upload_id,part_number) DO UPDATE SET etag=excluded.etag,size=excluded.size`, upload.id, number, part.etag, expected);
    return json(part);
  }
  if (match[2] === 'complete' && req.method === 'POST') {
    if (upload.state === 'pending') {
      const parts = await rows(statement(env, 'SELECT part_number AS partNumber,etag,size FROM upload_parts WHERE upload_id=? ORDER BY part_number', upload.id));
      if (parts.length !== Math.ceil(upload.size / PART_SIZE) || parts.reduce((sum, part) => sum + part.size, 0) !== upload.size) throw new HttpError('Some video parts are missing. Retry the upload.');
      // A lost completion response may leave an already-completed R2 upload.
      let object = await env.VIDEOS.head(upload.object_key);
      if (!object) object = await multipart.complete(parts.map(({partNumber, etag}) => ({partNumber, etag})));
      if (object.size !== upload.size) throw new HttpError('R2 could not verify the complete video.');
      await env.DB.batch([insertAsset(env, upload), statement(env, "UPDATE uploads SET state='complete' WHERE id=? AND state='pending'", upload.id)]);
    }
    if (upload.kind === 'submission') return attachStudent(env, user, upload);
    if (upload.kind !== 'evaluated') await run(env, "UPDATE uploads SET state='attached' WHERE id=?", upload.id);
    const asset = await first(env, 'SELECT * FROM assets WHERE id=?', upload.asset_id);
    return json({upload_id: upload.id, asset: assetView(asset)}, 201);
  }
  if (!match[2] && req.method === 'DELETE') {
    // Never delete a committed submission or published evaluation on cancellation.
    if (upload.state === 'pending') {
      await run(env, "UPDATE uploads SET state='aborted' WHERE id=? AND state='pending'", upload.id);
      await multipart.abort().catch(() => {});
    }
    return json({ok: true});
  }
  throw new HttpError('Unsupported upload action.', 405);
}
async function publish(env, user, body) {
  if (!env.VIDEOS) throw new HttpError('R2 storage is unavailable.', 503);
  const source = await teacherSubmission(env, user, body.submission_id);
  if (source.published) return json({published: true, asset_id: source.published_asset_id});
  const upload = await ownedUpload(env, user, body.upload_id);
  if (upload.kind !== 'evaluated' || !['complete','attached'].includes(upload.state) || upload.submission_id !== source.id
    || upload.source_asset_id !== source.asset_id || upload.render_key !== source.render_key) throw new HttpError('The review changed. Export it again before publishing.', 409);
  const teacher = await teacherState(env, user.id);
  const saved = parse(source.review_json);
  const asset = await first(env, 'SELECT * FROM assets WHERE id=?', source.asset_id);
  const evaluation = await env.VIDEOS.head(upload.object_key);
  if (!evaluation || evaluation.size !== upload.size || saved.status !== 'Exported') throw new HttpError('The evaluated upload is not ready.');
  // Unique attempts avoid sharing or prematurely expiring another request's archive.
  const archiveKey = `Archive/${user.id}/${source.student_id}/${source.id}/${uid()}-${asset.filename}`;
  const original = await env.VIDEOS.get(asset.object_key);
  if (!original) throw new HttpError('The original video is unavailable. Publication has not changed.', 409);
  const archived = await env.VIDEOS.put(archiveKey, original.body, {httpMetadata: {contentType: asset.mime}});
  if (archived.size !== asset.size) {
    await env.VIDEOS.delete(archiveKey).catch(() => {});
    throw new HttpError('The original could not be archived safely. Retry publishing.');
  }
  const archivedAt = Date.now(), expires = archivedAt + 7 * DAY;
  const token = uid();
  const publicationGuard = 'EXISTS(SELECT 1 FROM submissions WHERE id=? AND publish_id=?)';
  try {
    const result = await env.DB.batch([
      statement(env, `UPDATE submissions SET published=1,published_asset_id=?,publish_id=?,version=version+1 WHERE id=? AND published=0
        AND asset_id=? AND render_key=? AND version=? AND EXISTS(SELECT 1 FROM teacher_states WHERE user_id=? AND revision=?)`,
      upload.asset_id, token, source.id, source.asset_id, source.render_key, source.version, user.id, teacher.revision),
      statement(env, `UPDATE assets SET object_key=?,archived_at=?,archive_expires_at=? WHERE id=? AND ${publicationGuard}`,
        archiveKey, archivedAt, expires, source.asset_id, source.id, token),
      statement(env, `UPDATE teacher_states SET revision=revision+1 WHERE user_id=? AND ${publicationGuard}`, user.id, source.id, token),
      statement(env, `UPDATE uploads SET state='attached' WHERE id=? AND ${publicationGuard}`, upload.id, source.id, token),
      statement(env, `INSERT OR IGNORE INTO object_deletions(object_key,created_at) SELECT ?,? WHERE ${publicationGuard}`, asset.object_key, Date.now(), source.id, token),
    ]);
    if (!changes(result[0])) {
      await env.VIDEOS.delete(archiveKey);
      const current = await teacherSubmission(env, user, source.id);
      if (current.published) return json({published: true, asset_id: current.published_asset_id});
      throw new HttpError('The review changed during publication. Reload and export again.', 409);
    }
  } catch (error) {
    // Resolve a potentially lost DB response before deleting an archive.
    const committed = await first(env, 'SELECT 1 FROM submissions WHERE id=? AND publish_id=?', source.id, token);
    if (!committed) await env.VIDEOS.delete(archiveKey).catch(() => {});
    throw error;
  }
  try {await env.VIDEOS.delete(asset.object_key); await run(env, 'DELETE FROM object_deletions WHERE object_key=?', asset.object_key);} catch (error) {console.error('Active original deletion queued for retry', error);}
  return json({published: true, asset_id: upload.asset_id, archive_expires_at: expires});
}
export async function serveMedia(req, env, user) {
  if (!env.VIDEOS) throw new HttpError('R2 storage is unavailable.', 503);
  const id = decodeURIComponent(new URL(req.url).pathname.slice('/media/'.length));
  const asset = (await visibleAssets(env, user)).find(item => item.id === id);
  if (!asset || (asset.archive_expires_at && (user.role !== 'student' || asset.archive_expires_at <= Date.now()))) throw new HttpError('This video is unavailable to this account.', 403);
  if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError('Unsupported media action.', 405);
  const object = req.method === 'HEAD' ? await env.VIDEOS.head(asset.object_key)
    : await env.VIDEOS.get(asset.object_key, {range: req.headers});
  if (!object) throw new HttpError('This video is no longer available.', 404);
  const headers = new Headers({'Content-Type': asset.mime, 'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(asset.filename)}`, 'ETag': object.httpEtag,
    'X-Content-Type-Options': 'nosniff'});
  const range = object.range;
  headers.set('Content-Length', String(range?.length ?? object.size));
  if (range) headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
  return new Response(req.method === 'HEAD' ? null : object.body, {status: range ? 206 : 200, headers});
}
export async function handleLms(req, env, user, path) {
  if (path === '/api/lms/dashboard' && req.method === 'GET') return json(await dashboard(env, user));
  if (!['teacher','student'].includes(user.role)) throw new HttpError('Teacher or student access is required.', 403);
  if (path === '/api/state') {
    if (req.method === 'GET') return json(await workspace(env, user));
    if (req.method === 'POST') return saveWorkspace(env, user, await req.json());
  }
  if (path === '/api/health' && req.method === 'GET') return json({ok: !!env.VIDEOS, storage: 'Cloudflare R2'});
  const upload = await uploadRoute(req, env, user, path);
  if (upload) return upload;
  if (path === '/api/teacher/publish' && req.method === 'POST') return publish(env, user, await req.json());
  if (path === '/api/playback-error' && req.method === 'POST') return json({ok: true});
  if (req.method !== 'POST') throw new HttpError('Unknown endpoint.', 404);
  requireRole(user, 'teacher');
  const body = await req.json();
  if (path === '/api/teacher/import-course-package') {
    if (!Array.isArray(body.courses) || !body.courses.length || body.courses.length > 1000) throw new HttpError('Import between 1 and 1,000 classes.');
    const batch = []; let unitCount = 0, assignmentCount = 0;
    for (const course of body.courses) {
      if (!Array.isArray(course.units) || !course.units.length) throw new HttpError('Each class needs at least one unit.');
      const classId = uid();
      batch.push(statement(env, 'INSERT INTO classes(id,name,teacher_id,created_at) VALUES(?,?,?,?)', classId, text(course.name), user.id, Date.now()));
      for (const [position, unit] of course.units.entries()) {
        if (!Array.isArray(unit.assignments) || !unit.assignments.length) throw new HttpError('Each unit needs at least one assignment.');
        const unitId = uid(); unitCount++;
        batch.push(statement(env, 'INSERT INTO units(id,class_id,title,position) VALUES(?,?,?,?)', unitId, classId, text(unit.title), position));
        for (const [assignmentPosition, assignment] of unit.assignments.entries()) {
          assignmentCount++;
          batch.push(statement(env, 'INSERT INTO assignments(id,unit_id,title,instructions,target,position) VALUES(?,?,?,?,?,?)', uid(), unitId,
            text(assignment.title), text(assignment.instructions || '', 10000, false), text(assignment.target || '', 10000, false), assignmentPosition));
        }
      }
    }
    if (unitCount > 10000 || assignmentCount > 10000) throw new HttpError('Import at most 10,000 units and assignments.');
    await teacherState(env, user.id);
    batch.push(statement(env, 'UPDATE teacher_states SET revision=revision+1 WHERE user_id=?', user.id));
    await env.DB.batch(batch);
    return json({classes: body.courses.length, units: unitCount, assignments: assignmentCount, format: String(body.format || 'LMS export')}, 201);
  }
  if (path === '/api/teacher/classes') {
    const id = uid();
    await teacherState(env, user.id);
    await env.DB.batch([statement(env, 'INSERT INTO classes(id,name,teacher_id,created_at) VALUES(?,?,?,?)', id, text(body.name), user.id, Date.now()),
      statement(env, 'UPDATE teacher_states SET revision=revision+1 WHERE user_id=?', user.id)]);
    return json({id}, 201);
  }
  if (path === '/api/teacher/units') {
    if (!await first(env, 'SELECT 1 FROM classes WHERE id=? AND teacher_id=?', body.class_id, user.id)) throw new HttpError('This class is unavailable.', 403);
    const id = uid();
    await run(env, 'INSERT INTO units(id,class_id,title,position) SELECT ?,?,?,COALESCE(MAX(position),-1)+1 FROM units WHERE class_id=?', id, body.class_id, text(body.title), body.class_id);
    return json({id}, 201);
  }
  if (path === '/api/teacher/assignments') {
    const unit = await first(env, 'SELECT u.* FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=? AND c.teacher_id=?', body.unit_id, user.id);
    if (!unit) throw new HttpError('This unit is unavailable.', 403);
    const id = uid();
    await env.DB.batch([statement(env, `INSERT INTO assignments(id,unit_id,title,instructions,target,position)
      SELECT ?,?,?,?,?,COALESCE(MAX(position),-1)+1 FROM assignments WHERE unit_id=?`, id, unit.id, text(body.title), text(body.instructions || '', 10000, false), text(body.target || '', 10000, false), unit.id),
    statement(env, 'UPDATE teacher_states SET revision=revision+1 WHERE user_id=?', user.id)]);
    return json({id}, 201);
  }
  if (path === '/api/teacher/enroll') {
    if (!await first(env, 'SELECT 1 FROM classes WHERE id=? AND teacher_id=?', body.class_id, user.id)) throw new HttpError('This class is unavailable.', 403);
    if (!Array.isArray(body.student_ids) || body.student_ids.length > 500) throw new HttpError('Invalid student roster.');
    const students = new Set((await rows(statement(env, "SELECT id FROM users WHERE role='student'"))).map(row => row.id));
    if (body.student_ids.some(id => !students.has(id))) throw new HttpError('The roster contains an unavailable student.');
    await env.DB.batch([statement(env, 'DELETE FROM enrollments WHERE class_id=?', body.class_id),
      ...[...new Set(body.student_ids)].map(id => statement(env, 'INSERT INTO enrollments(class_id,student_id) VALUES(?,?)', body.class_id, id))]);
    return json({ok: true});
  }
  if (path === '/api/trim') {
    const original = await first(env, "SELECT * FROM assets WHERE id=? AND owner_id=? AND kind IN ('correction','reference')", body.asset_id, user.id);
    if (!original) throw new HttpError('This recording is unavailable.', 403);
    const details = parse(original.metadata_json);
    if (![body.start, body.end].every(value => Number.isFinite(value) && value >= 0) || body.end <= body.start || body.end > details.duration + .1) throw new HttpError('Invalid trim range.');
    const id = uid(), trimmed = {...details, trim_start: body.start, trim_end: body.end};
    await run(env, `INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
      id, user.id, original.kind, original.object_key, original.filename, original.mime, original.size, JSON.stringify(trimmed), Date.now());
    return json({asset: assetView({...original, id, metadata_json: JSON.stringify(trimmed)})});
  }
  throw new HttpError('This action is unavailable in the Cloudflare studio.', 404);
}
export async function scheduledCleanup(env) {
  if (!env.DB || !env.VIDEOS) return;
  const now = Date.now();
  const expired = await rows(statement(env, 'SELECT id,object_key FROM assets WHERE archive_expires_at<=? AND archive_deleted_at IS NULL ORDER BY archive_expires_at LIMIT 100', now));
  for (const asset of expired) {
    try {await env.VIDEOS.delete(asset.object_key); await run(env, 'UPDATE assets SET archive_deleted_at=? WHERE id=?', now, asset.id);}
    catch (error) {console.error('Archive deletion will retry', error);}
  }
  const deletions = await rows(statement(env, 'SELECT object_key FROM object_deletions LIMIT 100'));
  for (const entry of deletions) {
    try {await env.VIDEOS.delete(entry.object_key); await run(env, 'DELETE FROM object_deletions WHERE object_key=?', entry.object_key);} catch (error) {console.error('Object deletion will retry', error);}
  }
  const stale = await rows(statement(env, "SELECT * FROM uploads WHERE state IN ('pending','complete','aborted') AND created_at<? LIMIT 100", now - DAY));
  for (const upload of stale) {
    try {
      // Never remove an object already referenced by an active or published submission.
      const used = await first(env, 'SELECT 1 FROM submissions WHERE asset_id=? OR published_asset_id=?', upload.asset_id, upload.asset_id);
      if (!used) {
        if (upload.state === 'pending') await env.VIDEOS.resumeMultipartUpload(upload.object_key, upload.multipart_id).abort().catch(() => {});
        await env.VIDEOS.delete(upload.object_key);
        await run(env, 'DELETE FROM assets WHERE id=?', upload.asset_id);
      }
      await run(env, 'DELETE FROM upload_parts WHERE upload_id=?', upload.id);
      await run(env, 'DELETE FROM uploads WHERE id=?', upload.id);
    } catch (error) {console.error('Upload cleanup will retry', error);}
  }
  await run(env, 'DELETE FROM sessions WHERE expires_at<?', now);
}
