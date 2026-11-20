import {reviewFingerprint} from '../web/review-version.js';
import {hasRenderableContent, isReviewComplete} from '../web/core.js';
import {handleLifecycleRoute,policyFor} from './lifecycle-routes.js';
import {validateContentManifest,lifecycleSha256} from '../web/lifecycle-contracts.js';
import {reserveStudentDraftWorkflow,registerStudentDraftWorkflow,commitStudentDraftMedia,
  discardStudentDraftWorkflow,projectFinalSubmissionTiles} from './student-submissions.js';
import {reconcileReviewPublications} from './review-lifecycle.js';

const DAY = 86400000;
const MAX_VIDEO = 2 * 1024 ** 3;
const PART_SIZE = 10 * 1024 ** 2;
const THUMBNAIL_SIZES = new Set(['small', 'large']);
const MAX_THUMBNAIL = 512 * 1024;
const thumbnailKey = (id, size) => `thumbnails/${id}/${size}.jpg`;
async function removeThumbnails(env, id) {
  await Promise.all([...THUMBNAIL_SIZES].map(size => env.VIDEOS.delete(thumbnailKey(id, size))));
}
const uid = () => crypto.randomUUID();
const json = (data, status = 200) => Response.json(data, {status, headers: {'Cache-Control': 'private, no-store'}});
const parse = value => JSON.parse(value || '{}');
function youtubeId(value) { let url; try { url = new URL(String(value || '')); } catch { throw new HttpError('Enter a valid YouTube video link.'); } if (!['youtube.com','www.youtube.com','m.youtube.com','youtu.be','www.youtube-nocookie.com'].includes(url.hostname)) throw new HttpError('Enter a valid YouTube video link.'); const id = url.hostname.endsWith('youtu.be') ? url.pathname.split('/').filter(Boolean)[0] : url.pathname === '/watch' ? url.searchParams.get('v') : url.pathname.match(/^\/(?:embed|shorts)\/([^/]+)/)?.[1]; if (!/^[A-Za-z0-9_-]{11}$/.test(id || '')) throw new HttpError('Enter a valid YouTube video link.'); return id; }
const rows = async statement => (await statement.all()).results;
const statement = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);
const first = (env, sql, ...args) => statement(env, sql, ...args).first();
const run = (env, sql, ...args) => statement(env, sql, ...args).run();
const changes = result => result.meta.changes;
const liveAssetReferences = alias => `
  EXISTS(SELECT 1 FROM assignments a WHERE a.video_asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM evaluation_attempts e WHERE e.teacher_asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM submissions s WHERE json_extract(s.timed_playback_json,'$.teacher_asset_id')=${alias}.id) OR
  EXISTS(SELECT 1 FROM unit_feedback_videos f WHERE f.asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM unit_feedback_comments cm WHERE cm.asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM submissions s WHERE s.asset_id=${alias}.id OR s.evaluated_asset_id=${alias}.id OR s.published_asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM assignment_inbox_reviews g WHERE g.asset_id=${alias}.id OR g.evaluated_asset_id=${alias}.id OR g.published_asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM workspace_states t,json_each(t.library_json) j WHERE json_extract(j.value,'$.asset_id')=${alias}.id) OR
  EXISTS(SELECT 1 FROM submissions s,json_tree(s.review_json) j WHERE j.key='asset_id' AND j.value=${alias}.id) OR
  EXISTS(SELECT 1 FROM assignment_inbox_reviews g,json_tree(g.review_json) j WHERE j.key='asset_id' AND j.value=${alias}.id) OR
  EXISTS(SELECT 1 FROM review_media_bindings b WHERE b.asset_id=${alias}.id AND b.readiness='ready') OR
  EXISTS(SELECT 1 FROM media_workflows w WHERE w.asset_id=${alias}.id AND w.status='ready' AND w.expires_at>${Date.now()})`;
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
async function unitFor(env, user, id, ownerOnly = false) {
  const unit = await first(env, `SELECT u.*,c.owner_id,c.name AS class_name FROM units u
    JOIN classes c ON c.id=u.class_id WHERE u.id=?`, id || '');
  if (!unit || (unit.owner_id !== user.id && (ownerOnly || !await first(env,
    'SELECT 1 FROM class_memberships WHERE class_id=? AND user_id=?', unit.class_id, user.id)))) {
    throw new HttpError('This unit is unavailable to this account.', 403);
  }
  return unit;
}
async function feedbackVideoFor(env, user, id, ownerOnly = false) {
  const video = await first(env, `SELECT f.*,a.metadata_json FROM unit_feedback_videos f LEFT JOIN assets a ON a.id=f.asset_id WHERE f.id=?`, id);
  if (!video) throw new HttpError('This feedback video is no longer available.', 404);
  const unit = await unitFor(env, user, video.unit_id, ownerOnly);
  return {...video, owner_id: unit.owner_id};
}
async function unitFeedbackRoute(req, env, user, path) {
  const unitMatch = path.match(/^\/api\/units\/([^/]+)\/feedback$/);
  if (unitMatch && req.method === 'GET') {
    const unit = await unitFor(env, user, unitMatch[1]);
    const videos = await rows(statement(env, `SELECT f.*,a.metadata_json,
      (SELECT COUNT(*) FROM unit_feedback_comments c WHERE c.video_id=f.id) AS comment_count
      FROM unit_feedback_videos f LEFT JOIN assets a ON a.id=f.asset_id WHERE f.unit_id=? ORDER BY f.created_at,f.id`, unit.id));
    return json({unit: {id: unit.id, title: unit.title, class_id: unit.class_id, class_name: unit.class_name},
      can_post_videos: unit.owner_id === user.id,
      videos: videos.map(({metadata_json, ...video}) => ({...video, ...parse(metadata_json)}))});
  }
  const match = path.match(/^\/api\/feedback\/videos\/([^/]+)(?:\/comments(?:\/([^/]+))?)?$/);
  if (unitMatch && req.method === 'POST') {
    const unit = await unitFor(env, user, unitMatch[1], true), body = await req.json();
    const videoId = youtubeId(body.url), title = text(body.title || 'YouTube video', 200), id = uid();
    await run(env, 'INSERT INTO unit_feedback_videos(id,unit_id,youtube_video_id,title,created_at) VALUES(?,?,?,?,?)', id, unit.id, videoId, title, Date.now());
    return json({id}, 201);
  }
  if (!match) return null;
  const video = await feedbackVideoFor(env, user, match[1]);
  const isComments = path.includes('/comments');
  if (!isComments && req.method === 'DELETE') {
    if (video.owner_id !== user.id) throw new HttpError('Only the teacher can remove unit videos.', 403);
    await run(env, 'DELETE FROM unit_feedback_videos WHERE id=?', video.id);
    return json({ok: true});
  }
  if (isComments && !match[2] && req.method === 'GET') {
    const comments = await rows(statement(env, `SELECT c.*,u.display_name AS author_name FROM unit_feedback_comments c
      JOIN users u ON u.id=c.author_id WHERE c.video_id=? ORDER BY c.timestamp,c.created_at,c.id`, video.id));
    return json({comments: comments.map(comment => ({...comment, is_teacher: comment.author_id === video.owner_id,
      can_delete: comment.author_id === user.id || video.owner_id === user.id}))});
  }
  if (isComments && !match[2] && req.method === 'POST') {
    const body = await req.json(), duration = parse(video.metadata_json).duration;
    if (!Number.isFinite(body.timestamp) || body.timestamp < 0 || (!video.youtube_video_id && body.timestamp > duration)) throw new HttpError('Choose a timestamp within this video.');
    const assetId = body.asset_id || null;
    if (assetId && typeof assetId !== 'string') throw new HttpError('Choose a valid video attachment.');
    const attachment = assetId && await first(env, `SELECT id FROM uploads WHERE asset_id=? AND feedback_video_id=?
      AND owner_id=? AND kind='unit_comment' AND state='complete'`, assetId, video.id, user.id);
    if (assetId && !attachment) throw new HttpError('This video attachment is unavailable or already posted.', 409);
    const id = uid(), content = text(body.body?.trim() || (attachment ? 'Video feedback' : body.body), 5000);
    if (attachment) {
      await env.DB.batch([
        statement(env, 'INSERT INTO unit_feedback_comments(id,video_id,author_id,timestamp,body,created_at,asset_id) VALUES(?,?,?,?,?,?,?)',
          id, video.id, user.id, body.timestamp, content, Date.now(), assetId),
        statement(env, "UPDATE uploads SET state='attached' WHERE id=? AND state='complete'", attachment.id),
      ]);
    } else {
      await run(env, 'INSERT INTO unit_feedback_comments(id,video_id,author_id,timestamp,body,created_at) VALUES(?,?,?,?,?,?)',
        id, video.id, user.id, body.timestamp, content, Date.now());
    }
    return json({id}, 201);
  }
  if (isComments && match[2] && req.method === 'DELETE') {
    const comment = await first(env, 'SELECT * FROM unit_feedback_comments WHERE id=? AND video_id=?', match[2], video.id);
    if (!comment) throw new HttpError('This comment is no longer available.', 404);
    if (comment.author_id !== user.id && video.owner_id !== user.id) throw new HttpError('You can only delete your own comments.', 403);
    await run(env, 'DELETE FROM unit_feedback_comments WHERE id=?', comment.id);
    return json({ok: true});
  }
  throw new HttpError('Unsupported feedback action.', 405);
}
async function teacherSubmission(env, user, id) {
  const submission = await first(env, 'SELECT * FROM submissions WHERE id=?', id);
  if (submission) {
    await assignmentFor(env, user, submission.assignment_id, 'owner');
    return submission;
  }
  const generic = await first(env, 'SELECT * FROM assignment_inbox_reviews WHERE id=?', id);
  if (!generic) throw new HttpError('This submission is no longer available.', 409);
  await assignmentFor(env, user, generic.assignment_id, 'owner');
  return {...generic, participant_id: generic.teacher_id, generic: true};
}
async function visibleAssets(env, user, view = 'all') {
  if (view === 'teaching') return rows(statement(env, `SELECT DISTINCT v.* FROM assets v WHERE
    (v.owner_id=? AND v.archive_expires_at IS NULL AND v.kind IN ('correction','reference','evaluated')) OR
    EXISTS(SELECT 1 FROM evaluation_attempts e JOIN assignments a ON a.id=e.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND e.teacher_asset_id=v.id) OR
    EXISTS(SELECT 1 FROM submissions s JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND json_extract(s.timed_playback_json,'$.teacher_asset_id')=v.id) OR
    EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND a.video_asset_id=v.id) OR
    EXISTS(SELECT 1 FROM assignment_inbox_reviews g JOIN assignments a ON a.id=g.assignment_id JOIN units u ON u.id=a.unit_id
      JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND
      (g.asset_id=v.id OR g.evaluated_asset_id=v.id OR g.published_asset_id=v.id)) OR
    EXISTS(SELECT 1 FROM assignment_inbox_reviews g,json_tree(g.review_json) j
      JOIN assignments a ON a.id=g.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
      WHERE c.owner_id=? AND j.key='asset_id' AND j.value=v.id) OR
     EXISTS(SELECT 1 FROM submissions s JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id
      JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND
      ((s.asset_id=v.id AND (s.published=0 OR s.published_asset_id IS NULL)) OR s.evaluated_asset_id=v.id OR s.published_asset_id=v.id))`, user.id, user.id, user.id, user.id, user.id, user.id, user.id));
  if (view === 'all') {
    const teaching = await visibleAssets(env, user, 'teaching'), participating = await visibleAssets(env, user, 'participating');
    const unitVideos = await rows(statement(env, `SELECT a.* FROM assets a JOIN unit_feedback_videos f ON f.asset_id=a.id
      JOIN units u ON u.id=f.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? OR
      EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?)`, user.id, user.id));
    const commentVideos = await rows(statement(env, `SELECT a.* FROM assets a JOIN unit_feedback_comments cm ON cm.asset_id=a.id
      JOIN unit_feedback_videos f ON f.id=cm.video_id JOIN units u ON u.id=f.unit_id JOIN classes c ON c.id=u.class_id
      WHERE c.owner_id=? OR EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?)`, user.id, user.id));
    return [...new Map([...teaching, ...participating, ...unitVideos, ...commentVideos].map(asset => [asset.id, asset])).values()];
  }
  const submissions = await rows(statement(env, `SELECT s.* FROM submissions s JOIN assignments a ON a.id=s.assignment_id
    JOIN units u ON u.id=a.unit_id JOIN class_memberships m ON m.class_id=u.class_id WHERE s.participant_id=? AND m.user_id=?`, user.id, user.id));
  const ids = new Set((await rows(statement(env, `SELECT a.video_asset_id FROM assignments a JOIN units u ON u.id=a.unit_id JOIN class_memberships m ON m.class_id=u.class_id WHERE m.user_id=? AND a.video_asset_id IS NOT NULL`, user.id))).map(row=>row.video_asset_id));
  for (const prompt of await rows(statement(env, 'SELECT e.teacher_asset_id FROM evaluation_attempts e JOIN assignments a ON a.id=e.assignment_id JOIN units u ON u.id=a.unit_id JOIN class_memberships m ON m.class_id=u.class_id WHERE e.participant_id=? AND m.user_id=?', user.id, user.id))) ids.add(prompt.teacher_asset_id);
  for (const source of submissions) {
    if (source.timed_playback_json) ids.add(parse(source.timed_playback_json).teacher_asset_id);
    ids.add(source.asset_id);
    if (source.published && source.published_asset_id) ids.add(source.published_asset_id);
    if (source.published) {
      const review = parse(source.review_json);
      for (const row of review.feedback || []) for (const clip of row.clips || []) ids.add(clip.asset_id);
      if (review.correction) ids.add(review.correction.asset_id);
    }
  }
  const ordinary = await rows(statement(env, `SELECT * FROM assets WHERE id IN (SELECT value FROM json_each(?))
    AND (archive_expires_at IS NULL OR archive_expires_at>?) AND archive_deleted_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM media_workflows w WHERE w.asset_id=assets.id AND w.status<>'committed')`, JSON.stringify([...ids]), Date.now()));
  const unitVideoAssets = await rows(statement(env, `SELECT a.* FROM assets a JOIN unit_feedback_videos f ON f.asset_id=a.id
    JOIN units u ON u.id=f.unit_id JOIN classes c ON c.id=u.class_id WHERE ${view === 'teaching' ? 'c.owner_id=?' : 'EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?)'}`, user.id));
  return [...new Map([...ordinary, ...unitVideoAssets].map(asset => [asset.id, asset])).values()];
}
async function visibleAsset(env, user, id) {
  const direct=await first(env, `SELECT DISTINCT v.* FROM assets v WHERE v.id=? AND (
    ((v.owner_id=? AND v.archive_expires_at IS NULL AND v.kind IN ('correction','reference','evaluated')) OR
      EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND a.video_asset_id=v.id) OR
      EXISTS(SELECT 1 FROM assignment_inbox_reviews g JOIN assignments a ON a.id=g.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND (g.asset_id=v.id OR g.evaluated_asset_id=v.id OR g.published_asset_id=v.id)) OR
      EXISTS(SELECT 1 FROM assignment_inbox_reviews g,json_tree(g.review_json) j JOIN assignments a ON a.id=g.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND j.key='asset_id' AND j.value=v.id) OR
      EXISTS(SELECT 1 FROM submissions s JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND ((s.asset_id=v.id AND (s.published=0 OR s.published_asset_id IS NULL)) OR s.evaluated_asset_id=v.id OR s.published_asset_id=v.id))) OR
    EXISTS(SELECT 1 FROM evaluation_attempts e JOIN assignments a ON a.id=e.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE e.teacher_asset_id=v.id AND (c.owner_id=? OR (e.participant_id=? AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=u.class_id AND m.user_id=?)))) OR
    EXISTS(SELECT 1 FROM submissions s JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE json_extract(s.timed_playback_json,'$.teacher_asset_id')=v.id AND (c.owner_id=? OR (s.participant_id=? AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=u.class_id AND m.user_id=?)))) OR
    (v.id IN (SELECT s.asset_id FROM submissions s JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id JOIN class_memberships m ON m.class_id=u.class_id WHERE s.participant_id=? AND m.user_id=? AND (v.archive_expires_at IS NULL OR v.archive_expires_at>?) AND v.archive_deleted_at IS NULL) OR
      v.id IN (SELECT s.published_asset_id FROM submissions s JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id JOIN class_memberships m ON m.class_id=u.class_id WHERE s.participant_id=? AND m.user_id=? AND s.published=1 AND s.published_asset_id IS NOT NULL AND (v.archive_expires_at IS NULL OR v.archive_expires_at>?) AND v.archive_deleted_at IS NULL) OR
      EXISTS(SELECT 1 FROM submissions s,json_tree(s.review_json) j JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id JOIN class_memberships m ON m.class_id=u.class_id WHERE s.participant_id=? AND m.user_id=? AND s.published=1 AND j.key='asset_id' AND j.value=v.id AND (v.archive_expires_at IS NULL OR v.archive_expires_at>?) AND v.archive_deleted_at IS NULL)) OR
    EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id JOIN class_memberships m ON m.class_id=u.class_id WHERE m.user_id=? AND a.video_asset_id=v.id) OR
    EXISTS(SELECT 1 FROM unit_feedback_videos f JOIN units u ON u.id=f.unit_id JOIN classes c ON c.id=u.class_id WHERE f.asset_id=v.id AND (c.owner_id=? OR EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?))) OR
    EXISTS(SELECT 1 FROM unit_feedback_comments cm JOIN unit_feedback_videos f ON f.id=cm.video_id JOIN units u ON u.id=f.unit_id JOIN classes c ON c.id=u.class_id WHERE cm.asset_id=v.id AND (c.owner_id=? OR EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?)))
  )`, id,
    user.id,user.id,user.id,user.id,user.id,user.id,user.id,user.id,user.id,user.id,user.id,
    user.id,user.id,Date.now(), user.id,user.id,Date.now(), user.id,user.id,Date.now(),
    user.id,user.id,user.id,user.id,user.id);
  if(direct)return direct;
  if(Number((await policyFor(env)).active_protocol)!==2)return null;
  return (await boundAssets(env,user,'all',id))[0]||null;
}
async function boundAssets(env,user,view,id=null) {
  return rows(statement(env,`SELECT DISTINCT v.* FROM assets v
    JOIN review_media_bindings b ON b.asset_id=v.id AND b.readiness='ready'
    JOIN (SELECT id,assignment_id,participant_id,published,'submission' AS kind FROM submissions
      UNION ALL SELECT id,assignment_id,teacher_id,published,'inbox' FROM assignment_inbox_reviews) r
      ON r.id=b.review_id AND r.kind=b.review_kind
    JOIN assignments a ON a.id=r.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
    WHERE (? IS NULL OR v.id=?) AND v.archived_at IS NULL AND v.archive_deleted_at IS NULL
    AND ((? <> 'participating' AND c.owner_id=?) OR (? <> 'teaching' AND r.kind='submission'
      AND r.published=1 AND r.participant_id=? AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?)))`,
    id,id,view,user.id,view,user.id,user.id));
}
function publicCorrection(clip) {
  if (!clip) return undefined;
  return Object.fromEntries(['id','asset_id','title','subtitle','note','overlay'].filter(key => clip[key] !== undefined).map(key => [key, clip[key]]));
}
function publicFeedback(review) {
  return (review.feedback || []).map(row => ({...Object.fromEntries(['id','start','end','buffer_seconds','note','category','purpose']
    .filter(key => row[key] !== undefined).map(key => [key, row[key]])), clips: (row.clips || []).map(publicCorrection)}));
}
// Older cloud reviews could have an "In progress" status just from typing feedback.
// Only the explicit Save lock should surface that status now.
function unlockedReviewStatus(status) {
  return status === 'In progress' ? 'Unreviewed' : status || 'Unreviewed';
}
function submissionView(row, view) {
  const review = parse(row.review_json), published = !!row.published;
  const rendered = published && !!row.published_asset_id;
  const base = {id: row.id, assignment_id: row.assignment_id, student_id: row.participant_id,
    ...(row.generic ? {generic: true} : {}),
    recording_source: row.generic ? 'unknown' : row.recording_source || 'unknown',
    timed_playback: !row.generic && row.timed_playback_json ? parse(row.timed_playback_json) : null,
    continuity_analysis_status: row.generic ? 'not_checked' : row.continuity_analysis_status || 'not_checked',
    continuity_analysis_details: row.generic ? null : row.continuity_analysis_details || null,
    name: row.generic ? row.participant_name : view === 'participating' ? published ? 'Class feedback' : 'Your upload' : row.participant_name,
    asset_id: rendered ? row.published_asset_id : row.asset_id,
    status: published ? 'Published' : row.in_progress_locked ? 'In progress'
      : row.generic ? review.status || 'Unreviewed' : unlockedReviewStatus(review.status),
    in_progress_locked: !!row.in_progress_locked, position: review.position || 0,
    feedback: [], published, submission_locked: !!row.submission_locked, read_only: published || view === 'participating',
    render_key: row.render_key, review_version: row.version, review_edit_revision:row.review_edit_revision,
    activity_at: Math.max(Number(row.created_at) || 0, Number(row.published_at) || 0),
    ...(view === 'participating' ? {
      context: [row.course_name, row.unit_title, row.assignment_title].filter(Boolean).join(' › '),
    } : {}),
    ...(view === 'teaching' || published ? {evaluated_asset_id: row.evaluated_asset_id} : {})};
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
  const units = await rows(statement(env, `SELECT u.*,(SELECT COUNT(*) FROM unit_feedback_videos f WHERE f.unit_id=u.id) AS feedback_video_count
    FROM units u WHERE class_id IN (SELECT value FROM json_each(?)) ORDER BY position,title`, classIds));
  const assignments = (await rows(statement(env, `SELECT a.*,v.filename AS video_filename,(SELECT COUNT(*) FROM quiz_questions q WHERE q.assignment_id=a.id) AS quiz_question_count FROM assignments a LEFT JOIN assets v ON v.id=a.video_asset_id WHERE a.unit_id IN (SELECT value FROM json_each(?)) ORDER BY a.position,a.title`, JSON.stringify(units.map(unit => unit.id))))).map(assignment => ({...assignment, description: assignment.instructions || ''}));
  // Quiz answers are stored separately from video submissions. Expose a
  // teacher-only aggregate so both types share activity-based sidebar sorting.
  const quizStats = view === 'teaching' ? await rows(statement(env,
    `SELECT q.assignment_id,MAX(qa.answered_at) AS latest_answer_at,
      COUNT(DISTINCT qa.participant_id) AS respondent_count
      FROM quiz_questions q JOIN quiz_answers qa ON qa.question_id=q.id
      WHERE q.assignment_id IN (SELECT value FROM json_each(?))
      GROUP BY q.assignment_id`, JSON.stringify(assignments.map(row => row.id)))) : [];
  const quizStatsByAssignment = new Map(quizStats.map(row => [row.assignment_id, row]));
  const memberships = view === 'teaching' ? await rows(statement(env, `SELECT m.*,u.display_name FROM class_memberships m
    LEFT JOIN users u ON u.id=m.user_id WHERE m.class_id IN (SELECT value FROM json_each(?)) ORDER BY m.email`, classIds)) : [];
  const submissions = view === 'participating' ? await rows(statement(env, `SELECT s.*,v.archive_expires_at,v.filename AS original_filename,
    ev.filename AS evaluated_filename FROM submissions s JOIN assets v ON v.id=s.asset_id
    LEFT JOIN assets ev ON ev.id=COALESCE(s.evaluated_asset_id,s.published_asset_id) WHERE s.participant_id=?`, user.id)) : [];
  const byAssignment = new Map(submissions.map(source => [source.assignment_id, source]));
  const finalTiles=Number((await policyFor(env)).active_protocol)===2 && view==='participating'
    ? await projectFinalSubmissionTiles(env,user,view):[];
  const attempts = view === 'participating' ? await rows(statement(env,
    'SELECT id,assignment_id,status,started_at,submitted_at,attempt_count FROM evaluation_attempts WHERE participant_id=?', user.id)) : [];
  const attemptByAssignment = new Map(attempts.map(attempt => [attempt.assignment_id, attempt]));
  for (const course of classes) {
    delete course.owner_id;
    course.relationship = view;
    if (view === 'teaching') course.members = memberships.filter(row => row.class_id === course.id).map(row => ({
      id: row.id, email: row.email, user_id: row.user_id, display_name: row.display_name, status: row.user_id ? 'active' : 'pending',
    }));
    course.units = units.filter(unit => unit.class_id === course.id).map(unit => ({...unit,
      assignments: assignments.filter(assignment => assignment.unit_id === unit.id).map(assignment => {
        if (view === 'teaching') {
          const stats = quizStatsByAssignment.get(assignment.id);
          return {...assignment, quiz_latest_activity_at: Number(stats?.latest_answer_at) || 0,
            quiz_respondent_count: Number(stats?.respondent_count) || 0};
        }
        const source = byAssignment.get(assignment.id);
        const final=finalTiles.find(x=>x.assignment_id===assignment.id);
        if(final) return {...assignment,evaluation_attempt:attemptByAssignment.get(assignment.id)||null,
          submission:{...final,final_intent:{id:final.id,workflow_id:final.workflow_id},
             locked:assignment.extra_time_seconds != null || !!(final.in_progress_locked || final.published)}};
        return {...assignment, evaluation_attempt: attemptByAssignment.get(assignment.id) || null, submission: source ? {id: source.id, asset_id: source.published_asset_id || source.asset_id,
          original_asset_id: source.published_asset_id ? null : source.asset_id,
          evaluated_asset_id: source.published ? source.published_asset_id : null,
          published: !!source.published, locked: !!source.submission_locked,
          status: source.published ? 'Published' : 'Submitted', filename: source.published_asset_id ? source.evaluated_filename : source.original_filename} : null};
      })}));
  }
  return classes;
}
async function preferredStudioView(env, user) {
  const row = await first(env, 'SELECT studio_view FROM users WHERE id=?', user.id);
  return row?.studio_view === 'participating' ? 'participating' : 'teaching';
}
export async function dashboard(env, user) {
  return {studio_view: await preferredStudioView(env, user), user: {id: user.id, email: user.email, display_name: user.display_name},
    classes_teaching: await classTree(env, user, 'teaching'), classes_participating: await classTree(env, user, 'participating'),
    pending_media: await projectPendingMedia(env, user)};
}
export async function workspace(env, user, view) {
  const tree = await classTree(env, user, view);
  const assignments = tree.flatMap(course => course.units.flatMap(unit => unit.assignments.map(({submission, ...assignment}) => assignment)));
  const records = await visibleAssets(env, user, view);
  const v2=Number((await policyFor(env)).active_protocol)===2;
  if(v2)records.push(...await boundAssets(env,user,view));
  const saved = view === 'teaching' ? await teacherState(env, user.id) : null;
  const sources = await rows(statement(env, `SELECT s.*,usr.display_name AS participant_name,c.name AS course_name,
    u.title AS unit_title,a.title AS assignment_title FROM submissions s
    JOIN users usr ON usr.id=s.participant_id JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id
    JOIN classes c ON c.id=u.class_id WHERE ${view === 'teaching' ? 'c.owner_id=?' : 's.participant_id=? AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=s.participant_id)'}
    ${view === 'participating' ? 'ORDER BY MAX(s.created_at,COALESCE(s.published_at,0)) DESC,s.id' : ''}`, user.id));
  if (view === 'teaching') {
    const inbox = await rows(statement(env, `SELECT g.*,g.teacher_id AS participant_id,g.filename AS participant_name,
      c.name AS course_name,u.title AS unit_title,a.title AS assignment_title
      FROM assignment_inbox_reviews g JOIN assignments a ON a.id=g.assignment_id
      JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=?`, user.id));
    sources.push(...inbox.map(row => ({...row,generic: true})));
  }
  if(v2) for(const source of sources) {
    const bindings=await rows(statement(env,`SELECT * FROM review_media_bindings WHERE review_kind=? AND review_id=?`,source.generic?'inbox':'submission',source.id));
    const doc=parse(source.review_json);
    const resolve=(clip,slot)=>{
      const binding=bindings.find(b=>b.reference_key===slot && b.attachment_token===clip?.attachment_token);
      if(binding?.asset_id && binding.readiness==='ready')clip.asset_id=binding.asset_id;
    };
    doc.feedback?.forEach(section=>section.clips?.forEach(clip=>resolve(clip,'feedback:'+section.id+':clip')));
    if(doc.correction)resolve(doc.correction,'correction');
    source.review_json=JSON.stringify(doc);
  }
  const submissions = sources.map(source => submissionView(source, view));
  if(Number((await policyFor(env)).active_protocol)===2) {
    const finals=await projectFinalSubmissionTiles(env,user,view);
    for(const tile of finals) {
      const intent=await first(env,'SELECT * FROM submission_intents WHERE id=?',tile.id);
      const existing=submissions.find(x=>x.id===tile.id);
      if(existing) Object.assign(existing,{final_intent:intent,media_ready:tile.media_ready});
      else submissions.push({...tile,feedback:[],position:0,final_intent:intent,
        read_only:true,activity_at:tile.submitted_at});
    }
  }
  const unitVideos = await rows(statement(env, `SELECT f.*,a.filename,a.mime,a.size,a.metadata_json,
    u.class_id,u.title AS unit_title,c.name AS course_name,
    (SELECT COUNT(*) FROM unit_feedback_comments cm WHERE cm.video_id=f.id) AS comment_count
    FROM unit_feedback_videos f LEFT JOIN assets a ON a.id=f.asset_id JOIN units u ON u.id=f.unit_id JOIN classes c ON c.id=u.class_id
    WHERE ${view === 'teaching' ? 'c.owner_id=?' : 'EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?)'}
    ORDER BY f.created_at DESC,f.id`, user.id));
  const publicUnitVideos = unitVideos.map(({metadata_json,filename,mime,size,...row}) => ({...row,...parse(metadata_json),
    asset: row.asset_id ? {id: row.asset_id, filename, mime, size, kind: 'unit_feedback'} : null}));
  return {revision: saved?.revision || 0, unit_videos: publicUnitVideos,
    pending_media: await projectPendingMedia(env, user, view), state: {assignments, submissions,
    library: saved ? parse(saved.library_json) : [], session: {scale: 1, countdown: 3, gamepad: {}, shortcuts: {},
      assignment_id: assignments[0]?.id || null, submission_id: submissions[0]?.id || null, feedback_id: null,
      ...parse(saved?.session_json), source_folder: ''}}, assets: records.map(assetView),
    capabilities: {cloudflare: true, r2: !!env.VIDEOS, cleanup: false, delete_library: true,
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
// A review lock is a one-way database transition. Editing/deleting feedback cannot undo it.
async function markReviewInProgress(env, user, body) {
  const source = await teacherSubmission(env, user, text(body.submission_id, 100));
  if (source.generic) return json({in_progress: true});
  if (source.published) throw new HttpError('This review has already been published.', 409);
  const result = await run(env, 'UPDATE submissions SET in_progress_locked=1 WHERE id=? AND asset_id=? AND published=0', source.id, text(body.asset_id, 100));
  if (!changes(result)) throw new HttpError('The submission changed. Reload the assignment before saving.', 409);
  return json({in_progress: true});
}

async function checkStudentReplace(env, user, assignmentId) {
  const assignment = await assignmentFor(env, user, assignmentId, 'member');
  const source = await first(env, 'SELECT in_progress_locked,submission_locked,published FROM submissions WHERE assignment_id=? AND participant_id=?', assignment.id, user.id);
  // Only the teacher's D1 review lock closes ordinary Record/Upload.
  // A final submission intent is not a teacher review lock.
  const inProgress = !!source?.in_progress_locked;
  const published = !!source?.published;
  return json({in_progress: inProgress, in_progress_locked: inProgress, published,
    closed: inProgress || published});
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
    if (!asset || asset.owner_id !== user.id || !['reference','correction'].includes(asset.kind) ||
      await first(env, "SELECT 1 FROM media_workflows WHERE asset_id=? AND status<>'committed'", entry.asset_id))
      throw new HttpError('A library video is unavailable.', 403);
  }
  const existing = await rows(statement(env, `SELECT s.* FROM submissions s JOIN assignments a ON a.id=s.assignment_id
    JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=?`, user.id));
  const generic = await rows(statement(env, `SELECT g.* FROM assignment_inbox_reviews g
    JOIN assignments a ON a.id=g.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=?`, user.id));
  const byId = new Map([...existing, ...generic.map(row => ({...row,participant_id: row.teacher_id,generic: true}))].map(row => [row.id, row]));
  if (state.submissions.length !== byId.size || new Set(state.submissions.map(row => row.id)).size !== byId.size) throw new HttpError('Submissions changed. Reload the assignment.', 409);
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
    // Normalize only regular student submissions: teacher-owned inbox videos
    // retain their independent review status and do not have a Save lock.
    const safe = {status: source.generic ? review.status : source.in_progress_locked ? 'In progress' : unlockedReviewStatus(review.status),
      feedback: review.feedback, correction: review.correction,
      position: Number.isFinite(review.position) ? review.position : 0, private_note: review.private_note || ''};
    const reviewJson = JSON.stringify(safe);
    if (reviewJson !== source.review_json || renderKey !== source.render_key) {
      updates.push({id: source.id, generic: !!source.generic, review_json: reviewJson, render_key: renderKey,
        version_increment: renderKey !== source.render_key ? 1 : 0});
    }
  }
  batch.push(statement(env, `UPDATE submissions SET
    review_json=(SELECT json_extract(value,'$.review_json') FROM json_each(?) WHERE json_extract(value,'$.id')=submissions.id),
    render_key=(SELECT json_extract(value,'$.render_key') FROM json_each(?) WHERE json_extract(value,'$.id')=submissions.id),
    version=version+(SELECT json_extract(value,'$.version_increment') FROM json_each(?) WHERE json_extract(value,'$.id')=submissions.id)
    WHERE published=0 AND id IN (SELECT json_extract(value,'$.id') FROM json_each(?))
    AND EXISTS(SELECT 1 FROM workspace_states WHERE user_id=? AND write_token=?)`,
    JSON.stringify(updates.filter(row => !row.generic)), JSON.stringify(updates.filter(row => !row.generic)), JSON.stringify(updates.filter(row => !row.generic)), JSON.stringify(updates.filter(row => !row.generic)), user.id, token));
  batch.push(statement(env, `UPDATE assignment_inbox_reviews SET
    review_json=(SELECT json_extract(value,'$.review_json') FROM json_each(?) WHERE json_extract(value,'$.id')=assignment_inbox_reviews.id),
    render_key=(SELECT json_extract(value,'$.render_key') FROM json_each(?) WHERE json_extract(value,'$.id')=assignment_inbox_reviews.id),
    version=version+(SELECT json_extract(value,'$.version_increment') FROM json_each(?) WHERE json_extract(value,'$.id')=assignment_inbox_reviews.id) WHERE published=0 AND id IN (SELECT json_extract(value,'$.id') FROM json_each(?))
    AND EXISTS(SELECT 1 FROM workspace_states WHERE user_id=? AND write_token=?)`,
    JSON.stringify(updates.filter(row => row.generic)), JSON.stringify(updates.filter(row => row.generic)), JSON.stringify(updates.filter(row => row.generic)),
    JSON.stringify(updates.filter(row => row.generic)), user.id, token));
  const result = await env.DB.batch(batch);
  if (!changes(result[0])) throw new HttpError('This workspace changed. Reload before saving.', 409);
  return json({revision});
}

async function deleteLibraryEntry(env, user, id, body) {
  const current = await teacherState(env, user.id);
  if (!Number.isSafeInteger(body?.revision) || body.revision !== current.revision)
    throw new HttpError('This Library changed in another window. Reload before deleting.', 409);
  const library = parse(current.library_json);
  if (!Array.isArray(library)) throw new HttpError('Library entries are unavailable.', 409);
  const index = library.findIndex(entry => entry?.id === id);
  if (index < 0) throw new HttpError('This Library clip no longer exists.', 404);
  const asset = await first(env, 'SELECT id,owner_id,kind FROM assets WHERE id=?', library[index].asset_id);
  if (!asset || asset.owner_id !== user.id || !['reference', 'correction'].includes(asset.kind))
    throw new HttpError('You cannot delete this Library clip.', 403);

  // Library removal does not mutate review documents. Published feedback and
  // other media bindings must keep their playback grants. The existing cleanup
  // queue deletes R2 objects only after every live asset reference is gone.
  const token = uid(), revision = current.revision + 1;
  const result = await env.DB.batch([
    statement(env, `UPDATE workspace_states SET library_json=?,revision=?,write_token=?
      WHERE user_id=? AND revision=?`, JSON.stringify(library.filter((_, i) => i !== index)),
      revision, token, user.id, current.revision),
    statement(env, `INSERT OR IGNORE INTO object_deletions(object_key,created_at)
      SELECT object_key,? FROM assets WHERE id=? AND owner_id=?
      AND EXISTS(SELECT 1 FROM workspace_states WHERE user_id=? AND write_token=?)`,
      Date.now(), asset.id, user.id, user.id, token)
  ]);
  if (!changes(result[0])) throw new HttpError('This Library changed in another window. Reload before deleting.', 409);
  return json({ok: true, revision});
}

/* Opt-in durable media workflow protocol. Legacy /api/uploads requests do not use these tables. */
const WORKFLOW_TTL = 30 * DAY;
const UPLOAD_SESSION_TTL = DAY;
const UPLOAD_CLAIM_TTL = 120000;
const WORKFLOW_KINDS = new Set(['submission','assignment','correction','reference','evaluated','unit_feedback','unit_comment','assignment_inbox']);
class WorkflowError extends HttpError {
  constructor(code, message, status = 409) { super(message, status); this.code = code; }
}
const workflowFail = (code, message, status) => {throw new WorkflowError(code, message, status);};
function workflowException(error) {
  if (error.code && error.status) return json({error:{code:error.code,message:error.message}},error.status);
  if (error instanceof WorkflowError) return json({error: {code: error.code, message: error.message}}, error.status);
  if (error instanceof HttpError) return json({error: {code: error.status === 403 ? 'FORBIDDEN' : error.status === 404 ? 'WORKFLOW_NOT_FOUND' : error.status === 503 ? 'STORAGE_UNAVAILABLE' : error.status === 409 ? 'DESTINATION_LOCKED' : 'BAD_REQUEST', message: error.message}}, error.status);
  throw error;
}
function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
function workflowView(row) {
  return {id: row.id, client_request_id: row.client_request_id, kind: row.kind,
    destination_key: row.destination_key, generation: row.generation,
    status: row.status === 'reserved' && row.generation === 0 ? 'reserved' : row.status,
    upload_id: row.current_upload_id || null, asset_id: row.asset_id || null, expires_at: row.expires_at,
    protocol_version:row.protocol_version,workflow_generation:row.generation};
}
function workflowResult(row) {
  return {workflow_id: row.id, status: 'committed', asset_id: row.asset_id,
    destination_key: row.destination_key, generation: row.generation};
}
async function validateWorkflowIntent(env, user, body, requestId) {
  if (!env.VIDEOS) workflowFail('STORAGE_UNAVAILABLE', 'R2 storage is unavailable.', 503);
  if (!WORKFLOW_KINDS.has(body.kind)) workflowFail('BAD_REQUEST', 'Invalid video kind.', 400);
  if (!Number.isSafeInteger(body.size) || body.size < 1 || body.size > MAX_VIDEO)
    workflowFail('BAD_REQUEST', 'Choose a video no larger than 2 GB.', 400);
  filename(body.filename); metadata(body.metadata);
  const mime = body.kind === 'evaluated' ? 'video/mp4' : String(body.mime || 'video/mp4').split(';')[0];
  if (!/^video\/[a-zA-Z0-9.+-]+$/.test(mime)) workflowFail('BAD_REQUEST', 'A video file is required.', 400);
  let assignmentId = null, expectedAssetId = null, destinationKey, teacherId = null;
  if (body.kind === 'submission') {
    const assignment = await assignmentFor(env, user, body.assignment_id, 'member');
    assignmentId = assignment.id; teacherId = assignment.owner_id;
    const source = await first(env, 'SELECT * FROM submissions WHERE assignment_id=? AND participant_id=?', assignment.id, user.id);
    if (source?.published || source?.submission_locked || source?.in_progress_locked)
      workflowFail('DESTINATION_LOCKED', 'This submission is locked by its teacher.');
    if (body.evaluation_attempt_id) {
      const attempt = await first(env, "SELECT id FROM evaluation_attempts WHERE id=? AND assignment_id=? AND participant_id=? AND status='started'",
        body.evaluation_attempt_id, assignment.id, user.id);
      if (!attempt) workflowFail('DESTINATION_LOCKED', 'This evaluation attempt is no longer active.');
    } else if (assignment.extra_time_seconds !== null || await first(env,
      "SELECT 1 FROM evaluation_attempts WHERE assignment_id=? AND participant_id=? AND status='started'", assignment.id, user.id))
      workflowFail('DESTINATION_LOCKED', 'Use the started evaluation attempt for this assignment.');
    expectedAssetId = source?.asset_id || null;
    destinationKey = 'submission:' + assignment.id + ':' + user.id;
  } else if (body.kind === 'assignment' || body.kind === 'assignment_inbox') {
    const assignment = await assignmentFor(env, user, body.assignment_id, 'owner');
    assignmentId = assignment.id;
    if (body.kind === 'assignment_inbox' && (assignment.extra_time_seconds !== null ||
      await first(env, 'SELECT 1 FROM quiz_questions WHERE assignment_id=? LIMIT 1', assignment.id)))
      workflowFail('DESTINATION_LOCKED', 'The teacher inbox is only for regular assignments.');
    expectedAssetId = assignment.video_asset_id || null;
    destinationKey = body.kind === 'assignment'
      ? 'assignment:' + assignment.id : 'assignment_inbox:' + assignment.id + ':' + requestId;
  } else if (body.kind === 'evaluated') {
    const source = await teacherSubmission(env, user, body.submission_id);
    assignmentId = source.assignment_id;
    if (source.published || source.render_key !== body.render_key)
      workflowFail('DESTINATION_LOCKED', 'The review changed. Save it again before uploading.');
    expectedAssetId = source.asset_id;
    destinationKey = 'evaluated:' + source.id;
  } else if (body.kind === 'unit_feedback') {
    const unit = await unitFor(env, user, body.unit_id, true);
    destinationKey = 'unit_feedback:' + unit.id + ':' + requestId;
  } else if (body.kind === 'unit_comment') {
    const video = await feedbackVideoFor(env, user, body.feedback_video_id);
    await unitFor(env, user, video.unit_id);
    destinationKey = 'unit_comment:' + video.id + ':' + requestId;
  } else {
    destinationKey = body.kind + ':' + user.id + ':' + requestId;
  }
  return {assignmentId, expectedAssetId, destinationKey, teacherId};
}
export async function beginMediaWorkflow(env, user, body) {
  if (body?.protocol_version===2 && body.kind==='submission') {
    const result=await reserveStudentDraftWorkflow(env,user,{protocol_version:2,
      client_request_id:body.client_request_id,assignment_id:body.assignment_id,
      content_manifest:body.manifest,request:{...body,mime:String(body.mime).split(';')[0]}});
    // Bind the timed take before a final Submit can refer to it.
    await registerStudentDraftWorkflow(env,user,{workflow_id:result.workflow.id});
    return {row:result.workflow,created:result.created};
  }
  if (!body || typeof body !== 'object' || Array.isArray(body))
    workflowFail('BAD_REQUEST', 'A JSON media intent is required.', 400);
  const requestId = text(body.client_request_id, 100);
  const requestJson = canonicalJson(body);
  if (new TextEncoder().encode(requestJson).length > 32000)
    workflowFail('BAD_REQUEST', 'The media request is too large.', 400);
  // Replay first: a changed destination or permission cannot silently allocate a new generation.
  const prior = await first(env, 'SELECT * FROM media_workflows WHERE owner_id=? AND client_request_id=?', user.id, requestId);
  if (prior) {
    if (prior.request_fingerprint !== requestJson)
      workflowFail('IDEMPOTENCY_CONFLICT', 'This client request ID belongs to a different media intent.');
    return {row: prior, created: false};
  }
  const intent = await validateWorkflowIntent(env, user, body, requestId);
  const manifest=body.protocol_version===2?validateContentManifest(body.manifest,{maxSize:MAX_VIDEO}):null;
  if(manifest && manifest.total_size!==body.size) workflowFail('CONTENT_MISMATCH','Manifest size differs from video.',422);
  const id = uid(), now = Date.now();
  const statements = [
    statement(env, `INSERT OR IGNORE INTO media_workflows
      (id,owner_id,client_request_id,kind,assignment_id,destination_key,request_json,request_fingerprint,
       status,generation,expected_asset_id,expires_at,created_at,updated_at,protocol_version,content_manifest_json)
      VALUES(?,?,?,?,?,?,?,?,'reserved',0,?,?,?,?,?,?)`,
      id, user.id, requestId, body.kind, intent.assignmentId, intent.destinationKey,
      requestJson, requestJson, intent.expectedAssetId, now + WORKFLOW_TTL, now, now,manifest?2:1,manifest?JSON.stringify(manifest):null),
    statement(env, `INSERT INTO media_destination_heads(destination_key,generation,latest_workflow_id,updated_at)
      SELECT destination_key,1,id,? FROM media_workflows WHERE id=? AND generation=0
      ON CONFLICT(destination_key) DO UPDATE SET generation=generation+1,
        latest_workflow_id=excluded.latest_workflow_id,updated_at=excluded.updated_at`, now, id),
    statement(env, `UPDATE media_workflows SET generation=(
      SELECT generation FROM media_destination_heads WHERE destination_key=media_workflows.destination_key)
      WHERE id=? AND generation=0`, id),
    statement(env, `UPDATE media_workflows SET status='superseded',updated_at=?
      WHERE destination_key=? AND id<>? AND status IN ('reserved','uploading','ready')
        AND EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=? AND h.latest_workflow_id=?)`,
      now, intent.destinationKey, id, intent.destinationKey, id),
    statement(env, `INSERT OR IGNORE INTO media_workflow_grants(workflow_id,grantee_id,relationship,created_at)
      SELECT id,owner_id,'owner',? FROM media_workflows WHERE id=?`, now, id),
  ];
  if (intent.teacherId) statements.push(statement(env, `INSERT OR IGNORE INTO media_workflow_grants(workflow_id,grantee_id,relationship,created_at)
    SELECT id,?,'teacher',? FROM media_workflows WHERE id=?`, intent.teacherId, now, id));
  await env.DB.batch(statements);
  const row = await first(env, 'SELECT * FROM media_workflows WHERE owner_id=? AND client_request_id=?', user.id, requestId);
  if (row.request_fingerprint !== requestJson)
    workflowFail('IDEMPOTENCY_CONFLICT', 'This client request ID belongs to a different media intent.');
  return {row, created: row.id === id};
}
export async function getMediaWorkflow(env, user, id) {
  const row = await first(env, 'SELECT * FROM media_workflows WHERE id=? AND owner_id=?', id, user.id);
  if (!row) workflowFail('WORKFLOW_NOT_FOUND', 'This media workflow is unavailable.', 404);
  return row;
}
async function assertWorkflowCurrent(env, row) {
  if (row.status === 'discarded') workflowFail('WORKFLOW_DISCARDED', 'This media workflow was discarded.');
  if (row.status === 'expired' || row.expires_at <= Date.now() && !await protectedWorkflow(env,row.id))
    workflowFail('WORKFLOW_EXPIRED', 'This media workflow expired. Start a new workflow.', 410);
  if (row.status === 'superseded') workflowFail('STALE_DESTINATION', 'A newer media workflow owns this destination. Start a new workflow.');
  const head = await first(env, 'SELECT * FROM media_destination_heads WHERE destination_key=?', row.destination_key);
  if (head?.latest_workflow_id !== row.id || head.generation !== row.generation)
    workflowFail('STALE_DESTINATION', 'A newer media workflow owns this destination. Start a new workflow.');
}
async function protectedWorkflow(env,id) {
  return !!await first(env,`SELECT 1 FROM submission_intents WHERE workflow_id=?
    UNION ALL SELECT 1 FROM review_media_bindings WHERE workflow_id=? LIMIT 1`,id,id);
}
export async function findUploadByClientRequest(env, user, requestId) {
  const row = await first(env, 'SELECT * FROM media_workflows WHERE owner_id=? AND client_request_id=?', user.id, text(requestId, 100));
  if (!row) workflowFail('WORKFLOW_NOT_FOUND', 'This media workflow is unavailable.', 404);
  return {workflow_id: row.id, upload_id: row.current_upload_id || null, status: row.status};
}
export async function initializeMultipartUpload(env, user, body) {
  const response = await startUpload(env, user, body);
  return (await response.json()).id;
}
export async function reserveDeferredUpload(env, user, workflowId) {
  let row = await getMediaWorkflow(env, user, workflowId);
  if (row.status === 'committed') {
    const session = await first(env, 'SELECT * FROM media_workflow_sessions WHERE upload_id=? AND workflow_id=?', row.current_upload_id, row.id);
    return {body: {workflow_id: row.id, upload_id: row.current_upload_id, part_size: PART_SIZE, expires_at: session?.expires_at || row.expires_at}, created: false};
  }
  await assertWorkflowCurrent(env, row);
  if (row.current_upload_id) {
    const session = await first(env, `SELECT s.expires_at,u.state FROM media_workflow_sessions s
      JOIN uploads u ON u.id=s.upload_id WHERE s.upload_id=? AND s.workflow_id=?`, row.current_upload_id, row.id);
    if (session && (session.expires_at > Date.now() && session.state === 'pending' || ['complete','attached'].includes(session.state)))
      return {body: {workflow_id: row.id, upload_id: row.current_upload_id, part_size: PART_SIZE, expires_at: session.expires_at}, created: false};
  }
  const now = Date.now(), token = uid();
  const claimed = await run(env, `UPDATE media_workflows SET lease_token=?,lease_until=? WHERE id=? AND owner_id=?
    AND status IN ('reserved','uploading') AND (lease_until IS NULL OR lease_until<?)
    AND EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=media_workflows.destination_key
       AND h.latest_workflow_id=media_workflows.id AND h.generation=media_workflows.generation)`,
    token, now + UPLOAD_CLAIM_TTL, row.id, user.id, now);
  if (!changes(claimed)) workflowFail('WORKFLOW_BUSY', 'A media upload session is initializing. Retry this request.');
  const oldUpload = row.current_upload_id;
  let id;
  try {
    id = await initializeMultipartUpload(env, user, JSON.parse(row.request_json));
    const updated = await env.DB.batch([
      statement(env, 'INSERT INTO media_workflow_sessions(upload_id,workflow_id,expires_at,created_at) VALUES(?,?,?,?)',
        id, row.id, now + UPLOAD_SESSION_TTL, now),
      statement(env, `UPDATE media_workflows SET current_upload_id=?,asset_id=NULL,status='uploading',
        lease_token=NULL,lease_until=NULL,updated_at=?
        WHERE id=? AND owner_id=? AND lease_token=? AND status IN ('reserved','uploading')
        AND EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=media_workflows.destination_key
          AND h.latest_workflow_id=media_workflows.id AND h.generation=media_workflows.generation)`, id, now, row.id, user.id, token),
    ]);
    if (!changes(updated[1])) workflowFail('STALE_DESTINATION', 'A newer media workflow owns this destination. Start a new workflow.');
    if (oldUpload) {
      const old = await first(env, 'SELECT * FROM uploads WHERE id=? AND owner_id=?', oldUpload, user.id);
      if (old?.state === 'pending') {
        await run(env, "UPDATE uploads SET state='aborted' WHERE id=? AND state='pending'", old.id);
        await env.VIDEOS.resumeMultipartUpload(old.object_key, old.multipart_id).abort().catch(() => {});
      }
    }
    return {body: {workflow_id: row.id, upload_id: id, part_size: PART_SIZE, expires_at: now + UPLOAD_SESSION_TTL}, created: true};
  } catch (error) {
    await run(env, 'UPDATE media_workflows SET lease_token=NULL,lease_until=NULL WHERE id=? AND lease_token=?', row.id, token);
    if (id) {
      const orphan = await first(env, 'SELECT * FROM uploads WHERE id=?', id);
      if (orphan?.state === 'pending') {
        await run(env, "UPDATE uploads SET state='aborted' WHERE id=?", id);
        await env.VIDEOS.resumeMultipartUpload(orphan.object_key, orphan.multipart_id).abort().catch(() => {});
      }
    }
    throw error;
  }
}
export async function assertAssignmentMediaReady(env, user, workflow) {
  if (!workflow.assignment_id) return;
  const isStudent = workflow.kind === 'submission';
  const assignment = await assignmentFor(env, user, workflow.assignment_id, isStudent ? 'member' : 'owner');
  if (isStudent) {
    const current = await first(env, 'SELECT * FROM submissions WHERE assignment_id=? AND participant_id=?', workflow.assignment_id, user.id);
    if (current?.in_progress_locked || current?.submission_locked || current?.published)
      workflowFail('DESTINATION_LOCKED', 'This submission is locked by its teacher.');
    if ((current?.asset_id || null) !== workflow.expected_asset_id)
      workflowFail('STALE_DESTINATION', 'A newer media workflow owns this destination. Start a new workflow.');
    const request = JSON.parse(workflow.request_json);
    if (request.evaluation_attempt_id) {
      const attempt = await first(env, "SELECT 1 FROM evaluation_attempts WHERE id=? AND assignment_id=? AND participant_id=? AND status='started'",
        request.evaluation_attempt_id, assignment.id, user.id);
      if (!attempt) workflowFail('DESTINATION_LOCKED', 'This evaluation attempt is no longer active.');
    } else if (assignment.extra_time_seconds !== null)
      workflowFail('DESTINATION_LOCKED', 'Use Start evaluation for this timed assignment.');
  } else if (workflow.kind === 'assignment') {
    if ((assignment.video_asset_id || null) !== workflow.expected_asset_id)
      workflowFail('STALE_DESTINATION', 'A newer media workflow owns this destination. Start a new workflow.');
  } else if (workflow.kind === 'evaluated') {
    const source = await teacherSubmission(env, user, JSON.parse(workflow.request_json).submission_id);
    if (source.published || source.asset_id !== workflow.expected_asset_id || source.render_key !== JSON.parse(workflow.request_json).render_key)
      workflowFail('DESTINATION_LOCKED', 'The review changed during upload.');
  }
}
export async function projectPendingMedia(env, user, view = 'both') {
  const pending = await rows(statement(env, `SELECT w.*,g.relationship FROM media_workflow_grants g
    JOIN media_workflows w ON w.id=g.workflow_id WHERE g.grantee_id=? AND w.status IN ('reserved','uploading','ready')
    AND w.expires_at>? ORDER BY w.created_at DESC,w.id LIMIT 200`, user.id, Date.now()));
  const result = [];
  for (const entry of pending) {
    try {
    if (entry.relationship === 'teacher') {
        if(entry.protocol_version===2 && entry.kind==='submission') continue;
        if (view === 'participating' || !entry.assignment_id) continue;
        await assignmentFor(env, user, entry.assignment_id, 'owner');
      } else if (entry.assignment_id) {
        const viewAccess = entry.kind === 'submission' ? 'member' : 'owner';
        if (view === 'teaching' && viewAccess === 'member') continue;
        if (view === 'participating' && viewAccess === 'owner') continue;
        await assignmentFor(env, user, entry.assignment_id, viewAccess);
      } else if (entry.owner_id !== user.id || view === 'participating') continue;
      // Validate a grant against the *current* role rather than trusting the snapshot.
      const body = JSON.parse(entry.request_json);
      if (entry.kind === 'unit_feedback') await unitFor(env, user, body.unit_id, true);
      if (entry.kind === 'unit_comment') await feedbackVideoFor(env, user, body.feedback_video_id);
      result.push({workflow_id: entry.id, kind: entry.kind, assignment_id: entry.assignment_id,
        destination_key: entry.destination_key, status: entry.status, filename: String(body.filename || ''),
        created_at: entry.created_at});
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
    }
  }
  return result;
}

async function startUpload(env, user, body) {
  if (!env.VIDEOS) throw new HttpError('The private R2 bucket binding VIDEOS is not configured.', 503);
  const kind = body.kind;
  if (!['submission','correction','reference','evaluated','assignment','unit_feedback','unit_comment','assignment_inbox'].includes(kind)) throw new HttpError('Invalid video kind.');
  if (!Number.isSafeInteger(body.size) || body.size < 1 || body.size > MAX_VIDEO) throw new HttpError('Choose a video no larger than 2 GB.');
  const details = metadata(body.metadata), id = uid(), assetId = uid();
  const recordingSource = kind === 'submission' ? (['uploaded', 'recorded'].includes(body.recording_source) ? body.recording_source : 'uploaded') : 'unknown';
  let name = filename(body.filename), assignment = null, source = null, unit = null, videoTitle = null, commentVideo = null;
  let evaluationManifest = null;
  if (kind === 'unit_feedback') {
    unit = await unitFor(env, user, body.unit_id, true);
    videoTitle = text(body.title || name);
  } else if (kind === 'unit_comment') {
    commentVideo = await feedbackVideoFor(env, user, body.feedback_video_id);
    unit = await unitFor(env, user, commentVideo.unit_id);
  } else if (kind === 'assignment' || kind === 'assignment_inbox') {
    assignment = await assignmentFor(env, user, body.assignment_id, 'owner');
    if (kind === 'assignment_inbox' && (assignment.extra_time_seconds !== null ||
      await first(env, 'SELECT 1 FROM quiz_questions WHERE assignment_id=? LIMIT 1', assignment.id))) {
      throw new HttpError('The teacher video inbox is only for regular assignments.', 409);
    }
  } else if (kind === 'submission') {
    assignment = await assignmentFor(env, user, body.assignment_id, 'member');
    source = await first(env, 'SELECT * FROM submissions WHERE assignment_id=? AND participant_id=?', assignment.id, user.id);
    if (source?.published || source?.submission_locked) throw new HttpError('This assignment is closed for submissions.', 409);
    if (source?.in_progress_locked) throw new HttpError('This video is in progress with a teacher. Replacement is disabled.', 409);
    if (body.evaluation_attempt_id) {
      const attempt = await first(env, 'SELECT * FROM evaluation_attempts WHERE id=? AND assignment_id=? AND participant_id=?',
        String(body.evaluation_attempt_id || ''), assignment.id, user.id);
      if (!attempt || (attempt.status !== 'started' && !(body.protocol_version===2 && attempt.status==='submitted')))
        throw new HttpError('This timed evaluation attempt is unavailable. Ask your teacher to reset it.', 409);
      const manifest = body.evaluation_manifest;
      if (manifest?.version === 2) {
        if (manifest.format !== 'separate' || manifest.teacher_asset_id !== attempt.teacher_asset_id ||
          typeof manifest.teacher_start_offset_seconds !== 'number' ||
          !Number.isFinite(manifest.teacher_start_offset_seconds) || manifest.teacher_start_offset_seconds < 0 ||
          manifest.teacher_start_offset_seconds > 30)
          throw new HttpError('The timed evaluation synchronization metadata is invalid.', 409);
        evaluationManifest = JSON.stringify({version: 2, format: 'separate',
          teacher_asset_id: attempt.teacher_asset_id, teacher_duration: attempt.teacher_duration,
          extra_time_seconds: attempt.extra_time_seconds,
          teacher_start_offset_seconds: Math.round(manifest.teacher_start_offset_seconds * 1000) / 1000});
      } else if (manifest?.version !== undefined) {
        throw new HttpError('Unsupported timed evaluation playback format.', 409);
      }
    } else if (assignment.extra_time_seconds !== null || await first(env,
      "SELECT 1 FROM evaluation_attempts WHERE assignment_id=? AND participant_id=? AND status='started'", assignment.id, user.id)) {
      throw new HttpError('Use Start evaluation for this timed assignment.', 409);
    }
    const suffix = name.match(/\.[a-zA-Z0-9]{1,10}$/)?.[0] || '.mp4';
    name = filename(`${user.display_name}_${user.email}`.slice(0, 220) + suffix);
  } else {
    if (kind === 'evaluated') {
      source = await teacherSubmission(env, user, body.submission_id);
      if (source.published) throw new HttpError('This review is already published.', 409);
      assignment = await assignmentFor(env, user, source.assignment_id);
      const saved = parse(source.review_json);
      const complete = isReviewComplete(saved);
      if (body.render_key !== source.render_key || !name.toLowerCase().endsWith('.mp4') || !complete || !hasRenderableContent(saved)) throw new HttpError('The review changed or is incomplete. Save the complete review before publishing.', 409);
    }
  }
  const prefix = unit ? `classes/${unit.class_id}/units/${unit.id}/${commentVideo ? `comments/${commentVideo.id}/${user.id}` : 'feedback'}` : assignment ? `classes/${assignment.class_id}/units/${assignment.unit_id}/assignments/${assignment.id}/${kind === 'assignment' ? 'assignment-material' : kind === 'assignment_inbox' ? 'generic-inbox' : kind === 'evaluated' ? 'evaluated' : 'submissions'}/${source?.id || user.id}` : `people/${user.id}/${kind}`;
  const key = `${prefix}/${id}-${name}`;
  const mime = kind === 'evaluated' ? 'video/mp4' : String(body.mime || 'video/mp4').split(';')[0];
  if (!/^video\/[a-zA-Z0-9.+-]+$/.test(mime)) throw new HttpError('A video file is required.');
  const multipart = await env.VIDEOS.createMultipartUpload(key, {httpMetadata: {contentType: mime}});
  try {
    await run(env, `INSERT INTO uploads(id,owner_id,kind,assignment_id,submission_id,asset_id,object_key,multipart_id,filename,mime,size,metadata_json,render_key,source_asset_id,expected_version,created_at,unit_id,video_title,evaluation_attempt_id,feedback_video_id,recording_source,evaluation_manifest_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, user.id, kind, assignment?.id || null, source?.id || null, assetId, key,
    multipart.uploadId, name, mime, body.size, JSON.stringify(details), kind === 'evaluated' ? source.render_key : null,
    source?.asset_id || null, source?.version ?? null, Date.now(), unit?.id || null, videoTitle,
    kind === 'submission' ? body.evaluation_attempt_id || null : null, commentVideo?.id || null, recordingSource, evaluationManifest);
  } catch (error) {await multipart.abort().catch(() => {}); throw error;}
  return json({id, part_size: PART_SIZE}, 201);
}
async function ownedUpload(env, user, id) {
  const upload = await first(env, 'SELECT * FROM uploads WHERE id=? AND owner_id=?', id, user.id);
  if (!upload) throw new HttpError('This upload is unavailable.', 404);
  if (upload.kind === 'unit_feedback') await unitFor(env, user, upload.unit_id, true);
  if (upload.kind === 'unit_comment') await feedbackVideoFor(env, user, upload.feedback_video_id);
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
  if (upload.submission_id && await first(env, 'SELECT 1 FROM submissions WHERE id=? AND in_progress_locked=1', upload.submission_id))
    throw new HttpError('This video is in progress with a teacher. Replacement is disabled.', 409);
  if (upload.evaluation_attempt_id) {
    const attempt = await first(env, 'SELECT * FROM evaluation_attempts WHERE id=? AND assignment_id=? AND participant_id=?',
      upload.evaluation_attempt_id || '', assignment.id, user.id);
    if (!attempt || attempt.status !== 'started') throw new HttpError('This timed evaluation attempt is no longer active.', 409);
  } else if (assignment.extra_time_seconds !== null) throw new HttpError('This timed evaluation requires an evaluation attempt.', 409);
  await teacherState(env, assignment.owner_id);
  const key = await reviewFingerprint({id: upload.id, asset_id: upload.asset_id, feedback: []},
    new Map([[upload.asset_id, {...parse(upload.metadata_json), id: upload.asset_id}]]), []);
  const guard = 'EXISTS(SELECT 1 FROM submissions WHERE id=? AND asset_id=?)';
  // Draft review autosaves change the version, but do not close a regular submission.
  const expected = upload.evaluation_attempt_id ? 'version=?' : 'asset_id=?';
  const expectedValue = upload.evaluation_attempt_id ? upload.expected_version : upload.source_asset_id;
  const batch = [insertAsset(env, upload), statement(env, `INSERT INTO submissions(id,assignment_id,participant_id,asset_id,render_key,created_at,recording_source,timed_playback_json)
    SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM uploads WHERE id=? AND state IN ('complete','attached'))
    AND (? IS NULL OR EXISTS(SELECT 1 FROM evaluation_attempts WHERE id=? AND participant_id=? AND status='started')) AND ${upload.submission_id
    ? `EXISTS(SELECT 1 FROM submissions WHERE id=? AND published=0 AND submission_locked=0 AND in_progress_locked=0 AND ${expected})`
    : 'NOT EXISTS(SELECT 1 FROM submissions WHERE assignment_id=? AND participant_id=?)'}
    ON CONFLICT(assignment_id,participant_id) DO UPDATE SET id=excluded.id,asset_id=excluded.asset_id,render_key=excluded.render_key,
      recording_source=excluded.recording_source,timed_playback_json=excluded.timed_playback_json,continuity_analysis_status='not_checked',continuity_analysis_details=NULL,
      review_json='{}',version=submissions.version+1,published=0,published_asset_id=NULL,evaluated_asset_id=NULL,submission_locked=0,publish_id=NULL,created_at=excluded.created_at
      WHERE submissions.published=0 AND submissions.submission_locked=0 AND submissions.in_progress_locked=0 AND submissions.id=? AND submissions.${expected}`,
  upload.id, upload.assignment_id, user.id, upload.asset_id, key, Date.now(), upload.recording_source, upload.evaluation_manifest_json || null, upload.id,
  upload.evaluation_attempt_id, upload.evaluation_attempt_id, user.id,
  ...(upload.submission_id ? [upload.submission_id, expectedValue] : [upload.assignment_id, user.id]),
  upload.submission_id || '', expectedValue ?? ''),
  statement(env, `UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND changes()=1`, assignment.owner_id),
  statement(env, `UPDATE uploads SET state='attached' WHERE id=? AND ${guard}`, upload.id, upload.id, upload.asset_id)];
  if (upload.evaluation_attempt_id) batch.push(statement(env, `UPDATE evaluation_attempts SET status='submitted',submitted_at=?
    WHERE id=? AND participant_id=? AND status='started' AND ${guard}`, Date.now(), upload.evaluation_attempt_id, user.id, upload.id, upload.asset_id));
  if (upload.source_asset_id) batch.push(statement(env, `INSERT OR IGNORE INTO object_deletions(object_key,created_at)
    SELECT object_key,? FROM assets WHERE id=? AND ${guard}`, Date.now(), upload.source_asset_id, upload.id, upload.asset_id));
  await env.DB.batch(batch);
  if (!await first(env, 'SELECT 1 FROM submissions WHERE id=? AND asset_id=?', upload.id, upload.asset_id)) throw new HttpError('This submission changed during upload. Reload and retry.', 409);
  return json(await dashboard(env, user), 201);
}

export async function completeUploadBytes(env, upload) {
  if (upload.state !== 'pending') return upload;
  const parts = await rows(statement(env, 'SELECT part_number AS partNumber,etag,size FROM upload_parts WHERE upload_id=? ORDER BY part_number', upload.id));
  if (parts.length !== Math.ceil(upload.size / PART_SIZE) || parts.reduce((sum, part) => sum + part.size, 0) !== upload.size)
    workflowFail('BAD_REQUEST', 'Some video parts are missing. Retry the upload.', 400);
  const multipart = env.VIDEOS.resumeMultipartUpload(upload.object_key, upload.multipart_id);
  let object = await env.VIDEOS.head(upload.object_key);
  if (!object) {
    try {object = await multipart.complete(parts.map(({partNumber,etag}) => ({partNumber,etag})));}
    catch (error) {
      // Retrying a lost R2 completion response is harmless if the object now exists.
      object = await env.VIDEOS.head(upload.object_key);
      if (!object) throw error;
    }
  }
  if (object.size !== upload.size) workflowFail('BAD_REQUEST', 'R2 could not verify the complete video.', 400);
  await env.DB.batch([insertAsset(env, upload),
    statement(env, "UPDATE uploads SET state='complete' WHERE id=? AND state='pending'", upload.id)]);
  return first(env, 'SELECT * FROM uploads WHERE id=?', upload.id);
}
async function workflowUploadFor(env, user, workflow) {
  if (!workflow.current_upload_id) workflowFail('WORKFLOW_NOT_READY', 'Upload all video bytes before committing.');
  const session = await first(env, 'SELECT * FROM media_workflow_sessions WHERE workflow_id=? AND upload_id=?',
    workflow.id, workflow.current_upload_id);
  if (!session) workflowFail('UPLOAD_NOT_FOUND', 'This upload is unavailable.', 404);
  const upload = await ownedUpload(env, user, workflow.current_upload_id);
  if (!['complete','attached'].includes(upload.state) || workflow.asset_id !== upload.asset_id)
    workflowFail('WORKFLOW_NOT_READY', 'Upload all video bytes before committing.');
  const object = await env.VIDEOS.head(upload.object_key);
  if (!object || object.size !== upload.size)
    workflowFail('WORKFLOW_NOT_READY', 'Upload all video bytes before committing.');
  return upload;
}
async function commitStudentMedia(env, user, workflow, upload, now, receipt, commitToken) {
  const assignment = await assignmentFor(env, user, workflow.assignment_id, 'member');
  await teacherState(env, assignment.owner_id);
  const renderKey = await reviewFingerprint({id: upload.id,asset_id: upload.asset_id,feedback: []},
    new Map([[upload.asset_id,{...parse(upload.metadata_json),id: upload.asset_id}]]), []);
  const fence = `EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=?
    AND h.latest_workflow_id=? AND h.generation=?)`;
  const fenceArgs = [workflow.destination_key, workflow.id, workflow.generation];
  const body = JSON.parse(workflow.request_json);
  const attemptFence = body.evaluation_attempt_id
    ? " AND EXISTS(SELECT 1 FROM evaluation_attempts e WHERE e.id=? AND e.participant_id=? AND e.assignment_id=? AND e.status='started')"
    : '';
  const attemptArgs = body.evaluation_attempt_id ? [body.evaluation_attempt_id,user.id,workflow.assignment_id] : [];
  const common = [upload.id,workflow.assignment_id,user.id,upload.asset_id,renderKey,now,
    upload.recording_source,upload.evaluation_manifest_json || null];
  const writeSubmission = workflow.expected_asset_id === null
    ? statement(env, `INSERT OR IGNORE INTO submissions(id,assignment_id,participant_id,asset_id,render_key,created_at,
        recording_source,timed_playback_json) SELECT ?,?,?,?,?,?,?,? WHERE ${fence}
        AND NOT EXISTS(SELECT 1 FROM submissions WHERE assignment_id=? AND participant_id=?)${attemptFence}`,
        ...common,...fenceArgs,workflow.assignment_id,user.id,...attemptArgs)
    : statement(env, `UPDATE submissions SET id=?,asset_id=?,render_key=?,created_at=?,recording_source=?,
        timed_playback_json=?,continuity_analysis_status='not_checked',continuity_analysis_details=NULL,
        review_json='{}',version=version+1,published=0,published_asset_id=NULL,
        evaluated_asset_id=NULL,submission_locked=0,publish_id=NULL,published_at=NULL
        WHERE assignment_id=? AND participant_id=? AND asset_id=? AND published=0
        AND submission_locked=0 AND in_progress_locked=0 AND ${fence}${attemptFence}`,
        upload.id,upload.asset_id,renderKey,now,upload.recording_source,upload.evaluation_manifest_json || null,
        workflow.assignment_id,user.id,workflow.expected_asset_id,...fenceArgs,...attemptArgs);
  const committed = `EXISTS(SELECT 1 FROM media_workflows w WHERE w.id=? AND w.status='committed' AND w.commit_token=?)`;
  const statements = [
    writeSubmission,
    statement(env, `UPDATE media_workflows SET status='committed',asset_id=?,result_json=?,commit_token=?,updated_at=?
      WHERE id=? AND status='ready' AND ${fence}
        AND EXISTS(SELECT 1 FROM submissions WHERE id=? AND asset_id=? AND assignment_id=? AND participant_id=?)`,
      upload.asset_id,JSON.stringify(receipt),commitToken,now,workflow.id,...fenceArgs,upload.id,upload.asset_id,workflow.assignment_id,user.id),
    statement(env, `UPDATE uploads SET state='attached' WHERE id=? AND state='complete' AND ${committed}`,
      upload.id,workflow.id,commitToken),
    statement(env, `UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND ${committed}`,
      assignment.owner_id,workflow.id,commitToken),
    statement(env, `UPDATE media_destination_heads SET committed_workflow_id=?,committed_asset_id=?,updated_at=?
      WHERE destination_key=? AND latest_workflow_id=? AND generation=? AND ${committed}`,
      workflow.id,upload.asset_id,now,...fenceArgs,workflow.id,commitToken),
  ];
  if (body.evaluation_attempt_id)
    statements.push(statement(env, `UPDATE evaluation_attempts SET status='submitted',submitted_at=?
      WHERE id=? AND participant_id=? AND status='started' AND ${committed}`,
      now,body.evaluation_attempt_id,user.id,workflow.id,commitToken));
  if (workflow.expected_asset_id)
    statements.push(statement(env, `INSERT OR IGNORE INTO object_deletions(object_key,created_at)
      SELECT object_key,? FROM assets WHERE id=? AND ${committed}`,
      now,workflow.expected_asset_id,workflow.id,commitToken));
  await env.DB.batch(statements);
}
export async function commitMediaWorkflow(env, user, workflowId) {
  let workflow = await getMediaWorkflow(env, user, workflowId);
  if (workflow.status === 'committed') return workflowResult(workflow);
  await assertWorkflowCurrent(env, workflow);
  if (workflow.status !== 'ready') workflowFail('WORKFLOW_NOT_READY', 'Upload all video bytes before committing.');
  if(workflow.protocol_version===2 && workflow.kind==='submission') {
    const receipt=await commitStudentDraftMedia(env,user,{workflow_id:workflow.id});
    return {...receipt,workflow_generation:workflow.generation,generation:workflow.generation};
  }
  await assertAssignmentMediaReady(env, user, workflow);
  const upload = await workflowUploadFor(env, user, workflow);
  if (workflow.kind === 'unit_feedback') await unitFor(env, user, upload.unit_id, true);
  if (workflow.kind === 'unit_comment') await feedbackVideoFor(env, user, upload.feedback_video_id);
  const now = Date.now(), commitToken = uid(), receipt = {workflow_id: workflow.id,status:'committed',asset_id:upload.asset_id,
    destination_key:workflow.destination_key,generation:workflow.generation};
  if (workflow.kind === 'submission') {
    await commitStudentMedia(env, user, workflow, upload, now, receipt, commitToken);
  } else {
    const fence = `EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=?
      AND h.latest_workflow_id=? AND h.generation=?)`;
    const fargs = [workflow.destination_key,workflow.id,workflow.generation];
    const committed = "EXISTS(SELECT 1 FROM media_workflows w WHERE w.id=? AND w.status='committed' AND w.commit_token=?)";
    const statements = [];
    let destinationGuard = '1=1', destinationArgs = [];
    if (workflow.kind === 'assignment') {
      statements.push(statement(env, `UPDATE assignments SET video_asset_id=? WHERE id=? AND video_asset_id IS ?
        AND ${fence}`, upload.asset_id,workflow.assignment_id,workflow.expected_asset_id,...fargs));
      destinationGuard = 'EXISTS(SELECT 1 FROM assignments WHERE id=? AND video_asset_id=?)';
      destinationArgs = [workflow.assignment_id,upload.asset_id];
    } else if (workflow.kind === 'unit_feedback') {
      statements.push(statement(env, `INSERT OR IGNORE INTO unit_feedback_videos(id,unit_id,asset_id,title,created_at)
        SELECT u.id,u.unit_id,u.asset_id,u.video_title,u.created_at FROM uploads u
        WHERE u.id=? AND u.state='complete' AND ${fence}`, upload.id,...fargs));
      destinationGuard = 'EXISTS(SELECT 1 FROM unit_feedback_videos WHERE id=? AND asset_id=?)';
      destinationArgs = [upload.id,upload.asset_id];
    } else if (workflow.kind === 'assignment_inbox') {
      const assignment = await assignmentFor(env, user, upload.assignment_id, 'owner');
      if (assignment.extra_time_seconds !== null || await first(env,
        'SELECT 1 FROM quiz_questions WHERE assignment_id=? LIMIT 1', assignment.id))
        workflowFail('DESTINATION_LOCKED', 'The teacher inbox is only for regular assignments.');
      statements.push(statement(env, `INSERT OR IGNORE INTO assignment_inbox_reviews
        (id,assignment_id,teacher_id,filename,asset_id,render_key,created_at)
        SELECT u.id,u.assignment_id,u.owner_id,u.filename,u.asset_id,'initial',u.created_at
        FROM uploads u WHERE u.id=? AND u.state='complete' AND ${fence}`, upload.id,...fargs));
      destinationGuard = 'EXISTS(SELECT 1 FROM assignment_inbox_reviews WHERE id=? AND asset_id=?)';
      destinationArgs = [upload.id,upload.asset_id];
    }
    statements.push(statement(env, `UPDATE media_workflows SET status='committed',asset_id=?,result_json=?,commit_token=?,updated_at=?
      WHERE id=? AND status='ready' AND ${fence} AND ${destinationGuard}
      AND EXISTS(SELECT 1 FROM assets WHERE id=?)`,upload.asset_id,JSON.stringify(receipt),commitToken,now,workflow.id,
      ...fargs,...destinationArgs,upload.asset_id));
    if (!['evaluated','unit_comment'].includes(workflow.kind))
      statements.push(statement(env, `UPDATE uploads SET state='attached' WHERE id=? AND state='complete' AND ${committed}`,
        upload.id,workflow.id,commitToken));
    if (['assignment','assignment_inbox'].includes(workflow.kind))
      statements.push(statement(env, `UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND ${committed}`,
        user.id,workflow.id,commitToken));
    statements.push(statement(env, `UPDATE media_destination_heads SET committed_workflow_id=?,committed_asset_id=?,updated_at=?
      WHERE destination_key=? AND latest_workflow_id=? AND generation=? AND ${committed}`,
      workflow.id,upload.asset_id,now,...fargs,workflow.id,commitToken));
    await env.DB.batch(statements);
  }
  workflow = await getMediaWorkflow(env, user, workflow.id);
  if (workflow.status !== 'committed') workflowFail('STALE_DESTINATION', 'A newer media workflow owns this destination. Start a new workflow.');
  if(workflow.protocol_version===2) await reconcileReviewPublications(env,user);
  return workflowResult(workflow);
}
export async function discardMediaWorkflow(env, user, id) {
  const workflow = await getMediaWorkflow(env, user, id);
  if(workflow.protocol_version===2 && workflow.kind==='submission')
    return discardStudentDraftWorkflow(env,user,id);
  if (workflow.status === 'discarded') return {workflow_id: id,status: 'discarded'};
  if (workflow.status === 'committed') workflowFail('WORKFLOW_COMMITTED', 'Committed media cannot be discarded.');
  const now = Date.now();
  const result = await run(env, `UPDATE media_workflows SET status='discarded',updated_at=?,lease_token=NULL,lease_until=NULL
    WHERE id=? AND owner_id=? AND status IN ('reserved','uploading','ready','superseded')`, now,id,user.id);
  if (!changes(result)) {
    const current = await getMediaWorkflow(env, user, id);
    if (current.status === 'discarded') return {workflow_id: id,status: 'discarded'};
    if (current.status === 'committed') workflowFail('WORKFLOW_COMMITTED', 'Committed media cannot be discarded.');
    if (current.status === 'expired') workflowFail('WORKFLOW_EXPIRED', 'This media workflow expired. Start a new workflow.', 410);
    workflowFail('WORKFLOW_BUSY', 'This media workflow changed. Retry the request.');
  }
  if (workflow.current_upload_id) {
    const upload = await first(env, 'SELECT * FROM uploads WHERE id=? AND owner_id=?', workflow.current_upload_id, user.id);
    if (upload?.state === 'pending') {
      await run(env, "UPDATE uploads SET state='aborted' WHERE id=? AND state='pending'", upload.id);
      if (env.VIDEOS) await env.VIDEOS.resumeMultipartUpload(upload.object_key,upload.multipart_id).abort().catch(() => {});
    }
    if (upload?.state === 'complete')
      await run(env, 'INSERT OR IGNORE INTO object_deletions(object_key,created_at) VALUES(?,?)',upload.object_key,now);
  }
  return {workflow_id: id,status: 'discarded'};
}
async function mediaWorkflowRoute(req, env, user, path) {
  if (path === '/api/media/workflows' && req.method === 'POST') {
    const body=await req.json();
    if(body.protocol_version===2 && Number((await policyFor(env)).active_protocol)!==2)
      return json({error:{code:'CLIENT_UPDATE_REQUIRED',message:'Lifecycle v2 is not active.'}},426);
    const result = await beginMediaWorkflow(env, user, body);
    return json({workflow: workflowView(result.row)}, result.created ? 201 : 200);
  }
  const byRequest = path.match(/^\/api\/uploads\/by-request\/([^/]+)$/);
  if (byRequest && req.method === 'GET') {
    try {
      return json(await findUploadByClientRequest(env,user,decodeURIComponent(byRequest[1])));
    } catch (error) {
      // The durable client probes for an acknowledgement before its first
      // upload. A missing idempotency key is normal, not a browser resource error.
      if (error?.code === 'WORKFLOW_NOT_FOUND') return json(null);
      throw error;
    }
  }
  const match = path.match(/^\/api\/media\/workflows\/([^/]+)(?:\/(uploads|commit))?$/);
  if (!match) return null;
  const id = decodeURIComponent(match[1]);
  if (req.method === 'GET' && !match[2]) {
    const workflow=await getMediaWorkflow(env,user,id);
    const parts=workflow.current_upload_id?await rows(statement(env,
      'SELECT part_number,part_number AS number,size,etag,verified_sha256 AS sha256 FROM upload_parts WHERE upload_id=? ORDER BY part_number',workflow.current_upload_id)):[];
    return json({workflow:workflowView(workflow),workflow_id:id,workflow_generation:workflow.generation,
      upload_id:workflow.current_upload_id,part_size:PART_SIZE,verified_parts:parts,
      status:workflow.status,asset_id:workflow.asset_id,bytes_complete:['ready','committed'].includes(workflow.status)});
  }
  if (req.method === 'POST' && match[2] === 'uploads') {
    const reserved = await reserveDeferredUpload(env,user,id);
    return json(reserved.body,reserved.created ? 201 : 200);
  }
  if (req.method === 'POST' && match[2] === 'commit')
    return json(await commitMediaWorkflow(env,user,id));
  if (req.method === 'DELETE' && !match[2])
    return json(await discardMediaWorkflow(env,user,id));
  workflowFail('BAD_REQUEST', 'Unsupported workflow action.', 400);
}

async function uploadRoute(req, env, user, path) {
  if (path === '/api/uploads' && req.method === 'POST') {
    const body = await req.json();
    if (body.workflow_id || body.client_request_id) {
      try {
        const workflow = body.workflow_id
          ? await getMediaWorkflow(env, user, body.workflow_id)
          : (await beginMediaWorkflow(env, user, body)).row;
        const session = await reserveDeferredUpload(env, user, workflow.id);
        return json({...session.body, workflow: workflowView(await getMediaWorkflow(env, user, workflow.id))}, session.created ? 201 : 200);
      } catch (error) {return workflowException(error);}
    }
    return startUpload(env, user, body);
  }
  const match = path.match(/^\/api\/uploads\/([^/]+)(?:\/(complete|parts\/([0-9]+)))?$/);
  if (!match) return null;
  if (!env.VIDEOS) throw new HttpError('R2 storage is unavailable.', 503);
  const upload = await ownedUpload(env, user, match[1]);
  const deferred = await first(env, 'SELECT * FROM media_workflow_sessions WHERE upload_id=?', upload.id);
  if (!match[2] && req.method === 'GET') return json({id: upload.id, state: upload.state, kind: upload.kind,
    submission_id: upload.submission_id, render_key: upload.render_key, asset_id: upload.asset_id});
  const multipart = env.VIDEOS.resumeMultipartUpload(upload.object_key, upload.multipart_id);
  if (match[3] && req.method === 'PUT') {
    if (deferred) {
      try {
        const wf = await getMediaWorkflow(env, user, deferred.workflow_id);
        if (wf.current_upload_id !== upload.id || deferred.expires_at <= Date.now())
          workflowFail('UPLOAD_EXPIRED', 'This upload session expired. Reserve another session.', 409);
        await assertWorkflowCurrent(env, wf);
        if (wf.status !== 'uploading') workflowFail('WORKFLOW_NOT_READY', 'This upload is not accepting bytes.');
      } catch (error) {return workflowException(error);}
    }
    if (upload.state !== 'pending') throw new HttpError('The upload is already complete.', 409);
    const number = Number(match[3]), count = Math.ceil(upload.size / PART_SIZE);
    if (!Number.isInteger(number) || number < 1 || number > count) throw new HttpError('Invalid upload part.');
    const expected = number === count ? upload.size - (count - 1) * PART_SIZE : PART_SIZE;
    if (Number(req.headers.get('Content-Length')) !== expected) throw new HttpError('The upload part has an incorrect size.');
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength !== expected) throw new HttpError('The upload was interrupted. Retry this part.');
    const workflow=deferred && await getMediaWorkflow(env,user,deferred.workflow_id);
    const digest=workflow?.protocol_version===2?await lifecycleSha256(new Uint8Array(bytes)):null;
    if(digest) {
      const manifest=validateContentManifest(parse(workflow.content_manifest_json));
      if(manifest.sha256_parts[number-1]!==digest)
        return json({error:{code:'CONTENT_MISMATCH',message:'Upload bytes differ from the frozen manifest.'}},422);
    }
    if (upload.kind === 'evaluated' && number === 1 && new TextDecoder().decode(bytes.slice(4, 8)) !== 'ftyp') throw new HttpError('Publish requires an exported MP4.');
    const part = await multipart.uploadPart(number, bytes);
    const stored=await run(env, `INSERT INTO upload_parts(upload_id,part_number,etag,size,verified_sha256,verified_at)
      SELECT ?,?,?,?,?,? WHERE ? IS NULL OR EXISTS(SELECT 1 FROM media_workflows w
        JOIN media_destination_heads h ON h.destination_key=w.destination_key
        WHERE w.id=? AND w.current_upload_id=? AND w.status='uploading'
        AND h.latest_workflow_id=w.id AND h.generation=w.generation)
      ON CONFLICT(upload_id,part_number) DO UPDATE SET etag=excluded.etag,size=excluded.size,
        verified_sha256=excluded.verified_sha256,verified_at=excluded.verified_at`,
      upload.id,number,part.etag,expected,digest,digest?Date.now():null,digest,workflow?.id||null,upload.id);
    if(!changes(stored)) return json({error:{code:'UPLOAD_EXPIRED',message:'Upload session changed.'}},409);
    return json({...part,number,size:expected,...(digest?{sha256:digest}:{})});
  }
  if (match[2] === 'complete' && req.method === 'POST') {
    if (deferred) {
      try {
        const workflow = await getMediaWorkflow(env, user, deferred.workflow_id);
        if (workflow.current_upload_id !== upload.id)
          workflowFail('STALE_DESTINATION', 'A newer media upload session replaced this one.');
        if (workflow.status === 'ready' && workflow.protocol_version===2 && await protectedWorkflow(env,workflow.id))
          await commitMediaWorkflow(env,user,workflow.id);
        if (workflow.status === 'committed' || workflow.status === 'ready')
          return json({workflow_id: workflow.id,upload_id: upload.id,bytes_complete: true,asset_id: upload.asset_id});
        await assertWorkflowCurrent(env, workflow);
        if (deferred.expires_at <= Date.now())
          workflowFail('UPLOAD_EXPIRED', 'This upload session expired. Reserve another session.');
        if (workflow.status !== 'uploading') workflowFail('WORKFLOW_NOT_READY', 'Upload all video bytes before committing.');
        if(workflow.protocol_version===2) {
          const manifest=validateContentManifest(parse(workflow.content_manifest_json));
          const verified=await rows(statement(env,'SELECT * FROM upload_parts WHERE upload_id=? ORDER BY part_number',upload.id));
          if(verified.length!==manifest.sha256_parts.length || verified.some((p,i)=>p.part_number!==i+1 ||
            p.verified_sha256!==manifest.sha256_parts[i] || p.size!==Math.min(PART_SIZE,upload.size-i*PART_SIZE)))
            workflowFail('CONTENT_MISMATCH','Verified parts do not match the frozen manifest.',422);
        }
        if (upload.kind === 'evaluated') {
          const source = await teacherSubmission(env, user, upload.submission_id);
          if (source.published || source.asset_id !== upload.source_asset_id ||
            source.render_key !== upload.render_key || source.version !== upload.expected_version)
            workflowFail('DESTINATION_LOCKED', 'The review changed during upload.');
        }
        const completed = await completeUploadBytes(env, upload);
        const updated = await run(env, `UPDATE media_workflows SET status='ready',asset_id=?,updated_at=?
          WHERE id=? AND status='uploading' AND current_upload_id=?
          AND EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=media_workflows.destination_key
            AND h.latest_workflow_id=media_workflows.id AND h.generation=media_workflows.generation)`,
          completed.asset_id,Date.now(),workflow.id,upload.id);
        if (!changes(updated)) {
          const concurrent = await getMediaWorkflow(env, user, workflow.id);
          if (['ready','committed'].includes(concurrent.status) && concurrent.asset_id === completed.asset_id)
            return json({workflow_id: workflow.id,upload_id: upload.id,bytes_complete: true,asset_id: completed.asset_id});
          workflowFail('STALE_DESTINATION', 'A newer media workflow owns this destination. Start a new workflow.');
        }
        // A final intent or saved feedback binding is already durable. Finish
        // its server transition here even if the browser loses this response
        // and never sends the subsequent workflow-commit request.
        if(workflow.protocol_version===2 && await protectedWorkflow(env,workflow.id))
          await commitMediaWorkflow(env,user,workflow.id);
        return json({workflow_id: workflow.id,upload_id: upload.id,bytes_complete: true,asset_id: completed.asset_id},201);
      } catch (error) {return workflowException(error);}
    }
    if (upload.state === 'attached' && upload.kind === 'assignment') {
      const asset = await first(env, 'SELECT * FROM assets WHERE id=?', upload.asset_id);
      return json({upload_id: upload.id, asset: asset ? assetView(asset) : null}, 201);
    }
    if (upload.kind === 'evaluated' && upload.state !== 'attached') {
      const source = await teacherSubmission(env, user, upload.submission_id);
      if (source.published || source.asset_id !== upload.source_asset_id || source.render_key !== upload.render_key || source.version !== upload.expected_version) {
        throw new HttpError('The review changed during upload. Publish it again.', 409);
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
    if (upload.kind === 'unit_feedback') {
      // Attach and mark complete in one transaction; retries never duplicate or resurrect a removed video.
      await unitFor(env, user, upload.unit_id, true);
      await env.DB.batch([statement(env, `INSERT OR IGNORE INTO unit_feedback_videos(id,unit_id,asset_id,title,created_at)
        SELECT id,unit_id,asset_id,video_title,created_at FROM uploads WHERE id=? AND state='complete'`, upload.id),
      statement(env, "UPDATE uploads SET state='attached' WHERE id=? AND state='complete'", upload.id)]);
      if (!await first(env, 'SELECT 1 FROM unit_feedback_videos WHERE id=?', upload.id)) throw new HttpError('This feedback video was removed.', 409);
    }
    if (upload.kind === 'assignment_inbox') {
      const assignment = await assignmentFor(env, user, upload.assignment_id, 'owner');
      if (assignment.extra_time_seconds !== null || await first(env,
        'SELECT 1 FROM quiz_questions WHERE assignment_id=? LIMIT 1', assignment.id)) {
        throw new HttpError('The teacher inbox is only available for regular assignments.', 409);
      }
      await env.DB.batch([statement(env, `INSERT OR IGNORE INTO assignment_inbox_reviews
        (id,assignment_id,teacher_id,filename,asset_id,render_key,created_at)
        SELECT id,assignment_id,owner_id,filename,asset_id,'initial',created_at
        FROM uploads WHERE id=? AND kind='assignment_inbox' AND state IN ('complete','attached')`, upload.id),
        statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id)]);
    }
    if (upload.kind === 'assignment') {
      await assignmentFor(env, user, upload.assignment_id, 'owner');
      const attached = await env.DB.batch([
        statement(env, `UPDATE assignments SET video_asset_id=? WHERE id=? AND EXISTS(SELECT 1 FROM uploads WHERE id=? AND state='complete')`, upload.asset_id, upload.assignment_id, upload.id),
        statement(env, "UPDATE uploads SET state='attached' WHERE id=? AND state='complete'", upload.id),
        statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND changes()=1', user.id),
      ]);
      if (!changes(attached[1])) throw new HttpError('This assignment upload was already attached.', 409);
    }
    // Comment media remains claimable until the parent comment is posted.
    if (!['evaluated', 'unit_comment'].includes(upload.kind)) await run(env, "UPDATE uploads SET state='attached' WHERE id=?", upload.id);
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
// Freeze only the selected clips and their captions. A student receives this
// published review, never the teacher's private library catalogue.
function publishedReviewSnapshot(saved, library) {
  const descriptions = new Map((library || []).map(entry => [entry.id, entry.description || '']));
  const freezeClip = clip => {
    if (!clip) return clip;
    const subtitle = clip.subtitle ?? descriptions.get(clip.library_id) ?? clip.note ?? '';
    return {...clip, subtitle};
  };
  return {...saved,
    feedback: (saved.feedback || []).map(row => ({...row, clips: (row.clips || []).map(freezeClip)})),
    correction: saved.correction ? freezeClip(saved.correction) : undefined};
}
async function publish(env, user, body) {
  const source = await teacherSubmission(env, user, body.submission_id);
  if (source.published) return json({published: true, asset_id: source.published_asset_id || source.asset_id,
    playback_mode: source.published_asset_id ? 'rendered' : 'timeline'});
  const ownerState = await teacherState(env, user.id);
  const saved = parse(source.review_json);
  if ((!source.generic && !source.in_progress_locked) || !isReviewComplete(saved) || !hasRenderableContent(saved))
    throw new HttpError('Save the review progress lock and complete feedback before publishing.', 409);
  const available = await visibleAssets(env, user, 'teaching');
  const assets = new Map(available.map(asset => [asset.id, asset]));
  if (!assets.has(source.asset_id)) throw new HttpError('The student video is unavailable.', 409);
  validFeedback(saved, assets, source.asset_id);
  const finalReview = publishedReviewSnapshot(saved, parse(ownerState.library_json));
  const token = uid(), publishedAt = Date.now();
  const table = source.generic ? 'assignment_inbox_reviews' : 'submissions';
  const publicationGuard = `EXISTS(SELECT 1 FROM ${table} WHERE id=? AND publish_id=?)`;
  try {
    const result = await env.DB.batch([
      statement(env, `UPDATE ${table} SET published=1,submission_locked=1,
        review_json=?,publish_id=?,published_at=?,version=version+1 WHERE id=? AND published=0
        AND asset_id=? AND render_key=? AND version=?`,
      JSON.stringify(finalReview), token, publishedAt, source.id, source.asset_id, source.render_key, source.version),
      statement(env, `UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND ${publicationGuard}`, user.id, source.id, token),
    ]);
    if (!changes(result[0])) {
      const current = await teacherSubmission(env, user, source.id);
      if (current.published) return json({published: true, asset_id: current.published_asset_id || current.asset_id,
        playback_mode: current.published_asset_id ? 'rendered' : 'timeline'});
      throw new HttpError('The review changed during publication. Reload and retry.', 409);
    }
  } catch (error) {
    const committed = await first(env, `SELECT 1 FROM ${table} WHERE id=? AND publish_id=?`, source.id, token);
    if (!committed) throw error;
  }
  // The student recording and the selected R2 library clips remain separate.
  // No rendering, upload, replacement, or original-video deletion occurs.
  return json({published: true, asset_id: source.asset_id, playback_mode: 'timeline'});
}
export async function serveMedia(req, env, user) {
  if (!env.VIDEOS) throw new HttpError('R2 storage is unavailable.', 503);
  const id = decodeURIComponent(new URL(req.url).pathname.slice('/media/'.length));
  const asset = await visibleAsset(env, user, id);
  // Workflow bytes stay private until the D1 destination commit, including to the uploader.
  const uncommitted = await first(env, "SELECT 1 FROM media_workflows WHERE asset_id=? AND status<>'committed'", id);
  if (uncommitted || !asset || (asset.archive_expires_at && asset.archive_expires_at <= Date.now())) throw new HttpError('This video is unavailable to this account.', 403);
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
// Thumbnails are separate private R2 objects; the existing D1 asset record
// supplies stable identity and ownership, so no second image database is needed.
export async function serveThumbnail(req, env, user, path) {
  if (!env.VIDEOS) throw new HttpError('R2 storage is unavailable.', 503);
  const match = /^\/api\/thumbnails\/([^/]+)\/(small|large)$/.exec(path);
  if (!match) throw new HttpError('Thumbnail not found.', 404);
  const [, id, size] = match;
  if (!/^[a-zA-Z0-9:_-]{1,128}$/.test(id)) throw new HttpError('Invalid thumbnail asset.', 400);
  if (!['GET', 'HEAD', 'PUT'].includes(req.method)) throw new HttpError('Unsupported thumbnail action.', 405);
  const asset = await visibleAsset(env, user, id);
  const uncommitted = await first(env, "SELECT 1 FROM media_workflows WHERE asset_id=? AND status<>'committed'", id);
  if (!asset || uncommitted || asset.archive_deleted_at ||
      (asset.archive_expires_at && asset.archive_expires_at <= Date.now()))
    throw new HttpError('This video is unavailable to this account.', 403);
  const key = thumbnailKey(id, size);
  if (req.method === 'PUT') {
    if (asset.owner_id !== user.id) throw new HttpError('Only the video owner may upload thumbnails.', 403);
    if (req.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'image/jpeg')
      throw new HttpError('Thumbnails must be JPEG images.', 415);
    const length = Number(req.headers.get('Content-Length') || 0);
    if (length > MAX_THUMBNAIL) throw new HttpError('Thumbnail is too large.', 413);
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_THUMBNAIL ||
        bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9)
      throw new HttpError('Invalid JPEG thumbnail.', 400);
    await env.VIDEOS.put(key, bytes, {httpMetadata: {contentType:'image/jpeg'}});
    return json({asset_id:id, size}, 201);
  }
  const object = req.method === 'HEAD' ? await env.VIDEOS.head(key) : await env.VIDEOS.get(key);
  if (!object) {
    if (req.method === 'HEAD') return new Response(null, {status:204,
      headers:{'Cache-Control':'private, no-store','X-Thumbnail-Missing':'1'}});
    // Missing thumbnails are normal for pre-migration Library assets.
    // A 200 placeholder keeps cards useful and avoids browser console 404s,
    // while HEAD's X-Thumbnail-Missing header signals that Preview must backfill.
    const [width,height] = size === 'small' ? [160,90] : [640,360];
    const placeholder = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#18211f"/><g transform="translate(${width / 2} ${height / 2})"><circle r="${Math.round(height * .2)}" fill="none" stroke="#53645f" stroke-width="2"/><path d="M-${Math.round(height * .055)} -${Math.round(height * .09)} L${Math.round(height * .12)} 0 L-${Math.round(height * .055)} ${Math.round(height * .09)} Z" fill="#7e9690"/></g></svg>`;
    return new Response(placeholder, {headers:{'Content-Type':'image/svg+xml',
      'Cache-Control':'private, no-store', 'X-Thumbnail-Missing':'1', 'X-Content-Type-Options':'nosniff'}});
  }
  const headers = new Headers({'Content-Type':'image/jpeg', 'Content-Length':String(object.size),
    'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff'});
  if (object.httpEtag) headers.set('ETag', object.httpEtag);
  return new Response(req.method === 'HEAD' ? null : object.body, {headers});
}
export async function handleLms(req, env, user, path) {
  // The additive v2 endpoints are inaccessible until the database policy
  // explicitly activates them. After activation, legacy writes fail closed
  // before they can bypass final-intent and review guards.
  const lifecycle = await handleLifecycleRoute(req, env, user, path);
  if (lifecycle) return lifecycle;
  if (path.startsWith('/api/thumbnails/')) return serveThumbnail(req, env, user, path);
  const policy=await policyFor(env);
  if(Number(policy.active_protocol)===2 && ['POST','PUT','DELETE','PATCH'].includes(req.method) &&
    (path.startsWith('/api/uploads')||path.startsWith('/api/media/workflows'))) {
    let wf=null;
    if(path==='/api/media/workflows'||path==='/api/uploads') {
      const body=await req.clone().json();
      if(body.workflow_id) wf=await first(env,'SELECT * FROM media_workflows WHERE id=? AND owner_id=?',body.workflow_id,user.id);
      else if(path==='/api/media/workflows' && body.protocol_version===2) wf={protocol_version:2};
    } else if(path.startsWith('/api/uploads/')) {
      wf=await first(env,`SELECT w.* FROM media_workflows w JOIN media_workflow_sessions s ON s.workflow_id=w.id
        WHERE s.upload_id=? AND w.owner_id=?`,path.split('/')[3],user.id);
    } else wf=await first(env,'SELECT * FROM media_workflows WHERE id=? AND owner_id=?',path.split('/')[4],user.id);
    if(wf?.protocol_version!==2) return json({error:{code:'CLIENT_UPDATE_REQUIRED',message:'A manifested v2 workflow is required.'}},426);
  }
  if (path === '/api/lms/studio-view' && req.method === 'PUT') {
    const view = (await req.json()).view;
    if (!['teaching', 'participating'].includes(view)) throw new HttpError('Choose a teaching or participating view.');
    await run(env, 'UPDATE users SET studio_view=? WHERE id=?', view, user.id);
    return json({studio_view: view});
  }
  if (path === '/api/lms/dashboard' && req.method === 'GET') return json(await dashboard(env, user));

  // Quiz questions share the assignment's class membership permissions. Correct choices
  // and editing controls never leave this endpoint for student accounts.
  const quizRoute = path.match(/^\/api\/assignments\/([^/]+)\/quiz(?:\/(questions|answers)(?:\/([^/]+))?)?$/);
  if (quizRoute) {
    const assignment = await assignmentFor(env, user, quizRoute[1]);
    const owner = assignment.owner_id === user.id;
    const section = quizRoute[2] || '';
    const questionId = quizRoute[3] || '';
    if (!section && req.method === 'GET') {
      const found = await rows(statement(env, 'SELECT q.*,(SELECT COUNT(*) FROM quiz_answers a WHERE a.question_id=q.id) AS answer_count FROM quiz_questions q WHERE q.assignment_id=? ORDER BY q.at_seconds,q.created_at,q.id', assignment.id));
      const answers = owner ? [] : await rows(statement(env, 'SELECT a.question_id FROM quiz_answers a JOIN quiz_questions q ON q.id=a.question_id WHERE q.assignment_id=? AND a.participant_id=?', assignment.id, user.id));
      return json({assignment_id: assignment.id, video_asset_id: assignment.video_asset_id,
        questions: found.map(row => ({id: row.id, at_seconds: row.at_seconds,
          question_type: row.question_type, prompt: row.prompt, options: parse(row.options_json),
          ...(owner ? {correct_option: row.correct_option, answer_count: row.answer_count} : {})})),
        answered_question_ids: answers.map(row => row.question_id)});
    }
    if (section === 'answers' && !questionId && req.method === 'GET') {
      if (!owner) throw new HttpError('Only the class teacher can view the answer sheet.', 403);
      const questions = await rows(statement(env, 'SELECT id,at_seconds,prompt,question_type,options_json,correct_option FROM quiz_questions WHERE assignment_id=? ORDER BY at_seconds,created_at,id', assignment.id));
      const submitted = await rows(statement(env, `SELECT qa.question_id,qa.participant_id,qa.answer,qa.answered_at,u.display_name,u.email
        FROM quiz_answers qa JOIN quiz_questions q ON q.id=qa.question_id
        JOIN users u ON u.id=qa.participant_id WHERE q.assignment_id=? ORDER BY u.display_name,qa.answered_at`, assignment.id));
      const participants = new Map();
      const byQuestion = new Map(questions.map(q => [q.id, q]));
      for (const entry of submitted) {
        let participant = participants.get(entry.participant_id);
        if (!participant) {
          participant = {id:entry.participant_id,name:entry.display_name || entry.email || 'Student',correct:0,wrong:0,ungraded:0,answers:[]};
          participants.set(entry.participant_id, participant);
        }
        const question = byQuestion.get(entry.question_id);
        if (!question) continue;
        const correct = question.question_type === 'multiple_choice' ? Number(entry.answer) === Number(question.correct_option) : null;
        if (correct === true) participant.correct++;
        else if (correct === false) participant.wrong++;
        else participant.ungraded++;
        participant.answers.push({question_id:entry.question_id,answer:entry.answer,correct,answered_at:entry.answered_at});
      }
      return json({assignment_id:assignment.id,questions:questions.map(q=>({
        id:q.id,at_seconds:q.at_seconds,prompt:q.prompt,question_type:q.question_type,
        options:parse(q.options_json),correct_option:q.correct_option
      })),students:[...participants.values()]});
    }
    if (section === 'questions') {
      if (!owner) throw new HttpError('Only the class teacher can edit quiz questions.', 403);
      const previous = questionId ? await first(env, 'SELECT * FROM quiz_questions WHERE id=? AND assignment_id=?', questionId, assignment.id) : null;
      if (questionId && !previous) throw new HttpError('Quiz question not found.', 404);
      if (questionId && await first(env, 'SELECT 1 FROM quiz_answers WHERE question_id=?', questionId))
        throw new HttpError('This question already has student answers and cannot be changed or removed.', 409);
      if (req.method === 'DELETE' && questionId) {
        await env.DB.batch([statement(env, 'DELETE FROM quiz_questions WHERE id=? AND assignment_id=?', questionId, assignment.id),
          statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id)]);
        return json({ok: true});
      }
      if ((req.method !== 'POST' || questionId) && (req.method !== 'PATCH' || !questionId))
        throw new HttpError('Unsupported quiz question action.', 405);
      if (assignment.extra_time_seconds !== null) throw new HttpError('Timed evaluations cannot contain video quiz questions.', 409);
      if (!assignment.video_asset_id) throw new HttpError('Upload a video before adding quiz questions.', 409);
      const media = await first(env, 'SELECT metadata_json FROM assets WHERE id=?', assignment.video_asset_id);
      const duration = Number(parse(media?.metadata_json).duration);
      if (!(duration > 0)) throw new HttpError('The video duration is unavailable.', 409);
      const body = await req.json();
      const at = Number(body.at_seconds);
      if (!Number.isFinite(at) || at < 0 || at > duration) throw new HttpError('Choose a timestamp within the video.');
      const type = body.question_type;
      if (!['multiple_choice', 'open_ended'].includes(type)) throw new HttpError('Choose a valid question type.');
      const prompt = text(body.prompt, 2000);
      const choices = type === 'multiple_choice' ? body.options : [];
      if (type === 'multiple_choice' && (!Array.isArray(choices) || choices.length < 2 || choices.length > 6))
        throw new HttpError('Multiple-choice questions need between two and six options.');
      const options = type === 'multiple_choice' ? choices.map(choice => text(choice, 300)) : [];
      const correct = type === 'multiple_choice' ? Number(body.correct_option) : null;
      if (type === 'multiple_choice' && (!Number.isInteger(correct) || correct < 0 || correct >= options.length))
        throw new HttpError('Select one correct answer.');
      const id = questionId || uid();
      await env.DB.batch([statement(env, questionId
        ? 'UPDATE quiz_questions SET at_seconds=?,question_type=?,prompt=?,options_json=?,correct_option=? WHERE id=? AND assignment_id=?'
        : 'INSERT INTO quiz_questions(at_seconds,question_type,prompt,options_json,correct_option,id,assignment_id,created_at) VALUES(?,?,?,?,?,?,?,?)',
        at, type, prompt, JSON.stringify(options), correct, id, assignment.id, ...(questionId ? [] : [Date.now()])),
        statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id)]);
      return json({id}, questionId ? 200 : 201);
    }
    if (section === 'answers' && !questionId && req.method === 'POST') {
      if (owner) throw new HttpError('Open student mode to answer this quiz.', 403);
      const body = await req.json();
      const next = await first(env, 'SELECT q.* FROM quiz_questions q WHERE q.assignment_id=? AND NOT EXISTS(SELECT 1 FROM quiz_answers a WHERE a.question_id=q.id AND a.participant_id=?) ORDER BY q.at_seconds,q.created_at,q.id LIMIT 1', assignment.id, user.id);
      if (!next || next.id !== body.question_id) throw new HttpError('Answer the next unanswered question before continuing.', 409);
      let answer;
      if (next.question_type === 'multiple_choice') {
        const index = Number(body.answer), choices = parse(next.options_json);
        if (!Number.isInteger(index) || index < 0 || index >= choices.length)
          throw new HttpError('Select one answer.');
        answer = String(index);
      } else {
        answer = text(body.answer, 3000);
      }
      const result = await run(env, 'INSERT OR IGNORE INTO quiz_answers(question_id,participant_id,answer,answered_at) VALUES(?,?,?,?)', next.id, user.id, answer, Date.now());
      if (!changes(result)) throw new HttpError('This question was already answered.', 409);
      return json({ok: true, question_id: next.id}, 201);
    }
    throw new HttpError('Unsupported quiz action.', 405);
  }

  const feedback = await unitFeedbackRoute(req, env, user, path);
  if (feedback) return feedback;
  if (path === '/api/teacher/review-in-progress' && req.method === 'POST')
    return markReviewInProgress(env, user, await req.json());
  const continuityRoute = path.match(/^\/api\/student\/submissions\/([^/]+)\/continuity-analysis$/);
  if (continuityRoute && req.method === 'POST') {
    const body = await req.json();
    const status = body.status;
    if (!['skipped','no_obvious_anomaly','possible_discontinuity'].includes(status))
      throw new HttpError('Invalid continuity analysis result.');
    const submission = await first(env, `SELECT s.id,s.asset_id,s.recording_source,a.extra_time_seconds,a.continuous_recording_only
      FROM submissions s JOIN assignments a ON a.id=s.assignment_id WHERE s.id=? AND s.participant_id=?`, continuityRoute[1], user.id);
    if (!submission) throw new HttpError('This submission is unavailable.', 404);
    if (submission.asset_id !== body.asset_id || submission.recording_source !== 'uploaded' ||
        submission.extra_time_seconds !== null || !submission.continuous_recording_only)
      throw new HttpError('The recording or assignment changed. Discard the old analysis.', 409);
    const seconds = Array.isArray(body.suspected_seconds)
      ? body.suspected_seconds.filter(x => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 86400).slice(0, 12)
      : [];
    const detail = status === 'possible_discontinuity' ? JSON.stringify({suspected_seconds: seconds}) : null;
    await run(env, `UPDATE submissions SET continuity_analysis_status=?,continuity_analysis_details=?
      WHERE id=? AND participant_id=? AND asset_id=? AND recording_source='uploaded'`,
      status, detail, submission.id, user.id, submission.asset_id);
    return json({ok:true});
  }
  if (path === '/api/student/replace-check' && req.method === 'POST')
    return checkStudentReplace(env, user, (await req.json()).assignment_id);
  // A student opening the recorder must never acquire or propagate a review lock.
  if (path === '/api/student/re-record-check' && req.method === 'GET')
    return checkStudentReplace(env, user, new URL(req.url).searchParams.get('assignment_id'));
  if (path === '/api/state') {
    const view = requestedView(req);
    if (req.method === 'GET') return json(await workspace(env, user, view));
    if (req.method === 'POST' && view === 'teaching') return saveWorkspace(env, user, await req.json());
    if (req.method === 'POST') throw new HttpError('Participating workspaces are read-only except for video submissions.', 403);
  }
  const libraryDelete = /^\/api\/library\/([^/]+)$/.exec(path);
  if (libraryDelete && req.method === 'DELETE')
    return deleteLibraryEntry(env, user, decodeURIComponent(libraryDelete[1]), await req.json());
  if (path === '/api/health' && req.method === 'GET') return json({ok: !!env.VIDEOS, storage: 'Cloudflare R2'});
  const inboxRoute = path.match(/^\/api\/assignments\/([^/]+)\/generic-videos$/);
  if (inboxRoute && req.method === 'GET') {
    await assignmentFor(env, user, inboxRoute[1], 'owner');
    const videos = await rows(statement(env, `SELECT up.id,up.asset_id,up.filename,up.created_at
      FROM uploads up WHERE up.assignment_id=? AND up.kind='assignment_inbox' AND up.state='attached'
      ORDER BY up.created_at DESC,up.id DESC`, inboxRoute[1]));
    return json({videos});
  }
  if (path.startsWith('/api/media/workflows') || path.startsWith('/api/uploads/by-request/')) {
    try {return await mediaWorkflowRoute(req, env, user, path) || json({error: {code: 'WORKFLOW_NOT_FOUND', message: 'This media workflow is unavailable.'}}, 404);}
    catch (error) {return workflowException(error);}
  }
  const upload = await uploadRoute(req, env, user, path);
  if (upload) return upload;
  if (path === '/api/teacher/publish' && req.method === 'POST') return publish(env, user, await req.json());
  if (path === '/api/playback-error' && req.method === 'POST') return json({ok: true});
  const attemptsRoute = path.match(/^\/api\/assignments\/([^/]+)\/evaluation-attempts(?:\/([^/]+))?$/);
  if (attemptsRoute) {
    const assignmentId = attemptsRoute[1], attemptId = attemptsRoute[2];
    if (req.method === 'POST' && !attemptId) {
      const assignment = await assignmentFor(env, user, assignmentId, 'member');
      if (assignment.extra_time_seconds === null || !assignment.video_asset_id) throw new HttpError('This assignment is not a timed evaluation.', 409);
      const existingSubmission = await first(env, 'SELECT * FROM submissions WHERE assignment_id=? AND participant_id=?', assignment.id, user.id);
      if (existingSubmission?.published || existingSubmission?.submission_locked) throw new HttpError('This assignment is closed for submissions.', 409);
      const body = await req.json(), requestId = text(body.request_id, 100);
      const media = await first(env, 'SELECT metadata_json FROM assets WHERE id=?', assignment.video_asset_id);
      const duration = Number(parse(media?.metadata_json).duration);
      if (!(duration > 0)) throw new HttpError('The assignment video duration is unavailable.', 409);
      const limit = Number(assignment.max_attempts) || 1;
      const previous = await first(env, 'SELECT * FROM evaluation_attempts WHERE assignment_id=? AND participant_id=?', assignment.id, user.id);
      let removedMedia = [];
      if (!previous) {
        await run(env, `INSERT OR IGNORE INTO evaluation_attempts(id,request_id,assignment_id,participant_id,teacher_asset_id,teacher_duration,extra_time_seconds,started_at,attempt_count)
          VALUES(?,?,?,?,?,?,?,?,1)`, uid(), requestId, assignment.id, user.id, assignment.video_asset_id, duration, assignment.extra_time_seconds, Date.now());
      } else if (previous.request_id !== requestId) {
        if (previous.attempt_count >= limit) throw new HttpError('You have used all allowed attempts for this assignment.', 409);
        const mediaIds = new Set([existingSubmission?.asset_id, existingSubmission?.evaluated_asset_id, existingSubmission?.published_asset_id,
          ...(existingSubmission ? [...(parse(existingSubmission.review_json).feedback || []).flatMap(row => (row.clips || []).map(clip => clip.asset_id)),
            parse(existingSubmission.review_json).correction?.asset_id] : [])].filter(Boolean));
        const candidateMedia = [...mediaIds];
        const nextId = uid(), now = Date.now();
        const claim = `EXISTS(SELECT 1 FROM evaluation_attempts WHERE id=? AND request_id=? AND assignment_id=? AND participant_id=?)`;
        await env.DB.batch([
          statement(env, `UPDATE evaluation_attempts SET id=?,request_id=?,teacher_asset_id=?,teacher_duration=?,extra_time_seconds=?,
          status='started',started_at=?,submitted_at=NULL,attempt_count=attempt_count+1
          WHERE assignment_id=? AND participant_id=? AND id=? AND request_id=? AND attempt_count<?`,
          nextId, requestId, assignment.video_asset_id, duration, assignment.extra_time_seconds, now,
          assignment.id, user.id, previous.id, previous.request_id, limit),
          statement(env, `UPDATE uploads SET state='aborted' WHERE evaluation_attempt_id=? AND state IN ('pending','complete') AND ${claim}`,
            previous.id, nextId, requestId, assignment.id, user.id),
          ...candidateMedia.map(id => statement(env, `INSERT OR IGNORE INTO object_deletions(object_key,created_at)
            SELECT object_key,? FROM assets WHERE id=? AND ${claim}`, now, id, nextId, requestId, assignment.id, user.id)),
          statement(env, `DELETE FROM submissions WHERE assignment_id=? AND participant_id=? AND ${claim}`,
            assignment.id, user.id, nextId, requestId, assignment.id, user.id),
          statement(env, `UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND ${claim}`,
            user.id, nextId, requestId, assignment.id, user.id),
        ]);
        removedMedia = candidateMedia;
      }
      const attempt = await first(env, 'SELECT * FROM evaluation_attempts WHERE assignment_id=? AND participant_id=?', assignment.id, user.id);
      if (attempt?.request_id !== requestId) throw new HttpError('The evaluation attempt has changed. Refresh and try again.', 409);
      if (removedMedia.length && env.VIDEOS) await scheduledCleanup(env).catch(error => console.error('Attempt media cleanup will retry', error));
      return json({attempt: {id: attempt.id, status: attempt.status, teacher_asset_id: attempt.teacher_asset_id,
        teacher_duration: attempt.teacher_duration, extra_time_seconds: attempt.extra_time_seconds, started_at: attempt.started_at,
        attempt_count: attempt.attempt_count, max_attempts: limit}, removed_asset_ids: removedMedia}, 201);
    }
    const assignment = await assignmentFor(env, user, assignmentId, 'owner');
    if (req.method === 'GET' && !attemptId) {
      const attempts = await rows(statement(env, `SELECT e.id,e.status,e.started_at,e.submitted_at,e.attempt_count,u.display_name,u.email
        FROM evaluation_attempts e JOIN users u ON u.id=e.participant_id WHERE e.assignment_id=? ORDER BY e.started_at DESC`, assignment.id));
      return json({attempts});
    }
    if (req.method === 'DELETE' && attemptId) {
      const attempt = await first(env, 'SELECT * FROM evaluation_attempts WHERE id=? AND assignment_id=?', attemptId, assignment.id);
      if (!attempt) throw new HttpError('This evaluation attempt is no longer available.', 404);
      // Reset removes the student's entire submission, not only the attempt flag.
      // Queue unique media objects for the existing reference-aware R2 cleanup.
      const previous = await first(env, 'SELECT * FROM submissions WHERE assignment_id=? AND participant_id=?', assignment.id, attempt.participant_id);
      const mediaIds = new Set([previous?.asset_id, previous?.evaluated_asset_id, previous?.published_asset_id,
        ...(previous ? [ ...(parse(previous.review_json).feedback || []).flatMap(row => (row.clips || []).map(clip => clip.asset_id)),
          parse(previous.review_json).correction?.asset_id ] : [])].filter(Boolean));
      const removedMedia = [...mediaIds].filter(Boolean);
      const now = Date.now();
      const batch = [
        statement(env, "UPDATE uploads SET state='aborted' WHERE evaluation_attempt_id=? AND state IN ('pending','complete')", attempt.id),
        ...removedMedia.map(id => statement(env, 'INSERT OR IGNORE INTO object_deletions(object_key,created_at) SELECT object_key,? FROM assets WHERE id=?', now, id)),
        statement(env, 'DELETE FROM submissions WHERE assignment_id=? AND participant_id=?', assignment.id, attempt.participant_id),
        statement(env, 'DELETE FROM evaluation_attempts WHERE id=?', attempt.id),
        statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id),
      ];
      await env.DB.batch(batch);
      // Media cleanup also checks other live references before deleting an object.
      if (env.VIDEOS) await scheduledCleanup(env).catch(error => console.error('Reset media cleanup will retry', error));
      return json({ok: true, removed_submission: !!previous});
    }
    throw new HttpError('Unsupported evaluation attempt action.', 405);
  }
  const membership = path.match(/^\/api\/classes\/([^/]+)\/members\/([^/]+)$/);
  if (membership && req.method === 'DELETE') {
    if (!await first(env, 'SELECT 1 FROM classes WHERE id=? AND owner_id=?', membership[1], user.id)) throw new HttpError('This class is unavailable.', 403);
    const result = await run(env, 'DELETE FROM class_memberships WHERE id=? AND class_id=?', decodeURIComponent(membership[2]), membership[1]);
    if (!changes(result)) throw new HttpError('This class member is no longer available.', 404);
    await run(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id);
    return json({ok: true});
  }
  const edit = path.match(/^\/api\/(classes|units|assignments)\/([^/]+)$/);
  if (edit && ['PATCH', 'DELETE'].includes(req.method)) {
    const [, kind, id] = edit;
    const table = kind;
    const ownerJoin = kind === 'classes' ? 'classes c' : kind === 'units'
      ? 'units u JOIN classes c ON c.id=u.class_id'
      : 'assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id';
    const idColumn = kind === 'classes' ? 'c.id' : kind === 'units' ? 'u.id' : 'a.id';
    if (!await first(env, `SELECT 1 FROM ${ownerJoin} WHERE ${idColumn}=? AND c.owner_id=?`, id, user.id))
      throw new HttpError('This item is unavailable.', 404);
    if (req.method === 'DELETE') {
      const protectedSql = kind === 'classes'
        ? 'SELECT 1 FROM units u JOIN assignments a ON a.unit_id=u.id WHERE u.class_id=? AND a.has_submissions=1'
        : kind === 'units'
          ? 'SELECT 1 FROM assignments WHERE unit_id=? AND has_submissions=1'
          : 'SELECT 1 FROM assignments WHERE id=? AND has_submissions=1';
      if (await first(env, protectedSql, id)) throw new HttpError('Cannot delete: this branch has received student submissions.', 409);
      try {
        await env.DB.batch([statement(env, `DELETE FROM ${table} WHERE id=?`, id),
          statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id)]);
      } catch (error) {
        if (/student submissions|FOREIGN KEY constraint/i.test(String(error))) throw new HttpError('Cannot delete: this branch contains student submissions or dependent records.', 409);
        throw error;
      }
      return json({ok:true});
    }
    const body = await req.json();
    const column = kind === 'classes' ? 'name' : kind === 'units' ? 'title' : 'instructions';
    const value = text(kind === 'classes' ? body.name : kind === 'units' ? body.title : body.description, kind === 'assignments' ? 10000 : 200);
    let extraTime = null, maxAttempts = 1, continuousRecordingOnly = 0;
    if (kind === 'assignments') {
      maxAttempts = body.max_attempts === undefined || Number(body.max_attempts) === 0 ? 1 : Number(body.max_attempts);
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100)
        throw new HttpError('Number of attempts must be a whole number from 1 to 100.');
      extraTime = body.extra_time_seconds === null || body.extra_time_seconds === undefined || body.extra_time_seconds === '' ? null : Number(body.extra_time_seconds);
      if (extraTime !== null && (!Number.isInteger(extraTime) || extraTime < 0 || extraTime > 3600)) throw new HttpError('Extra time must be a whole number from 0 to 3600 seconds.');
      if (extraTime !== null && body.youtube_video_id) throw new HttpError('Remove the YouTube resource before enabling a timed evaluation.');
      if (extraTime !== null && await first(env, 'SELECT 1 FROM quiz_questions WHERE assignment_id=? LIMIT 1', id)) throw new HttpError('A video quiz cannot also be a timed evaluation.', 409);
      // Timed settings may be saved before the teacher video finishes its durable
      // background upload. Student attempt creation still requires video_asset_id.
      const hasQuiz = !!await first(env, 'SELECT 1 FROM quiz_questions WHERE assignment_id=? LIMIT 1', id);
      continuousRecordingOnly = extraTime === null && !hasQuiz && body.continuous_recording_only === true ? 1 : 0;
    }
    await env.DB.batch([statement(env, kind === 'assignments' ? 'UPDATE assignments SET title=?,instructions=?,extra_time_seconds=?,max_attempts=?,continuous_recording_only=? WHERE id=?' : `UPDATE ${table} SET ${column}=? WHERE id=?`, ...(kind === 'assignments' ? [text(body.name), value, extraTime, extraTime === null ? 1 : maxAttempts, continuousRecordingOnly, id] : [value, id])),
      statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id)]);
    return json({ok:true});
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
      SELECT ?,?,?,?,?,COALESCE(MAX(position),-1)+1 FROM assignments WHERE unit_id=?`, id, unit.id, text(body.name), text(body.description, 10000), '', unit.id),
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
  const v2=Number((await policyFor(env)).active_protocol)===2;
  if(v2) {
    const ready=await rows(statement(env,`SELECT w.id,w.owner_id FROM media_workflows w WHERE w.protocol_version=2 AND w.status='ready'
      AND (EXISTS(SELECT 1 FROM submission_intents i WHERE i.workflow_id=w.id)
        OR EXISTS(SELECT 1 FROM review_media_bindings b WHERE b.workflow_id=w.id)) LIMIT 100`));
    for(const workflow of ready) {
      try {await commitMediaWorkflow(env,{id:workflow.owner_id},workflow.id);}
      catch(error){console.error('Final media transition will retry',error);}
    }
    const owners=await rows(statement(env,`SELECT DISTINCT c.owner_id AS id FROM review_publications p
      JOIN (SELECT id,assignment_id,'submission' AS kind FROM submissions UNION ALL
        SELECT id,assignment_id,'inbox' FROM assignment_inbox_reviews) r ON r.id=p.review_id AND r.kind=p.review_kind
      JOIN assignments a ON a.id=r.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
      WHERE p.status='pending'`));
    for(const owner of owners) await reconcileReviewPublications(env,owner);
  }
  await run(env, 'DELETE FROM sessions WHERE expires_at<?', now);
  await run(env, 'DELETE FROM email_tokens WHERE expires_at<?', now);
  await run(env, 'DELETE FROM oauth_states WHERE expires_at<?', now);
  await run(env, 'DELETE FROM rate_limits WHERE window_start<?', now - 2 * DAY);

  // Preserve idempotency receipts: expire active intents but keep identity for 90 days.
  const expiredWorkflows = await rows(statement(env, "SELECT * FROM media_workflows WHERE status IN ('reserved','uploading','ready','superseded') AND expires_at<=? LIMIT 100", now));
  for (const entry of expiredWorkflows) {
    if(v2 && await protectedWorkflow(env,entry.id)) continue;
    try {
      const changed = await run(env, "UPDATE media_workflows SET status='expired',updated_at=? WHERE id=? AND status IN ('reserved','uploading','ready','superseded')", now,entry.id);
      if (!changes(changed)) continue;
      const upload = entry.current_upload_id && await first(env, 'SELECT * FROM uploads WHERE id=?', entry.current_upload_id);
      if (upload?.state === 'pending') {
        await run(env, "UPDATE uploads SET state='aborted' WHERE id=? AND state='pending'", upload.id);
        if (env.VIDEOS) await env.VIDEOS.resumeMultipartUpload(upload.object_key,upload.multipart_id).abort().catch(() => {});
      }
      if (upload?.state === 'complete')
        await run(env, 'INSERT OR IGNORE INTO object_deletions(object_key,created_at) VALUES(?,?)', upload.object_key,now);
    } catch (error) {console.error('Media workflow expiration will retry', error);}
  }
  if(!v2) {
  await run(env, "DELETE FROM media_workflow_grants WHERE workflow_id IN (SELECT id FROM media_workflows WHERE status IN ('committed','discarded','superseded','expired') AND updated_at<?)",now - 90 * DAY);
  await run(env, "DELETE FROM media_workflow_sessions WHERE workflow_id IN (SELECT id FROM media_workflows WHERE status IN ('committed','discarded','superseded','expired') AND updated_at<?)",now - 90 * DAY);
  await run(env, "DELETE FROM media_workflows WHERE status IN ('committed','discarded','superseded','expired') AND updated_at<?",now - 90 * DAY);
  }
  if (!env.VIDEOS) return;
  const expired = await rows(statement(env, 'SELECT id,object_key FROM assets WHERE archive_expires_at<=? AND archive_deleted_at IS NULL ORDER BY archive_expires_at LIMIT 100', now));
  for (const asset of expired) {
    try {await env.VIDEOS.delete(asset.object_key); await removeThumbnails(env, asset.id); await run(env, 'UPDATE assets SET archive_deleted_at=? WHERE id=?', now, asset.id);}
    catch (error) {console.error('Archive deletion will retry', error);}
  }
  const deletions = await rows(statement(env, `SELECT d.object_key FROM object_deletions d
    WHERE NOT EXISTS(SELECT 1 FROM assets v WHERE v.object_key=d.object_key AND (${liveAssetReferences('v')}))
    ORDER BY d.created_at LIMIT 100`));
  for (const entry of deletions) {
    try {
      await env.VIDEOS.delete(entry.object_key);
      const deletedAssets = await rows(statement(env, 'SELECT id FROM assets WHERE object_key=?', entry.object_key));
      for (const deleted of deletedAssets) await removeThumbnails(env, deleted.id);
      await run(env, 'DELETE FROM object_deletions WHERE object_key=?', entry.object_key);
      await run(env, 'DELETE FROM assets WHERE object_key=?', entry.object_key);
    } catch (error) {console.error('Object deletion will retry', error);}
  }
  const stale = await rows(statement(env, `SELECT * FROM uploads u WHERE u.state IN ('pending','complete','aborted')
    AND u.created_at<? AND NOT EXISTS(SELECT 1 FROM media_workflow_sessions s
      JOIN media_workflows w ON w.id=s.workflow_id WHERE s.upload_id=u.id
      AND w.status IN ('reserved','uploading','ready') AND w.expires_at>?) LIMIT 100`, now - DAY,now));
  for (const upload of stale) {
    if(v2) {
      const wf=await first(env,'SELECT workflow_id FROM media_workflow_sessions WHERE upload_id=?',upload.id);
      if(wf && await protectedWorkflow(env,wf.workflow_id)) continue;
    }
    try {
      // Never remove an object already referenced by an active or published submission.
      const used = await first(env, `SELECT 1 FROM assets v WHERE v.id=? AND (${liveAssetReferences('v')})`, upload.asset_id);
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
