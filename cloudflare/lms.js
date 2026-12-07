import {contentLifecycleRoute,contentLifecycleActive,closureStatements} from './content-lifecycle.js';
import {lifecycleLog,lifecycleErrorCode,lifecycleRoute} from './lifecycle-observability.js';
import {assignmentReviewRoute,studentAssignmentReview,acceptQuizAnswer} from './assignment-review.js';
import {classLabelsRoute} from './class-labels.js';
import {projectStudentOrganizations,studentClassPreferencesRoute} from './student-class-preferences.js';
import {operation as assignmentOperation,statement as assignmentStatement} from './assignment-operations.js';
import {writtenResponseRoutes} from './written-responses.js';
import {replacementRoutes,replacementPolicy,projectReplacementPolicies,onAssignmentReplacementReleased,selectedTaskDefinition} from './assignment-replacements.js';
import {sharedContentEnvironment,sharedContentRoute,resolveAuthoredRevision,resolveAuthoredRevisions,revisionFence,contentBatch,prepareAuthoredRevision,assertContentStatement} from './shared-content.js';
import {isAttachmentId} from '../web/rich-text-attachment.js';
import {uploadRichTextAttachment,attachmentPermission,serveRichTextAttachment} from './rich-text-attachments.js';
import {submissionDefaults} from './submission-defaults.js';
import {normalizeScheduleTimezone,scheduleTimestamp,scheduleDate,normalizeDeadlineTime} from '../web/schedule-dates.js';
import {validateLibraryDescription} from './library-description.js';
import {reviewFingerprint} from '../web/review-version.js';
import {replacementDestination,replacementNotAllowed,replacementAllowedSQL} from './media-replacement-locks.js';
import {hasRenderableContent, isReviewComplete} from '../web/core.js';
import {handleLifecycleRoute,policyFor} from './lifecycle-routes.js';
import {validateContentManifest,lifecycleSha256} from '../web/lifecycle-contracts.js';
import {reserveStudentDraftWorkflow,registerStudentDraftWorkflow,commitStudentDraftMedia,
  discardStudentDraftWorkflow,projectFinalSubmissionTiles} from './student-submissions.js';
import {reconcileReviewPublications} from './review-lifecycle.js';
import {issueOfflineMediaGrant} from './offline-media-grants.js';
import {normalizeVideoRetentionDays,videoRetentionStatus,cleanupExpiredVideos} from './video-retention.js';
import {unitLessonsRoute,unitLessonWorkspace,authorizedUnitLessonAsset,validateLessonDescription} from './unit-lessons.js';
import {classCategory,effectiveUnitStart,effectiveLessonStart,effectiveAssignmentClose,
  assignmentVisibility,studentResponsePolicy,timingAdvisories} from './content-availability.js';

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
// Both statements execute in the same D1 batch. The owner predicate scopes
// every removal, including retries; historical submissions are not touched.
function rosterRemovalStatements(env,classId,ownerId,ids){
  const db=env.lifecycleDB||env.contentSystemEnv?.rawContentDB||env.rawContentDB||env.DB;
  const selected=JSON.stringify(ids);
  const owned='EXISTS(SELECT 1 FROM classes c WHERE c.id=class_memberships.class_id AND c.owner_id=?)';
  const condition='class_id=? AND id IN (SELECT value FROM json_each(?)) AND '+owned;
  return [
    db.prepare(`INSERT OR IGNORE INTO class_invitation_removals(class_id,user_id)
      SELECT class_memberships.class_id,users.id FROM class_memberships
      JOIN users ON users.id=class_memberships.user_id OR (class_memberships.user_id IS NULL AND users.email=class_memberships.email COLLATE NOCASE)
      WHERE class_memberships.class_id=? AND class_memberships.id IN (SELECT value FROM json_each(?)) AND ${owned}`).bind(classId,selected,ownerId),
    db.prepare('DELETE FROM class_memberships WHERE '+condition).bind(classId,selected,ownerId)
  ];
}
const liveAssetReferences = alias => `
  EXISTS(SELECT 1 FROM assignments a WHERE a.video_asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM evaluation_attempts e WHERE e.teacher_asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM submissions s WHERE json_extract(CASE WHEN json_valid(s.timed_playback_json) THEN s.timed_playback_json ELSE '{}' END,'$.teacher_asset_id')=${alias}.id) OR
  EXISTS(SELECT 1 FROM unit_feedback_videos f WHERE f.asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM unit_feedback_comments cm WHERE cm.asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM unit_lesson_comments cm WHERE cm.asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM submissions s WHERE s.asset_id=${alias}.id OR s.evaluated_asset_id=${alias}.id OR s.published_asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM submission_intents i WHERE i.selected_asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM assignment_submission_revisions r LEFT JOIN media_workflows w ON w.id=r.workflow_id AND w.generation=r.workflow_generation WHERE r.source_asset_id=${alias}.id OR w.asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM assignment_submission_revisions r JOIN authored_revisions d ON d.id=r.content_revision_id WHERE d.video_asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM assignment_inbox_reviews g WHERE g.asset_id=${alias}.id OR g.evaluated_asset_id=${alias}.id OR g.published_asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM workspace_states t,json_each(CASE WHEN json_valid(t.library_json) THEN t.library_json ELSE '[]' END) j WHERE json_extract(j.value,'$.asset_id')=${alias}.id) OR
  EXISTS(SELECT 1 FROM teaching_library_entries l WHERE l.asset_id=${alias}.id) OR
  EXISTS(SELECT 1 FROM unit_lessons ul WHERE ul.hidden=0 AND (ul.base_asset_id=${alias}.id OR ul.asset_override_id=${alias}.id)) OR
  EXISTS(SELECT 1 FROM submissions s,json_tree(CASE WHEN json_valid(s.review_json) THEN s.review_json ELSE '{}' END) j WHERE j.key='asset_id' AND j.value=${alias}.id) OR
  EXISTS(SELECT 1 FROM assignment_inbox_reviews g,json_tree(CASE WHEN json_valid(g.review_json) THEN g.review_json ELSE '{}' END) j WHERE j.key='asset_id' AND j.value=${alias}.id) OR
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
function classTimezone(value){
  try{return normalizeScheduleTimezone(value??'');}catch(error){throw new HttpError(error.message);}
}
function classDeadline(value){
  try{return normalizeDeadlineTime(value??'');}catch(error){throw new HttpError(error.message);}
}
// Legacy NOT NULL columns retain their storage values until both settings are
// explicitly confirmed. The flag, not those placeholders, enables scheduling.
function classSubmissionSettings(body,defaults=null){
  if(!Object.hasOwn(body,'schedule_timezone')&&!Object.hasOwn(body,'submission_deadline_time')){
    if(defaults?.default_schedule_timezone&&defaults.default_submission_deadline_time)return {timezone:classTimezone(defaults.default_schedule_timezone),deadline:classDeadline(defaults.default_submission_deadline_time),configured:1};
    return {timezone:'UTC',deadline:'00:00',configured:0};
  }
  return {timezone:classTimezone(body.schedule_timezone),deadline:classDeadline(body.submission_deadline_time),configured:1};
}
function requireSubmissionSettings(configured){
  if(!configured)throw new HttpError('Set the class timezone and submission deadline time before scheduling.',409);
}
function classDate(value,timezone,end=false,deadline='00:00'){
  try{return scheduleTimestamp(value,timezone,end,deadline);}catch(error){throw new HttpError(error.message);}
}
// Rebase wall-calendar dates, not instants, in one D1 batch. Widen parent
// bounds temporarily so the existing hierarchy triggers remain active.
async function rebaseClassSchedule(env,user,current,timezone,deadline,name,retention,extraOps=[],dateOverrides=null){
  const id=current.id;
  const workspace=await teacherState(env,user.id);
  const convert=(value,end=false)=>value==null?null:classDate(scheduleDate(value,current.schedule_timezone,end),timezone,end,deadline);
  const start=dateOverrides?dateOverrides.starts_at:convert(current.starts_at),end=dateOverrides?dateOverrides.ends_at:convert(current.ends_at,true);
  if(start!=null&&end!=null&&start>=end)throw new HttpError('End date must follow the start date.',409);
  const units=await rows(statement(env,'SELECT id,starts_at FROM units WHERE class_id=?',id));
  const lessons=await rows(statement(env,'SELECT l.id,l.unit_id,l.starts_at FROM unit_lessons l JOIN units u ON u.id=l.unit_id WHERE u.class_id=? AND l.archived_at IS NULL AND l.hidden=0',id));
  const assignments=await rows(statement(env,'SELECT a.id,a.unit_id,a.schedule_starts_at,a.closes_at,a.release_at FROM assignments a JOIN units u ON u.id=a.unit_id WHERE u.class_id=? AND a.archived_at IS NULL',id));
  const oldStartDate=scheduleDate(current.starts_at,current.schedule_timezone);
  const nextStartDate=scheduleDate(start,timezone);
  const dayNumber=value=>Date.parse(value+'T00:00:00Z')/86400000;
  const startDelta=oldStartDate&&nextStartDate?dayNumber(nextStartDate)-dayNumber(oldStartDate):null;
  const unitPlans=units.map(u=>{
    let next=convert(u.starts_at);
    if(dateOverrides&&current.starts_at!==start){
      if(u.starts_at!=null&&startDelta!=null){
        const shifted=new Date((dayNumber(scheduleDate(u.starts_at,current.schedule_timezone))+startDelta)*86400000).toISOString().slice(0,10);
        next=classDate(shifted,timezone);
      }else if(u.starts_at==null&&current.starts_at==null&&start!=null)next=start;
    }
    return {...u,next};
  });
  const parents=new Map(unitPlans.map(u=>[u.id,effectiveUnitStart({starts_at:start},{starts_at:u.next})]));
  for(const u of unitPlans)validateScheduleBounds(u.next,null,start,end);
  const lessonPlans=lessons.map(l=>({...l,next:convert(l.starts_at)}));
  for(const l of lessonPlans)validateScheduleBounds(l.next,null,parents.get(l.unit_id),end);
  const assignmentPlans=assignments.map(a=>{
    const nextStart=convert(a.schedule_starts_at),nextEnd=convert(a.closes_at,true);
    const release=a.release_at===null?null:a.release_at===-1?-1:(nextStart??convert(a.release_at));
    const parent=parents.get(a.unit_id),effectiveStart=nextStart??parent,effectiveEnd=nextEnd??end;
    validateScheduleBounds(nextStart,nextEnd,parent,end);
    if(effectiveStart!=null&&effectiveEnd!=null&&effectiveStart>=effectiveEnd)throw new HttpError('A child assignment would have an invalid schedule.',409);
    if(release!==null&&(effectiveStart==null||effectiveEnd==null))throw new HttpError('A released assignment needs both availability dates.',409);
    return {...a,nextStart,nextEnd,release};
  });
  const min=(a,b)=>a==null||b==null?null:Math.min(a,b);
  const max=(a,b)=>a==null||b==null?null:Math.max(a,b);
  // The CHECK constraint aborts the entire batch on a stale snapshot.
  const ops=[statement(env,`UPDATE classes SET submission_deadline_time=CASE WHEN timing_revision=? AND
    EXISTS(SELECT 1 FROM workspace_states WHERE user_id=? AND revision=?) THEN submission_deadline_time ELSE 'stale' END WHERE id=?`,
    current.timing_revision,user.id,workspace.revision,id),
    statement(env,'UPDATE classes SET starts_at=?,ends_at=? WHERE id=?',min(current.starts_at,start),max(current.ends_at,end),id)];
  for(const u of unitPlans)if(u.starts_at!==u.next)ops.push(statement(env,'UPDATE units SET starts_at=? WHERE id=?',min(u.starts_at,u.next),u.id));
  for(const l of lessonPlans)if(l.starts_at!==l.next)ops.push(statement(env,'UPDATE unit_lessons SET starts_at=? WHERE id=?',l.next,l.id));
  // A settings edit invalidates open assignment schedule editors, including inherited dates.
  for(const a of assignmentPlans)ops.push(statement(env,'UPDATE assignments SET schedule_starts_at=?,closes_at=?,release_at=?,timing_revision=timing_revision+1 WHERE id=?',a.nextStart,a.nextEnd,a.release,a.id));
  for(const u of unitPlans)if(u.starts_at!==u.next)ops.push(statement(env,'UPDATE units SET starts_at=? WHERE id=?',u.next,u.id));
  ops.push(...extraOps);
  ops.push(statement(env,'UPDATE classes SET name=?,video_retention_days=?,schedule_timezone=?,submission_deadline_time=?,submission_settings_configured=1,starts_at=?,ends_at=?,timing_revision=timing_revision+1 WHERE id=?',name,retention,timezone,deadline,start,end,id),
    statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id));
  try{await env.DB.batch(ops);}catch(error){if(/CHECK constraint failed/.test(String(error)))throw new HttpError('Class dates changed in another window. Refresh and try again.',409);throw error;}
}
function outlineText(nodes) {
  if (!Array.isArray(nodes)) return '';
  const walk=list=>list.map(node=>{
    if(node?.type==='text')return node.text||'';
    if(node?.type==='img')return '[Image]';
    if(node?.type==='attachment')return '[File: '+node.name+']';
    if(node?.type==='br')return '\n';
    const value=walk(node?.children||[]);
    return ['li'].includes(node?.type)?'- '+value+'\n':value+(node?.type==='p'?'\n':'');
  }).join('');
  return walk(nodes).replace(/\n{3,}/g,'\n\n').trim();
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
    filename: asset.filename, kind: asset.kind, size: asset.size, mime: asset.mime,
    created_at: asset.created_at, updated_at: asset.updated_at || asset.created_at,
    archive_expires_at: asset.archive_expires_at, archive_deleted_at: asset.archive_deleted_at,
    retention_deleted_at: asset.retention_deleted_at};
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
export async function teacherState(env, userId) {
  const existing = await first(env, 'SELECT * FROM workspace_states WHERE user_id=?', userId);
  if (existing) return existing;
  // Two first-time callers may both miss the row. The unique key and
  // INSERT OR IGNORE preserve the winner's state; re-read the canonical row.
  await run(env, 'INSERT OR IGNORE INTO workspace_states(user_id) VALUES(?)', userId);
  return first(env, 'SELECT * FROM workspace_states WHERE user_id=?', userId);
}
function validateScheduleBounds(start,end,parentStart,parentEnd){
  if(start!=null&&parentStart!=null&&start<parentStart)throw new HttpError('A child cannot start before its parent.',409);
  if(start!=null&&parentEnd!=null&&start>=parentEnd)throw new HttpError('Start date must be within the parent schedule.',409);
  if(end!=null&&parentEnd!=null&&end>parentEnd)throw new HttpError('End date cannot exceed the parent schedule.',409);
  if(end!=null&&parentStart!=null&&end<=parentStart)throw new HttpError('End date must follow the parent start.',409);
}
async function validateDescendantSchedules(env,classId,classStart,classEnd,unitId=null,unitStart=null){
  const units=await rows(statement(env,'SELECT id,starts_at FROM units WHERE class_id=?',classId));
  for(const unit of units){
    if(unitId&&unit.id!==unitId)continue;
    const start=unitId?unitStart:unit.starts_at;
    validateScheduleBounds(start,null,classStart,classEnd);
    const parent=effectiveUnitStart({starts_at:classStart},{starts_at:start});
    const lessons=await rows(statement(env,'SELECT starts_at FROM unit_lessons WHERE unit_id=? AND archived_at IS NULL AND hidden=0',unit.id));
    for(const lesson of lessons)validateScheduleBounds(lesson.starts_at,null,parent,classEnd);
    const assignments=await rows(statement(env,'SELECT schedule_starts_at,closes_at,release_at FROM assignments WHERE unit_id=? AND archived_at IS NULL',unit.id));
    for(const assignment of assignments){
      validateScheduleBounds(assignment.schedule_starts_at,assignment.closes_at,parent,classEnd);
      const a=assignment.schedule_starts_at??parent,b=assignment.closes_at??classEnd;
      if(a!=null&&b!=null&&b<=a)throw new HttpError('A child assignment would have an invalid schedule.',409);
      if((assignment.release_at===-1||(assignment.release_at!==null&&assignment.schedule_starts_at!==null))&&(a==null||b==null))throw new HttpError('A released assignment needs both availability dates. Set custom dates first.',409);
    }
  }
}
async function assignmentFor(env, user, id, access = 'either') {
  const assignment = await first(env, `SELECT a.*,u.class_id,u.id AS unit_id,c.owner_id,c.starts_at AS class_starts_at,c.ends_at AS class_ends_at,c.schedule_timezone,c.submission_deadline_time,c.submission_settings_configured,u.starts_at AS unit_starts_at FROM assignments a
    JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE a.id=? AND a.archived_at IS NULL`, id);
  const owner = assignment?.owner_id === user.id;
  const member = assignment && !!await first(env, 'SELECT 1 FROM class_memberships WHERE class_id=? AND user_id=?', assignment.class_id, user.id);
  if (!assignment || (access === 'owner' ? !owner : access === 'member' ? !member : !owner && !member)) {
    throw new HttpError('You do not have access to this assignment.', 403);
  }
  if (!owner && !assignmentVisibility({starts_at:assignment.class_starts_at},assignment).visible)
    throw new HttpError('This assignment has not been released.', 404);
  if(env.sharedContent)Object.assign(assignment,await resolveAuthoredRevision(env,assignment,'assignment',!owner));
  return assignment;
}
async function unitFor(env, user, id, ownerOnly = false) {
  const unit = await first(env, `SELECT u.*,c.owner_id,c.name AS class_name,c.starts_at AS class_starts_at FROM units u
    JOIN classes c ON c.id=u.class_id WHERE u.id=?`, id || '');
  if (!unit || (unit.owner_id !== user.id && (ownerOnly || !await first(env,
    'SELECT 1 FROM class_memberships WHERE class_id=? AND user_id=?', unit.class_id, user.id)))) {
    throw new HttpError('This unit is unavailable to this account.', 403);
  }
  if(!env.contentLifecycle&&unit.owner_id!==user.id&&Math.max(Number(unit.class_starts_at)||0,Number(unit.starts_at)||0)>Date.now())
    throw new HttpError('This unit is not available yet.',404);
  return unit;
}
async function feedbackVideoFor(env, user, id, ownerOnly = false) {
  if(typeof id==='string' && id.startsWith('lesson:')){
    const lesson=await first(env,`SELECT l.id AS lesson_id,l.unit_id,l.starts_at,l.comments_private,a.id AS asset_id,a.metadata_json
      FROM unit_lessons l JOIN units u ON u.id=l.unit_id JOIN classes c ON c.id=u.class_id
      LEFT JOIN teaching_library_entries t ON t.id=l.source_library_id AND t.owner_id=c.owner_id
      LEFT JOIN assets a ON a.id=CASE WHEN l.video_mode='remove' THEN NULL WHEN l.video_mode='replace' THEN l.asset_override_id ELSE COALESCE(t.asset_id,l.base_asset_id) END
      WHERE l.id=? AND l.hidden=0 AND l.archived_at IS NULL`,id.slice(7));
    if(!lesson)throw new HttpError('This lesson is unavailable.',404);
    const unit=await unitFor(env,user,lesson.unit_id,ownerOnly);
    if(!env.contentLifecycle&&unit.owner_id!==user.id && Number(lesson.starts_at)>Date.now())throw new HttpError('This lesson is not available yet.',404);
    return {...lesson,id,owner_id:unit.owner_id};
  }
  throw new HttpError('This lesson is unavailable.',404);
}
async function unitFeedbackRoute(req, env, user, path) {
  const match = path.match(/^\/api\/feedback\/videos\/([^/]+)\/comments(?:\/([^/]+))?$/);
  if (!match) return null;
  const video = await feedbackVideoFor(env, user, decodeURIComponent(match[1]));
  if(env.contentLifecycle&&req.method!=='GET'&&video.owner_id!==user.id){
    const window=await first(env,`SELECT 1 FROM unit_lessons l JOIN units u ON u.id=l.unit_id JOIN classes c ON c.id=u.class_id WHERE l.id=? AND MAX(COALESCE(l.starts_at,0),COALESCE(u.starts_at,0),COALESCE(c.starts_at,0))<=? AND MIN(COALESCE(l.ends_at,9223372036854775807),COALESCE(u.ends_at,9223372036854775807),COALESCE(c.ends_at,9223372036854775807))>?`,video.lesson_id,Date.now(),Date.now());
    if(!window)throw new HttpError('Lesson comments are closed.',409);
  }
  const table='unit_lesson_comments';
  const key='lesson_id';
  const target=video.lesson_id;
  if (!match[2] && req.method === 'GET') {
    const comments = await rows(statement(env, `SELECT c.*,u.display_name AS author_name FROM ${table} c
      JOIN users u ON u.id=c.author_id WHERE c.${key}=? AND EXISTS(
        SELECT 1 FROM unit_lessons l JOIN units un ON un.id=l.unit_id JOIN classes cl ON cl.id=un.class_id
        WHERE l.id=c.lesson_id AND l.hidden=0 AND l.archived_at IS NULL
        AND (l.comments_private=0 OR cl.owner_id=? OR c.author_id=? OR c.author_id=cl.owner_id)
      ) ORDER BY c.timestamp,c.created_at,c.id`, target,user.id,user.id));
    return json({comments_private:!!video.comments_private,comments: comments.map(comment => ({...comment, is_teacher: comment.author_id === video.owner_id,
      can_delete: comment.author_id === user.id || video.owner_id === user.id}))});
  }
  if (!match[2] && req.method === 'POST') {
    const body = await req.json(), duration = parse(video.metadata_json).duration;
    const timestamp=!video.asset_id?null:body.timestamp;
    if (video.asset_id && (!Number.isFinite(timestamp) || timestamp < 0 || timestamp > duration)) throw new HttpError('Choose a timestamp within this video.');
    const requestedId=body.comment_id;
    if(requestedId!=null && (typeof requestedId!=='string'||!/^[-a-zA-Z0-9]{1,100}$/.test(requestedId)))throw new HttpError('Invalid comment identifier.');
    if(requestedId){const prior=await first(env,`SELECT id FROM ${table} WHERE id=? AND ${key}=? AND author_id=?`,requestedId,target,user.id);if(prior)return json({id:prior.id},200);}
    const assetId = body.asset_id || null;
    if (assetId && typeof assetId !== 'string') throw new HttpError('Choose a valid video attachment.');
    const attachment = assetId && await first(env, `SELECT id FROM uploads WHERE asset_id=? AND feedback_video_id=?
      AND owner_id=? AND kind='unit_comment' AND state='complete'`, assetId, video.id, user.id);
    if (assetId && !attachment) throw new HttpError('This video attachment is unavailable or already posted.', 409);
    const id = requestedId||uid(), content = text(body.body?.trim() || (attachment ? 'Video feedback' : body.body), 5000);
    if (attachment) {
      await env.DB.batch([
        statement(env, `INSERT INTO ${table}(id,${key},author_id,timestamp,body,created_at,asset_id) VALUES(?,?,?,?,?,?,?)`,
          id, target, user.id, timestamp, content, Date.now(), assetId),
        statement(env, "UPDATE uploads SET state='attached' WHERE id=? AND state='complete'", attachment.id),
      ]);
    } else {
      await run(env, `INSERT INTO ${table}(id,${key},author_id,timestamp,body,created_at) VALUES(?,?,?,?,?,?)`,
        id, target, user.id, timestamp, content, Date.now());
    }
    return json({id}, 201);
  }
  if (match[2] && req.method === 'DELETE') {
    const comment = await first(env, `SELECT * FROM ${table} WHERE id=? AND ${key}=?`, decodeURIComponent(match[2]), target);
    if (!comment || (video.comments_private && user.id!==video.owner_id && comment.author_id!==user.id && comment.author_id!==video.owner_id)) throw new HttpError('This comment is no longer available.', 404);
    if (comment.author_id !== user.id && video.owner_id !== user.id) throw new HttpError('You can only delete your own comments.', 403);
    await run(env, `DELETE FROM ${table} WHERE id=? AND ${key}=?`, comment.id,target);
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
    EXISTS(SELECT 1 FROM teaching_library_entries t WHERE t.owner_id=? AND t.asset_id=v.id) OR
    EXISTS(SELECT 1 FROM evaluation_attempts e JOIN assignments a ON a.id=e.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND e.teacher_asset_id=v.id) OR
    EXISTS(SELECT 1 FROM submissions s JOIN assignments a ON a.id=s.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND json_extract(CASE WHEN json_valid(s.timed_playback_json) THEN s.timed_playback_json ELSE '{}' END,'$.teacher_asset_id')=v.id) OR
    EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND a.archived_at IS NULL AND a.video_asset_id=v.id) OR
    EXISTS(SELECT 1 FROM assignment_inbox_reviews g JOIN assignments a ON a.id=g.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id
      JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND
      (g.asset_id=v.id OR g.evaluated_asset_id=v.id OR g.published_asset_id=v.id)) OR
    EXISTS(SELECT 1 FROM assignment_inbox_reviews g,json_tree(CASE WHEN json_valid(g.review_json) THEN g.review_json ELSE '{}' END) j
      JOIN assignments a ON a.id=g.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
      WHERE c.owner_id=? AND j.key='asset_id' AND j.value=v.id) OR
     EXISTS(SELECT 1 FROM submissions s JOIN assignments a ON a.id=s.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id
      JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND
      ((s.asset_id=v.id AND (s.published=0 OR s.published_asset_id IS NULL)) OR s.evaluated_asset_id=v.id OR s.published_asset_id=v.id))`, user.id, user.id, user.id, user.id, user.id, user.id, user.id, user.id));
  if (view === 'all') {
    const teaching = await visibleAssets(env, user, 'teaching'), participating = await visibleAssets(env, user, 'participating');
    return [...new Map([...teaching, ...participating].map(asset => [asset.id, asset])).values()];
  }
  const submissions = await rows(statement(env, `SELECT s.* FROM submissions s JOIN assignments a ON a.id=s.assignment_id AND a.archived_at IS NULL
    JOIN units u ON u.id=a.unit_id JOIN class_memberships m ON m.class_id=u.class_id WHERE s.participant_id=? AND m.user_id=?`, user.id, user.id));
  const ids = new Set((await rows(statement(env, `SELECT a.video_asset_id FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id JOIN class_memberships m ON m.class_id=u.class_id WHERE m.user_id=? AND a.archived_at IS NULL AND a.release_at IS NOT NULL AND MAX(a.release_at,COALESCE(u.starts_at,0),COALESCE(c.starts_at,0))<=? AND a.video_asset_id IS NOT NULL`, user.id,Date.now()))).map(row=>row.video_asset_id));
  for (const prompt of await rows(statement(env, 'SELECT e.teacher_asset_id FROM evaluation_attempts e JOIN assignments a ON a.id=e.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id JOIN class_memberships m ON m.class_id=u.class_id WHERE e.participant_id=? AND m.user_id=?', user.id, user.id))) ids.add(prompt.teacher_asset_id);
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
    AND archive_deleted_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM media_workflows w WHERE w.asset_id=assets.id AND w.status<>'committed')`, JSON.stringify([...ids])));
  return ordinary;
}
async function visibleAsset(env, user, id) {
  if(env.contentLifecycle){
    const historical=await first(env,`SELECT v.* FROM assets v WHERE v.id=? AND EXISTS(
      SELECT 1 FROM assignment_frozen_submissions f JOIN assignment_submission_revisions r ON r.id=f.submission_revision_id
      JOIN authored_revisions d ON d.id=r.content_revision_id LEFT JOIN media_workflows w ON w.id=r.workflow_id AND w.generation=r.workflow_generation
      JOIN assignments a ON a.id=r.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
      WHERE (c.owner_id=? OR (f.student_id=? AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?)))
      AND (d.video_asset_id=v.id OR COALESCE(r.source_asset_id,w.asset_id)=v.id))`,id,user.id,user.id,user.id);
    if(historical)return historical;
  }
  const attachedLessonComment=await first(env,'SELECT 1 FROM unit_lesson_comments WHERE asset_id=?',id);
  if(attachedLessonComment)return first(env,`SELECT a.* FROM assets a
    JOIN unit_lesson_comments cm ON cm.asset_id=a.id
    JOIN unit_lessons l ON l.id=cm.lesson_id JOIN units u ON u.id=l.unit_id JOIN classes c ON c.id=u.class_id
    WHERE a.id=? AND l.hidden=0 AND l.archived_at IS NULL
    AND (c.owner_id=? OR ((${env.contentLifecycle?'? IS NOT NULL':'MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0),COALESCE(l.starts_at,0))<=?'})
      AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?)
      AND (l.comments_private=0 OR cm.author_id=? OR cm.author_id=c.owner_id)))`,id,user.id,Date.now(),user.id,user.id);
  const direct=await first(env, `SELECT DISTINCT v.* FROM assets v WHERE v.id=? AND (
    ((v.owner_id=? AND v.archive_expires_at IS NULL AND v.kind IN ('correction','reference','evaluated')) OR
      EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND a.archived_at IS NULL AND a.video_asset_id=v.id) OR
      EXISTS(SELECT 1 FROM assignment_inbox_reviews g JOIN assignments a ON a.id=g.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND (g.asset_id=v.id OR g.evaluated_asset_id=v.id OR g.published_asset_id=v.id)) OR
      EXISTS(SELECT 1 FROM assignment_inbox_reviews g,json_tree(CASE WHEN json_valid(g.review_json) THEN g.review_json ELSE '{}' END) j JOIN assignments a ON a.id=g.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND j.key='asset_id' AND j.value=v.id) OR
      EXISTS(SELECT 1 FROM submissions s JOIN assignments a ON a.id=s.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE c.owner_id=? AND ((s.asset_id=v.id AND (s.published=0 OR s.published_asset_id IS NULL)) OR s.evaluated_asset_id=v.id OR s.published_asset_id=v.id))) OR
    EXISTS(SELECT 1 FROM evaluation_attempts e JOIN assignments a ON a.id=e.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE e.teacher_asset_id=v.id AND (c.owner_id=? OR (e.participant_id=? AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=u.class_id AND m.user_id=?)))) OR
    EXISTS(SELECT 1 FROM submissions s JOIN assignments a ON a.id=s.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE json_extract(CASE WHEN json_valid(s.timed_playback_json) THEN s.timed_playback_json ELSE '{}' END,'$.teacher_asset_id')=v.id AND (c.owner_id=? OR (s.participant_id=? AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=u.class_id AND m.user_id=?)))) OR
    (v.id IN (SELECT s.asset_id FROM submissions s JOIN assignments a ON a.id=s.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id JOIN class_memberships m ON m.class_id=u.class_id WHERE s.participant_id=? AND m.user_id=? AND v.archive_deleted_at IS NULL) OR
      v.id IN (SELECT s.published_asset_id FROM submissions s JOIN assignments a ON a.id=s.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id JOIN class_memberships m ON m.class_id=u.class_id WHERE s.participant_id=? AND m.user_id=? AND s.published=1 AND s.published_asset_id IS NOT NULL AND v.archive_deleted_at IS NULL) OR
      EXISTS(SELECT 1 FROM submissions s,json_tree(CASE WHEN json_valid(s.review_json) THEN s.review_json ELSE '{}' END) j JOIN assignments a ON a.id=s.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id JOIN class_memberships m ON m.class_id=u.class_id WHERE s.participant_id=? AND m.user_id=? AND s.published=1 AND j.key='asset_id' AND j.value=v.id AND v.archive_deleted_at IS NULL)) OR
    EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id JOIN class_memberships m ON m.class_id=u.class_id WHERE m.user_id=? AND a.archived_at IS NULL AND a.release_at IS NOT NULL AND MAX(a.release_at,COALESCE(u.starts_at,0),COALESCE(c.starts_at,0))<=${Date.now()} AND a.video_asset_id=v.id)
  )`, id,
    user.id,user.id,user.id,user.id,user.id,user.id,user.id,user.id,user.id,user.id,user.id,
    user.id,user.id, user.id,user.id, user.id,user.id,
    user.id);
  if(direct)return direct;
  if(await authorizedUnitLessonAsset(env,user,id))
    return first(env,'SELECT * FROM assets WHERE id=?',id);
  // Permanent teacher Library references continue granting private playback
  // even when the original assignment or unit has been deleted.
  const libraryAsset = await first(env, `SELECT v.* FROM assets v
    JOIN teaching_library_entries t ON t.asset_id=v.id
    WHERE v.id=? AND t.owner_id=?`,id,user.id);
  if(libraryAsset)return libraryAsset;
  // Enrolled students can stream assets referenced by published class_blobs.
  try{
    const blobAsset = await first(env, `SELECT v.* FROM assets v
      WHERE v.id=? AND v.archive_deleted_at IS NULL
        AND EXISTS(
          SELECT 1 FROM class_blob_assets ba
          JOIN class_blob_memberships m ON m.class_id=ba.class_id
          JOIN class_blobs b ON b.class_id=ba.class_id
          WHERE ba.asset_id=v.id AND m.user_id=?
            AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
        )`, id, user.id);
    if(blobAsset)return blobAsset;
  }catch(e){
    if(!/no such table/i.test(String(e)))throw e;
  }
  if(Number((await policyFor(env)).active_protocol)!==2)return null;
  return (await boundAssets(env,user,'all',id))[0]||null;
}
async function boundAssets(env,user,view,id=null) {
  return rows(statement(env,`SELECT DISTINCT v.* FROM assets v
    JOIN review_media_bindings b ON b.asset_id=v.id AND b.readiness='ready'
    JOIN (SELECT id,assignment_id,participant_id,published,'submission' AS kind FROM submissions
      UNION ALL SELECT id,assignment_id,teacher_id,published,'inbox' FROM assignment_inbox_reviews) r
      ON r.id=b.review_id AND r.kind=b.review_kind
    JOIN assignments a ON a.id=r.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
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
  const units = await rows(statement(env, `SELECT u.*,
      ((SELECT COUNT(*) FROM assignments a WHERE a.unit_id=u.id AND a.archived_at IS NOT NULL)+
       (SELECT COUNT(*) FROM unit_lessons l WHERE l.unit_id=u.id AND l.archived_at IS NOT NULL)+
       (SELECT COUNT(*) FROM unit_feedback_videos f WHERE f.unit_id=u.id AND f.archived_at IS NOT NULL)) AS archived_content_count
    FROM units u
    WHERE class_id IN (SELECT value FROM json_each(?)) ORDER BY position,title`, classIds));
  let assignments = (await rows(statement(env, `SELECT a.*,(SELECT 1 FROM media_replacement_locks l WHERE l.destination_key='assignment:' || a.id LIMIT 1) AS replacement_not_allowed,v.filename AS video_filename,(SELECT COUNT(*) FROM quiz_questions q WHERE q.assignment_id=a.id) AS quiz_question_count FROM assignments a LEFT JOIN assets v ON v.id=a.video_asset_id WHERE a.archived_at IS NULL AND a.unit_id IN (SELECT value FROM json_each(?)) ORDER BY a.position,a.title`, JSON.stringify(units.map(unit => unit.id))))).map(assignment => ({...assignment, description: assignment.instructions || '', description_rich: parse(assignment.description_json || '[]')}));
  let lessons = await rows(statement(env, `SELECT l.*,COALESCE(l.title_override,l.base_title) AS title FROM unit_lessons l
    WHERE l.archived_at IS NULL AND l.hidden=0 AND l.unit_id IN (SELECT value FROM json_each(?))
    ORDER BY l.position,l.id`, JSON.stringify(units.map(unit => unit.id))));
  if(env.sharedContent){
    const authoredAssignments=await resolveAuthoredRevisions(env,assignments,'assignment',view==='participating');
    const authoredLessons=await resolveAuthoredRevisions(env,lessons,'lesson');
    assignments=assignments.map((a,i)=>({...a,...authoredAssignments[i]}));
    lessons=lessons.map((l,i)=>({...l,...authoredLessons[i]}));
  }
  // Quiz answers are stored separately from video submissions. Expose a
  // teacher-only aggregate so both types share activity-based sidebar sorting.
  const quizStats = view === 'teaching' ? await rows(statement(env,
    `SELECT q.assignment_id,MAX(qa.answered_at) AS latest_answer_at,
      COUNT(DISTINCT qa.participant_id) AS respondent_count
      FROM quiz_questions q JOIN quiz_answers qa ON qa.question_id=q.id${env.sharedContent?' AND qa.assignment_id=q.assignment_id':''}
      WHERE q.assignment_id IN (SELECT value FROM json_each(?))
      GROUP BY q.assignment_id`, JSON.stringify(assignments.map(row => row.id)))) : [];
  const quizStatsByAssignment = new Map(quizStats.map(row => [row.assignment_id, row]));
  const memberships = view === 'teaching' ? await rows(statement(env, `SELECT m.*,u.display_name FROM class_memberships m
    LEFT JOIN users u ON u.id=m.user_id WHERE m.class_id IN (SELECT value FROM json_each(?)) ORDER BY m.email`, classIds)) : [];
  const submissions = view === 'participating' ? await rows(statement(env, `SELECT s.*,v.archive_expires_at,v.filename AS original_filename,
    ev.filename AS evaluated_filename FROM submissions s JOIN assets v ON v.id=s.asset_id
    LEFT JOIN assets ev ON ev.id=COALESCE(s.evaluated_asset_id,s.published_asset_id)
    JOIN assignments sa ON sa.id=s.assignment_id AND sa.archived_at IS NULL WHERE s.participant_id=?`, user.id)) : [];
  const byAssignment = new Map(submissions.map(source => [source.assignment_id, source]));
  const finalTiles=Number((await policyFor(env)).active_protocol)===2 && view==='participating'
    ? await projectFinalSubmissionTiles(env,user,view):[];
  const attempts = view === 'participating' ? await rows(statement(env,
    'SELECT id,assignment_id,status,started_at,submitted_at,attempt_count FROM evaluation_attempts WHERE participant_id=?', user.id)) : [];
  const attemptByAssignment = new Map(attempts.map(attempt => [attempt.assignment_id, attempt]));
  const teachingOrderRows = units.length ? await rows(statement(env, `SELECT unit_id,item_kind,item_id,ordinal FROM unit_content_order
    WHERE unit_id IN (SELECT value FROM json_each(?)) ORDER BY ordinal`, JSON.stringify(units.map(unit => unit.id)))) : [];
  const teachingOrderByUnit = new Map();
  for (const item of teachingOrderRows) {
    if (!teachingOrderByUnit.has(item.unit_id)) teachingOrderByUnit.set(item.unit_id,[]);
    teachingOrderByUnit.get(item.unit_id).push(item);
  }
  for (const course of classes) {
    delete course.owner_id;
    course.relationship = view;
    course.status = classCategory(course);
    if (view === 'teaching') course.members = memberships.filter(row => row.class_id === course.id).map(row => ({
      id: row.id, email: row.email, user_id: row.user_id, display_name: row.display_name, status: row.user_id ? 'active' : 'pending',
    }));
    course.units = units.filter(unit => unit.class_id === course.id).map(unit => ({...unit,
      archived_content_count:view==='teaching'?unit.archived_content_count:undefined,
      lessons: lessons.filter(lesson => lesson.unit_id === unit.id),
      assignments: assignments.filter(assignment => assignment.unit_id === unit.id).map(assignment => {
        const availability=studentResponsePolicy(course,{...assignment,unit_starts_at:unit.starts_at});
        if (view === 'teaching') {
          const stats = quizStatsByAssignment.get(assignment.id);
          return {...assignment, schedule_ends_at:assignment.closes_at, quiz_latest_activity_at: Number(stats?.latest_answer_at) || 0,
            quiz_respondent_count: Number(stats?.respondent_count) || 0,...availability,
            timing_warnings:timingAdvisories(course,assignment)};
        }
        // Publication exposes navigation metadata, not future instructional content.
        if(availability.released&&!availability.visible)return {id:assignment.id,unit_id:unit.id,title:assignment.title,position:assignment.position,...availability,submission:null};
        const source = byAssignment.get(assignment.id);
        const final=finalTiles.find(x=>x.assignment_id===assignment.id);
        if(final) return {...assignment,...availability,evaluation_attempt:attemptByAssignment.get(assignment.id)||null,
          submission:{...final,final_intent:{id:final.id,workflow_id:final.workflow_id},
             locked:assignment.extra_time_seconds != null || !!(final.in_progress_locked || final.published)}};
        return {...assignment,...availability, evaluation_attempt: attemptByAssignment.get(assignment.id) || null, submission: source ? {id: source.id, asset_id: source.published_asset_id || source.asset_id,
          original_asset_id: source.published_asset_id ? null : source.asset_id,
          evaluated_asset_id: source.published ? source.published_asset_id : null,
          published: !!source.published, locked: !!source.submission_locked,
          status: source.published ? 'Published' : 'Submitted', filename: source.published_asset_id ? source.evaluated_filename : source.original_filename} : null};
      }), content_items: []}));
    for(const unit of course.units){
      unit.effective_starts_at=effectiveUnitStart(course,unit);
      // An unset unit start inherits the class schedule; never turn it into an explicit override.
      unit.status=classCategory({starts_at:unit.effective_starts_at,ends_at:course.ends_at});
      for(const lesson of unit.lessons)lesson.effective_starts_at=effectiveLessonStart(course,unit,lesson);
      if(view==='participating'){
        unit.assignments=unit.assignments.filter(item=>item.released);
        if(!env.contentLifecycle)unit.lessons=unit.lessons.filter(item=>item.effective_starts_at===null||Date.now()>=item.effective_starts_at);
      }
    }
    // Current units are available even before content is added. Preserve the existing
    // navigation for released assignments and historical content outside the current period.
    if(view==='participating')course.units=course.units.filter(unit=>unit.status==='current'||unit.lessons.length||unit.assignments.length);
    if (course.units.length) {
      for (const unit of course.units) {
        const lessonById = new Map(unit.lessons.map(item => [item.id,item]));
        const assignmentById = new Map(unit.assignments.map(item => [item.id,item]));
        unit.content_items = (teachingOrderByUnit.get(unit.id)||[]).flatMap(item => {
          const content = item.item_kind === 'lesson' ? lessonById.get(item.item_id) : assignmentById.get(item.item_id);
          return content ? [{kind:item.item_kind,...content,creation_order:item.ordinal}] : [];
        });
        // Defensive fallback for rows created before trigger installation or
        // partially imported legacy content.
        const seen = new Set(unit.content_items.map(item => `${item.kind}:${item.id}`));
        for (const lesson of unit.lessons) if (!seen.has(`lesson:${lesson.id}`)) unit.content_items.push({kind:'lesson',...lesson});
        for (const assignment of unit.assignments) if (!seen.has(`assignment:${assignment.id}`)) unit.content_items.push({kind:'assignment',...assignment});
      }
    }
  }
  // Project replacement and historical-review state once across the visible tree,
  // not once per unit. Only IDs already selected by this view are requested.
  const projectedUnits=classes.flatMap(course=>course.units);
  const studentAssignments=env.sharedContent&&view==='participating'
    ?projectedUnits.flatMap(unit=>unit.assignments):[];
  const replacementPolicies=env.sharedContent&&view==='participating'
    ?await projectReplacementPolicies(env,studentAssignments.map(a=>a.id),user.id)
    :null;
  if(env.sharedContent&&view==='participating')await projectStudentHistoricalReview(env,studentAssignments,user.id);
  const headsByUnit=new Map();
  if(env.sharedContent&&view==='teaching'&&projectedUnits.length){
    const heads=await rows(statement(env,`SELECT h.unit_id,h.id,COALESCE(h.replacement_group_id,h.id) AS group_id,h.replacement_sequence,
      COALESCE((SELECT MAX(b.replacement_sequence) FROM assignments b WHERE b.replacement_group_id=h.replacement_group_id AND b.replacement_policy='require_updated' AND b.replacement_sequence<=h.replacement_sequence),0) AS mandatory_floor
      FROM assignment_active_heads h WHERE h.unit_id IN (SELECT value FROM json_each(?))`,JSON.stringify(projectedUnits.map(unit=>unit.id))));
    for(const head of heads){
      if(!headsByUnit.has(head.unit_id))headsByUnit.set(head.unit_id,[]);
      headsByUnit.get(head.unit_id).push(head);
    }
  }
  if(env.sharedContent)for(const unit of projectedUnits){
    if(view==='teaching'){
      const heads=headsByUnit.get(unit.id)||[];
      const active=new Set(heads.map(a=>a.id));
      const now=Date.now();
      for(const assignment of unit.assignments){assignment.group_revision=assignment.replacement_group_revision||0;const group=assignment.replacement_group_id||assignment.id;const head=heads.find(h=>h.group_id===group);assignment.participation_status=!assignment.release_at?'draft':assignment.replacement_effective_at>now?'scheduled':head&&assignment.replacement_sequence<head.mandatory_floor?'fully_closed':head&&assignment.replacement_sequence<head.replacement_sequence?'closed_to_new_participants':'open';assignment.can_create_replacement=!!assignment.replacement_not_allowed&&active.has(assignment.id)&&!unit.assignments.some(a=>a.replacement_group_id===group&&(a.release_at===null||a.replacement_effective_at>now));}
    }
    if(view==='participating'){for(const assignment of unit.assignments){assignment.response_policy=replacementPolicies.get(assignment.id);assignment.can_submit=assignment.can_submit&&assignment.response_policy?.can_respond!==false;}}
    if(view==='teaching'){
      const children=unit.assignments.filter(a=>a.replaces_assignment_id);
      unit.content_items=unit.content_items.filter(a=>!a.replaces_assignment_id).map(item=>item.kind==='assignment'?{...item,...unit.assignments.find(a=>a.id===item.id),replacement_children:children.filter(a=>a.replacement_group_id===item.id).sort((a,b)=>a.replacement_sequence-b.replacement_sequence).map(a=>({...a,kind:'assignment'}))}:item);
    }
  }
  if(view==='participating')for(const course of classes)for(const unit of course.units){
    // Use the finalized student projections, never the teacher content or
    // roster. Keep replacement versions under an accessible root in order.
    const byId=new Map(unit.assignments.map(item=>[item.id,item]));
    const rawById=new Map(assignments.filter(item=>item.unit_id===unit.id).map(item=>[item.id,item]));
    const groups=new Map();
    for(const item of unit.assignments){
      const raw=rawById.get(item.id);
      if(raw?.replaces_assignment_id&&byId.has(raw.replacement_group_id)){
        const group=groups.get(raw.replacement_group_id)||[];
        group.push({...item,kind:'assignment',replacement_sequence:raw.replacement_sequence});
        groups.set(raw.replacement_group_id,group);
      }
    }
    const childIds=new Set([...groups.values()].flat().map(item=>item.id));
    unit.content_items=unit.content_items.filter(item=>!childIds.has(item.id)).flatMap(item=>{
      if(item.kind!=='assignment')return [item];
      const current=byId.get(item.id);if(!current)return [];
      return [{kind:'assignment',...current,creation_order:item.creation_order,
        replacement_children:(groups.get(item.id)||[]).sort((a,b)=>a.replacement_sequence-b.replacement_sequence)}];
    });
  }
  return classes;
}
async function preferredStudioView(env, user) {
  const row = await first(env, 'SELECT studio_view FROM users WHERE id=?', user.id);
  return row?.studio_view === 'participating' ? 'participating' : 'teaching';
}
export async function dashboard(env, user) {
  env=await sharedContentEnvironment(env,user);
  return {content_lifecycle_active:await contentLifecycleActive(env),studio_view: await preferredStudioView(env, user), user: {id: user.id, email: user.email, display_name: user.display_name,...submissionDefaults(await first(env,'SELECT * FROM users WHERE id=?',user.id))},
    classes_teaching: await classTree(env, user, 'teaching'), classes_participating: await projectStudentOrganizations(env,user,await classTree(env,user,'participating')),
    pending_media: await projectPendingMedia(env, user)};
}
export async function workspace(env, user, view) {
  env=await sharedContentEnvironment(env,user);
  const tree = await classTree(env, user, view);
  if(view==='teaching')for(const course of tree)for(const unit of course.units)unit.assignments=unit.assignments.filter(item=>item.released);
  const assignments = tree.flatMap(course => course.units.flatMap(unit => unit.assignments.map(({submission, ...assignment}) => assignment)));
  const records = await visibleAssets(env, user, view);
  const lessonItems = await unitLessonWorkspace(env,user,view);
  const commentAssets=await rows(statement(env,`SELECT DISTINCT a.* FROM assets a
    JOIN unit_lesson_comments cm ON cm.asset_id=a.id
    JOIN unit_lessons l ON l.id=cm.lesson_id JOIN units u ON u.id=l.unit_id JOIN classes c ON c.id=u.class_id
    WHERE cm.lesson_id IN (SELECT value FROM json_each(?))
    AND (l.comments_private=0 OR c.owner_id=? OR cm.author_id=? OR cm.author_id=c.owner_id)`,JSON.stringify(lessonItems.map(item=>item.id)),user.id,user.id));
  const knownAssets=new Set(records.map(item=>item.id));
  for(const asset of commentAssets)if(!knownAssets.has(asset.id)){records.push(asset);knownAssets.add(asset.id);}
  const extraAssetIds=[...new Set(lessonItems.map(item=>item.asset_id).filter(Boolean))];
  if(extraAssetIds.length) {
    const extra=await rows(statement(env,
      'SELECT * FROM assets WHERE id IN (SELECT value FROM json_each(?))',
      JSON.stringify(extraAssetIds)));
    const seen=new Set(records.map(item=>item.id));
    for(const asset of extra)if(!seen.has(asset.id)){records.push(asset);seen.add(asset.id);}
  }
  const v2=Number((await policyFor(env)).active_protocol)===2;
  if(v2)records.push(...await boundAssets(env,user,view));
  const saved = view === 'teaching' ? await teacherState(env, user.id) : null;
  const sources = await rows(statement(env, `SELECT s.*,usr.display_name AS participant_name,c.name AS course_name,
    u.title AS unit_title,a.title AS assignment_title FROM submissions s
    JOIN users usr ON usr.id=s.participant_id JOIN assignments a ON a.id=s.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id
    JOIN classes c ON c.id=u.class_id WHERE ${view === 'teaching' ? 'c.owner_id=?' : 's.participant_id=? AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=s.participant_id)'}
    ${view === 'participating' ? 'ORDER BY MAX(s.created_at,COALESCE(s.published_at,0)) DESC,s.id' : ''}`, user.id));
  if (view === 'teaching') {
    const inbox = await rows(statement(env, `SELECT g.*,g.teacher_id AS participant_id,g.filename AS participant_name,
      c.name AS course_name,u.title AS unit_title,a.title AS assignment_title
      FROM assignment_inbox_reviews g JOIN assignments a ON a.id=g.assignment_id AND a.archived_at IS NULL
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
  if(env.sharedContent){const writing=await rows(statement(env,'SELECT assignment_id,student_id,submission_revision FROM written_responses WHERE submitted_at IS NOT NULL AND assignment_id IN (SELECT value FROM json_each(?))',JSON.stringify(assignments.map(a=>a.id))));for(const item of submissions)item.written_response_submission_revision=writing.find(w=>w.assignment_id===item.assignment_id&&w.student_id===item.student_id)?.submission_revision||0;}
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
  if(env.sharedContent&&view==='participating'){const policies=await projectReplacementPolicies(env,assignments.map(a=>a.id),user.id);for(const assignment of assignments)assignment.response_policy=policies.get(assignment.id);}
  if(env.contentLifecycle){
    const bundles=await rows(statement(env,`SELECT r.id,r.assignment_id,r.student_id FROM assignment_submission_heads h JOIN assignment_submission_revisions r
      ON r.assignment_id=h.assignment_id AND r.student_id=h.student_id AND r.generation=h.generation AND r.revision=h.revision
      WHERE h.assignment_id IN (SELECT value FROM json_each(?))`,JSON.stringify(assignments.map(a=>a.id))));
    for(const item of submissions)item.accepted_bundle_id=bundles.find(b=>b.assignment_id===item.assignment_id&&b.student_id===item.student_id)?.id??null;
    if(view==='participating')await projectStudentHistoricalReview(env,assignments,user.id);
  }
  return {revision: saved?.revision || 0, unit_lessons: lessonItems, unit_videos: lessonItems,
    pending_media: await projectPendingMedia(env, user, view), state: {assignments, submissions,
    library: saved ? parse(saved.library_json) : [], session: {scale: 1, countdown: 3, gamepad: {}, shortcuts: {},
      assignment_id: assignments[0]?.id || null, submission_id: submissions[0]?.id || null, feedback_id: null,
      ...parse(saved?.session_json), source_folder: ''}}, assets: records.map(assetView),
    capabilities: {cloudflare: true, r2: !!env.VIDEOS, cleanup: false, delete_library: true,
      open_folder: false, ffmpeg: false, ffprobe: false}, r2_hierarchy: true, source_folder: '', output_folder: 'Chrome local storage',
    categories: ['General feedback', 'Handshape', 'Orientation', 'Location', 'Movement', 'Facial marker', 'Grammar', 'Use of space', 'Sentence meaning', 'Fluency'],
    purposes: ['Correction', 'Practice suggestion', 'Question', 'Strength'], not_submitted: []};
}
async function projectStudentHistoricalReview(env,assignments,studentId){
  if(!env.contentLifecycle||!assignments.length)return;
  const historical=new Set((await rows(statement(env,`SELECT a.id FROM assignments a
    WHERE a.id IN (SELECT value FROM json_each(?)) AND
    (a.closes_at<=CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER) OR EXISTS(
      SELECT 1 FROM assignment_frozen_submissions f WHERE f.assignment_id=a.id AND f.student_id=?))`,
    JSON.stringify(assignments.map(a=>a.id)),studentId))).map(row=>row.id));
  for(const assignment of assignments)assignment.historical_review=historical.has(assignment.id);
}
async function checkStudentReplace(env, user, assignmentId) {
  const assignment = await assignmentFor(env, user, assignmentId, 'member');
  const source = await first(env, 'SELECT in_progress_locked,submission_locked,published FROM submissions WHERE assignment_id=? AND participant_id=?', assignment.id, user.id);
  // Only the teacher's D1 review lock closes ordinary Record/Upload.
  // A final submission intent is not a teacher review lock.
  const inProgress = !!source?.in_progress_locked;
  const published = !!source?.published;
  const temporal=studentResponsePolicy({ends_at:assignment.class_ends_at},assignment);
  const eligibility=await replacementPolicy(env,assignment.id,user.id);
  const replacement_not_allowed = eligibility?.can_respond===false || !temporal.can_submit || inProgress || published ||
    await replacementNotAllowed(env,replacementDestination('submission',assignment.id,user.id));
  return json({in_progress: inProgress, in_progress_locked: inProgress, published,
    replacement_not_allowed, closed: replacement_not_allowed,temporally_closed:temporal.closed,
    can_submit:temporal.can_submit&&eligibility?.can_respond!==false,closes_at:temporal.closes_at});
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
  if (library[index].asset_id && (!asset || asset.owner_id !== user.id || !['reference', 'correction'].includes(asset.kind)))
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
      Date.now(), asset?.id||null, user.id, user.id, token)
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
  if (error.code && error.status) return json({error:{code:error.code,message:error.message,...(error.conflicting_ids?{conflicting_ids:error.conflicting_ids}:{})}},error.status);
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
  if (body.kind === 'unit_feedback' || (body.kind === 'unit_comment' && !String(body.feedback_video_id||'').startsWith('lesson:')))
    workflowFail('DESTINATION_LOCKED','Legacy unit discussions are archived.',409);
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
    if (body.kind === 'assignment' && await replacementNotAllowed(env,replacementDestination('assignment',assignment.id)))
      workflowFail('REPLACEMENT_NOT_ALLOWED','The destination is locked.');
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
  env=await sharedContentEnvironment(env,user);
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
      SELECT ?,?,?,?,?,?,?,?,'reserved',0,?,?,?,?,?,? WHERE ${body.kind==='assignment'
        ? replacementAllowedSQL('?') + ' AND EXISTS(SELECT 1 FROM assignments a WHERE a.id=? AND a.video_asset_id IS ?)'
        : '1=1'}`,
      id, user.id, requestId, body.kind, intent.assignmentId, intent.destinationKey,
      requestJson, requestJson, intent.expectedAssetId, now + WORKFLOW_TTL, now, now,manifest?2:1,manifest?JSON.stringify(manifest):null,
      ...(body.kind==='assignment' ? [intent.destinationKey,intent.assignmentId,intent.expectedAssetId] : [])),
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
  // Teacher replacement starts at file-picker OK/recorder Save. Retire the old
  // instructional media in the SAME D1 batch that accepts the new workflow;
  // students must never keep playing the superseded instructional video while
  // R2 bytes are uploading slowly. Accepted workflows may finish after a lock.
  if (!env.sharedContent && body.kind === 'assignment' && intent.expectedAssetId) {
    statements.push(statement(env, `UPDATE assignments SET video_asset_id=NULL
      WHERE id=? AND video_asset_id IS ?
      AND EXISTS(SELECT 1 FROM media_workflows w WHERE w.id=? AND w.generation>0)`,
      intent.assignmentId,intent.expectedAssetId,id));
    statements.push(statement(env, `INSERT OR IGNORE INTO object_deletions(object_key,created_at)
      SELECT object_key,? FROM assets WHERE id=?
      AND EXISTS(SELECT 1 FROM media_workflows w WHERE w.id=? AND w.generation>0)`,
      now,intent.expectedAssetId,id));
  }
  if(env.sharedContent&&body.kind==='assignment')await contentBatch(env,[revisionFence(env,body.assignment_id,body.content_revision_id),...statements]);
  else await env.DB.batch(statements);
  const row = await first(env, 'SELECT * FROM media_workflows WHERE owner_id=? AND client_request_id=?', user.id, requestId);
  if (!row) workflowFail(body.kind==='assignment'?'REPLACEMENT_NOT_ALLOWED':'STALE_DESTINATION','This video destination no longer accepts new media.');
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
  if(await first(env,'SELECT 1 FROM submission_intents WHERE workflow_id=? AND workflow_generation=? UNION ALL SELECT 1 FROM assignment_submission_revisions WHERE workflow_id=? AND workflow_generation=?',row.id,row.generation,row.id,row.generation))return;
  const head = await first(env, 'SELECT * FROM media_destination_heads WHERE destination_key=?', row.destination_key);
  if (head?.latest_workflow_id !== row.id || head.generation !== row.generation)
    workflowFail('STALE_DESTINATION', 'A newer media workflow owns this destination. Start a new workflow.');
}
async function assertUploadSessionCurrent(env, workflow, uploadId) {
  if (workflow.current_upload_id === uploadId) return;
  await assertWorkflowCurrent(env, workflow);
  workflowFail('UPLOAD_EXPIRED', 'A newer media upload session replaced this one.');
}
async function protectedWorkflow(env,id) {
  return !!await first(env,`SELECT 1 FROM submission_intents WHERE workflow_id=?
    UNION ALL SELECT 1 FROM review_media_bindings WHERE workflow_id=?
    UNION ALL SELECT 1 FROM assignment_submission_revisions WHERE workflow_id=? LIMIT 1`,id,id,id);
}
export async function findUploadByClientRequest(env, user, requestId) {
  const row = await first(env, 'SELECT * FROM media_workflows WHERE owner_id=? AND client_request_id=?', user.id, text(requestId, 100));
  if (!row) workflowFail('WORKFLOW_NOT_FOUND', 'This media workflow is unavailable.', 404);
  // The upload manager uses this read-only lookup after a lost response or
  // reconnect. Return canonical commitment identity and only receipts from
  // the still-current, unexpired session (never revive a superseded upload).
  const verifiedParts=row.status==='uploading'&&row.current_upload_id&&row.protocol_version===2
    ?await rows(statement(env,`SELECT p.part_number,p.part_number AS number,p.size,p.etag,p.verified_sha256 AS sha256
      FROM upload_parts p JOIN media_workflows w ON w.current_upload_id=p.upload_id
      JOIN uploads u ON u.id=p.upload_id JOIN media_workflow_sessions s ON s.upload_id=u.id AND s.workflow_id=w.id
      LEFT JOIN media_destination_heads h ON h.destination_key=w.destination_key
      WHERE w.id=? AND w.owner_id=? AND w.generation=? AND w.current_upload_id=? AND w.status='uploading'
      AND u.state='pending' AND s.expires_at>? AND p.verified_sha256 IS NOT NULL AND p.verified_at IS NOT NULL
      AND ((h.latest_workflow_id=w.id AND h.generation=w.generation)
        OR EXISTS(SELECT 1 FROM submission_intents i WHERE i.workflow_id=w.id AND i.workflow_generation=w.generation)
        OR EXISTS(SELECT 1 FROM assignment_submission_revisions r WHERE r.workflow_id=w.id AND r.workflow_generation=w.generation))
      ORDER BY p.part_number`,row.id,user.id,row.generation,row.current_upload_id,Date.now())):[];
  return {workflow_id:row.id,upload_id:row.current_upload_id||null,status:row.status,
    workflow_generation:row.generation,generation:row.generation,asset_id:row.asset_id||null,
    destination_key:row.destination_key,part_size:PART_SIZE,verified_parts:verifiedParts,
    bytes_complete:['ready','committed'].includes(row.status)};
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
    AND (EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=media_workflows.destination_key
       AND h.latest_workflow_id=media_workflows.id AND h.generation=media_workflows.generation) OR EXISTS(SELECT 1 FROM submission_intents i WHERE i.workflow_id=media_workflows.id AND i.workflow_generation=media_workflows.generation) OR EXISTS(SELECT 1 FROM assignment_submission_revisions r WHERE r.workflow_id=media_workflows.id AND r.workflow_generation=media_workflows.generation))`,
    token, now + UPLOAD_CLAIM_TTL, row.id, user.id, now);
  if (!changes(claimed)) workflowFail('WORKFLOW_BUSY', 'A media upload session is initializing. Retry this request.');
  const oldUpload = row.current_upload_id;
  let id;
  try {
    const accepted=await first(env,'SELECT 1 FROM submission_intents WHERE workflow_id=? AND workflow_generation=? UNION ALL SELECT 1 FROM assignment_submission_revisions WHERE workflow_id=? AND workflow_generation=?',row.id,row.generation,row.id,row.generation);
    id = (await (await startUpload(env,user,JSON.parse(row.request_json),accepted?row:null)).json()).id;
    const updated = await env.DB.batch([
      statement(env, 'INSERT INTO media_workflow_sessions(upload_id,workflow_id,expires_at,created_at) VALUES(?,?,?,?)',
        id, row.id, now + UPLOAD_SESSION_TTL, now),
      statement(env, `UPDATE media_workflows SET current_upload_id=?,asset_id=NULL,status='uploading',
        lease_token=NULL,lease_until=NULL,updated_at=?
        WHERE id=? AND owner_id=? AND lease_token=? AND status IN ('reserved','uploading')
        AND (EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=media_workflows.destination_key
          AND h.latest_workflow_id=media_workflows.id AND h.generation=media_workflows.generation) OR EXISTS(SELECT 1 FROM submission_intents i WHERE i.workflow_id=media_workflows.id AND i.workflow_generation=media_workflows.generation) OR EXISTS(SELECT 1 FROM assignment_submission_revisions r WHERE r.workflow_id=media_workflows.id AND r.workflow_generation=media_workflows.generation))`, id, now, row.id, user.id, token),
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
    // The accepted replacement cleared the old D1 asset reference at start.
    // The destination-head generation fence below determines ownership.
    if (assignment.video_asset_id !== null)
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
    if (entry.kind === 'unit_feedback' || entry.kind === 'unit_comment') continue;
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

async function startUpload(env, user, body, acceptedWorkflow=null) {
  if (!env.VIDEOS) throw new HttpError('The private R2 bucket binding VIDEOS is not configured.', 503);
  const kind = body.kind;
  if (!['submission','correction','reference','evaluated','assignment','assignment_inbox'].includes(kind)) throw new HttpError('Invalid video kind.');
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
    assignment = acceptedWorkflow ? await first(env.contentSystemEnv||env,'SELECT a.*,u.class_id FROM assignments a JOIN units u ON u.id=a.unit_id WHERE a.id=?',acceptedWorkflow.assignment_id) : await assignmentFor(env, user, body.assignment_id, 'member');
    source = await first(env, 'SELECT * FROM submissions WHERE assignment_id=? AND participant_id=?', assignment.id, user.id);
    if (!acceptedWorkflow && (source?.published || source?.submission_locked)) throw new HttpError('This assignment is closed for submissions.', 409);
    if (!acceptedWorkflow && source?.in_progress_locked) throw new HttpError('This video is in progress with a teacher. Replacement is disabled.', 409);
    if (body.evaluation_attempt_id) {
      let attempt = await first(env, 'SELECT * FROM evaluation_attempts WHERE id=? AND assignment_id=? AND participant_id=?',
        String(body.evaluation_attempt_id || ''), assignment.id, user.id);
      if(!attempt&&acceptedWorkflow&&env.contentLifecycle){
        const history=await first(env,"SELECT attempt_json FROM assignment_timed_reset_history WHERE assignment_id=? AND student_id=? AND json_extract(attempt_json,'$.id')=?",assignment.id,user.id,body.evaluation_attempt_id);
        if(history)attempt=JSON.parse(history.attempt_json);
      }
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
async function ownedUpload(env, user, id, {recoverReplacedSession = false} = {}) {
  const upload = await first(env, 'SELECT * FROM uploads WHERE id=? AND owner_id=?', id, user.id);
  if (!upload) throw new HttpError('This upload is unavailable.', 404);
  if (upload.kind === 'unit_feedback' || (upload.kind === 'unit_comment' && !String(upload.feedback_video_id||'').startsWith('lesson:')))
    throw new HttpError('Legacy unit discussions are archived.',409);
  if (recoverReplacedSession && upload.state === 'aborted') {
    // Renewal aborts the old R2 upload. A delayed request must still be able to
    // resume a current workflow after that cleanup has finished.
    const session = await first(env, 'SELECT workflow_id FROM media_workflow_sessions WHERE upload_id=?', upload.id);
    if (session) await assertUploadSessionCurrent(env, await getMediaWorkflow(env, user, session.workflow_id), upload.id);
  }
  if (upload.kind === 'unit_feedback') await unitFor(env, user, upload.unit_id, true);
  if (upload.kind === 'unit_comment') await feedbackVideoFor(env, user, upload.feedback_video_id);
  const accepted=upload.kind==='submission'&&await first(env,`SELECT 1 FROM media_workflows w WHERE w.current_upload_id=? AND w.owner_id=? AND
    (EXISTS(SELECT 1 FROM submission_intents i WHERE i.workflow_id=w.id AND i.workflow_generation=w.generation)
      OR EXISTS(SELECT 1 FROM assignment_submission_revisions r WHERE r.workflow_id=w.id AND r.workflow_generation=w.generation))`,upload.id,user.id);
  if (upload.assignment_id&&!accepted) await assignmentFor(env, user, upload.assignment_id, upload.kind === 'submission' ? 'member' : 'owner');
  if (upload.state === 'aborted') throw new HttpError('This upload was cancelled.', 409);
  return upload;
}
function insertAsset(env, upload) {
  return statement(env, `INSERT OR IGNORE INTO assets(id,owner_id,kind,object_key,filename,mime,size,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
    upload.asset_id, upload.owner_id, upload.kind, upload.object_key, upload.filename, upload.mime, upload.size, upload.metadata_json, Date.now());
}
export async function completeUploadBytes(env, upload, workflow) {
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
      if (!object) {
        // R2 InvalidPart means a stored receipt no longer describes the multipart upload.
        // Expire this session before asking the client to reserve another one.
        if (workflow?.protocol_version !== 2 || !error?.message?.endsWith('(10025)')) throw error;
        const now = Date.now();
        await run(env, `UPDATE media_workflow_sessions SET expires_at=?
          WHERE upload_id=? AND workflow_id=? AND expires_at>?
          AND EXISTS(SELECT 1 FROM media_workflows w JOIN uploads u ON u.id=w.current_upload_id
            WHERE w.id=media_workflow_sessions.workflow_id AND u.id=media_workflow_sessions.upload_id
            AND w.owner_id=? AND w.generation=? AND w.status='uploading' AND u.state='pending')`,
          now,upload.id,workflow.id,now,workflow.owner_id,workflow.generation);
        workflowFail('UPLOAD_EXPIRED', 'The upload is missing a saved part. Reserve another session.');
      }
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
  const result=await commitMediaWorkflowRequest(env,user,workflowId);
  lifecycleLog('lifecycle.attachment.completed',{workflow_id:workflowId,workflow_generation:result.workflow_generation||result.generation});
  return result;
}
async function commitMediaWorkflowRequest(env, user, workflowId) {
  env=await sharedContentEnvironment(env,user);
  let workflow = await getMediaWorkflow(env, user, workflowId);
  if (workflow.kind === 'unit_feedback')
    workflowFail('DESTINATION_LOCKED','Legacy unit videos are archived.',409);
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
  if (workflow.kind === 'unit_comment') {
    if(!String(upload.feedback_video_id||'').startsWith('lesson:'))workflowFail('DESTINATION_LOCKED','Legacy discussions are archived.',409);
    await feedbackVideoFor(env, user, upload.feedback_video_id);
  }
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
    if (workflow.kind === 'assignment' && env.sharedContent) {
      const current=await assignmentFor(env,user,workflow.assignment_id,'owner');
      const authored=await prepareAuthoredRevision(env,user,{...current.content,asset_id:upload.asset_id},'assignment');
      const expectedRevision=JSON.parse(workflow.request_json).content_revision_id;
      if(typeof expectedRevision!=='string'||!expectedRevision)workflowFail('DESTINATION_LOCKED','Reload this assignment to get its current content revision.',409);
      // These three assertions formerly wrote three temporary guard rows.
      // They all inspect the same pre-mutation snapshot and can be checked
      // by one conjunctive assertion without changing rollback semantics.
      statements.push(assertContentStatement(env,`(${fence}) AND EXISTS(SELECT 1 FROM effective_assignments WHERE id=? AND content_revision_id=?) AND (${replacementAllowedSQL('?')})`,
        [...fargs,current.id,expectedRevision,'assignment:'+current.id]),...authored.statements,
        statement(env,'UPDATE assignments SET library_id=NULL,pinned_revision_id=?,reuse_library_id=NULL,reuse_library_type=\'assignment\' WHERE id=?',authored.revision,current.id));
      destinationGuard='EXISTS(SELECT 1 FROM assignments WHERE id=? AND pinned_revision_id=?)';destinationArgs=[current.id,authored.revision];
    } else if (workflow.kind === 'assignment') {
      statements.push(statement(env, `UPDATE assignments SET video_asset_id=? WHERE id=? AND video_asset_id IS NULL
        AND ${fence}`, upload.asset_id,workflow.assignment_id,...fargs));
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
    if (workflow.kind === 'assignment' && workflow.expected_asset_id)
      statements.push(statement(env, `INSERT OR IGNORE INTO object_deletions(object_key,created_at)
        SELECT object_key,? FROM assets WHERE id=? AND ${committed}`,
        now,workflow.expected_asset_id,workflow.id,commitToken));
    if (['assignment','assignment_inbox'].includes(workflow.kind))
      statements.push(statement(env, `UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND ${committed}`,
        user.id,workflow.id,commitToken));
    statements.push(statement(env, `UPDATE media_destination_heads SET committed_workflow_id=?,committed_asset_id=?,updated_at=?
      WHERE destination_key=? AND latest_workflow_id=? AND generation=? AND ${committed}`,
      workflow.id,upload.asset_id,now,...fargs,workflow.id,commitToken));
    if(env.sharedContent&&workflow.kind==='assignment')await contentBatch(env,statements);
    else if(env.sharedContent&&workflow.kind==='assignment_inbox')await contentBatch(env,[revisionFence(env,workflow.assignment_id,JSON.parse(workflow.request_json).content_revision_id),...statements]);
    else await env.DB.batch(statements);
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

async function attachPrivateMedia(env, user, body) {
  if (body.kind === 'unit_feedback' || body.kind === 'unit_comment')
    throw new HttpError('Unit videos and discussions are archived.',409);
  const assetId = text(body.asset_id, 100);
  const asset = await first(env, 'SELECT * FROM assets WHERE id=? AND owner_id=?', assetId, user.id);
  if (!asset) throw new HttpError('This private video is unavailable.', 404);
  const object = await env.VIDEOS?.head(asset.object_key);
  if (!object || object.size !== asset.size) throw new HttpError('This private video is not ready yet.', 409);
  const now = Date.now();
  if (body.kind === 'assignment') {
    const reusable = await first(env, 'SELECT 1 FROM teaching_library_entries WHERE owner_id=? AND library_type=? AND asset_id=?',
      user.id,'assignment',assetId);
    if (!['reference','assignment'].includes(asset.kind) && !reusable)
      throw new HttpError('This video is already attached elsewhere.', 409);
    const assignment = await assignmentFor(env, user, body.assignment_id, 'owner');
    if(env.sharedContent){
      const authored=await prepareAuthoredRevision(env,user,{...assignment.content,asset_id:assetId},'assignment');
      await contentBatch(env,[revisionFence(env,assignment.id,body.content_revision_id),assertContentStatement(env,replacementAllowedSQL('?'),['assignment:'+assignment.id]),...authored.statements,
        statement(env,'UPDATE assignments SET library_id=NULL,pinned_revision_id=?,reuse_library_id=NULL,reuse_library_type=\'assignment\' WHERE id=?',authored.revision,assignment.id),
        statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id)]);
      return {asset_id:assetId,kind:'assignment',attached:true,content_revision_id:authored.revision};
    }
    const destinationKey=replacementDestination('assignment',assignment.id);
    const expected = body.expected_asset_id || null;
    if (assignment.video_asset_id === assetId) return {asset_id:assetId,kind:'assignment',attached:true};
    if ((assignment.video_asset_id || null) !== expected)
      throw new HttpError('This assignment video changed in another window.', 409);
    if (await replacementNotAllowed(env,destinationKey))
      workflowFail('REPLACEMENT_NOT_ALLOWED','The destination is locked.');
    const batch = [
      statement(env, 'UPDATE assignments SET video_asset_id=? WHERE id=? AND video_asset_id IS ? AND '+replacementAllowedSQL('?'), assetId,assignment.id,expected,destinationKey),
      statement(env, "UPDATE assets SET kind='assignment',updated_at=? WHERE id=? AND owner_id=? AND kind='reference'", now,assetId,user.id),
      statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id),
    ];
    if (expected) batch.push(statement(env, `INSERT OR IGNORE INTO object_deletions(object_key,created_at)
      SELECT object_key,? FROM assets WHERE id=?`,now,expected));
    const result = await env.DB.batch(batch);
    if (!changes(result[0])) {
      if (await replacementNotAllowed(env,destinationKey)) workflowFail('REPLACEMENT_NOT_ALLOWED','The destination is locked.');
      throw new HttpError('This assignment video changed in another window.', 409);
    }
    return {asset_id:assetId,kind:'assignment',attached:true};
  }
  if (body.kind === 'unit_feedback') {
    const reusable = await first(env, 'SELECT 1 FROM teaching_library_entries WHERE owner_id=? AND library_type=? AND asset_id=?',
      user.id,'unit',assetId);
    if (!['reference','unit_feedback'].includes(asset.kind) && !reusable)
      throw new HttpError('This video is already attached elsewhere.', 409);
    const unit = await unitFor(env, user, body.unit_id, true);
    const bindingId = text(body.client_request_id, 100);
    // unit_feedback_videos.asset_id is UNIQUE. Reuse creates a D1 alias for
    // the same object_key; the R2 video is never duplicated.
    const attachedAssetId = reusable ? 'unit-library:' + bindingId : assetId;
    const prior = await first(env, 'SELECT * FROM unit_feedback_videos WHERE id=?', bindingId);
    if (prior) {
      if (prior.unit_id !== unit.id ||
          (prior.asset_id !== assetId && (!reusable || prior.asset_id !== attachedAssetId)))
        throw new HttpError('This attachment ID belongs to another video.', 409);
      return {asset_id:prior.asset_id,kind:'unit_feedback',attachment_id:bindingId,attached:true};
    }
    const actions = [];
    if (reusable) {
      actions.push(statement(env, `INSERT OR IGNORE INTO assets
        (id,owner_id,kind,object_key,filename,mime,size,metadata_json,created_at,updated_at)
        SELECT ?,owner_id,'unit_feedback',object_key,filename,mime,size,metadata_json,?,?
        FROM assets WHERE id=? AND owner_id=?`,
        attachedAssetId,now,now,assetId,user.id));
    }
    actions.push(statement(env, `INSERT INTO unit_feedback_videos(id,unit_id,asset_id,title,created_at)
      VALUES(?,?,?,?,?)`,bindingId,unit.id,attachedAssetId,text(body.title || asset.filename),now));
    if (!reusable) {
      actions.push(statement(env,
        "UPDATE assets SET kind='unit_feedback',updated_at=? WHERE id=? AND owner_id=? AND kind='reference'",
        now,assetId,user.id));
    }
    actions.push(statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id));
    await env.DB.batch(actions);
    return {asset_id:attachedAssetId,kind:'unit_feedback',attachment_id:bindingId,attached:true};
  }
  throw new HttpError('This video destination is unavailable.', 400);
}

// Only identical *verified* receipts are no-ops. R2 has already acknowledged
// this exact upload and the caller has checked the bytes against the manifest.
// Keep the original destination/session fence for both the write and a no-op
// acknowledgement: zero changes can also mean that a newer workflow won.
export async function persistUploadPart(env,{uploadId,workflowId,number,etag,size,digest}) {
  const authority = `? IS NULL OR EXISTS(SELECT 1 FROM media_workflows w
    LEFT JOIN media_destination_heads h ON h.destination_key=w.destination_key
    WHERE w.id=? AND w.current_upload_id=? AND w.status='uploading'
    AND ((h.latest_workflow_id=w.id AND h.generation=w.generation)
      OR EXISTS(SELECT 1 FROM submission_intents i WHERE i.workflow_id=w.id AND i.workflow_generation=w.generation)
      OR EXISTS(SELECT 1 FROM assignment_submission_revisions r WHERE r.workflow_id=w.id AND r.workflow_generation=w.generation)))`;
  const authorityArgs=[digest,workflowId,uploadId];
  const stored=await run(env,`INSERT INTO upload_parts(upload_id,part_number,etag,size,verified_sha256,verified_at)
    SELECT ?,?,?,?,?,? WHERE ${authority}
    ON CONFLICT(upload_id,part_number) DO UPDATE SET etag=excluded.etag,size=excluded.size,
      verified_sha256=excluded.verified_sha256,verified_at=excluded.verified_at
    WHERE excluded.verified_sha256 IS NULL OR upload_parts.verified_at IS NULL
      OR upload_parts.etag IS NOT excluded.etag OR upload_parts.size IS NOT excluded.size
      OR upload_parts.verified_sha256 IS NOT excluded.verified_sha256`,
    uploadId,number,etag,size,digest,digest?Date.now():null,...authorityArgs);
  if(changes(stored)) return {accepted:true,meta:stored.meta};
  // A read-only acknowledgement is permitted only while the exact verified
  // receipt and the same authority fence still hold. Never turn a rejected
  // conditional write into a success merely because a part number exists.
  const equivalent=digest && await first(env,`SELECT 1 FROM upload_parts
    WHERE upload_id=? AND part_number=? AND etag=? AND size=?
      AND verified_sha256=? AND verified_at IS NOT NULL AND (${authority})`,
    uploadId,number,etag,size,digest,...authorityArgs);
  return {accepted:Boolean(equivalent),meta:stored.meta};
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
    return json({error:{code:'CLIENT_UPDATE_REQUIRED',message:'A manifested v2 workflow is required.'}},426);
  }
  const match = path.match(/^\/api\/uploads\/([^/]+)(?:\/(complete|parts\/([0-9]+)))?$/);
  if (!match) return null;
  if (!env.VIDEOS) throw new HttpError('R2 storage is unavailable.', 503);
  const completing = match[2] === 'complete' && req.method === 'POST';
  const puttingPart = !!match[3] && req.method === 'PUT';
  let upload;
  try {
    upload = await ownedUpload(env, user, match[1], {recoverReplacedSession: completing || puttingPart});
  } catch (error) {
    if (error instanceof WorkflowError) return workflowException(error);
    throw error;
  }
  const deferred = await first(env, 'SELECT * FROM media_workflow_sessions WHERE upload_id=?', upload.id);
  if (!match[2] && req.method === 'GET') return json({id: upload.id, state: upload.state, kind: upload.kind,
    submission_id: upload.submission_id, render_key: upload.render_key, asset_id: upload.asset_id});
  const multipart = env.VIDEOS.resumeMultipartUpload(upload.object_key, upload.multipart_id);
  if (puttingPart) {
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
    const stored=await persistUploadPart(env,{uploadId:upload.id,workflowId:workflow?.id||null,
      number,etag:part.etag,size:expected,digest});
    if(!stored.accepted) return json({error:{code:'UPLOAD_EXPIRED',message:'Upload session changed.'}},409);
    return json({...part,number,size:expected,...(digest?{sha256:digest}:{})});
  }
  if (completing) {
    if (deferred) {
      try {
        const workflow = await getMediaWorkflow(env, user, deferred.workflow_id);
        await assertUploadSessionCurrent(env, workflow, upload.id);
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
        const completed = await completeUploadBytes(env, upload, workflow);
        const updated = await run(env, `UPDATE media_workflows SET status='ready',asset_id=?,updated_at=?
          WHERE id=? AND status='uploading' AND current_upload_id=?
          AND (EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=media_workflows.destination_key
            AND h.latest_workflow_id=media_workflows.id AND h.generation=media_workflows.generation) OR EXISTS(SELECT 1 FROM submission_intents i WHERE i.workflow_id=media_workflows.id AND i.workflow_generation=media_workflows.generation) OR EXISTS(SELECT 1 FROM assignment_submission_revisions r WHERE r.workflow_id=media_workflows.id AND r.workflow_generation=media_workflows.generation))`,
          completed.asset_id,Date.now(),workflow.id,upload.id);
        if (!changes(updated)) {
          const concurrent = await getMediaWorkflow(env, user, workflow.id);
          await assertUploadSessionCurrent(env, concurrent, upload.id);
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
    throw new HttpError('A manifested workflow is required.', 426);
  }
  if (!match[2] && req.method === 'DELETE') {
    // Never delete a committed submission or published evaluation on cancellation.
    if(deferred&&await protectedWorkflow(env,deferred.workflow_id))throw new HttpError('Accepted media cannot be canceled.',409);
    if (upload.state === 'pending') {
      await run(env, "UPDATE uploads SET state='aborted' WHERE id=? AND state='pending'", upload.id);
      await multipart.abort().catch(() => {});
    }
    return json({ok: true});
  }
  throw new HttpError('Unsupported upload action.', 405);
}
export async function serveMedia(req, env, user) {
  env=await sharedContentEnvironment(env,user);
  if (!env.VIDEOS) throw new HttpError('R2 storage is unavailable.', 503);
  const id = decodeURIComponent(new URL(req.url).pathname.slice('/media/'.length));
  if(isAttachmentId(id))return serveRichTextAttachment(req,env,user,id);
  const asset = await visibleAsset(env, user, id);
  // Workflow bytes stay private until the D1 destination commit, including to the uploader.
  const uncommitted = await first(env, "SELECT 1 FROM media_workflows WHERE asset_id=? AND status<>'committed'", id);
  if (uncommitted || !asset) throw new HttpError('This video is unavailable to this account.', 403);
  if ((await videoRetentionStatus(env,asset)).expired) throw new HttpError('Video no longer available.', 410);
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
  env=await sharedContentEnvironment(env,user);
  if (!env.VIDEOS) throw new HttpError('R2 storage is unavailable.', 503);
  const match = /^\/api\/thumbnails\/([^/]+)\/(small|large)$/.exec(path);
  if (!match) throw new HttpError('Thumbnail not found.', 404);
  const [, id, size] = match;
  if (!/^[a-zA-Z0-9:_-]{1,128}$/.test(id)) throw new HttpError('Invalid thumbnail asset.', 400);
  if (!['GET', 'HEAD', 'PUT'].includes(req.method)) throw new HttpError('Unsupported thumbnail action.', 405);
  const asset = await visibleAsset(env, user, id);
  const uncommitted = await first(env, "SELECT 1 FROM media_workflows WHERE asset_id=? AND status<>'committed'", id);
  if (!asset || uncommitted) throw new HttpError('This video is unavailable to this account.', 403);
  if ((await videoRetentionStatus(env,asset)).expired) throw new HttpError('Video no longer available.', 410);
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
  let object = req.method === 'HEAD' ? await env.VIDEOS.head(key) : await env.VIDEOS.get(key);
  // An individual unit post gets a D1 asset alias without another R2 video.
  // Resolve its thumbnail through the protected Library's original asset.
  if (!object && id.startsWith('unit-library:')) {
    const source = await first(env, `SELECT t.asset_id FROM teaching_library_entries t
      JOIN assets original ON original.id=t.asset_id
      WHERE original.object_key=? AND t.owner_id=? LIMIT 1`,
      asset.object_key,asset.owner_id);
    if (source && source.asset_id !== id) {
      const sharedKey = thumbnailKey(source.asset_id,size);
      object = req.method === 'HEAD' ? await env.VIDEOS.head(sharedKey) : await env.VIDEOS.get(sharedKey);
    }
  }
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
async function acknowledgedMediaRecovery(req,env,user,path){
  let workflowId;
  const workflow=/^\/api\/media\/workflows\/([^/]+)\/(uploads|commit)$/.exec(path);
  const upload=/^\/api\/uploads\/([^/]+)\/(complete|parts\/[0-9]+)$/.exec(path);
  if(workflow&&req.method==='POST')workflowId=decodeURIComponent(workflow[1]);
  else if(upload&&(upload[2]==='complete'?req.method==='POST':req.method==='PUT')){
    workflowId=(await first(env,'SELECT workflow_id FROM media_workflow_sessions WHERE upload_id=?',upload[1]))?.workflow_id;
  }else if(path==='/api/uploads'&&req.method==='POST'){
    workflowId=(await req.clone().json().catch(()=>({}))).workflow_id;
  }
  if(typeof workflowId!=='string')return false;
  const row=await first(env,'SELECT * FROM media_workflows WHERE id=? AND owner_id=? AND protocol_version=2',workflowId,user.id);
  return !!row&&await protectedWorkflow(env,row.id);
}
export async function handleLms(req, env, user, path, ctx) {
  const start=Date.now();
  try{
    const response=await handleLmsRequest(req,env,user,path,ctx);
    if(response.status>=400){
      let code;try{const body=await response.clone().json();code=body.error?.code||body.code;}catch{}
      lifecycleLog('lifecycle.request.denied',{route:lifecycleRoute(path),status:response.status,code,duration_ms:Date.now()-start});
    }
    return response;
  }catch(error){
    lifecycleLog('lifecycle.request.failed',{route:lifecycleRoute(path),status:error.status||500,code:lifecycleErrorCode(error),duration_ms:Date.now()-start});
    throw error;
  }
}
async function handleLmsRequest(req, env, user, path, ctx) {
  env=await sharedContentEnvironment(env,user);
  // Gate before *any* content, label, shared placement, or attachment writer.
  // Maintenance permits only bytes already bound to an acknowledged source.
  if(['POST','PUT','PATCH','DELETE'].includes(req.method)&&!(await policyFor(env)).writes_available){
    if(await acknowledgedMediaRecovery(req,env,user,path)){
      return await mediaWorkflowRoute(req,env,user,path)||await uploadRoute(req,env,user,path);
    }
    return json({error:{code:'CLIENT_UPDATE_REQUIRED',message:'Lifecycle writes are temporarily unavailable. Your local work is retained.'}},503);
  }
  const contentCommand=await contentLifecycleRoute(req.clone(),env,user,path);if(contentCommand)return contentCommand;
  const historicalReview=await assignmentReviewRoute(req,env,user,path);if(historicalReview)return historicalReview;
  const studentPreference=await studentClassPreferencesRoute(req.clone(),env,user,path);if(studentPreference)return studentPreference;
  const labelCommand=await classLabelsRoute(req.clone(),env,user,path);if(labelCommand)return labelCommand;
  if(env.sharedContent&&(/\/replacements$/.test(path)||path.includes('/written-response'))){
    if(req.method!=='GET'&&!(await policyFor(env)).writes_available) return json({error:'Writes are temporarily unavailable'},503);
    const written=await writtenResponseRoutes(req.clone(),env,user,path);if(written)return written;
    const replacement=await replacementRoutes(req,env,user,path);if(replacement)return replacement;
  }
  if(env.contentLifecycle&&['POST','PUT','PATCH','DELETE'].includes(req.method)&&
    (/\/(schedule|release)$/.test(path)||path==='/api/state'||/^\/api\/(classes|units|assignments)\/[^/]+(?:\/configuration)?$/.test(path)&&['PATCH','PUT','DELETE'].includes(req.method))){
    const body=await req.clone().json().catch(()=>({}));
    if(req.method==='DELETE'||path==='/api/state'||/\/(schedule|release)$/.test(path)||['starts_at','ends_at','schedule_timezone','submission_deadline_time'].some(key=>Object.hasOwn(body,key)))
      return json({error:{code:'CLIENT_UPDATE_REQUIRED',message:'Use the shared content lifecycle action for schedule and deletion changes.'}},426);
  }
  const shared=await sharedContentRoute(req.clone(),env,user,path);
  if(shared)return shared;
  const uploadPrefix='/api/rich-text-attachments/';
  if(path.startsWith(uploadPrefix))return uploadRichTextAttachment(req,env,user,decodeURIComponent(path.slice(uploadPrefix.length)));
  const permissionPrefix='/api/media/cache-permission/';
  if(path.startsWith(permissionPrefix)){
    const id=decodeURIComponent(path.slice(permissionPrefix.length));
    if(isAttachmentId(id))return attachmentPermission(req,env,user,id);
  }
  // The additive v2 endpoints are inaccessible until the database policy
  // explicitly activates them. After activation, legacy writes fail closed
  // before they can bypass final-intent and review guards.
  const lifecycle = await handleLifecycleRoute(req, env, user, path, () => {
    if (ctx?.waitUntil) ctx.waitUntil(processQueuedObjectDeletions(env).catch(error => lifecycleLog('lifecycle.deletion.failed',{code:lifecycleErrorCode(error)})));
  });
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
    await run(env, 'UPDATE users SET studio_view=?, onboarding_pending=0 WHERE id=? AND (studio_view IS NOT ? OR onboarding_pending IS NOT 0)', view, user.id,view);
    return json({studio_view: view});
  }
  if (path === '/api/lms/dashboard' && req.method === 'GET') return json(await dashboard(env, user));
  const outlineRoute=path.match(/^\/api\/classes\/([^/]+)\/outline$/);
  if(outlineRoute&&req.method==='GET'){
    const course=await first(env,'SELECT * FROM classes WHERE id=? AND owner_id=?',outlineRoute[1],user.id);
    if(!course)throw new HttpError('This class is unavailable.',404);
    const units=await rows(statement(env,'SELECT * FROM units WHERE class_id=? ORDER BY position DESC,title,id',course.id));
    const lines=[course.name,'='.repeat(Math.min(80,Math.max(3,course.name.length))),''];
    for(const [unitIndex,unit] of units.entries()){
      lines.push(`${unitIndex+1}. ${unit.title}`);
      const order=await rows(statement(env,'SELECT item_kind,item_id FROM unit_content_order WHERE unit_id=? ORDER BY ordinal',unit.id));
      let itemIndex=0;
      for(const item of order){
        if(item.item_kind==='assignment'){
          let row=await first(env,"SELECT * FROM assignments WHERE id=? AND archived_at IS NULL",item.item_id);
          if(!row)continue; itemIndex++;
          lines.push(`  ${unitIndex+1}.${itemIndex} Assignment: ${row.title}`);
          const description=outlineText(parse(row.description_json||'[]'))||row.instructions||'';
          if(description)lines.push(...description.split('\n').map(value=>'    '+value));
          if(row.video_asset_id)lines.push('    [Video]');
        }else{
          const row=await first(env,`SELECT l.*,COALESCE(l.title_override,t.title,l.base_title) AS title,
            COALESCE(l.description_override_json,t.description_json,l.base_description_json) AS description_json,
            CASE WHEN l.video_mode='remove' THEN NULL WHEN l.video_mode='replace' THEN l.asset_override_id ELSE COALESCE(t.asset_id,l.base_asset_id) END AS asset_id
            FROM unit_lessons l LEFT JOIN teaching_library_entries t ON t.id=l.source_library_id AND t.owner_id=?
            WHERE l.id=? AND l.hidden=0 AND l.archived_at IS NULL`,user.id,item.item_id);
          if(!row)continue; itemIndex++;
          lines.push(`  ${unitIndex+1}.${itemIndex} Lesson: ${row.title}`);
          const description=outlineText(parse(row.description_json||'[]'));
          if(description)lines.push(...description.split('\n').map(value=>'    '+value));
          if(row.asset_id)lines.push('    [Video]');
        }
      }
      lines.push('');
    }
    const safe=(course.name||'class').replace(/[^a-z0-9 _.-]+/gi,'_').trim().slice(0,100)||'class';
    return new Response(lines.join('\n'),{headers:{'Content-Type':'text/plain; charset=utf-8','Content-Disposition':`attachment; filename="${safe} outline.txt"`,'Cache-Control':'private, no-store'}});
  }
  const releaseRoute=path.match(/^\/api\/assignments\/([^/]+)\/(release|schedule)$/);
  if(releaseRoute&&req.method==='POST'){
    const assignment=await assignmentFor(env,user,releaseRoute[1],'owner'),body=await req.json();
    requireSubmissionSettings(assignment.submission_settings_configured);
    const expected=Number(body.expected_timing_revision);
    const replacementRelease=env.sharedContent&&assignment.replaces_assignment_id&&releaseRoute[2]==='release';
    const replacementOp=replacementRelease?await assignmentOperation(env,user,body,'replacement_release',assignment.id):null;
    if(replacementOp?.replay)return json(replacementOp.replay);
    if(replacementRelease&&!['accept_existing','require_updated'].includes(body.replacement_policy))throw new HttpError('Choose a replacement policy.',400);
    if(releaseRoute[2]==='release'&&await first(env,"SELECT 1 FROM media_workflows WHERE assignment_id=? AND owner_id=? AND kind='assignment' AND status IN ('reserved','uploading','ready') AND expires_at>? LIMIT 1",assignment.id,user.id,Date.now()))throw new HttpError('The assignment video is still synchronizing. Release after it is saved.',409);
    if(!Number.isSafeInteger(expected))throw new HttpError('Refresh the assignment before changing dates.',409);
    if(Object.hasOwn(body,'expected_video_asset_id')&&(body.expected_video_asset_id||null)!==(assignment.video_asset_id||null))
      throw new HttpError('The selected video is still synchronizing. Save it, then release the assignment.',409);
    const start=Object.hasOwn(body,'schedule_starts_at')?classDate(body.schedule_starts_at,assignment.schedule_timezone):assignment.schedule_starts_at;
    const end=Object.hasOwn(body,'closes_at')?classDate(body.closes_at,assignment.schedule_timezone,true,assignment.submission_deadline_time):assignment.closes_at;
    if(Object.hasOwn(body,'release_at'))throw new HttpError('Use calendar dates to schedule or release an assignment.');
    const parent=effectiveUnitStart({starts_at:assignment.class_starts_at},{starts_at:assignment.unit_starts_at});
    const effectiveStart=start??parent, effectiveEnd=end??assignment.class_ends_at;
    validateScheduleBounds(start,end,parent,assignment.class_ends_at);
    const released=releaseRoute[2]==='release'||assignment.release_at!==null;
    if(released&&(effectiveStart===null||effectiveEnd===null))throw new HttpError('Choose both start and end dates before releasing.');
    if(effectiveStart!==null&&effectiveEnd!==null&&effectiveEnd<=effectiveStart)throw new HttpError('End date must follow the start date.');
    const marker=released?(start??-1):null;
    const writes=[
      ...(replacementRelease?[assertContentStatement(env,'EXISTS(SELECT 1 FROM assignment_groups WHERE id=? AND revision=?)',[assignment.replacement_group_id,body.expected_group_revision]),assertContentStatement(env,'EXISTS(SELECT 1 FROM assignment_active_heads WHERE id=?)',[assignment.replaces_assignment_id]),revisionFence(env,assignment.id,body.content_revision_id)]:[]),
      ...(env.sharedContent?[assertContentStatement(env,'EXISTS(SELECT 1 FROM assignments WHERE id=? AND timing_revision=?)',[assignment.id,expected])]:[]),
      env.sharedContent ? statement(env,'UPDATE assignments SET schedule_starts_at=?,release_at=?,closes_at=?,replacement_policy=COALESCE(?,replacement_policy),timing_revision=timing_revision+1 WHERE id=? AND timing_revision=?',start,marker,end,body.replacement_policy||null,assignment.id,expected) : statement(env,'UPDATE assignments SET schedule_starts_at=?,release_at=?,closes_at=?,timing_revision=timing_revision+1 WHERE id=? AND timing_revision=?',start,marker,end,assignment.id,expected),
      statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id)
    ];
    const ack={ok:true,released,release_at:released?effectiveStart:null,closes_at:effectiveEnd,timing_revision:expected+1};
    if(replacementOp){await replacementOp.commit(writes,ack);if(replacementOp.committed)await onAssignmentReplacementReleased({assignment_id:assignment.id,group_id:assignment.replacement_group_id,policy:body.replacement_policy,client_request_id:body.client_request_id});}
    else {const result=await env.DB.batch(writes);if(!env.sharedContent&&!changes(result[0]))throw new HttpError('Dates changed in another window. Refresh and try again.',409);}
    return json(ack);
  }
  const copyRoute=path.match(/^\/api\/classes\/([^/]+)\/copy$/);
  if(copyRoute&&req.method==='POST'){
    const source=await first(env,'SELECT * FROM classes WHERE id=? AND owner_id=?',copyRoute[1],user.id);
    if(!source)throw new HttpError('This class is unavailable.',404);
    const body=await req.json(),requestId=text(body.client_request_id,100,true),name=text(body.name||`${source.name} copy`,200,true);
    const {timezone,deadline,configured}=classSubmissionSettings(body,await first(env,'SELECT * FROM users WHERE id=?',user.id));
    const fingerprint=JSON.stringify({source:source.id,name,timezone,deadline,configured});
    const prior=await first(env,'SELECT * FROM class_copy_requests WHERE owner_id=? AND client_request_id=?',user.id,requestId);
    if(prior){const previous=JSON.parse(prior.request_fingerprint);const explicit=Object.hasOwn(body,'schedule_timezone')||Object.hasOwn(body,'submission_deadline_time');if(previous.source!==source.id||previous.name!==name||(explicit&&prior.request_fingerprint!==fingerprint))throw new HttpError('This copy request ID was already used.',409);return json({id:prior.result_class_id,reused:true});}
    const newClass=uid(),now=Date.now(),ops=[statement(env,'INSERT INTO classes(id,name,owner_id,created_at,video_retention_days,schedule_timezone,submission_deadline_time,submission_settings_configured) VALUES(?,?,?,?,?,?,?,?)',newClass,name,user.id,now,source.video_retention_days||60,timezone,deadline,configured)];
    const units=await rows(statement(env,'SELECT * FROM units WHERE class_id=? ORDER BY position,id',source.id));
    for(const unit of units){
      const newUnit=uid();ops.push(statement(env,'INSERT INTO units(id,class_id,title,position) VALUES(?,?,?,?)',newUnit,newClass,unit.title,unit.position));
      const order=await rows(statement(env,'SELECT item_kind,item_id FROM unit_content_order WHERE unit_id=? ORDER BY ordinal',unit.id));
      for(const item of order){
        if(item.item_kind==='assignment'){
          const a=await first(env,'SELECT * FROM assignments WHERE id=? AND archived_at IS NULL',item.item_id);if(!a)continue;
          const newAssignment=uid();ops.push(statement(env,`INSERT INTO assignments(id,unit_id,title,instructions,description_json,target,position,video_asset_id,extra_time_seconds,max_attempts,continuous_recording_only,text_response_required,video_response_required)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,newAssignment,newUnit,a.title,a.instructions,a.description_json||'[]',a.target||'',a.position,a.video_asset_id,a.extra_time_seconds,a.max_attempts||1,a.continuous_recording_only||0,a.text_response_required||0,a.video_response_required??1));
          const questions=await rows(statement(env,'SELECT * FROM quiz_questions WHERE assignment_id=? ORDER BY at_seconds,created_at,id',a.id));
          for(const q of questions)ops.push(statement(env,'INSERT INTO quiz_questions(id,assignment_id,at_seconds,question_type,prompt,options_json,correct_option,created_at) VALUES(?,?,?,?,?,?,?,?)',uid(),newAssignment,q.at_seconds,q.question_type,q.prompt,q.options_json,q.correct_option,now));
        }else{
          const l=await first(env,`SELECT l.*,COALESCE(l.title_override,t.title,l.base_title) AS title,
            COALESCE(l.description_override_json,t.description_json,l.base_description_json) AS description_json,
            CASE WHEN l.video_mode='remove' THEN NULL WHEN l.video_mode='replace' THEN l.asset_override_id ELSE COALESCE(t.asset_id,l.base_asset_id) END AS asset_id
            FROM unit_lessons l LEFT JOIN teaching_library_entries t ON t.id=l.source_library_id AND t.owner_id=? WHERE l.id=? AND l.hidden=0 AND l.archived_at IS NULL`,user.id,item.item_id);if(!l)continue;
          ops.push(statement(env,`INSERT INTO unit_lessons(id,unit_id,base_title,base_description_json,base_asset_id,position,hidden,created_at,updated_at,comments_private)
            VALUES(?,?,?,?,?,?,0,?,?,?)`,uid(),newUnit,l.title,l.description_json||'[]',l.asset_id,l.position,now,now,l.comments_private||0));
        }
      }
    }
    if(await contentLifecycleActive(env))ops.push(
      statement(env,'INSERT INTO class_label_memberships(label_id,class_id) SELECT m.label_id,? FROM class_label_memberships m JOIN class_labels l ON l.id=m.label_id WHERE m.class_id=? AND l.owner_id=?',newClass,source.id,user.id),
      statement(env,'UPDATE class_labels SET revision=revision+1 WHERE owner_id=? AND id IN (SELECT label_id FROM class_label_memberships WHERE class_id=?)',user.id,newClass));

    ops.push(statement(env,'INSERT INTO class_copy_requests(owner_id,client_request_id,source_class_id,request_fingerprint,result_class_id,created_at) VALUES(?,?,?,?,?,?)',user.id,requestId,source.id,fingerprint,newClass,now));
    ops.push(statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id));
    await env.DB.batch(ops);return json({id:newClass},201);
  }
  const cachedMediaPrefix='/api/media/cache-permission/';
  const cachePermission=path.startsWith(cachedMediaPrefix) ? [null,path.slice(cachedMediaPrefix.length)] : null;
  if (cachePermission && req.method === 'GET') {
    const id=decodeURIComponent(cachePermission[1]);
    // Access to locally retained bytes is independent of whether R2 still
    // has them. Never restore access to a former class member or to private
    // unpublished feedback.
    let asset=await visibleAsset(env,user,id);
    if (!asset && !await first(env,'SELECT 1 FROM unit_lesson_comments WHERE asset_id=?',id)) asset=await first(env,`SELECT v.* FROM assets v WHERE v.id=? AND (
      v.owner_id=? OR
      EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
        JOIN class_memberships m ON m.class_id=u.class_id
        WHERE a.archived_at IS NULL AND a.release_at IS NOT NULL AND MAX(a.release_at,COALESCE(u.starts_at,0),COALESCE(c.starts_at,0))<=${Date.now()} AND a.video_asset_id=v.id AND m.user_id=?) OR
      EXISTS(SELECT 1 FROM submissions s JOIN assignments a ON a.id=s.assignment_id AND a.archived_at IS NULL
        JOIN units u ON u.id=a.unit_id JOIN class_memberships m ON m.class_id=u.class_id
        WHERE s.participant_id=? AND m.user_id=? AND
          (s.asset_id=v.id OR (s.published=1 AND (s.published_asset_id=v.id
            OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(s.review_json) THEN s.review_json ELSE '{}' END) j
              WHERE j.key='asset_id' AND j.value=v.id))))) OR
      EXISTS(SELECT 1 FROM unit_feedback_videos f JOIN units u ON u.id=f.unit_id JOIN classes c ON c.id=u.class_id
        JOIN class_memberships m ON m.class_id=u.class_id
        WHERE f.archived_at IS NULL AND MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0))<=${Date.now()} AND f.asset_id=v.id AND m.user_id=?)
    )`,id,user.id,user.id,user.id,user.id,user.id);
    if (!asset) throw new HttpError('This video is no longer available to your account.',403);
    // Expired R2 bytes do not revoke an authorized user's locally cached copy.
    // Only /media/ needs to reject an expired server object.
    const retention = await videoRetentionStatus(env,asset);
    // Only an authenticated, currently authorized media request may mint a
    // signed permission for offline playback of already downloaded bytes.
    const sourceVersion = new URL(req.url).searchParams.get('version');
    let grant = null;
    // Lesson-comment permissions can change when the teacher checks the privacy box.
    // Keep the cache-first bytes, but require online authorization for playback.
    if (sourceVersion && asset.kind!=='unit_comment' && !await first(env,'SELECT 1 FROM unit_lesson_comments WHERE asset_id=?',id)) try {
      grant = await issueOfflineMediaGrant(env.DB, {
        accountId:String(user.id),assetId:String(asset.id),version:sourceVersion,
      });
    } catch (error) {
      // A missing migration/signing service must not break ordinary online
      // playback. Offline use still fails closed without a valid grant.
      lifecycleLog('lifecycle.authorization.grant_failed',{code:lifecycleErrorCode(error)});
    }
    return json({allowed:true,asset_id:asset.id,archive_deleted_at:asset.archive_deleted_at || null,
      download_available:!retention.expired, retention_expired:retention.expired,
      expires_at:retention.expiresAt??null, retention_days:retention.days??null,
      exemption_category:retention.library?'library':retention.instructional?'instructional':null,
      ...(grant ? {grant} : {})});
  }
  if (path === '/api/media/attachments' && req.method === 'POST')
    return json(await attachPrivateMedia(env,user,await req.json()));

  // Quiz questions share the assignment's class membership permissions. Correct choices
  // and editing controls never leave this endpoint for student accounts.
  const quizRoute = path.match(/^\/api\/assignments\/([^/]+)\/quiz(?:\/(questions|answers)(?:\/([^/]+))?)?$/);
  if (quizRoute) {
    if(env.contentLifecycle&&quizRoute[2]==='answers'&&!quizRoute[3]&&req.method==='POST'){
      const retry=await assignmentOperation(env,user,await req.clone().json(),'quiz_answer',quizRoute[1]);
      if(retry.replay)return json(retry.replay);
    }
    const assignment = await assignmentFor(env, user, quizRoute[1]);
    const owner = assignment.owner_id === user.id;
    const section = quizRoute[2] || '';
    const questionId = quizRoute[3] || '';
    if (!section && req.method === 'GET') {
      if(env.contentLifecycle&&!owner){
        const review=await studentAssignmentReview(env,user,assignment.id);
        return json({assignment_id:assignment.id,content_revision_id:review.content_revision_id,video_asset_id:review.definition.video_asset_id,
          questions:review.definition.questions,bundle_id:review.bundle_id,answered_question_ids:review.mode==='historical'?review.responses.answers.map(a=>a.question_id):
            (await rows(statement(env,'SELECT qa.question_id FROM quiz_answers qa JOIN quiz_questions q ON q.id=qa.question_id WHERE qa.assignment_id=? AND qa.participant_id=?',assignment.id,user.id))).map(a=>a.question_id),
          read_only:review.mode==='historical',review:review.mode==='historical'?review:null});
      }
      const found = await rows(statement(env, `SELECT q.*,(SELECT COUNT(*) FROM quiz_answers a WHERE a.question_id=q.id ${env.sharedContent?'AND a.assignment_id=q.assignment_id':''}) AS answer_count FROM quiz_questions q WHERE q.assignment_id=? ORDER BY q.at_seconds,${env.sharedContent?'q.position':'q.created_at'},q.id`, assignment.id));
      const answers = owner ? [] : await rows(statement(env, `SELECT a.question_id FROM quiz_answers a JOIN quiz_questions q ON q.id=a.question_id ${env.sharedContent?'AND a.assignment_id=q.assignment_id':''} WHERE q.assignment_id=? AND a.participant_id=?`, assignment.id, user.id));
      return json({assignment_id: assignment.id, content_revision_id:assignment.content_revision_id, video_asset_id: assignment.video_asset_id,
        questions: found.map(row => ({id: row.id, at_seconds: row.at_seconds,
          question_type: row.question_type, prompt: row.prompt, options: parse(row.options_json),
          ...(owner ? {correct_option: row.correct_option, answer_count: row.answer_count} : {})})),
        answered_question_ids: answers.map(row => row.question_id)});
    }
    if (section === 'answers' && !questionId && req.method === 'GET') {
      if (!owner) throw new HttpError('Only the class teacher can view the answer sheet.', 403);
      const questions = await rows(statement(env, 'SELECT id,at_seconds,prompt,question_type,options_json,correct_option FROM quiz_questions WHERE assignment_id=? ORDER BY at_seconds,created_at,id', assignment.id));
      const submitted = await rows(statement(env, `SELECT qa.question_id,qa.participant_id,qa.answer,qa.answered_at,u.display_name,u.email
        FROM quiz_answers qa JOIN quiz_questions q ON q.id=qa.question_id ${env.sharedContent?'AND qa.assignment_id=q.assignment_id':''}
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
      if(env.sharedContent)throw new HttpError('Save the complete quiz in assignment content with content_revision_id.',409);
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
      if (type === 'multiple_choice' && (!Array.isArray(choices) || choices.length < 2 || choices.length > 12))
        throw new HttpError('Multiple-choice questions need between two and twelve options.');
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
      if(env.contentLifecycle)return json(await acceptQuizAnswer(env,user,assignment,await req.json()),201);
      const availability=studentResponsePolicy({ends_at:assignment.class_ends_at},assignment);
      if(!availability.can_submit)throw new HttpError(availability.closed?'Submissions are closed for this assignment.':'This assignment has not been released.',409);
      const body = await req.json();
      const next = await first(env, `SELECT q.* FROM quiz_questions q WHERE q.assignment_id=? AND NOT EXISTS(SELECT 1 FROM quiz_answers a WHERE a.question_id=q.id ${env.sharedContent?'AND a.assignment_id=q.assignment_id':''} AND a.participant_id=?) ORDER BY q.at_seconds,${env.sharedContent?'q.position':'q.created_at'},q.id LIMIT 1`, assignment.id, user.id);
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
      const now=Date.now();
      const answerSQL = `INSERT OR IGNORE INTO quiz_answers(${env.sharedContent?'assignment_id,':''}question_id,participant_id,answer,answered_at)
        SELECT ${env.sharedContent?'?,':''}?,?,?,? WHERE EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
          WHERE a.id=? AND a.release_at IS NOT NULL AND MAX(a.release_at,COALESCE(u.starts_at,0),COALESCE(c.starts_at,0))<=? AND (MIN(COALESCE(a.closes_at,c.ends_at),COALESCE(c.ends_at,a.closes_at)) IS NULL OR MIN(COALESCE(a.closes_at,c.ends_at),COALESCE(c.ends_at,a.closes_at))>?))`;
      const answerArgs=[...(env.sharedContent?[assignment.id]:[]),next.id,user.id,answer,now,assignment.id,now,now];
      const result=env.sharedContent?(await contentBatch(env,[revisionFence(env,assignment.id,body.content_revision_id),statement(env,answerSQL,...answerArgs)]))[1]:await run(env,answerSQL,...answerArgs);
      if (!changes(result)) throw new HttpError('This question was already answered.', 409);
      return json({ok: true, question_id: next.id}, 201);
    }
    throw new HttpError('Unsupported quiz action.', 405);
  }

  const lessons = await unitLessonsRoute(req,env,user,path);
  if (lessons) return lessons;
  // Only lesson discussions are active; old unit-video authoring remains archived.
  if(/^\/api\/feedback\/videos\/lesson(?::|%3A)[^/]+\/comments(?:\/[^/]+)?$/i.test(path))
    return unitFeedbackRoute(req,env,user,path);
  if (/^\/api\/(?:units\/[^/]+\/feedback|feedback\/videos\/)/.test(path))
    throw new HttpError('Unit discussions are archived.', 404);
  const continuityRoute = path.match(/^\/api\/student\/submissions\/([^/]+)\/continuity-analysis$/);
  if (continuityRoute && req.method === 'POST') {
    const body = await req.json();
    const status = body.status;
    if (!['skipped','no_obvious_anomaly','possible_discontinuity'].includes(status))
      throw new HttpError('Invalid continuity analysis result.');
    const submission = await first(env, `SELECT s.id,s.asset_id,s.recording_source,a.extra_time_seconds,a.continuous_recording_only
      FROM submissions s JOIN assignments a ON a.id=s.assignment_id AND a.archived_at IS NULL WHERE s.id=? AND s.participant_id=?`, continuityRoute[1], user.id);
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
  if (path === '/api/media/replacement-lock' && req.method === 'GET') {
    const query=new URL(req.url).searchParams,kind=query.get('kind'),resourceId=query.get('resource_id');
    if (!['assignment','submission','library','asset','inbox','unit_video'].includes(kind) ||
        typeof resourceId !== 'string' || !resourceId || resourceId.length > 150)
      throw new HttpError('Unsupported video lock destination.',400);
    // Authorize every namespace before revealing any D1 lock. Browsers never
    // submit an unrestricted destination_key. A missing lock is allowed only
    // for a resource this account can actually access.
    let temporalClosed=false;
    if (kind === 'assignment' || kind === 'submission') {
      const assignment=await assignmentFor(env,user,resourceId,kind==='assignment'?'owner':'member');
      if(kind==='submission')temporalClosed=!studentResponsePolicy({ends_at:assignment.class_ends_at},assignment).can_submit||(await replacementPolicy(env,assignment.id,user.id))?.can_respond===false;
    } else if (kind === 'library') {
      const entry=await first(env, `SELECT 1 AS found FROM workspace_states w,
        json_each(CASE WHEN json_valid(w.library_json) THEN w.library_json ELSE '[]' END) j
        WHERE w.user_id=? AND json_extract(j.value,'$.id')=? LIMIT 1`,user.id,resourceId);
      if (!entry) throw new HttpError('The Library clip is unavailable.',404);
    } else if (kind === 'asset') {
      const asset=await first(env,'SELECT 1 AS found FROM assets WHERE id=? AND owner_id=?',
        resourceId,user.id);
      if (!asset) throw new HttpError('The video is unavailable.',404);
    } else if (kind === 'inbox') {
      const inbox=await first(env,'SELECT 1 AS found FROM assignment_inbox_reviews WHERE id=? AND teacher_id=?',
        resourceId,user.id);
      if (!inbox) throw new HttpError('The inbox video is unavailable.',404);
    } else if (kind === 'unit_video') {
      await feedbackVideoFor(env,user,resourceId,true);
    }
    const destinationKey=replacementDestination(kind,resourceId,kind==='submission'?user.id:null);
    return json({replacement_not_allowed:temporalClosed||await replacementNotAllowed(env,destinationKey),temporally_closed:temporalClosed});
  }
  if (path === '/api/student/replace-check' && req.method === 'POST')
    return checkStudentReplace(env, user, (await req.json()).assignment_id);
  // A student opening the recorder must never acquire or propagate a review lock.
  if (path === '/api/student/re-record-check' && req.method === 'GET')
    return checkStudentReplace(env, user, new URL(req.url).searchParams.get('assignment_id'));
  // Minimal D1-only media reference check for student assignment playback.
  const assignmentMediaFreshness = new RegExp('^/api/assignments/([^/]+)/media-freshness$').exec(path);
  if (assignmentMediaFreshness && req.method === 'GET') {
    const assignment = await assignmentFor(env, user, decodeURIComponent(assignmentMediaFreshness[1]), 'member');
    return json({assignment_id:assignment.id, asset_id:assignment.video_asset_id || null});
  }
  if (path === '/api/state') {
    const view = requestedView(req);
    if (req.method === 'GET') return json(await workspace(env, user, view));
  }
  const libraryDelete = /^\/api\/library\/([^/]+)$/.exec(path);
  if (libraryDelete && req.method === 'DELETE')
    return deleteLibraryEntry(env, user, decodeURIComponent(libraryDelete[1]), await req.json());
  // Unit Library compositions reference the latest ready child definitions.
  // Their ordering is transactional; class insertion always creates independent
  // child rows and never links editable class material back to a library row.
  const saveUnitFromClass=/^\/api\/unit-library\/from-class\/([^/]+)$/.exec(path);
  if(saveUnitFromClass&&req.method==='POST'){
    const body=await req.json(),unit=await first(env,'SELECT u.*,c.owner_id FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=? AND c.owner_id=?',decodeURIComponent(saveUnitFromClass[1]),user.id);
    if(!unit)throw new HttpError('This class unit is unavailable.',404);
    const order=await rows(statement(env,'SELECT item_kind,item_id FROM unit_content_order WHERE unit_id=? ORDER BY ordinal',unit.id));
    if(!order.length)throw new HttpError('Add at least one lesson or assignment before saving this Unit.',409);
    const children=[];
    for(const item of order){
      if(item.item_kind==='lesson'){
        const lesson=await first(env,`SELECT l.*,COALESCE(l.title_override,t.title,l.base_title) AS title,
          COALESCE(l.description_override_json,t.description_json,l.base_description_json) AS description_json,
          CASE WHEN l.video_mode='remove' THEN NULL WHEN l.video_mode='replace' THEN l.asset_override_id ELSE COALESCE(t.asset_id,l.base_asset_id) END AS asset_id
          FROM unit_lessons l LEFT JOIN teaching_library_entries t ON t.id=l.source_library_id AND t.owner_id=? WHERE l.id=? AND l.hidden=0 AND l.archived_at IS NULL`,user.id,item.item_id);
        if(!lesson)continue;if(lesson.pending_job_id)throw new HttpError('A lesson video is still preparing. Retry Save Unit after it syncs.',409);
        children.push({type:'unit',title:lesson.title,description_json:lesson.description_json||'[]',asset_id:lesson.asset_id,assignment_json:'{}'});
      }else{
        const assignment=await first(env,'SELECT * FROM assignments WHERE id=? AND archived_at IS NULL',item.item_id);if(!assignment)continue;
        const questions=await rows(statement(env,'SELECT id,at_seconds,question_type,prompt,options_json,correct_option FROM quiz_questions WHERE assignment_id=? ORDER BY at_seconds,created_at,id',assignment.id));
        const definition={extra_time_seconds:assignment.extra_time_seconds,max_attempts:assignment.max_attempts||1,continuous_recording_only:!!assignment.continuous_recording_only,
          text_response_required:!!assignment.text_response_required,video_response_required:!!assignment.video_response_required,target:assignment.target||'',
          questions:questions.map(q=>({id:q.id,at_seconds:q.at_seconds,question_type:q.question_type,prompt:q.prompt,options:parse(q.options_json),correct_option:q.correct_option}))};
        children.push({type:'assignment',title:assignment.title,description_json:assignment.description_json||'[]',asset_id:assignment.video_asset_id,
          assignment_json:JSON.stringify(definition)});
      }
    }
    if(!children.length)throw new HttpError('This Unit has no reusable content.',409);
    const ownerId=user.id,now=Date.now(),prepared=[];let reused=0;
    for(const child of children){
      const candidates=await rows(statement(env,'SELECT id,asset_id,assignment_json FROM teaching_library_entries WHERE owner_id=? AND library_type=? AND lower(trim(title))=lower(trim(?)) AND description_json=? AND readiness=\'ready\'',ownerId,child.type,child.title,child.description_json));
      const definitionKey=value=>{const definition=parse(value||'{}');return JSON.stringify({...definition,questions:(definition.questions||[]).map(({id,...question})=>question)});};
      const exact=candidates.find(row=>row.asset_id===child.asset_id&&definitionKey(row.assignment_json)===definitionKey(child.assignment_json));
      if(exact){prepared.push({...child,id:exact.id,existing:true});reused++;continue;}
      if(await first(env,'SELECT 1 FROM teaching_library_entries WHERE owner_id=? AND library_type=? AND lower(trim(title))=lower(trim(?))',ownerId,child.type,child.title))
        throw new HttpError('A saved library item named “'+child.title+'” differs from this class content. Rename or update that Library item, then retry.',409);
      if(!child.asset_id&&!validateLibraryDescription(parse(child.description_json),message=>new HttpError(message)).hasContent)
        throw new HttpError('“'+child.title+'” needs a video or description before it can be saved to a Library.',409);
      prepared.push({...child,id:uid(),existing:false});
    }
    const id=text(body.id,100),title=text(body.title||unit.title,200),tags=Array.isArray(body.tags)?[...new Set(body.tags.map(tag=>text(tag,60)))]:[];
    if(tags.length>12)throw new HttpError('Choose up to 12 tags.');
    const retry=await first(env,'SELECT id,title,tags_json,revision FROM unit_library_entries WHERE id=? AND owner_id=?',id,user.id);
    if(retry){const savedItems=await rows(statement(env,'SELECT child_entry_id FROM unit_library_items WHERE unit_entry_id=? ORDER BY position',id));
      if(retry.title!==title||retry.tags_json!==JSON.stringify(tags)||JSON.stringify(savedItems.map(item=>item.child_entry_id))!==JSON.stringify(prepared.map(child=>child.id)))throw new HttpError('This Unit Library request ID was already used for different content.',409);
      return json({id,revision:retry.revision,saved:0,reused:prepared.length,idempotent:true},200);}
    const ops=[statement(env,'INSERT INTO unit_library_entries(id,owner_id,title,tags_json,created_at,updated_at) VALUES(?,?,?,?,?,?)',id,user.id,title,JSON.stringify(tags),now,now)];
    prepared.forEach((child,position)=>{if(!child.existing)ops.push(statement(env,'INSERT INTO teaching_library_entries(id,owner_id,library_type,asset_id,title,tags_json,description_json,assignment_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',child.id,user.id,child.type,child.asset_id,child.title,'[]',child.description_json,child.assignment_json,now,now));ops.push(statement(env,'INSERT INTO unit_library_items(id,unit_entry_id,child_entry_id,position) VALUES(?,?,?,?)',uid(),id,child.id,position));});
    ops.push(statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id));
    try{await env.DB.batch(ops);}catch(error){if(/UNIQUE constraint failed/i.test(String(error)))throw new HttpError('A Library title was saved in another window. Refresh and retry Save Unit.',409);throw error;}
    return json({id,revision:1,saved:prepared.length-reused,reused});
  }
  const unitLibraryRoute=/^\/api\/unit-library(?:\/([^/]+))?(?:\/(insert))?$/.exec(path);
  if(unitLibraryRoute){
    const entryId=unitLibraryRoute[1]?decodeURIComponent(unitLibraryRoute[1]):null;
    if(req.method==='GET'){
      const entries=await rows(statement(env,`SELECT * FROM unit_library_entries WHERE owner_id=? ORDER BY updated_at DESC,id`,user.id));
      const items=entries.length?await rows(statement(env,`SELECT i.unit_entry_id,i.position,t.id,t.library_type,t.title,t.tags_json,t.description_json,t.assignment_json,t.asset_id,t.revision,t.favorite,t.readiness,a.filename,a.mime,a.size
        FROM unit_library_items i JOIN teaching_library_entries t ON t.id=i.child_entry_id LEFT JOIN assets a ON a.id=t.asset_id
        WHERE t.owner_id=? AND t.readiness='ready' AND i.unit_entry_id IN (SELECT id FROM unit_library_entries WHERE owner_id=?) ORDER BY i.unit_entry_id,i.position`,user.id,user.id)):[];
      return json({entries:entries.map(entry=>({...entry,tags:parse(entry.tags_json),items:items.filter(item=>item.unit_entry_id===entry.id).map(item=>({...item,tags:parse(item.tags_json),description:parse(item.description_json),assignment:parse(item.assignment_json)}))}))});
    }
    if(!entryId&&req.method==='POST'){
      const body=await req.json(),id=text(body.id,100),title=text(body.title,200),tags=Array.isArray(body.tags)?[...new Set(body.tags.map(tag=>text(tag,60)))]:[];
      if(tags.length>12)throw new HttpError('Choose up to 12 tags.');
      if(!Array.isArray(body.items)||body.items.length>500)throw new HttpError('A Unit Library entry can contain up to 500 items.');
      if(!body.items.length)throw new HttpError('Choose at least one lesson or assignment.');
      const unique=[...new Set(body.items.map(item=>String(item?.id||'')))];
      if(unique.length!==body.items.length||unique.some(value=>!value))throw new HttpError('Each library child can appear only once in a unit.');
      const children=unique.length?await rows(statement(env,`SELECT id,library_type,readiness FROM teaching_library_entries WHERE owner_id=? AND id IN (SELECT value FROM json_each(?))`,user.id,JSON.stringify(unique))):[];
      if(children.length!==unique.length||children.some(child=>child.readiness!=='ready'))throw new HttpError('Wait until all Unit Library items are ready before saving.');
      const now=Date.now();
      const retry=await first(env,'SELECT id,title,tags_json,revision FROM unit_library_entries WHERE id=? AND owner_id=?',id,user.id);
      if(retry){const savedItems=await rows(statement(env,'SELECT child_entry_id FROM unit_library_items WHERE unit_entry_id=? ORDER BY position',id));
        if(retry.title!==title||retry.tags_json!==JSON.stringify(tags)||JSON.stringify(savedItems.map(item=>item.child_entry_id))!==JSON.stringify(unique))throw new HttpError('This Unit Library request ID was already used for different content.',409);
        return json({id,revision:retry.revision},200);}
      const operations=[statement(env,`INSERT INTO unit_library_entries(id,owner_id,title,tags_json,created_at,updated_at) VALUES(?,?,?,?,?,?)`,id,user.id,title,JSON.stringify(tags),now,now)];
      unique.forEach((child,position)=>operations.push(statement(env,'INSERT INTO unit_library_items(id,unit_entry_id,child_entry_id,position) VALUES(?,?,?,?)',uid(),id,child,position)));
      operations.push(statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id));
      try{await env.DB.batch(operations);}catch(error){if(/unit_library_owner_title/i.test(String(error)))throw new HttpError('A Unit Library entry with this title already exists.',409);throw error;}
      return json({id,revision:1},201);
    }
    if(entryId&&unitLibraryRoute[2]==='insert'&&req.method==='POST'){
      const body=await req.json();let unitId=body.unit_id?text(body.unit_id,100):null;
      const course=body.class_id?await first(env,'SELECT id FROM classes WHERE id=? AND owner_id=?',text(body.class_id,100),user.id):null;
      if(body.class_id&&!course)throw new HttpError('This class is unavailable.',404);
      const unit=unitId?await first(env,'SELECT u.* FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=? AND c.owner_id=?',unitId,user.id):null;
      const composition=await first(env,'SELECT * FROM unit_library_entries WHERE id=? AND owner_id=?',entryId,user.id);
      if((!unit&&!course)||!composition)throw new HttpError('The unit or Unit Library entry is unavailable.',404);
      const children=await rows(statement(env,`SELECT i.position,t.* FROM unit_library_items i JOIN teaching_library_entries t ON t.id=i.child_entry_id WHERE i.unit_entry_id=? AND t.owner_id=? AND t.readiness='ready' ORDER BY i.position`,entryId,user.id));
      if(!children.length)throw new HttpError('This Unit Library entry has no ready content.',409);
      if(course)unitId=uid();
      const ops=[];
      if(course)ops.push(statement(env,'INSERT INTO units(id,class_id,title,position) SELECT ?,?,?,COALESCE(MAX(position),-1)+1 FROM units WHERE class_id=?',unitId,course.id,composition.title,course.id));
      let nextLesson=unit?(await first(env,'SELECT COALESCE(MAX(position),-1)+1 AS next FROM unit_lessons WHERE unit_id=? AND archived_at IS NULL',unit.id)).next:0;
      let nextAssignment=unit?(await first(env,'SELECT COALESCE(MAX(position),-1)+1 AS next FROM assignments WHERE unit_id=? AND archived_at IS NULL',unit.id)).next:0;
      for(const child of children){
        const itemId=uid(),definition=parse(child.assignment_json||'{}');
        if(child.library_type==='unit'){
          ops.push(statement(env,`INSERT INTO unit_lessons(id,unit_id,base_title,base_description_json,base_asset_id,position,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`,itemId,unitId,child.title,child.description_json||'[]',child.asset_id,nextLesson++,Date.now(),Date.now()));
        }else{
          ops.push(statement(env,`INSERT INTO assignments(id,unit_id,title,instructions,description_json,target,video_asset_id,extra_time_seconds,max_attempts,continuous_recording_only,text_response_required,video_response_required,position,release_at,schedule_starts_at,closes_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL)`,itemId,unitId,child.title,'',child.description_json||'[]',definition.target||'',child.asset_id,definition.extra_time_seconds??null,definition.extra_time_seconds==null?(definition.max_attempts||1):1,Number(!!definition.continuous_recording_only),Number(!!definition.text_response_required),definition.questions?.length?0:Number(definition.video_response_required!==false),nextAssignment++));
          for(const question of definition.questions||[])ops.push(statement(env,`INSERT INTO quiz_questions(id,assignment_id,at_seconds,question_type,prompt,options_json,correct_option,created_at) VALUES(?,?,?,?,?,?,?,?)`,uid(),itemId,question.at_seconds,question.question_type,question.prompt,JSON.stringify(question.options||[]),question.correct_option,Date.now()));
        }
      }
      if(unit)ops.push(statement(env,'UPDATE units SET lessons_revision=lessons_revision+1 WHERE id=?',unit.id));
      ops.push(statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id));
      await env.DB.batch(ops);
      return json({inserted:children.length,unit_id:unitId});
    }
    if(entryId&&req.method==='PATCH'){
      const body=await req.json(),current=await first(env,'SELECT * FROM unit_library_entries WHERE id=? AND owner_id=?',entryId,user.id);
      if(!current)throw new HttpError('Unit Library entry not found.',404);
      if(Number(body.revision)!==Number(current.revision))throw new HttpError('This Unit Library entry changed in another window. Refresh and retry.',409);
      const title=text(body.title??current.title,200),tags=body.tags===undefined?parse(current.tags_json):body.tags;
      if(!Array.isArray(tags)||tags.length>12||tags.some(tag=>typeof tag!=='string'||tag.length>60))throw new HttpError('Choose up to 12 tags, each at most 60 characters.');
      const items=body.items===undefined?null:body.items;
      if(items&&(!Array.isArray(items)||items.length>500))throw new HttpError('A Unit Library entry can contain up to 500 items.');
      if(items&&!items.length)throw new HttpError('Choose at least one lesson or assignment.');
      const operations=[statement(env,'UPDATE unit_library_entries SET title=?,tags_json=?,favorite=COALESCE(?,favorite),revision=revision+1,updated_at=? WHERE id=? AND owner_id=? AND revision=?',title,JSON.stringify(tags),typeof body.favorite==='boolean'?Number(body.favorite):null,Date.now(),entryId,user.id,current.revision)];
      if(items){const ids=items.map(item=>String(item?.id||''));if(ids.some(id=>!id)||new Set(ids).size!==ids.length)throw new HttpError('Each library child can appear only once in a unit.');
        const found=ids.length?await rows(statement(env,'SELECT id,readiness FROM teaching_library_entries WHERE owner_id=? AND id IN (SELECT value FROM json_each(?))',user.id,JSON.stringify(ids))):[];
        if(found.length!==ids.length||found.some(row=>row.readiness!=='ready'))throw new HttpError('Wait until all Unit Library items are ready before saving.');
        operations.push(statement(env,'DELETE FROM unit_library_items WHERE unit_entry_id=?',entryId));
        ids.forEach((id,position)=>operations.push(statement(env,'INSERT INTO unit_library_items(id,unit_entry_id,child_entry_id,position) VALUES(?,?,?,?)',uid(),entryId,id,position)));
      }
      operations.push(statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id));
      try{const result=await env.DB.batch(operations);if(!changes(result[0]))throw new HttpError('This Unit Library entry changed in another window. Refresh and retry.',409);}catch(error){if(/unit_library_owner_title/i.test(String(error)))throw new HttpError('A Unit Library entry with this title already exists.',409);throw error;}
      return json({ok:true,revision:Number(current.revision)+1});
    }
    if(entryId&&req.method==='DELETE'){
      const result=await run(env,'DELETE FROM unit_library_entries WHERE id=? AND owner_id=?',entryId,user.id);
      if(!changes(result))throw new HttpError('Unit Library entry not found.',404);
      await run(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id);return json({ok:true});
    }
    throw new HttpError('Unsupported Unit Library operation.',405);
  }
  // Dedicated teaching libraries are independent of Studio feedback documents.
  // A committed entry is an explicit, permanent R2 reference; local cache
  // cleanup never consults this table.
  const teachingLibraryRoute = new RegExp('^/api/teaching-library(?:/([^/]+))?$').exec(path);
  if (teachingLibraryRoute) {
    const entryId = teachingLibraryRoute[1] ? decodeURIComponent(teachingLibraryRoute[1]) : null;
    const libraryType = value => {
      if (value !== 'unit' && value !== 'assignment')
        throw new HttpError('Select a Unit Lesson or Assignment Library.');
      return value;
    };
    const libraryTags = value => {
      if (!Array.isArray(value) || value.length > 12 ||
          value.some(tag => typeof tag !== 'string' || tag.length > 60))
        throw new HttpError('Choose up to 12 tags, each up to 60 characters.');
      return [...new Set(value.map(tag => tag.trim()).filter(Boolean))];
    };
    const libraryFavorite = value => {
      if (typeof value !== 'boolean') throw new HttpError('Favorite must be true or false.');
      return value ? 1 : 0;
    };
    // Structured rich text deliberately excludes arbitrary HTML, remote image URLs,
    // scriptable attributes and other browser-executable payloads.
    const teachingDescription = value => validateLibraryDescription(value,message=>new HttpError(message));
    const assignmentDefinition = value => {
      const data=value&&typeof value==='object'&&!Array.isArray(value)?value:{};
      const bool=(key,fallback)=>{const flag=data[key];if(flag===undefined)return fallback;if(flag===true||flag===1)return true;if(flag===false||flag===0)return false;throw new HttpError('Assignment options must be true or false.');};
      const extra=data.extra_time_seconds==null?null:Number(data.extra_time_seconds);
      if(extra!==null&&(!Number.isInteger(extra)||extra<0||extra>3600))throw new HttpError('Extra time must be from 0 to 3600 seconds.');
      const attempts=Number(data.max_attempts??1);
      if(!Number.isInteger(attempts)||attempts<1||attempts>100)throw new HttpError('Number of attempts must be from 1 to 100.');
      const questions=Array.isArray(data.questions)?data.questions:[];
      if(questions.length>200)throw new HttpError('A reusable quiz can have at most 200 questions.');
      if(extra!==null&&questions.length)throw new HttpError('A quiz cannot also be a timed evaluation.');
      const cleanQuestions=questions.map((q,index)=>{
        const type=q?.question_type;
        if(!['open_ended','multiple_choice'].includes(type))throw new HttpError('Choose a valid reusable quiz question type.');
        const prompt=text(q?.prompt,2000,true);
        const at=Number(q?.at_seconds||0);
        if(!Number.isFinite(at)||at<0)throw new HttpError('Quiz question times must be zero or greater.');
        const options=type==='open_ended'?[]:(Array.isArray(q?.options)?q.options:[]).map(option=>text(option,500,true));
        if(type==='multiple_choice'&&(options.length<2||options.length>12))throw new HttpError('Multiple choice questions need 2 to 12 options.');
        const correct=q?.correct_option==null?null:Number(q.correct_option);
        if(type==='multiple_choice'&&(!Number.isInteger(correct)||correct<0||correct>=options.length))throw new HttpError('Choose a correct answer for each multiple choice question.');
        return {id:String(q?.id||index),at_seconds:at,question_type:type,prompt,options,correct_option:correct};
      });
      const result=JSON.stringify({extra_time_seconds:extra,max_attempts:attempts,
        continuous_recording_only:bool('continuous_recording_only',false),
        text_response_required:bool('text_response_required',false),
        video_response_required:questions.length?false:bool('video_response_required',true),
        target:text(data.target||'',10000,false),questions:cleanQuestions});
      if(new TextEncoder().encode(result).length>500000)throw new HttpError('The reusable assignment definition is too large.');
      return result;
    };
    // D1's unique index is the final guard against simultaneous requests.
    // Checking first also returns a clear 409 instead of leaking a SQL error.
    const ensureUniqueTeachingTitle = async (type,title,exceptId=null) => {
      const duplicate=await first(env,`SELECT id FROM teaching_library_entries
        WHERE owner_id=? AND library_type=? AND lower(trim(title))=lower(trim(?))
          AND (? IS NULL OR id<>?) LIMIT 1`,
        user.id,type,title,exceptId,exceptId);
      if(duplicate)throw new HttpError('A video with this title already exists in this Library.',409);
    };
    const translateTeachingTitleConflict = error => {
      if(/UNIQUE constraint failed.*teaching_library|teaching_library_owner_type_title/i.test(String(error?.message||error)))
        throw new HttpError('A video with this title already exists in this Library.',409);
      throw error;
    };
    if (!entryId && req.method === 'GET') {
      const list = await rows(statement(env, `SELECT l.id,l.library_type,l.asset_id,l.title,l.tags_json,
        l.description_json,l.assignment_json,l.revision,l.readiness,l.favorite,l.created_at,l.updated_at,a.filename,a.mime,a.size
        FROM teaching_library_entries l LEFT JOIN assets a ON a.id=l.asset_id
        WHERE l.owner_id=? ORDER BY l.updated_at DESC,l.id DESC`,user.id));
      return json({entries:list.map(({tags_json,description_json,...entry})=>({
        ...entry,favorite:!!entry.favorite,tags:parse(tags_json),description:parse(description_json)||[],assignment:parse(entry.assignment_json)
      }))});
    }
    if (!entryId && req.method === 'POST') {
      const body = await req.json();
      const type = libraryType(body.library_type);
      const favorite = libraryFavorite(body.favorite ?? false);
      const id = text(body.id,100);
      const assetId = body.asset_id == null ? null : text(body.asset_id,100);
      const title = text(body.title);
      const tags = libraryTags(body.tags || []);
      const description=teachingDescription(body.description || []);
      const assignment=type==='assignment'?assignmentDefinition(body.assignment):'{}';
      if(type==='assignment'&&JSON.parse(assignment).questions.length&&!assetId)throw new HttpError('A reusable video quiz needs an attached video.',409);
      if (!assetId && !description.hasContent)
        throw new HttpError('Add a video, a description, or both before saving.',400);
      const existingId=await first(env,
        'SELECT id FROM teaching_library_entries WHERE id=? AND owner_id=?',id,user.id);
      if(existingId)return json({id:existingId.id,asset_id:assetId,library_type:type},200);
      await ensureUniqueTeachingTitle(type,title);
      if(assetId) {
        const asset = await first(env,'SELECT * FROM assets WHERE id=? AND owner_id=?',assetId,user.id);
        if (!asset || !['reference','assignment','unit_feedback'].includes(asset.kind))
          throw new HttpError('Only your reusable teaching media can be added to this Library.',403);
        if (asset.retention_deleted_at || asset.archive_deleted_at ||
            !(await env.VIDEOS?.head(asset.object_key)))
          throw new HttpError('This video is no longer on R2 and cannot be saved to the Library.',409);
      }
      const now = Date.now();
      try {
        await run(env, `INSERT INTO teaching_library_entries
          (id,owner_id,library_type,asset_id,title,tags_json,description_json,assignment_json,favorite,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)
          `,
          id,user.id,type,assetId,title,JSON.stringify(tags),description.json,assignment,favorite,now,now);
      } catch(error) {translateTeachingTitleConflict(error);}
      const saved = await first(env,`SELECT id FROM teaching_library_entries
        WHERE owner_id=? AND library_type=? AND id=?`,user.id,type,id);
      if (!saved) throw new HttpError('This Library entry could not be created.',409);
      return json({id:saved.id,asset_id:assetId,library_type:type},201);
    }
    if (entryId && req.method === 'PATCH') {
      const body = await req.json();
      const favorite = Object.prototype.hasOwnProperty.call(body,'favorite')
        ? libraryFavorite(body.favorite) : null;
      // A star toggle must not replace concurrently edited title, text or media.
      if (Object.keys(body).length === 1 && favorite !== null) {
        const changed=await run(env,`UPDATE teaching_library_entries SET favorite=?,updated_at=?
          WHERE id=? AND owner_id=?`,favorite,Date.now(),entryId,user.id);
        if (!changes(changed)) throw new HttpError('Library entry not found.',404);
        return json({ok:true});
      }
      // Row-level tag edits must not overwrite concurrently edited media or descriptions.
      if (Object.keys(body).length === 1 && Object.hasOwn(body,'tags')) {
        const tags=libraryTags(body.tags);
        const changed=await run(env,`UPDATE teaching_library_entries SET tags_json=?,revision=revision+1,updated_at=?
          WHERE id=? AND owner_id=?`,JSON.stringify(tags),Date.now(),entryId,user.id);
        if(!changes(changed))throw new HttpError('Library entry not found.',404);
        return json({ok:true});
      }
      const title = text(body.title);
      const tags = libraryTags(body.tags || []);
      const description=teachingDescription(body.description || []);
      const current=await first(env,'SELECT library_type,asset_id FROM teaching_library_entries WHERE id=? AND owner_id=?',entryId,user.id);
      if(!current)throw new HttpError('Library entry not found.',404);
      const assetId = Object.prototype.hasOwnProperty.call(body,'asset_id')
        ? (body.asset_id == null ? null : text(body.asset_id,100))
        : current.asset_id;
      const assignment=Object.hasOwn(body,'assignment')&&current.library_type==='assignment'?assignmentDefinition(body.assignment):null;
      if(assignment&&JSON.parse(assignment).questions.length&&!assetId)throw new HttpError('A reusable video quiz needs an attached video.',409);
      if(!assetId && !description.hasContent)
        throw new HttpError('A Library entry must contain a video or a description.',400);
      await ensureUniqueTeachingTitle(current.library_type,title,entryId);
      if(assetId && assetId!==current.asset_id) {
        const asset = await first(env,'SELECT * FROM assets WHERE id=? AND owner_id=?',assetId,user.id);
        if (!asset || !['reference','assignment','unit_feedback'].includes(asset.kind))
          throw new HttpError('Only your reusable teaching media can be added to this Library.',403);
        if (asset.retention_deleted_at || asset.archive_deleted_at ||
            !(await env.VIDEOS?.head(asset.object_key)))
          throw new HttpError('This video is no longer on R2 and cannot be saved to the Library.',409);
      }
      let changed;
      try {
        changed = await run(env,`UPDATE teaching_library_entries
          SET asset_id=?,title=?,tags_json=?,description_json=?,assignment_json=COALESCE(?,assignment_json),revision=revision+1,favorite=COALESCE(?,favorite),updated_at=? WHERE id=? AND owner_id=?`,
          assetId,title,JSON.stringify(tags),description.json,assignment,favorite,Date.now(),entryId,user.id);
      } catch(error) {translateTeachingTitleConflict(error);}
      if (!changes(changed)) throw new HttpError('Library entry not found.',404);
      if(current.asset_id && assetId!==current.asset_id) {
        // Replaced or removed library video: reclaim only after all other
        // references (including copies made with Save New) are gone.
        const previous=await first(env,'SELECT object_key FROM assets WHERE id=?',current.asset_id);
        if(previous?.object_key)
          await run(env,'INSERT OR IGNORE INTO object_deletions(object_key,created_at) VALUES(?,?)',
            previous.object_key,Date.now());
      }
      return json({ok:true});
    }
    if (entryId && req.method === 'DELETE') {
      const entry = await first(env,`SELECT l.asset_id,a.object_key FROM teaching_library_entries l
        LEFT JOIN assets a ON a.id=l.asset_id WHERE l.id=? AND l.owner_id=?`,entryId,user.id);
      if (!entry) throw new HttpError('Library entry not found.',404);
      const operations=[
        statement(env,`UPDATE unit_library_entries SET revision=revision+1,updated_at=?
          WHERE id IN (SELECT unit_entry_id FROM unit_library_items WHERE child_entry_id=?)`,Date.now(),entryId),
        statement(env,'DELETE FROM teaching_library_entries WHERE id=? AND owner_id=?',entryId,user.id)
      ];
      if(entry.object_key) operations.push(
        statement(env,'INSERT OR IGNORE INTO object_deletions(object_key,created_at) VALUES(?,?)',
          entry.object_key,Date.now()));
      const changed = await env.DB.batch(operations);
      if (!changes(changed[1])) throw new HttpError('Library entry not found.',404);
      return json({ok:true});
    }
    throw new HttpError('Unsupported teaching Library operation.',405);
  }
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
  if (path === '/api/playback-error' && req.method === 'POST') return json({ok: true});
  // The portal still reads the instructor's attempt list; mutations use v2 routes.
  const attemptsRoute = path.match(/^\/api\/assignments\/([^/]+)\/evaluation-attempts$/);
  if (attemptsRoute && req.method === 'GET') {
    const assignment = await assignmentFor(env, user, attemptsRoute[1], 'owner');
    const attempts = await rows(statement(env, `SELECT e.id,e.status,e.started_at,e.submitted_at,e.attempt_count,u.display_name,u.email
      FROM evaluation_attempts e JOIN users u ON u.id=e.participant_id WHERE e.assignment_id=? ORDER BY e.started_at DESC`, assignment.id));
    return json({attempts});
  }
  const membership = path.match(/^\/api\/classes\/([^/]+)\/members\/([^/]+)$/);
  if (membership && req.method === 'DELETE') {
    if (!await first(env, 'SELECT 1 FROM classes WHERE id=? AND owner_id=?', membership[1], user.id)) throw new HttpError('This class is unavailable.', 403);
    await env.DB.batch([
      ...rosterRemovalStatements(env,membership[1],user.id,[decodeURIComponent(membership[2])]),
      statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND changes()>0',user.id)
    ]);
    return json({ok: true});
  }
  const bulkMemberships = path.match(/^\/api\/classes\/([^/]+)\/members$/);
  if (bulkMemberships && req.method === 'DELETE') {
    const body = await req.json();
    const classId = bulkMemberships[1];
    if (!await first(env, 'SELECT 1 FROM classes WHERE id=? AND owner_id=?', classId, user.id)) throw new HttpError('This class is unavailable.', 403);
    if (!Array.isArray(body.membership_ids) || !body.membership_ids.length || body.membership_ids.length > 500 || body.membership_ids.some(id => typeof id !== 'string' || !id))
      throw new HttpError('Select between 1 and 500 students to remove.');
    const ids = [...new Set(body.membership_ids)];
    const results = await env.DB.batch([
      ...rosterRemovalStatements(env,classId,user.id,ids),
      statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND changes()>0', user.id)
    ]);
    const count = changes(results[1]);
    return json({removed:count});
  }
  const classConfiguration=path.match(/^\/api\/classes\/([^/]+)\/configuration$/);
  if(classConfiguration&&req.method==='PUT'){
    const body=await req.json(),classId=decodeURIComponent(classConfiguration[1]);
    const current=await first(env,'SELECT id,name,owner_id,video_retention_days,archived_at,starts_at,ends_at,timing_revision,schedule_timezone,submission_deadline_time,submission_settings_configured FROM classes WHERE id=? AND owner_id=?',classId,user.id);
    if(!current)throw new HttpError('This class is unavailable.',404);
    if(Object.hasOwn(body,'add_emails'))throw new HttpError('Students must join using a class invitation.',410);
    if(Number(body.timing_revision)!==Number(current.timing_revision))throw new HttpError('Class settings changed in another window. Refresh and retry.',409);
    const name=Object.hasOwn(body,'name')?text(body.name,200):current.name;
    let retention=current.video_retention_days||60;
    if(Object.hasOwn(body,'video_retention_days'))try{retention=normalizeVideoRetentionDays(body.video_retention_days);}catch(error){throw new HttpError(error.message);}
    const settingsRequested=Object.hasOwn(body,'schedule_timezone')||Object.hasOwn(body,'submission_deadline_time');
    const settings=settingsRequested?classSubmissionSettings(body):{timezone:current.schedule_timezone,deadline:current.submission_deadline_time};
    const rebase=settingsRequested&&(!current.submission_settings_configured||settings.timezone!==current.schedule_timezone||settings.deadline!==current.submission_deadline_time);
    const timingRequested=Object.hasOwn(body,'starts_at')||Object.hasOwn(body,'ends_at');
    const startsAt=timingRequested?classDate(Object.hasOwn(body,'starts_at')?body.starts_at:scheduleDate(current.starts_at,current.schedule_timezone),rebase?settings.timezone:current.schedule_timezone):current.starts_at;
    const endsAt=timingRequested?classDate(Object.hasOwn(body,'ends_at')?body.ends_at:scheduleDate(current.ends_at,current.schedule_timezone,true),rebase?settings.timezone:current.schedule_timezone,true,rebase?settings.deadline:current.submission_deadline_time):current.ends_at;
    if((timingRequested||rebase)&&(startsAt===null)!==(endsAt===null))throw new HttpError('Scheduled classes need both a start and end date.');
    if((timingRequested||rebase)&&startsAt!=null&&endsAt!=null&&endsAt<=startsAt)throw new HttpError('The class end date must be after its start date.');
    if((timingRequested||rebase)&& (startsAt!=null||endsAt!=null))requireSubmissionSettings(current.submission_settings_configured||settingsRequested);
    const extraOps=[];
    if(Object.hasOwn(body,'archived')){
      if(typeof body.archived!=='boolean')throw new HttpError('Archived must be true or false.');
      extraOps.push(statement(env,'UPDATE classes SET archived_at=? WHERE id=?',body.archived?(current.archived_at||Date.now()):null,classId));
    }
    if(body.remove_membership_ids!==undefined){
      if(!Array.isArray(body.remove_membership_ids)||body.remove_membership_ids.length>500||body.remove_membership_ids.some(id=>typeof id!=='string'||!id))throw new HttpError('Select up to 500 class members to remove.');
      if(body.remove_membership_ids.length)extraOps.push(...rosterRemovalStatements(env,classId,user.id,[...new Set(body.remove_membership_ids)]));
    }
    if(rebase||(timingRequested&&startsAt!==current.starts_at)){
      const dateOverrides=timingRequested?{starts_at:startsAt,ends_at:endsAt}:null;
      await rebaseClassSchedule(env,user,current,settings.timezone,settings.deadline,name,retention,extraOps,dateOverrides);
      return json({ok:true,timing_revision:Number(current.timing_revision)+1});
    }
    if(timingRequested)await validateDescendantSchedules(env,classId,startsAt,endsAt);
    const operations=[statement(env,'UPDATE classes SET name=?,video_retention_days=?,starts_at=?,ends_at=?,timing_revision=timing_revision+? WHERE id=? AND owner_id=? AND timing_revision=?',name,retention,startsAt,endsAt,Number(timingRequested),classId,user.id,current.timing_revision),...extraOps,
      statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id)];
    try{const result=await env.DB.batch(operations);if(!changes(result[0]))throw new HttpError('Class settings changed in another window. Refresh and retry.',409);}catch(error){if(error instanceof HttpError)throw error;if(/CHECK constraint failed/i.test(String(error)))throw new HttpError('Class settings changed in another window. Refresh and retry.',409);throw error;}
    return json({ok:true,timing_revision:Number(current.timing_revision)+Number(timingRequested)});
  }
  const edit = path.match(/^\/api\/(classes|units|assignments)\/([^/]+)$/);
  if (edit && ['PATCH', 'DELETE'].includes(req.method)) {
    const [, kind, id] = edit;
    const table = kind;
    const ownerJoin = kind === 'classes' ? 'classes c' : kind === 'units'
      ? 'units u JOIN classes c ON c.id=u.class_id'
      : 'assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id';
    const idColumn = kind === 'classes' ? 'c.id' : kind === 'units' ? 'u.id' : 'a.id';
    if (!await first(env, `SELECT 1 FROM ${ownerJoin} WHERE ${idColumn}=? AND c.owner_id=?${kind === 'assignments' ? ' AND a.archived_at IS NULL' : ''}`, id, user.id))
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
    if (kind === 'classes') {
      const current = await first(env, 'SELECT id,name,video_retention_days,archived_at,starts_at,ends_at,timing_revision,schedule_timezone,submission_deadline_time,submission_settings_configured FROM classes WHERE id=?', id);
      if (body.archived !== undefined) {
        if (typeof body.archived !== 'boolean' || Object.keys(body).length !== 1) throw new HttpError('Send archived as a boolean by itself.');
        const archivedAt = body.archived ? (current.archived_at || Date.now()) : null;
        await env.DB.batch([statement(env, 'UPDATE classes SET archived_at=? WHERE id=?', archivedAt,id),statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id)]);
        return json({ok:true,archived_at:archivedAt});
      }
      const settingsRequested=Object.hasOwn(body,'schedule_timezone')||Object.hasOwn(body,'submission_deadline_time');
      const {timezone,deadline}=settingsRequested?classSubmissionSettings(body):{timezone:current.schedule_timezone,deadline:current.submission_deadline_time};
      const name = Object.hasOwn(body,'name') ? text(body.name,200,true) : current.name;
      let retention = current.video_retention_days || 60;
      if (Object.hasOwn(body,'video_retention_days')) { try { retention=normalizeVideoRetentionDays(body.video_retention_days); } catch(error) { throw new HttpError(error.message); } }
      const settingsChanged=settingsRequested&&(!current.submission_settings_configured||timezone!==current.schedule_timezone||deadline!==current.submission_deadline_time);
      const timingRequested=Object.hasOwn(body,'starts_at')||Object.hasOwn(body,'ends_at');
      if(settingsChanged){
        if(Number(body.timing_revision)!==Number(current.timing_revision))throw new HttpError('Class dates changed in another window. Refresh and try again.',409);
        if(timingRequested)throw new HttpError('Save class settings before changing calendar dates.');
        await rebaseClassSchedule(env,user,current,timezone,deadline,name,retention);
        return json({ok:true});
      }
      if(timingRequested&&(body.starts_at!=null||body.ends_at!=null))requireSubmissionSettings(current.submission_settings_configured);
      const startsAt=Object.hasOwn(body,'starts_at')?classDate(body.starts_at,current.schedule_timezone):current.starts_at;
      const endsAt=Object.hasOwn(body,'ends_at')?classDate(body.ends_at,current.schedule_timezone,true,current.submission_deadline_time):current.ends_at;
      if((startsAt===null)!==(endsAt===null))throw new HttpError('Scheduled classes need both a start and end date.');
      if(startsAt!==null&&endsAt<=startsAt)throw new HttpError('The class end date must be after its start date.');
      if(timingRequested&&Number(body.timing_revision)!==Number(current.timing_revision))throw new HttpError('Class dates changed in another window. Refresh and try again.',409);
      if(timingRequested&&startsAt!==current.starts_at){
        await rebaseClassSchedule(env,user,current,timezone,deadline,name,retention,[],{starts_at:startsAt,ends_at:endsAt});
        return json({ok:true});
      }
      if(timingRequested)await validateDescendantSchedules(env,id,startsAt,endsAt);
      const changed=await env.DB.batch([statement(env,'UPDATE classes SET name=?,video_retention_days=?,starts_at=CASE WHEN ? THEN ? ELSE starts_at END,ends_at=CASE WHEN ? THEN ? ELSE ends_at END,timing_revision=timing_revision+? WHERE id=? AND (?=0 OR timing_revision=?)',name,retention,Number(timingRequested),startsAt,Number(timingRequested),endsAt,Number(timingRequested),id,Number(timingRequested),Number(current.timing_revision)),statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND changes()=1',user.id)]);
      if(!changes(changed[0]))throw new HttpError('Class dates changed in another window. Refresh and try again.',409);
    } else if (kind === 'units') {
      const current=await first(env,'SELECT u.title,u.starts_at,u.class_id,c.starts_at AS class_start,c.ends_at AS class_end,c.schedule_timezone,c.submission_settings_configured,c.timing_revision AS class_timing_revision FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=?',id);
      const titleValue=Object.hasOwn(body,'title')?text(body.title,200,true):current.title;
      if(body.starts_at!=null)requireSubmissionSettings(current.submission_settings_configured);
      const startsAt=Object.hasOwn(body,'starts_at')?classDate(body.starts_at,current.schedule_timezone):current.starts_at;
      if(Object.hasOwn(body,'starts_at'))await validateDescendantSchedules(env,current.class_id,current.class_start,current.class_end,id,startsAt);
      const changed=await env.DB.batch([statement(env,'UPDATE units SET title=CASE WHEN ? THEN ? ELSE title END,starts_at=CASE WHEN ? THEN ? ELSE starts_at END,lessons_revision=lessons_revision+? WHERE id=? AND EXISTS(SELECT 1 FROM classes c WHERE c.id=units.class_id AND c.timing_revision=?)',Number(Object.hasOwn(body,'title')),titleValue,Number(Object.hasOwn(body,'starts_at')),startsAt,Number(Object.hasOwn(body,'title')),id,current.class_timing_revision),statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND changes()=1',user.id)]);
      if(!changes(changed[0]))throw new HttpError('Class dates changed in another window. Refresh and try again.',409);
    } else {
      const current = await first(env,'SELECT * FROM assignments WHERE id=?',id);
      const title = Object.hasOwn(body,'name') ? text(body.name,200,true) : null;
      const description = Object.hasOwn(body,'description') ? text(body.description,10000,false) : null;
      const richDescription = body.description_rich !== undefined ? validateLessonDescription(body.description_rich).json : null;
      const contentRequested = Object.hasOwn(body,'name') || Object.hasOwn(body,'description') || Object.hasOwn(body,'description_rich') ||
        Object.hasOwn(body,'text_response_required') || Object.hasOwn(body,'video_response_required');
      const destinationKey = replacementDestination('assignment',id);
      // The existing permanent destination lock also protects instructional text.
      // A locked content-bearing PATCH is a silent no-op; settings-only PATCHes remain permitted.
      const lockedResponse = async () => {
        const saved = await first(env,'SELECT title,instructions,description_json,video_asset_id,text_response_required,video_response_required FROM assignments WHERE id=?',id);
        return json({ok:true,content_locked:true,assignment:{title:saved.title,instructions:saved.instructions,description_rich:parse(saved.description_json||'[]'),video_asset_id:saved.video_asset_id,text_response_required:saved.text_response_required,video_response_required:saved.video_response_required}});
      };
      if (contentRequested && await replacementNotAllowed(env,destinationKey)) return lockedResponse();
      let maxAttempts = body.max_attempts === undefined ? (current.max_attempts || 1) : Number(body.max_attempts);
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) throw new HttpError('Number of attempts must be a whole number from 1 to 100.');
      let extraTime = Object.hasOwn(body,'extra_time_seconds') ? (body.extra_time_seconds === null || body.extra_time_seconds === '' ? null : Number(body.extra_time_seconds)) : current.extra_time_seconds;
      if (extraTime !== null && (!Number.isInteger(extraTime) || extraTime < 0 || extraTime > 3600)) throw new HttpError('Extra time must be a whole number from 0 to 3600 seconds.');
      if (extraTime !== null && body.youtube_video_id) throw new HttpError('Remove the YouTube resource before enabling a timed evaluation.');
      if (extraTime !== null && await first(env, 'SELECT 1 FROM quiz_questions WHERE assignment_id=? LIMIT 1', id)) throw new HttpError('A video quiz cannot also be a timed evaluation.',409);
      const hasQuiz = !!await first(env,'SELECT 1 FROM quiz_questions WHERE assignment_id=? LIMIT 1',id);
      const textRequired=Object.hasOwn(body,'text_response_required')
        ? body.text_response_required===true||body.text_response_required===1?1:body.text_response_required===false||body.text_response_required===0?0:(()=>{throw new HttpError('Text response requirement must be true or false.');})()
        : Number(current.text_response_required||0);
      let videoRequired=Object.hasOwn(body,'video_response_required')
        ? body.video_response_required===true||body.video_response_required===1?1:body.video_response_required===false||body.video_response_required===0?0:(()=>{throw new HttpError('Video response requirement must be true or false.');})()
        : Number(current.video_response_required??1);
      if(extraTime!==null)videoRequired=1;
      if(hasQuiz)videoRequired=0;
      const continuous = !hasQuiz && videoRequired ? Number(!!(Object.hasOwn(body,'continuous_recording_only') ? body.continuous_recording_only : current.continuous_recording_only)) : 0;
      // Check inside the D1 write, not only in the preliminary read: a lock can win while Save is in flight.
      const guard = '(?=0 OR '+replacementAllowedSQL('?')+')';
      const guardArgs = [Number(contentRequested),destinationKey];
      const result = await env.DB.batch([
        statement(env,'UPDATE assignments SET title=COALESCE(?,title),instructions=COALESCE(?,instructions),description_json=COALESCE(?,description_json),extra_time_seconds=?,max_attempts=?,continuous_recording_only=?,text_response_required=?,video_response_required=?,content_revision=content_revision+CASE WHEN ?=1 THEN 1 ELSE 0 END WHERE id=? AND '+guard,title,description,richDescription,extraTime,extraTime===null?1:maxAttempts,continuous,textRequired,videoRequired,Number(contentRequested),id,...guardArgs),
        statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND '+guard,user.id,...guardArgs)
      ]);
      if (!changes(result[0]) && contentRequested && await replacementNotAllowed(env,destinationKey)) return lockedResponse();
    }
    return json({ok:true});
  }
  if (req.method !== 'POST') throw new HttpError('Unknown endpoint.', 404);
  const body = await req.json();
  if (path === '/api/classes/import') {
    if (!Array.isArray(body.courses) || !body.courses.length || body.courses.length > 1000) throw new HttpError('Import between 1 and 1,000 classes.');
    const {timezone,deadline,configured}=classSubmissionSettings(body,await first(env,'SELECT * FROM users WHERE id=?',user.id));
    const authoredImportStatements=[];
    const classRows = [], unitRows = [], assignmentRows = []; let unitCount = 0, assignmentCount = 0;
    for (const course of body.courses) {
      if (!Array.isArray(course.units) || !course.units.length) throw new HttpError('Each class needs at least one unit.');
      const classId = uid();
      classRows.push({id: classId, name: text(course.name), owner_id: user.id, created_at: Date.now(),schedule_timezone:timezone,submission_deadline_time:deadline,submission_settings_configured:configured});
      for (const [position, unit] of course.units.entries()) {
        if (!Array.isArray(unit.assignments) || !unit.assignments.length) throw new HttpError('Each unit needs at least one assignment.');
        const unitId = uid(); unitCount++;
        unitRows.push({id: unitId, class_id: classId, title: text(unit.title), position});
        for (const [assignmentPosition, assignment] of unit.assignments.entries()) {
          assignmentCount++;
          let authored=null;
          if(env.sharedContent){authored=await prepareAuthoredRevision(env,user,assignment.content||{title:assignment.title,description:assignment.description_rich||[{type:'text',text:assignment.instructions||''}],asset_id:assignment.asset_id||null,assignment:assignment.assignment||assignment},'assignment');authoredImportStatements.push(...authored.statements);}
          assignmentRows.push({...(authored?{pinned_revision_id:authored.revision}:{}),id: uid(), unit_id: unitId, title: text(assignment.title),
            instructions: text(assignment.instructions || '', 10000, false), target: text(assignment.target || '', 10000, false), position: assignmentPosition});
        }
      }
    }
    if (unitCount > 10000 || assignmentCount > 10000) throw new HttpError('Import at most 10,000 units and assignments.');
    const batch = [...authoredImportStatements,...jsonInserts(env, 'classes', classRows), ...jsonInserts(env, 'units', unitRows), ...jsonInserts(env, 'assignments', assignmentRows)];
    if (batch.length > 35) throw new HttpError('Import a smaller course package.');
    await teacherState(env, user.id);
    batch.push(statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id));
    await env.DB.batch(batch);
    return json({classes: body.courses.length, units: unitCount, assignments: assignmentCount, format: String(body.format || 'LMS export')}, 201);
  }
  if (path === '/api/classes') {
    const id = uid();
    await teacherState(env, user.id);
    let retentionDays;
    try {retentionDays=normalizeVideoRetentionDays(body.video_retention_days);} catch(error) {throw new HttpError(error.message);}
    const {timezone,deadline,configured}=classSubmissionSettings(body,await first(env,'SELECT * FROM users WHERE id=?',user.id));
    if(body.starts_at!=null||body.ends_at!=null)requireSubmissionSettings(configured);
    const startsAt=classDate(body.starts_at,timezone),endsAt=classDate(body.ends_at,timezone,true,deadline);
    if((startsAt===null)!==(endsAt===null))throw new HttpError('Scheduled classes need both a start and end date.');
    if(startsAt!==null&&endsAt<=startsAt)throw new HttpError('The class end date must be after its start date.');
    await env.DB.batch([statement(env, 'INSERT INTO classes(id,name,owner_id,created_at,video_retention_days,starts_at,ends_at,schedule_timezone,submission_deadline_time,submission_settings_configured) VALUES(?,?,?,?,?,?,?,?,?,?)', id, text(body.name), user.id, Date.now(),retentionDays,startsAt,endsAt,timezone,deadline,configured),
      statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id)]);
    return json({id}, 201);
  }
  if (path === '/api/units') {
    const course=await first(env,'SELECT * FROM classes WHERE id=? AND owner_id=?',body.class_id,user.id);
    if(!course||course.deleted_at!=null)throw new HttpError('This class is unavailable.',403);
    const id=uid(),title=text(body.title);
    const explicit=body.starts_at!=null&&body.starts_at!==''||body.ends_at!=null&&body.ends_at!=='';
    if(explicit){
      requireSubmissionSettings(course.submission_settings_configured);
      const startsAt=classDate(body.starts_at,course.schedule_timezone);
      const endsAt=classDate(body.ends_at,course.schedule_timezone,true,course.submission_deadline_time);
      const invalid=()=>Object.assign(new HttpError('The unit schedule is outside the class window.',409),{code:'INVALID_SCHEDULE',conflicting_ids:[course.id]});
      const effectiveStart=startsAt??course.starts_at;
      if((startsAt!=null&&course.starts_at!=null&&startsAt<course.starts_at)||
        (startsAt!=null&&course.ends_at!=null&&startsAt>=course.ends_at)||
        (endsAt!=null&&course.ends_at!=null&&endsAt>course.ends_at)||
        (endsAt!=null&&effectiveStart!=null&&endsAt<=effectiveStart))throw invalid();
      const statements=[
        statement(env,'INSERT INTO units(id,class_id,title,position,starts_at,ends_at,end_origin) SELECT ?,?,?,COALESCE(MAX(position),-1)+1,?,?,? FROM units WHERE class_id=?',id,course.id,title,startsAt,endsAt,endsAt==null?'legacy':'schedule',course.id),
        statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id)];
      try{
        if(env.sharedContent){
          // Fence the class snapshot used to interpret date-only inputs.
          await contentBatch(env,[assertContentStatement(env,'EXISTS(SELECT 1 FROM classes WHERE id=? AND owner_id=? AND deleted_at IS NULL AND hierarchy_revision=? AND schedule_timezone=? AND submission_deadline_time=? AND submission_settings_configured=1)',[course.id,user.id,course.hierarchy_revision,course.schedule_timezone,course.submission_deadline_time]),...statements]);
        }else await env.DB.batch(statements);
      }catch(error){
        if(String(error).includes('INVALID_SCHEDULE'))throw invalid();
        if(error.code==='CONTENT_CHANGED'||error.status===409)throw Object.assign(new HttpError('The class changed. Refresh and try again.',409),{code:'LIFECYCLE_CONFLICT',conflicting_ids:[course.id]});
        throw error;
      }
    }else{
      await env.DB.batch([statement(env,'INSERT INTO units(id,class_id,title,position) SELECT ?,?,?,COALESCE(MAX(position),-1)+1 FROM units WHERE class_id=?',id,course.id,title,course.id),
        statement(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?',user.id)]);
    }
    return json({id},201);
  }
  if (path === '/api/assignments') {
    const unit = await first(env, 'SELECT u.* FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=? AND c.owner_id=?', body.unit_id, user.id);
    if (!unit) throw new HttpError('This unit is unavailable.', 403);
    const id = uid();
    await env.DB.batch([statement(env, `INSERT INTO assignments(id,unit_id,title,instructions,description_json,target,position)
      SELECT ?,?,?,?,?,?,COALESCE(MAX(position),-1)+1 FROM assignments WHERE unit_id=?`,
      id,unit.id,text(body.name),text(body.description ?? '',10000,false),
      body.description_rich===undefined?'[]':validateLessonDescription(body.description_rich).json,'',unit.id),
    statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id)]);
    return json({id}, 201);
  }
  if (/^\/api\/classes\/[^/]+\/members$/.test(path)) {
    throw new HttpError('Students must join using a class invitation.',410);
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
// Best-effort, reference-safe R2 deletion. Called after replacement via
// waitUntil and by scheduled cleanup for durable retries. Never block D1 Submit.
async function processQueuedObjectDeletions(env, limit = 20) {
  env=env.contentSystemEnv||env;
  if (!env.VIDEOS) return;
  const deletions = await rows(statement(env, `SELECT d.object_key FROM object_deletions d
    WHERE NOT EXISTS(SELECT 1 FROM assets v WHERE v.object_key=d.object_key AND (${liveAssetReferences('v')}))
    ORDER BY d.created_at LIMIT ?`,limit));
  for (const entry of deletions) {
    try {
      // Recheck immediately before R2 I/O: the queue is not proof that
      // every other consumer has released this shared object.
      const stillUsed = await first(env, `SELECT 1 FROM assets v WHERE v.object_key=?
        AND (${liveAssetReferences('v')}) LIMIT 1`, entry.object_key);
      if (stillUsed) continue;
      await env.VIDEOS.delete(entry.object_key);
      const deletedAssets = await rows(statement(env, 'SELECT id FROM assets WHERE object_key=?', entry.object_key));
      for (const deleted of deletedAssets) await removeThumbnails(env, deleted.id);
      await run(env, 'DELETE FROM object_deletions WHERE object_key=?', entry.object_key);
      await run(env, 'DELETE FROM assets WHERE object_key=?', entry.object_key);
    } catch (error) {lifecycleLog('lifecycle.deletion.failed',{code:lifecycleErrorCode(error)});}
  }
}

export async function scheduledCleanup(env) {
  env=await sharedContentEnvironment(env);
  if (!env.DB) return;
  const now = Date.now();
  if(await contentLifecycleActive(env)){
    const elapsed=await rows(statement(env,`SELECT a.id,a.window_generation FROM assignments a WHERE a.deleted_at IS NULL AND a.archived_at IS NULL AND a.closes_at<=? AND NOT EXISTS(SELECT 1 FROM assignment_closures c WHERE c.assignment_id=a.id AND c.window_generation=a.window_generation) LIMIT 100`,now));
    for(const assignment of elapsed){
      try{await env.DB.batch(closureStatements(env,assignment.id,now));lifecycleLog('lifecycle.closure.persisted',{entity_id:assignment.id,closure_id:assignment.id+':'+assignment.window_generation,window_generation:assignment.window_generation});}
      catch(error){lifecycleLog('lifecycle.closure.failed',{entity_id:assignment.id,window_generation:assignment.window_generation,code:lifecycleErrorCode(error)});}
    }
  }
  const v2=Number((await policyFor(env)).active_protocol)===2;
  if(v2) {
    const ready=await rows(statement(env,`SELECT w.id,w.owner_id FROM media_workflows w WHERE w.protocol_version=2 AND w.status='ready'
      AND (EXISTS(SELECT 1 FROM submission_intents i WHERE i.workflow_id=w.id)
        OR EXISTS(SELECT 1 FROM review_media_bindings b WHERE b.workflow_id=w.id)
        OR EXISTS(SELECT 1 FROM assignment_submission_revisions r WHERE r.workflow_id=w.id AND r.workflow_generation=w.generation)) LIMIT 100`));
    for(const workflow of ready) {
      try {await commitMediaWorkflow(env,{id:workflow.owner_id},workflow.id);}
      catch(error){lifecycleLog('lifecycle.attachment.failed',{workflow_id:workflow.id,code:lifecycleErrorCode(error)});}
    }
    const owners=await rows(statement(env,`SELECT DISTINCT c.owner_id AS id FROM review_publications p
      JOIN (SELECT id,assignment_id,'submission' AS kind FROM submissions UNION ALL
        SELECT id,assignment_id,'inbox' FROM assignment_inbox_reviews) r ON r.id=p.review_id AND r.kind=p.review_kind
      JOIN assignments a ON a.id=r.assignment_id AND a.archived_at IS NULL JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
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
      // Recheck the expiry, upload identity and protection in the mutation,
      // not just the earlier candidate read: another worker may renew or
      // accept the workflow in the meantime.
      const protection=v2?` AND NOT EXISTS(SELECT 1 FROM submission_intents i WHERE i.workflow_id=media_workflows.id)
        AND NOT EXISTS(SELECT 1 FROM review_media_bindings b WHERE b.workflow_id=media_workflows.id)
        AND NOT EXISTS(SELECT 1 FROM assignment_submission_revisions r WHERE r.workflow_id=media_workflows.id)`:'';
      const changed = await run(env, "UPDATE media_workflows SET status='expired',updated_at=? WHERE id=? AND status IN ('reserved','uploading','ready','superseded') AND expires_at<=? AND current_upload_id IS ? AND generation=?"+protection, now,entry.id,now,entry.current_upload_id,entry.generation);
      if (!changes(changed)) continue;
      const upload = entry.current_upload_id && await first(env, 'SELECT * FROM uploads WHERE id=?', entry.current_upload_id);
      if (upload?.state === 'pending') {
        await run(env, "UPDATE uploads SET state='aborted' WHERE id=? AND state='pending'", upload.id);
        if (env.VIDEOS) await env.VIDEOS.resumeMultipartUpload(upload.object_key,upload.multipart_id).abort().catch(() => {});
      }
      if (upload?.state === 'complete')
        await run(env, 'INSERT OR IGNORE INTO object_deletions(object_key,created_at) VALUES(?,?)', upload.object_key,now);
    } catch (error) {lifecycleLog('lifecycle.workflow.expiry_failed',{workflow_id:entry.id,code:lifecycleErrorCode(error)});}
  }
  if(!v2) {
  await run(env, "DELETE FROM media_workflow_grants WHERE workflow_id IN (SELECT id FROM media_workflows WHERE status IN ('committed','discarded','superseded','expired') AND updated_at<?)",now - 90 * DAY);
  await run(env, "DELETE FROM media_workflow_sessions WHERE workflow_id IN (SELECT id FROM media_workflows WHERE status IN ('committed','discarded','superseded','expired') AND updated_at<?)",now - 90 * DAY);
  await run(env, "DELETE FROM media_workflows WHERE status IN ('committed','discarded','superseded','expired') AND updated_at<?",now - 90 * DAY);
  }
  if (!env.VIDEOS) return;
  // Universal last-update retention replaces the older 7-day archive cleanup.
  // It keeps Library R2 media and completed feedback metadata intact.
  await cleanupExpiredVideos(env,now,100);
  await processQueuedObjectDeletions(env, 100);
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
    } catch (error) {lifecycleLog('lifecycle.upload.cleanup_failed',{code:lifecycleErrorCode(error)});}
  }
}
