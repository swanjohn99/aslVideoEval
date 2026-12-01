import {sharedContentEnvironment} from './shared-content.js';
import {contentLifecycleActive} from './content-lifecycle.js';
import {lifecycleLog,lifecycleErrorCode} from './lifecycle-observability.js';
// Server-authoritative R2 video retention. Video bytes expire; review text and
// timestamp records are intentionally never removed by this module.
export const VIDEO_RETENTION_DAYS = Object.freeze([60, 90, 180, 365, 730]);
export const DEFAULT_VIDEO_RETENTION_DAYS = 60;
export const DAY_MS = 86400000;

export function normalizeVideoRetentionDays(value) {
  if (value == null || value === '') return DEFAULT_VIDEO_RETENTION_DAYS;
  const days = Number(value);
  if (!Number.isInteger(days) || !VIDEO_RETENTION_DAYS.includes(days))
    throw new RangeError('Choose a video retention period of 60, 90, 180, 365, or 730 days.');
  return days;
}

export function videoRetentionDeadline(updatedAt, days = DEFAULT_VIDEO_RETENTION_DAYS) {
  const timestamp = Number(updatedAt);
  return Number.isFinite(timestamp) && timestamp > 0
    ? timestamp + normalizeVideoRetentionDays(days) * DAY_MS : 0;
}

// Any class holding this immutable asset is a legitimate consumer. Shared media
// gets the longest class retention, so one class cannot delete another's videos.
const CLASS_ASSET_REFERENCES = `
 SELECT a.video_asset_id AS asset_id,u.class_id FROM assignments a JOIN units u ON u.id=a.unit_id WHERE a.video_asset_id IS NOT NULL
 UNION ALL SELECT e.teacher_asset_id,u.class_id FROM evaluation_attempts e JOIN assignments a ON a.id=e.assignment_id JOIN units u ON u.id=a.unit_id WHERE e.teacher_asset_id IS NOT NULL
 UNION ALL SELECT json_extract(s.timed_playback_json,'$.teacher_asset_id'),u.class_id FROM submissions s JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id WHERE json_valid(s.timed_playback_json) AND json_extract(s.timed_playback_json,'$.teacher_asset_id') IS NOT NULL
 UNION ALL SELECT s.asset_id,u.class_id FROM submissions s JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id
 UNION ALL SELECT s.evaluated_asset_id,u.class_id FROM submissions s JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id WHERE s.evaluated_asset_id IS NOT NULL
 UNION ALL SELECT s.published_asset_id,u.class_id FROM submissions s JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id WHERE s.published_asset_id IS NOT NULL
 UNION ALL SELECT g.asset_id,u.class_id FROM assignment_inbox_reviews g JOIN assignments a ON a.id=g.assignment_id JOIN units u ON u.id=a.unit_id WHERE g.asset_id IS NOT NULL
 UNION ALL SELECT g.evaluated_asset_id,u.class_id FROM assignment_inbox_reviews g JOIN assignments a ON a.id=g.assignment_id JOIN units u ON u.id=a.unit_id WHERE g.evaluated_asset_id IS NOT NULL
 UNION ALL SELECT g.published_asset_id,u.class_id FROM assignment_inbox_reviews g JOIN assignments a ON a.id=g.assignment_id JOIN units u ON u.id=a.unit_id WHERE g.published_asset_id IS NOT NULL
 UNION ALL SELECT j.value,u.class_id FROM submissions s JOIN json_tree(CASE WHEN json_valid(s.review_json) THEN s.review_json ELSE '{}' END) j JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id WHERE j.key='asset_id' AND j.type='text'
 UNION ALL SELECT j.value,u.class_id FROM assignment_inbox_reviews g JOIN json_tree(CASE WHEN json_valid(g.review_json) THEN g.review_json ELSE '{}' END) j JOIN assignments a ON a.id=g.assignment_id JOIN units u ON u.id=a.unit_id WHERE j.key='asset_id' AND j.type='text'
 UNION ALL SELECT f.asset_id,u.class_id FROM unit_feedback_videos f JOIN units u ON u.id=f.unit_id WHERE f.asset_id IS NOT NULL
 UNION ALL SELECT cm.asset_id,u.class_id FROM unit_feedback_comments cm JOIN unit_feedback_videos f ON f.id=cm.video_id JOIN units u ON u.id=f.unit_id WHERE cm.asset_id IS NOT NULL
 UNION ALL SELECT cm.asset_id,u.class_id FROM unit_lesson_comments cm JOIN unit_lessons l ON l.id=cm.lesson_id JOIN units u ON u.id=l.unit_id WHERE cm.asset_id IS NOT NULL
 UNION ALL SELECT b.asset_id,u.class_id FROM review_media_bindings b JOIN submissions s ON s.id=b.review_id AND b.review_kind='submission' JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id WHERE b.asset_id IS NOT NULL
 UNION ALL SELECT b.asset_id,u.class_id FROM review_media_bindings b JOIN assignment_inbox_reviews g ON g.id=b.review_id AND b.review_kind='inbox' JOIN assignments a ON a.id=g.assignment_id JOIN units u ON u.id=a.unit_id WHERE b.asset_id IS NOT NULL
 UNION ALL SELECT COALESCE(r.source_asset_id,w.asset_id),u.class_id FROM assignment_submission_revisions r LEFT JOIN media_workflows w ON w.id=r.workflow_id AND w.generation=r.workflow_generation JOIN assignments a ON a.id=r.assignment_id JOIN units u ON u.id=a.unit_id
 UNION ALL SELECT d.video_asset_id,u.class_id FROM assignment_submission_revisions r JOIN authored_revisions d ON d.id=r.content_revision_id JOIN assignments a ON a.id=r.assignment_id JOIN units u ON u.id=a.unit_id WHERE d.video_asset_id IS NOT NULL
 UNION ALL SELECT i.selected_asset_id,u.class_id FROM submission_intents i JOIN assignments a ON a.id=i.assignment_id JOIN units u ON u.id=a.unit_id WHERE i.selected_asset_id IS NOT NULL
`;

const classPeriodSql = `WITH class_assets AS (${CLASS_ASSET_REFERENCES})
 SELECT MAX(c.video_retention_days) AS days FROM class_assets ca JOIN classes c ON c.id=ca.class_id WHERE ca.asset_id=?`;

export async function isLibraryObject(env, objectKey) {
  env=await sharedContentEnvironment(env.contentSystemEnv||env);
  return !!await env.DB.prepare(`SELECT 1 FROM assets a WHERE a.object_key=? AND (
    EXISTS (SELECT 1 FROM workspace_states w JOIN json_each(
      CASE WHEN json_valid(w.library_json) THEN w.library_json ELSE '[]' END) j
      ON json_extract(j.value,'$.asset_id')=a.id)
    OR EXISTS (SELECT 1 FROM teaching_library_entries t WHERE t.asset_id=a.id)
  ) LIMIT 1`).bind(objectKey).first();
}

export async function isInstructionalObject(env, objectKey) {
  env=await sharedContentEnvironment(env.contentSystemEnv||env);
  const lifecycle=await contentLifecycleActive(env);
  const live=lifecycle?' AND a.deleted_at IS NULL AND u.deleted_at IS NULL AND c.deleted_at IS NULL':'';
  const liveLesson=lifecycle?' AND l.deleted_at IS NULL AND u.deleted_at IS NULL AND c.deleted_at IS NULL':'';
  return !!await env.DB.prepare(`SELECT 1 FROM assets source WHERE source.object_key=? AND (
    EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE a.video_asset_id=source.id${live}) OR
    EXISTS(SELECT 1 FROM assignment_submission_revisions r JOIN authored_revisions d ON d.id=r.content_revision_id JOIN assignments a ON a.id=r.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id WHERE d.video_asset_id=source.id${live}) OR
    EXISTS(SELECT 1 FROM unit_lessons l JOIN units u ON u.id=l.unit_id JOIN classes c ON c.id=u.class_id LEFT JOIN teaching_library_entries t ON t.id=l.source_library_id
      WHERE l.hidden=0 AND l.archived_at IS NULL${liveLesson} AND
      (CASE WHEN l.video_mode='remove' THEN NULL WHEN l.video_mode='replace' THEN l.asset_override_id ELSE COALESCE(t.asset_id,l.base_asset_id) END)=source.id)
  ) LIMIT 1`).bind(objectKey).first();
}

export async function videoRetentionStatus(env, asset, now = Date.now()) {
  if (!asset) return {expired:true, library:false, expiresAt:0};
  if (asset.retention_deleted_at || asset.archive_deleted_at)
    return {expired:true, library:false, expiresAt:0};
  try {
    env=await sharedContentEnvironment(env.contentSystemEnv||env);
    if (await isLibraryObject(env, asset.object_key))
      return {expired:false, library:true, instructional:false, expiresAt:null};
    if (await isInstructionalObject(env, asset.object_key))
      return {expired:false, library:false, instructional:true, expiresAt:null};
    const policy = await env.DB.prepare(classPeriodSql).bind(asset.id).first();
    const days = normalizeVideoRetentionDays(policy?.days);
    const expiresAt = videoRetentionDeadline(asset.updated_at ?? asset.created_at, days);
    return {expired:!expiresAt || now >= expiresAt, library:false, expiresAt, days};
  } catch (error) {
    // A transient D1 lookup failure must not turn all online playback into a
    // 500. Restrict the fallback to the default 60-day period; never extend
    // server access when a class's longer retention policy cannot be checked.
    // Cleanup must treat lookupFailed as a hard stop before deleting bytes.
    lifecycleLog('lifecycle.retention.lookup_failed',{code:lifecycleErrorCode(error)});
    const days = DEFAULT_VIDEO_RETENTION_DAYS;
    const expiresAt = videoRetentionDeadline(asset.updated_at ?? asset.created_at, days);
    return {expired:!expiresAt || now >= expiresAt, library:false, expiresAt, days, lookupFailed:true};
  }
}

export async function cleanupExpiredVideos(env, now = Date.now(), limit = 100) {
  try{env=await sharedContentEnvironment(env.contentSystemEnv||env);}catch{return {deleted:0};}
  if (!env.DB || !env.VIDEOS) return {deleted:0};
  // A single scheduled pass is bounded; pending uploads are never candidates.
  const candidates = (await env.DB.prepare(`SELECT * FROM assets a
    WHERE a.retention_deleted_at IS NULL AND a.archive_deleted_at IS NULL
      AND COALESCE(a.updated_at,a.created_at)<=?
      AND NOT EXISTS (SELECT 1 FROM workspace_states w JOIN json_each(CASE WHEN json_valid(w.library_json) THEN w.library_json ELSE '[]' END) j
        JOIN assets linked ON linked.id=json_extract(j.value,'$.asset_id')
        WHERE linked.object_key=a.object_key)
      AND NOT EXISTS (SELECT 1 FROM teaching_library_entries t
        JOIN assets linked ON linked.id=t.asset_id
        WHERE linked.object_key=a.object_key)
      ORDER BY COALESCE(a.updated_at,a.created_at),a.id LIMIT 5000`)
    .bind(now - DEFAULT_VIDEO_RETENTION_DAYS * DAY_MS).all()).results;
  let deleted=0;
  for (const candidate of candidates) {
    if (deleted>=limit) break;
    try {
      const candidateStatus=await videoRetentionStatus(env,candidate,now);
      if (candidateStatus.lookupFailed || !candidateStatus.expired) continue;
      const siblings=(await env.DB.prepare('SELECT * FROM assets WHERE object_key=?').bind(candidate.object_key).all()).results;
      const unfinished=await env.DB.prepare(`SELECT 1 FROM media_workflows w
        JOIN assets a ON a.id=w.asset_id WHERE a.object_key=? AND
        w.status IN ('reserved','uploading','ready') LIMIT 1`).bind(candidate.object_key).first();
      if (unfinished) continue;
      let stillNeeded=false;
      for (const sibling of siblings) {
        const siblingStatus=await videoRetentionStatus(env,sibling,now);
        if (siblingStatus.lookupFailed || !siblingStatus.expired) {stillNeeded=true;break;}
      }
      if (stillNeeded) {
        // Expire this ID's playback while preserving another class's R2 object.
        await env.DB.prepare('UPDATE assets SET retention_deleted_at=? WHERE id=? AND retention_deleted_at IS NULL')
          .bind(now,candidate.id).run();
        continue;
      }
      // A Library save or class policy extension may have arrived after scan.
      // Recheck the shared object before irreversible deletion.
      if (await isLibraryObject(env,candidate.object_key)) continue;
      let extended=false;
      for (const sibling of siblings) {
        const current=await env.DB.prepare('SELECT * FROM assets WHERE id=?').bind(sibling.id).first();
        if (!current) {extended=true;break;}
        const currentStatus=await videoRetentionStatus(env,current,Date.now());
        if (currentStatus.lookupFailed || !currentStatus.expired) {extended=true;break;}
      }
      if (extended) continue;
      // Do not remove the metadata: review_json and timestamps still reference it.
      await env.VIDEOS.delete(candidate.object_key);
      for (const sibling of siblings) {
        await Promise.all(['small','large'].map(size=>env.VIDEOS.delete(`thumbnails/${sibling.id}/${size}.jpg`)));
      }
      await env.DB.prepare('UPDATE assets SET retention_deleted_at=? WHERE object_key=? AND retention_deleted_at IS NULL')
        .bind(now,candidate.object_key).run();
      deleted++;
    } catch(error) {lifecycleLog('lifecycle.retention.failed',{entity_id:candidate.id,code:lifecycleErrorCode(error)});}
  }
  return {deleted};
}
