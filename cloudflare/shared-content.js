// Shared authored content routes (legacy teaching-library API kept only as
// canonical-record boundary without video-feedback.js or quiz question storage).
import {mediaReferenceSet, referenceUpdateParams} from './media-references.js';
import {validateLibraryDescription} from './library-description.js';
import {defaultAssessment, validateAssessment} from '../shared/classes-data/instructional-content.js';
import {
  projectAnnotationForStudent,
  projectCommentForStudent,
  validateAnnotation,
  validateAnnotationTarget,
  validateComment
} from '../shared/classes-data/studio-records.js';

const st = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);
const first = (env, sql, ...args) => st(env, sql, ...args).first();
const all = async (env, sql, ...args) => (await st(env, sql, ...args).all()).results;

export class SharedContentError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
    this.code = status === 409 ? 'CONTENT_CHANGED' : 'INVALID_CONTENT';
  }
}

const fail = (message, status = 400) => {
  throw new SharedContentError(message, status);
};
const json = (body, status = 200) => Response.json(body, {status, headers: {'Cache-Control': 'private, no-store'}});
const id = () => crypto.randomUUID();
const parse = value => JSON.parse(value || '{}');

export const assignmentDefaults = () => ({
  extra_time_seconds: null,
  max_attempts: 1,
  continuous_recording_only: false,
  text_response_required: false,
  video_response_required: true,
  target: ''
});

function validateAuthoredRecords(rawComments, rawAnnotations) {
  const comments = [];
  const seenComments = new Set();
  if (rawComments !== undefined && rawComments !== null) {
    if (!Array.isArray(rawComments) || rawComments.length > 500) fail('Invalid authored comments.');
    for (const item of rawComments) {
      let validated;
      try {
        validated = validateComment(item, {allowedPurposes: ['instruction']});
      } catch (error) {
        fail(error.message);
      }
      if (seenComments.has(validated.id)) fail('Duplicate comment ID.');
      seenComments.add(validated.id);
      comments.push(validated);
    }
  }
  const annotations = [];
  const seenAnnotations = new Set();
  if (rawAnnotations !== undefined && rawAnnotations !== null) {
    if (!Array.isArray(rawAnnotations) || rawAnnotations.length > 500) fail('Invalid authored annotations.');
    for (const item of rawAnnotations) {
      let validated;
      try {
        validated = validateAnnotation(item, {allowedPurposes: ['timedInstruction']});
        validateAnnotationTarget(validated, comments);
      } catch (error) {
        fail(error.message);
      }
      if (seenAnnotations.has(validated.id)) fail('Duplicate annotation ID.');
      seenAnnotations.add(validated.id);
      annotations.push(validated);
    }
  }
  return {comments, annotations};
}

function projectAuthoredRevision(placement, destination, student, library, revisionId, row) {
  const assignmentContent = destination === 'assignment' && (library?.library_type || placement.reuse_library_type) !== 'unit';
  const storedSettings = parse(row.assignment_settings_json);
  const rawComments = Array.isArray(storedSettings.comments) ? storedSettings.comments : [];
  const rawAnnotations = Array.isArray(storedSettings.annotations) ? storedSettings.annotations : [];
  const comments = student ? rawComments.map(c => projectCommentForStudent(c)).filter(Boolean) : rawComments;
  const annotations = student ? rawAnnotations.map(a => projectAnnotationForStudent(a)).filter(Boolean) : rawAnnotations;
  const content = {
    title: row.title,
    description: parse(row.content_json),
    asset_id: row.video_asset_id,
    comments,
    annotations
  };
  if (destination === 'assignment') {
    content.assessment = assignmentContent && storedSettings.assessment
      ? storedSettings.assessment
      : defaultAssessment('submission');
  }
  return {
    content,
    content_revision_id: revisionId,
    reuse_mode: placement.library_id ? 'link' : 'copy',
    library_id: placement.library_id || placement.reuse_library_id || null,
    source: {
      mode: placement.library_id ? 'link' : 'copy',
      library_id: placement.library_id || placement.reuse_library_id || null,
      revision_id: revisionId
    },
    rich_text_document_id: row.rich_text_document_id,
    quiz_set_id: null
  };
}

export async function resolveAuthoredRevisions(env, placements, destination = 'assignment', student = false, {libraryRows = null} = {}) {
  if (!placements.length) return [];
  const lookup = async (sql, ids) => {
    const unique = [...new Set(ids.filter(Boolean))];
    const result = [];
    for (let i = 0; i < unique.length; i += 100) {
      result.push(...await all(env, sql, JSON.stringify(unique.slice(i, i + 100))));
    }
    return result;
  };
  const libraries = new Map((libraryRows ?? await lookup(
    'SELECT id,current_revision_id,library_type FROM teaching_library_entries WHERE id IN (SELECT value FROM json_each(?))',
    placements.map(p => p.library_id)
  )).map(r => [r.id, r]));
  const selections = placements.map(p => {
    const library = libraries.get(p.library_id);
    const revisionId = p.content_revision_id || (library?.current_revision_id || p.pinned_revision_id);
    if (!revisionId) fail('Authored content is unavailable. Reload and try again.', 409);
    return {placement: p, library, revisionId, destination: typeof destination === 'function' ? destination(p) : destination};
  });
  const revisions = new Map((await lookup(
    'SELECT r.*,d.content_json FROM authored_revisions r JOIN rich_text_documents d ON d.id=r.rich_text_document_id WHERE r.id IN (SELECT value FROM json_each(?))',
    selections.map(p => p.revisionId)
  )).map(r => [r.id, r]));
  for (const p of selections) if (!revisions.has(p.revisionId)) fail('Authored revision not found.', 409);
  return selections.map(({placement, library, revisionId, destination: dest}) =>
    projectAuthoredRevision(placement, dest, student, library, revisionId, revisions.get(revisionId))
  );
}

export async function resolveLibraryEntries(env, entries) {
  const placements = entries.map(entry => ({library_id: entry.id, library_type: entry.library_type}));
  const resolved = await resolveAuthoredRevisions(env, placements, p => p.library_type === 'assignment' ? 'assignment' : 'lesson', false, {libraryRows: entries});
  return entries.map((entry, i) => {
    const result = resolved[i];
    return {
      ...entry,
      ...result,
      title: result.content.title,
      description: result.content.description,
      asset_id: result.content.asset_id,
      comments: result.content.comments || [],
      annotations: result.content.annotations || [],
      assessment: result.content.assessment || null,
      tags: parse(entry.tags_json)
    };
  });
}

export async function resolveAuthoredRevision(env, placement, destination = 'assignment', student = false) {
  const library = placement.library_id
    ? await first(env, 'SELECT current_revision_id,library_type FROM teaching_library_entries WHERE id=?', placement.library_id)
    : null;
  const revisionId = placement.content_revision_id || (library?.current_revision_id || placement.pinned_revision_id);
  if (!revisionId) fail('Authored content is unavailable. Reload and try again.', 409);
  const row = await first(
    env,
    'SELECT r.*,d.content_json FROM authored_revisions r JOIN rich_text_documents d ON d.id=r.rich_text_document_id WHERE r.id=?',
    revisionId
  );
  if (!row) fail('Authored revision not found.', 409);
  return projectAuthoredRevision(placement, destination, student, library, revisionId, row);
}

function requiredText(value, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail('A required field is missing or too long.');
  return value.trim();
}

export async function prepareAuthoredRevision(env, user, input, destination) {
  if (!input || typeof input !== 'object') fail('Content is required.');
  const title = requiredText(input.title);
  const description = validateLibraryDescription(input.description || [], message => new SharedContentError(message));
  const asset = input.asset_id ?? null;
  if (asset !== null && (typeof asset !== 'string' || !asset || asset.length > 100)) fail('Invalid video ID.');
  if (asset && !await first(env, 'SELECT 1 FROM assets WHERE id=? AND owner_id=? AND retention_deleted_at IS NULL AND archive_deleted_at IS NULL', asset, user.id)) {
    fail('Video unavailable to this teacher.', 403);
  }
  const {comments, annotations} = validateAuthoredRecords(input.comments, input.annotations);
  let assessment = null;
  if (destination === 'assignment') {
    try {
      assessment = input.assessment ? validateAssessment(input.assessment) : defaultAssessment('submission');
    } catch (error) {
      fail(error.message);
    }
  }
  const previousDocument = await first(env, 'SELECT id FROM rich_text_documents WHERE owner_id=? AND content_json=? LIMIT 1', user.id, description.json);
  const revision = id();
  const document = previousDocument?.id || id();
  const stamp = Date.now();
  const statements = previousDocument
    ? []
    : [st(env, 'INSERT INTO rich_text_documents(id,owner_id,content_json,created_at) VALUES(?,?,?,?)', document, user.id, description.json, stamp)];
  const storedSettings = {
    ...(assessment ? {assessment} : {}),
    ...(comments.length ? {comments} : {}),
    ...(annotations.length ? {annotations} : {})
  };
  statements.push(st(
    env,
    'INSERT INTO authored_revisions(id,owner_id,title,rich_text_document_id,video_asset_id,assignment_settings_json,quiz_set_id,created_at) VALUES(?,?,?,?,?,?,?,?)',
    revision,
    user.id,
    title,
    document,
    asset,
    JSON.stringify(storedSettings),
    null,
    stamp
  ));
  const refs = await mediaReferenceSet({asset_id: asset}, JSON.parse(description.json), storedSettings);
  return {revision, statements, refs};
}

const touch = (env, user) => st(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id);

export async function sharedContentRoute(req, env, user, path) {
  const libraryRoute = /^\/api\/teaching-library(?:\/([^/]+)(?:\/(impact|edit-impact))?)?$/.exec(path);
  if (!libraryRoute) return null;
  const entryId = libraryRoute[1] ? decodeURIComponent(libraryRoute[1]) : null;
  const current = entryId ? await first(env, 'SELECT * FROM teaching_library_entries WHERE id=? AND owner_id=?', entryId, user.id) : null;
  if (entryId && !current) fail('Library entry unavailable.', 404);
  if (libraryRoute[2] === 'edit-impact' && req.method === 'GET') {
    return json({content_revision_id: current.current_revision_id, assignments: [], conflicts: [], token: JSON.stringify([current.current_revision_id, []])});
  }
  if (libraryRoute[2] === 'impact' && req.method === 'GET') {
    return json({pinned_assignments: 0, deleted_assignments: 0, deleted_lessons: 0});
  }
  if (req.method === 'GET') {
    const entries = entryId ? [current] : await all(env, 'SELECT * FROM teaching_library_entries WHERE owner_id=? ORDER BY updated_at DESC,id', user.id);
    const resolved = (await resolveLibraryEntries(env, entries)).map(entry => ({...entry, revision: entry.content_revision_id, favorite: !!entry.favorite}));
    return json(entryId ? resolved[0] : {entries: resolved});
  }
  if (req.method === 'DELETE') {
    const results = await env.DB.batch([
      st(env, 'DELETE FROM teaching_library_entries WHERE id=? AND owner_id=? AND current_revision_id=?', entryId, user.id, current.current_revision_id),
      touch(env, user)
    ]);
    if (!results[0]?.meta?.changes) fail('The Library content changed. Reload and retry.', 409);
    return json({ok: true, pinned_assignments: 0, deleted_assignments: 0, deleted_lessons: 0});
  }
  if (!['POST', 'PATCH'].includes(req.method)) fail('Unsupported Library action.', 405);
  const body = await req.json();
  const content = body.content;
  if (current && content && (Object.hasOwn(body, 'tags') || Object.hasOwn(body, 'favorite'))) {
    fail('Save tags and favorites separately from authored content.');
  }
  if (entryId && !content) {
    if (Object.keys(body).some(key => !['tags', 'favorite'].includes(key))) {
      fail('Send authored edits in content with content_revision_id.');
    }
    const tags = body.tags === undefined ? parse(current.tags_json) : body.tags;
    if (!Array.isArray(tags) || tags.length > 12 || tags.some(t => typeof t !== 'string' || t.length > 60)) fail('Invalid tags.');
    if (body.favorite !== undefined && typeof body.favorite !== 'boolean') fail('Invalid favorite.');
    await env.DB.batch([
      st(env, 'UPDATE teaching_library_entries SET tags_json=COALESCE(?,tags_json),favorite=COALESCE(?,favorite),updated_at=? WHERE id=? AND owner_id=?', body.tags === undefined ? null : JSON.stringify(tags), body.favorite === undefined ? null : Number(body.favorite), Date.now(), entryId, user.id),
      touch(env, user)
    ]);
    return json({ok: true, content_revision_id: current.current_revision_id});
  }
  const type = current?.library_type || body.library_type;
  if (!['unit', 'assignment'].includes(type)) fail('Choose a Library type.');
  const libraryId = entryId || requiredText(body.id, 100);
  if (!entryId && await first(env, 'SELECT 1 FROM teaching_library_entries WHERE id=? AND owner_id=?', libraryId, user.id)) {
    return json({id: libraryId, reused: true});
  }
  const prepared = await prepareAuthoredRevision(env, user, content, type === 'assignment' ? 'assignment' : 'lesson');
  const statements = [...prepared.statements];
  if (current) {
    if (body.content_revision_id !== current.current_revision_id) fail('The Library content changed. Reload and retry.', 409);
    statements.push(st(env, 'UPDATE teaching_library_entries SET current_revision_id=?,updated_at=?,asset_set_signature=?,asset_set_pending_ids=CASE WHEN asset_set_signature IS NOT ? THEN ? ELSE NULL END WHERE id=? AND owner_id=? AND current_revision_id=?', prepared.revision, Date.now(), ...referenceUpdateParams(prepared.refs), entryId, user.id, body.content_revision_id));
  } else {
    const tags = body.tags || [];
    if (!Array.isArray(tags) || tags.length > 12 || tags.some(t => typeof t !== 'string' || t.length > 60)) fail('Invalid tags.');
    if (body.favorite !== undefined && typeof body.favorite !== 'boolean') fail('Invalid favorite.');
    statements.push(st(env, 'INSERT INTO teaching_library_entries(id,owner_id,library_type,current_revision_id,tags_json,favorite,created_at,updated_at,asset_set_signature,asset_set_pending_ids) VALUES(?,?,?,?,?,?,?,?,?,?)', libraryId, user.id, type, prepared.revision, JSON.stringify(tags), Number(body.favorite || false), Date.now(), Date.now(), prepared.refs.signature, prepared.refs.json));
  }
  statements.push(touch(env, user));
  const results = await env.DB.batch(statements);
  if (current && !results[results.length - 2]?.meta?.changes) fail('The Library content changed. Reload and retry.', 409);
  return json({id: libraryId, ...await resolveAuthoredRevision(env, {library_id: libraryId}, type === 'assignment' ? 'assignment' : 'lesson')}, current ? 200 : 201);
}
