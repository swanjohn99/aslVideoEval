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
function requestedView(req) {
  const view = new URL(req.url).searchParams.get('view');
  if (!['teaching', 'participating'].includes(view)) throw new HttpError('Choose a teaching or participating view.');
  return view;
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
function jsonInserts(env, table, records) {
  if (!records.length) return [];
  const columns = Object.keys(records[0]), batches = [];
  let chunk = [], size = 2;
  for (const record of records) {
    const length = new TextEncoder().encode(JSON.stringify(record)).length + 1;
    if (size + length > 1_000_000 && chunk.length) {batches.push(chunk); chunk = []; size = 2;}
    chunk.push(record); size += length;
  }
  if (chunk.length) batches.push(chunk);
  return batches.map(batch => statement(env, `INSERT INTO ${table}(${columns.join(',')}) SELECT
    ${columns.map(column => `json_extract(value,'$.${column}')`).join(',')} FROM json_each(?)`, JSON.stringify(batch)));
}
async function teacherState(env, userId) {
  await run(env, 'INSERT OR IGNORE INTO workspace_states(user_id) VALUES(?)', userId);
  return first(env, 'SELECT * FROM workspace_states WHERE user_id=?', userId);
}
async function assignmentFor(env, user, id, access = 'either') {
  const assignment = await first(env, `SELECT a.*,u.class_id,u.id AS unit_id,c.owner_id FROM assignments a
    JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE a.id=?`, id);
  const owner = assignment?.owner_id === user.id;
  const member = assignment && !!await first(env, 'SELECT 1 FROM class_memberships WHERE class_id=? AND user_id=?', assignment.class_id, user.id);
  if (!assignment || (access === 'owner' ? !owner : access === 'member' ? !member : !owner && !member)) {
    throw new HttpError('You do not have access to this assignment.', 403);
  }
  return assignment;
}
async function teacherSubmission(env, user, id) {
  const submission = await first(env, 'SELECT * FROM submissions WHERE id=?', id);
  if (!submission) throw new HttpError('This submission is no longer available.', 409);
  await assignmentFor(env, user, submission.assignment_id, 'owner');
  return submission;
}
async function visibleAssets(env, user, view = 'all') {
  if (view === 'teaching') return rows(statement(env, `SELECT DISTINCT v.* FROM assets v WHERE
    (v.owner_id=? AND v.archive_expires_at IS NULL AND v.kind IN ('correction','reference','evaluated')) OR
    EXISTS(SELECT 1 FROM submissions s JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id
      JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND
      ((s.asset_id=v.id AND (s.published=0 OR s.published_asset_id IS NULL)) OR s.evaluated_asset_id=v.id OR s.published_asset_id=v.id))`, user.id, user.id));
  if (view === 'all') {
    const teaching = await visibleAssets(env, user, 'teaching'), participating = await visibleAssets(env, user, 'participating');
    return [...new Map([...teaching, ...participating].map(asset => [asset.id, asset])).values()];
  }
  const submissions = await rows(statement(env, `SELECT s.* FROM submissions s JOIN assignments a ON a.id=s.assignment_id
    JOIN units u ON u.id=a.unit_id JOIN class_memberships m ON m.class_id=u.class_id WHERE s.participant_id=? AND m.user_id=?`, user.id, user.id));
  const ids = new Set();
  for (const source of submissions) {
    ids.add(source.asset_id);
    if (source.evaluated_asset_id) ids.add(source.evaluated_asset_id);
    if (source.published_asset_id) ids.add(source.published_asset_id);
    if (source.published) {
      const review = parse(source.review_json);
      for (const row of review.feedback || []) for (const clip of row.clips || []) ids.add(clip.asset_id);
      if (review.correction) ids.add(review.correction.asset_id);
    }
  }
  return rows(statement(env, `SELECT * FROM assets WHERE id IN (SELECT value FROM json_each(?))
    AND (archive_expires_at IS NULL OR archive_expires_at>?) AND archive_deleted_at IS NULL`, JSON.stringify([...ids]), Date.now()));
}
function publicCorrection(clip) {
  if (!clip) return undefined;
  return Object.fromEntries(['id','asset_id','library_id','title','subtitle','note'].filter(key => clip[key] !== undefined).map(key => [key, clip[key]]));
}
function publicFeedback(review) {
  return (review.feedback || []).map(row => ({...Object.fromEntries(['id','start','end','note','category','purpose']
    .filter(key => row[key] !== undefined).map(key => [key, row[key]])), clips: (row.clips || []).map(publicCorrection)}));
}
function submissionView(row, view) {
  const review = parse(row.review_json), published = !!row.published;
  const rendered = published && !!row.published_asset_id;
  const base = {id: row.id, assignment_id: row.assignment_id, student_id: row.participant_id,
    name: view === 'participating' ? rendered ? 'Class feedback' : 'Your upload' : row.participant_name,
    asset_id: rendered ? row.published_asset_id : row.asset_id,
    status: published ? 'Published' : review.status || 'Unreviewed', position: review.position || 0,
    feedback: [], published, submission_locked: !!row.submission_locked, read_only: published || view === 'participating',
    evaluated_asset_id: row.evaluated_asset_id, render_key: row.render_key, review_version: row.version};
  if (view === 'teaching' && !published) return {...review, ...base, feedback: review.feedback || []};
  if (published && !rendered) {
    base.feedback = publicFeedback(review);
    if (review.correction) base.correction = publicCorrection(review.correction);
  }
  return base;
}
async function classTree(env, user, view) {
  const classes = await rows(view === 'teaching'
    ? statement(env, 'SELECT * FROM classes WHERE owner_id=? ORDER BY name', user.id)
    : statement(env, 'SELECT c.* FROM classes c JOIN class_memberships m ON m.class_id=c.id WHERE m.user_id=? ORDER BY c.name', user.id));
  const classIds = JSON.stringify(classes.map(course => course.id));
  const units = await rows(statement(env, 'SELECT * FROM units WHERE class_id IN (SELECT value FROM json_each(?)) ORDER BY position,title', classIds));
  const assignments = await rows(statement(env, `SELECT * FROM assignments WHERE unit_id IN (SELECT value FROM json_each(?)) ORDER BY position,title`, JSON.stringify(units.map(unit => unit.id))));
  const memberships = view === 'teaching' ? await rows(statement(env, `SELECT m.*,u.display_name FROM class_memberships m
    LEFT JOIN users u ON u.id=m.user_id WHERE m.class_id IN (SELECT value FROM json_each(?)) ORDER BY m.email`, classIds)) : [];
  const submissions = view === 'participating' ? await rows(statement(env, `SELECT s.*,v.archive_expires_at,v.filename AS original_filename,
    ev.filename AS evaluated_filename FROM submissions s JOIN assets v ON v.id=s.asset_id
    LEFT JOIN assets ev ON ev.id=COALESCE(s.evaluated_asset_id,s.published_asset_id) WHERE s.participant_id=?`, user.id)) : [];
  const byAssignment = new Map(submissions.map(source => [source.assignment_id, source]));
  for (const course of classes) {
    delete course.owner_id;
    course.relationship = view;
    if (view === 'teaching') course.members = memberships.filter(row => row.class_id === course.id).map(row => ({
      id: row.id, email: row.email, user_id: row.user_id, display_name: row.display_name, status: row.user_id ? 'active' : 'pending',
    }));
    course.units = units.filter(unit => unit.class_id === course.id).map(unit => ({...unit,
      assignments: assignments.filter(assignment => assignment.unit_id === unit.id).map(assignment => {
        if (view !== 'participating') return assignment;
        const source = byAssignment.get(assignment.id), archived = source?.published_asset_id && source.archive_expires_at > Date.now();
        return {...assignment, submission: source ? {id: source.id, asset_id: source.published_asset_id || source.asset_id,
          original_asset_id: source.published_asset_id ? null : source.asset_id,
          evaluated_asset_id: source.evaluated_asset_id || source.published_asset_id,
          published: !!source.published, locked: !!source.submission_locked,
          status: source.published ? 'Published' : 'Submitted', filename: source.published_asset_id ? source.evaluated_filename : source.original_filename,
          archive_filename: archived ? source.original_filename : null, archive_asset_id: archived ? source.asset_id : null,
          archive_expires_at: archived ? source.archive_expires_at : null} : null};
      })}));
  }
  return classes;
}
export async function dashboard(env, user) {
  return {user: {id: user.id, email: user.email, display_name: user.display_name},
    classes_teaching: await classTree(env, user, 'teaching'), classes_participating: await classTree(env, user, 'participating')};
}
export async function workspace(env, user, view) {
  const tree = await classTree(env, user, view);
  const assignments = tree.flatMap(course => course.units.flatMap(unit => unit.assignments.map(({submission, ...assignment}) => assignment)));
  const records = await visibleAssets(env, user, view);
  const map = new Map(records.map(asset => [asset.id, asset]));
  const saved = view === 'teaching' ? await teacherState(env, user.id) : null;
  const sources = await rows(statement(env, `SELECT s.*,usr.display_name AS participant_name FROM submissions s
    JOIN users usr ON usr.id=s.participant_id JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id
    JOIN classes c ON c.id=u.class_id WHERE ${view === 'teaching' ? 'c.owner_id=?' : 's.participant_id=? AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=s.participant_id)'}`, user.id));
  const submissions = sources.flatMap(source => {
    const active = submissionView(source, view);
    const evaluated = source.evaluated_asset_id && !source.published_asset_id && view === 'participating'
      ? [{...active, id: `${source.id}-evaluated`, asset_id: source.evaluated_asset_id, name: 'Class feedback', status: 'Evaluation complete', feedback: [], correction: undefined}] : [];
    const original = map.get(source.asset_id);
    if (view !== 'participating' || !source.published_asset_id || !(original?.archive_expires_at > Date.now())) return [active, ...evaluated];
    return [active, {...active, id: `${source.id}-archive`, asset_id: source.asset_id, name: 'Archive · your upload',
      status: 'Archived', feedback: publicFeedback(parse(source.review_json)), correction: publicCorrection(parse(source.review_json).correction), is_archive: true, archive_expires_at: original.archive_expires_at}];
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
  const current = await teacherState(env, user.id), state = body.state;
  if (body.revision !== current.revision) throw new HttpError('This workspace changed. Reload before saving or publishing.', 409);
  if (!state || !Array.isArray(state.submissions) || !Array.isArray(state.library) || state.library.length > 5000) throw new HttpError('Invalid review workspace.');
  // Assignment instructions are read-only here and do not enter a D1 review row.
  const savedPayload = JSON.stringify({library: state.library, session: state.session, submissions: state.submissions});
  if (new TextEncoder().encode(savedPayload).length > 800_000) throw new HttpError('This review workspace is too large.');
  const allowedAssignments = (await classTree(env, user, 'teaching')).flatMap(course => course.units.flatMap(unit => unit.assignments.map(row => row.id)));
  if (!Array.isArray(state.assignments) || state.assignments.some(row => !allowedAssignments.includes(row.id))) throw new HttpError('You cannot edit another class owner’s assignment.', 403);
  const records = await visibleAssets(env, user, 'teaching'), assets = new Map(records.map(asset => [asset.id, asset]));
  const media = new Map(records.map(asset => [asset.id, assetView(asset)]));
  for (const entry of state.library) {
    text(entry.id); text(entry.title); text(entry.description || '', 20000, false);
    const asset = assets.get(entry.asset_id);
    if (!asset || asset.owner_id !== user.id || !['reference','correction'].includes(asset.kind)) throw new HttpError('A library video is unavailable.', 403);
  }
  const existing = await rows(statement(env, `SELECT s.* FROM submissions s JOIN assignments a ON a.id=s.assignment_id
    JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=?`, user.id));
  const byId = new Map(existing.map(row => [row.id, row]));
  if (state.submissions.length !== existing.length || new Set(state.submissions.map(row => row.id)).size !== existing.length) throw new HttpError('Submissions changed. Reload the assignment.', 409);
  const token = uid(), revision = current.revision + 1;
  const updates = [];
  const batch = [statement(env, `UPDATE workspace_states SET revision=?,library_json=?,session_json=?,write_token=? WHERE user_id=? AND revision=?`,
    revision, JSON.stringify(state.library), JSON.stringify(state.session || {}), token, user.id, current.revision)];
  for (const review of state.submissions) {
    const source = byId.get(review.id);
    if (source && review.student_id !== source.participant_id) throw new HttpError('Submission ownership cannot be changed.', 403);
    if (!source || review.assignment_id !== source.assignment_id || review.asset_id !== (source.published_asset_id || source.asset_id)) throw new HttpError('The submission changed. Reload the assignment.', 409);
    if (source.published) continue;
    validFeedback(review, assets, source.asset_id);
    const renderKey = await reviewFingerprint(review, media, state.library);
    const safe = {status: review.status, feedback: review.feedback, correction: review.correction,
      position: Number.isFinite(review.position) ? review.position : 0, private_note: review.private_note || '',
      last_export: review.last_export, export_count: Number(review.export_count) || 0};
    // A browser can save its local export locator, but cannot publish or replace
    // server-owned identity, ownership, source, or publication fields via /state.
    if (safe.last_export && (safe.last_export.render_key !== renderKey || safe.last_export.storage !== 'chrome')) safe.last_export = null;
    updates.push({id: source.id, review_json: JSON.stringify(safe), render_key: renderKey});
  }
  batch.push(statement(env, `UPDATE submissions SET
    review_json=(SELECT json_extract(value,'$.review_json') FROM json_each(?) WHERE json_extract(value,'$.id')=submissions.id),
    render_key=(SELECT json_extract(value,'$.render_key') FROM json_each(?) WHERE json_extract(value,'$.id')=submissions.id), version=version+1
    WHERE published=0 AND id IN (SELECT json_extract(value,'$.id') FROM json_each(?))
    AND EXISTS(SELECT 1 FROM workspace_states WHERE user_id=? AND write_token=?)`,
    JSON.stringify(updates), JSON.stringify(updates), JSON.stringify(updates), user.id, token));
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
    assignment = await assignmentFor(env, user, body.assignment_id, 'member');
    source = await first(env, 'SELECT * FROM submissions WHERE assignment_id=? AND participant_id=?', assignment.id, user.id);
    if (source?.submission_locked) throw new HttpError('This assignment is closed for submissions.', 409);
    const suffix = name.match(/\.[a-zA-Z0-9]{1,10}$/)?.[0] || '.mp4';
    name = filename(`${user.display_name}_${user.email}`.slice(0, 220) + suffix);
  } else {
    if (kind === 'evaluated') {
      source = await teacherSubmission(env, user, body.submission_id);
      if (source.published) throw new HttpError('This review is already published.', 409);
      assignment = await assignmentFor(env, user, source.assignment_id);
      const saved = parse(source.review_json), last = saved.last_export;
      const feedback = saved.feedback || [];
      const complete = feedback.every(row => row.note?.trim() || row.clips?.length);
      const hasContent = feedback.some(row => row.note?.trim() || row.clips?.length) || saved.correction?.asset_id;
      if (!last || last.id !== body.export_id || last.render_key !== source.render_key || body.render_key !== source.render_key || !name.toLowerCase().endsWith('.mp4') || saved.status !== 'Exported' || !complete || !hasContent) throw new HttpError('Export the current completed review before publishing.', 409);
    }
  }
  const prefix = assignment ? `classes/${assignment.class_id}/units/${assignment.unit_id}/assignments/${assignment.id}/${kind === 'evaluated' ? 'evaluated' : 'submissions'}/${source?.id || user.id}` : `people/${user.id}/${kind}`;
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
  if (upload.assignment_id) await assignmentFor(env, user, upload.assignment_id, upload.kind === 'submission' ? 'member' : 'owner');
  if (upload.state === 'aborted') throw new HttpError('This upload was cancelled.', 409);
  return upload;
}
function insertAsset(env, upload) {
  return statement(env, `INSERT OR IGNORE INTO assets(id,owner_id,kind,object_key,filename,mime,size,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
    upload.asset_id, upload.owner_id, upload.kind, upload.object_key, upload.filename, upload.mime, upload.size, upload.metadata_json, Date.now());
}
async function attachStudent(env, user, upload) {
  if (upload.state === 'attached') return json(await dashboard(env, user), 201);
  const assignment = await assignmentFor(env, user, upload.assignment_id, 'member');
  await teacherState(env, assignment.owner_id);
  const key = await reviewFingerprint({id: upload.id, asset_id: upload.asset_id, feedback: []},
    new Map([[upload.asset_id, {...parse(upload.metadata_json), id: upload.asset_id}]]), []);
  const guard = 'EXISTS(SELECT 1 FROM submissions WHERE id=? AND asset_id=?)';
  const batch = [insertAsset(env, upload), statement(env, `INSERT INTO submissions(id,assignment_id,participant_id,asset_id,render_key,created_at)
    SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM uploads WHERE id=? AND state IN ('complete','attached')) AND ${upload.submission_id
    ? 'EXISTS(SELECT 1 FROM submissions WHERE id=? AND submission_locked=0 AND version=?)'
    : 'NOT EXISTS(SELECT 1 FROM submissions WHERE assignment_id=? AND participant_id=?)'}
    ON CONFLICT(assignment_id,participant_id) DO UPDATE SET id=excluded.id,asset_id=excluded.asset_id,render_key=excluded.render_key,
      review_json='{}',version=submissions.version+1,published=0,published_asset_id=NULL,evaluated_asset_id=NULL,submission_locked=0,publish_id=NULL,created_at=excluded.created_at
      WHERE submissions.submission_locked=0 AND submissions.id=? AND submissions.version=?`,
  upload.id, upload.assignment_id, user.id, upload.asset_id, key, Date.now(), upload.id,
  ...(upload.submission_id ? [upload.submission_id, upload.expected_version] : [upload.assignment_id, user.id]),
  upload.submission_id || '', upload.expected_version ?? -1),
  statement(env, `UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND changes()=1`, assignment.owner_id),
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
    if (upload.kind === 'evaluated' && upload.state !== 'attached') {
      const source = await teacherSubmission(env, user, upload.submission_id);
      if (source.published || source.render_key !== upload.render_key || source.version !== upload.expected_version) {
        throw new HttpError('The review changed during upload. Export it again.', 409);
      }
    }
    if (upload.state === 'pending') {
      const parts = await rows(statement(env, 'SELECT part_number AS partNumber,etag,size FROM upload_parts WHERE upload_id=? ORDER BY part_number', upload.id));
      if (parts.length !== Math.ceil(upload.size / PART_SIZE) || parts.reduce((sum, part) => sum + part.size, 0) !== upload.size) throw new HttpError('Some video parts are missing. Retry the upload.');
      // A lost completion response may leave an already-completed R2 upload.
      let object = await env.VIDEOS.head(upload.object_key);
      if (!object) object = await multipart.complete(parts.map(({partNumber, etag}) => ({partNumber, etag})));
      if (object.size !== upload.size) throw new HttpError('R2 could not verify the complete video.');
      await env.DB.batch([insertAsset(env, upload), statement(env, "UPDATE uploads SET state='complete' WHERE id=? AND state='pending'", upload.id)]);
    }
    const current = await ownedUpload(env, user, upload.id);
    if (!['complete','attached'].includes(current.state)) throw new HttpError('The upload was cancelled.', 409);
    if (upload.kind === 'submission') return attachStudent(env, user, current);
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
async function deliverEvaluation(env, user, body) {
  const source = await teacherSubmission(env, user, body.submission_id);
  const upload = await ownedUpload(env, user, body.upload_id);
  if (source.evaluated_asset_id === upload.asset_id) return json({ok: true, asset_id: upload.asset_id, submission_id: source.id});
  if (source.published || upload.kind !== 'evaluated' || !['complete','attached'].includes(upload.state)
    || upload.submission_id !== source.id || upload.source_asset_id !== source.asset_id || upload.render_key !== source.render_key
    || upload.expected_version !== source.version) throw new HttpError('The review changed. Export it again before delivery.', 409);
  const review = parse(source.review_json);
  const object = await env.VIDEOS.head(upload.object_key);
  if (!object || object.size !== upload.size || review.status !== 'Exported') throw new HttpError('The evaluated upload is not ready.', 409);
  const token = uid();
  const guard = 'EXISTS(SELECT 1 FROM submissions WHERE id=? AND publish_id=?)';
  const result = await env.DB.batch([
    statement(env, `UPDATE submissions SET evaluated_asset_id=?,submission_locked=1,published=0,publish_id=?,version=version+1
      WHERE id=? AND version=? AND published=0`, upload.asset_id, token, source.id, source.version),
    statement(env, `UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND ${guard}`, user.id, source.id, token),
    statement(env, `UPDATE uploads SET state='attached' WHERE id=? AND ${guard}`, upload.id, source.id, token),
  ]);
  if (!changes(result[0])) throw new HttpError('The review changed during delivery. Reload and retry.', 409);
  if (source.evaluated_asset_id) await run(env, `INSERT OR IGNORE INTO object_deletions(object_key,created_at)
    SELECT object_key,? FROM assets WHERE id=?`, Date.now(), source.evaluated_asset_id);
  return json({ok: true, asset_id: upload.asset_id, submission_id: source.id});
}
async function publishFeedback(env, user, source) {
  const review = parse(source.review_json);
  if (!['Ready', 'Exported'].includes(review.status) || !review.feedback?.every(row => row.note?.trim() || row.clips?.length) || !(review.feedback?.some(row => row.note?.trim() || row.clips?.length) || review.correction)) {
    throw new HttpError('Mark the completed review ready before publishing.');
  }
  const result = await env.DB.batch([
    statement(env, `UPDATE submissions SET published=1,version=version+1 WHERE id=? AND version=? AND published=0`, source.id, source.version),
    statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND changes()=1', user.id),
  ]);
  if (!changes(result[0])) throw new HttpError('The review changed. Reload before publishing.', 409);
  return json({published: true});
}
async function publish(env, user, body) {
  if (!env.VIDEOS) throw new HttpError('R2 storage is unavailable.', 503);
  const source = await teacherSubmission(env, user, body.submission_id);
  if (source.published) return json({published: true, asset_id: source.published_asset_id});
  if (!body.upload_id) return publishFeedback(env, user, source);
  const upload = await ownedUpload(env, user, body.upload_id);
  if (upload.kind !== 'evaluated' || !['complete','attached'].includes(upload.state) || upload.submission_id !== source.id
    || upload.source_asset_id !== source.asset_id || upload.render_key !== source.render_key) throw new HttpError('The review changed. Export it again before publishing.', 409);
  const teacher = await teacherState(env, user.id);
  const saved = parse(source.review_json);
  const asset = await first(env, 'SELECT * FROM assets WHERE id=?', source.asset_id);
  const evaluation = await env.VIDEOS.head(upload.object_key);
  if (!evaluation || evaluation.size !== upload.size || saved.status !== 'Exported') throw new HttpError('The evaluated upload is not ready.');
  // Unique attempts avoid sharing or prematurely expiring another request's archive.
  const archiveKey = `Archive/${user.id}/${source.participant_id}/${source.id}/${uid()}-${asset.filename}`;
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
      statement(env, `UPDATE submissions SET published=1,submission_locked=1,published_asset_id=?,evaluated_asset_id=?,publish_id=?,version=version+1 WHERE id=? AND published=0
        AND asset_id=? AND render_key=? AND version=? AND EXISTS(SELECT 1 FROM workspace_states WHERE user_id=? AND revision=?)`,
      upload.asset_id, upload.asset_id, token, source.id, source.asset_id, source.render_key, source.version, user.id, teacher.revision),
      statement(env, `UPDATE assets SET object_key=?,archived_at=?,archive_expires_at=? WHERE id=? AND ${publicationGuard}`,
        archiveKey, archivedAt, expires, source.asset_id, source.id, token),
      statement(env, `UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND ${publicationGuard}`, user.id, source.id, token),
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
  if (!asset || (asset.archive_expires_at && asset.archive_expires_at <= Date.now())) throw new HttpError('This video is unavailable to this account.', 403);
  if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError('Unsupported media action.', 405);
  let range;
  if (req.method === 'GET' && req.headers.has('Range')) {
    const head = await env.VIDEOS.head(asset.object_key);
    if (!head) throw new HttpError('This video is no longer available.', 404);
    const match = req.headers.get('Range').match(/^bytes=(\d*)-(\d*)$/);
    let start, end;
    if (match && (match[1] || match[2])) {
      start = match[1] ? Number(match[1]) : Math.max(0, head.size - Number(match[2]));
      end = match[1] ? (match[2] ? Math.min(Number(match[2]), head.size - 1) : head.size - 1) : head.size - 1;
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= head.size || end < start) {
      return new Response(null, {status: 416, headers: {'Content-Range': `bytes */${head.size}`, 'Cache-Control': 'private, no-store'}});
    }
    range = {offset: start, length: end - start + 1};
  }
  const object = req.method === 'HEAD' ? await env.VIDEOS.head(asset.object_key)
    : await env.VIDEOS.get(asset.object_key, range ? {range} : {});
  if (!object) throw new HttpError('This video is no longer available.', 404);
  const headers = new Headers({'Content-Type': asset.mime, 'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(asset.filename)}`, 'ETag': object.httpEtag,
    'X-Content-Type-Options': 'nosniff'});
  headers.set('Content-Length', String(range?.length ?? object.size));
  if (range) headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
  return new Response(req.method === 'HEAD' ? null : object.body, {status: range ? 206 : 200, headers});
}
export async function handleLms(req, env, user, path) {
  if (path === '/api/lms/dashboard' && req.method === 'GET') return json(await dashboard(env, user));
  if (path === '/api/state') {
    const view = requestedView(req);
    if (req.method === 'GET') return json(await workspace(env, user, view));
    if (req.method === 'POST' && view === 'teaching') return saveWorkspace(env, user, await req.json());
    if (req.method === 'POST') throw new HttpError('Participating workspaces are read-only except for video submissions.', 403);
  }
  if (path === '/api/health' && req.method === 'GET') return json({ok: !!env.VIDEOS, storage: 'Cloudflare R2'});
  const upload = await uploadRoute(req, env, user, path);
  if (upload) return upload;
  if (path === '/api/teacher/submit-evaluated' && req.method === 'POST') return deliverEvaluation(env, user, await req.json());
  if (path === '/api/teacher/publish' && req.method === 'POST') return publish(env, user, await req.json());
  if (path === '/api/playback-error' && req.method === 'POST') return json({ok: true});
  const membership = path.match(/^\/api\/classes\/([^/]+)\/members\/([^/]+)$/);
  if (membership && req.method === 'DELETE') {
    if (!await first(env, 'SELECT 1 FROM classes WHERE id=? AND owner_id=?', membership[1], user.id)) throw new HttpError('This class is unavailable.', 403);
    const result = await run(env, 'DELETE FROM class_memberships WHERE id=? AND class_id=?', decodeURIComponent(membership[2]), membership[1]);
    if (!changes(result)) throw new HttpError('This class member is no longer available.', 404);
    await run(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id);
    return json({ok: true});
  }
  if (req.method !== 'POST') throw new HttpError('Unknown endpoint.', 404);
  const body = await req.json();
  if (path === '/api/classes/import') {
    if (!Array.isArray(body.courses) || !body.courses.length || body.courses.length > 1000) throw new HttpError('Import between 1 and 1,000 classes.');
    const classRows = [], unitRows = [], assignmentRows = []; let unitCount = 0, assignmentCount = 0;
    for (const course of body.courses) {
      if (!Array.isArray(course.units) || !course.units.length) throw new HttpError('Each class needs at least one unit.');
      const classId = uid();
      classRows.push({id: classId, name: text(course.name), owner_id: user.id, created_at: Date.now()});
      for (const [position, unit] of course.units.entries()) {
        if (!Array.isArray(unit.assignments) || !unit.assignments.length) throw new HttpError('Each unit needs at least one assignment.');
        const unitId = uid(); unitCount++;
        unitRows.push({id: unitId, class_id: classId, title: text(unit.title), position});
        for (const [assignmentPosition, assignment] of unit.assignments.entries()) {
          assignmentCount++;
          assignmentRows.push({id: uid(), unit_id: unitId, title: text(assignment.title),
            instructions: text(assignment.instructions || '', 10000, false), target: text(assignment.target || '', 10000, false), position: assignmentPosition});
        }
      }
    }
    if (unitCount > 10000 || assignmentCount > 10000) throw new HttpError('Import at most 10,000 units and assignments.');
    const batch = [...jsonInserts(env, 'classes', classRows), ...jsonInserts(env, 'units', unitRows), ...jsonInserts(env, 'assignments', assignmentRows)];
    if (batch.length > 35) throw new HttpError('Import a smaller course package.');
    await teacherState(env, user.id);
    batch.push(statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id));
    await env.DB.batch(batch);
    return json({classes: body.courses.length, units: unitCount, assignments: assignmentCount, format: String(body.format || 'LMS export')}, 201);
  }
  if (path === '/api/classes') {
    const id = uid();
    await teacherState(env, user.id);
    await env.DB.batch([statement(env, 'INSERT INTO classes(id,name,owner_id,created_at) VALUES(?,?,?,?)', id, text(body.name), user.id, Date.now()),
      statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id)]);
    return json({id}, 201);
  }
  if (path === '/api/units') {
    if (!await first(env, 'SELECT 1 FROM classes WHERE id=? AND owner_id=?', body.class_id, user.id)) throw new HttpError('This class is unavailable.', 403);
    const id = uid();
    await env.DB.batch([statement(env, 'INSERT INTO units(id,class_id,title,position) SELECT ?,?,?,COALESCE(MAX(position),-1)+1 FROM units WHERE class_id=?', id, body.class_id, text(body.title), body.class_id),
      statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id)]);
    return json({id}, 201);
  }
  if (path === '/api/assignments') {
    const unit = await first(env, 'SELECT u.* FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=? AND c.owner_id=?', body.unit_id, user.id);
    if (!unit) throw new HttpError('This unit is unavailable.', 403);
    const id = uid();
    await env.DB.batch([statement(env, `INSERT INTO assignments(id,unit_id,title,instructions,target,position)
      SELECT ?,?,?,?,?,COALESCE(MAX(position),-1)+1 FROM assignments WHERE unit_id=?`, id, unit.id, text(body.title), text(body.instructions || '', 10000, false), text(body.target || '', 10000, false), unit.id),
    statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id)]);
    return json({id}, 201);
  }
  const addMembers = path.match(/^\/api\/classes\/([^/]+)\/members$/);
  if (addMembers) {
    const course = await first(env, 'SELECT * FROM classes WHERE id=? AND owner_id=?', addMembers[1], user.id);
    if (!course) throw new HttpError('This class is unavailable.', 403);
    if (!Array.isArray(body.emails) || !body.emails.length || body.emails.length > 500) throw new HttpError('Add between 1 and 500 email addresses.');
    const normalize = value => {
      const email = String(value || '').trim().toLowerCase();
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(`Invalid email address: ${String(value || '').slice(0, 100)}`);
      return email;
    };
    const emails = [...new Set(body.emails.map(normalize))];
    if (emails.includes(user.email.toLowerCase())) throw new HttpError('The class creator cannot be added as a participant.');
    const records = [];
    for (const email of emails) {
      const account = await first(env, 'SELECT id FROM users WHERE email=? COLLATE NOCASE', email);
      records.push({id: uid(), class_id: course.id, email, user_id: account?.id || null, created_at: Date.now()});
    }
    const batch = records.map(record => statement(env, `INSERT OR IGNORE INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)`,
      record.id, record.class_id, record.email, record.user_id, record.created_at));
    batch.push(statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id));
    await env.DB.batch(batch);
    return json({added: emails.length}, 201);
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
  if (!env.DB) return;
  const now = Date.now();
  await run(env, 'DELETE FROM sessions WHERE expires_at<?', now);
  await run(env, 'DELETE FROM email_tokens WHERE expires_at<?', now);
  await run(env, 'DELETE FROM rate_limits WHERE window_start<?', now - 2 * DAY);
  if (!env.VIDEOS) return;
  const expired = await rows(statement(env, 'SELECT id,object_key FROM assets WHERE archive_expires_at<=? AND archive_deleted_at IS NULL ORDER BY archive_expires_at LIMIT 100', now));
  for (const asset of expired) {
    try {await env.VIDEOS.delete(asset.object_key); await run(env, 'UPDATE assets SET archive_deleted_at=? WHERE id=?', now, asset.id);}
    catch (error) {console.error('Archive deletion will retry', error);}
  }
  const deletions = await rows(statement(env, 'SELECT object_key FROM object_deletions LIMIT 100'));
  for (const entry of deletions) {
    try {
      const retained = await first(env, `SELECT 1 FROM assets v WHERE v.object_key=? AND (
        EXISTS(SELECT 1 FROM submissions s WHERE s.asset_id=v.id OR s.evaluated_asset_id=v.id OR s.published_asset_id=v.id) OR
        EXISTS(SELECT 1 FROM workspace_states t,json_each(t.library_json) j WHERE json_extract(j.value,'$.asset_id')=v.id) OR
        EXISTS(SELECT 1 FROM submissions s,json_tree(s.review_json) j WHERE j.key='asset_id' AND j.value=v.id))`, entry.object_key);
      if (retained) continue;
      await env.VIDEOS.delete(entry.object_key); await run(env, 'DELETE FROM object_deletions WHERE object_key=?', entry.object_key);} catch (error) {console.error('Object deletion will retry', error);}
  }
  const stale = await rows(statement(env, "SELECT * FROM uploads WHERE state IN ('pending','complete','aborted') AND created_at<? LIMIT 100", now - DAY));
  for (const upload of stale) {
    try {
      // Never remove an object already referenced by an active or published submission.
      const used = await first(env, 'SELECT 1 FROM submissions WHERE asset_id=? OR published_asset_id=? OR evaluated_asset_id=?', upload.asset_id, upload.asset_id, upload.asset_id);
      if (!used) {
        if (upload.state === 'pending') await env.VIDEOS.resumeMultipartUpload(upload.object_key, upload.multipart_id).abort().catch(() => {});
        await env.VIDEOS.delete(upload.object_key);
        await run(env, 'DELETE FROM assets WHERE id=?', upload.asset_id);
      }
      await run(env, 'DELETE FROM upload_parts WHERE upload_id=?', upload.id);
      await run(env, 'DELETE FROM uploads WHERE id=?', upload.id);
    } catch (error) {console.error('Upload cleanup will retry', error);}
  }
}
