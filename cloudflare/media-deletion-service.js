import {lifecycleLog,lifecycleErrorCode} from './lifecycle-observability.js';

const DAY=86400000;
export async function retireDueMedia(env,now=Date.now(),limit=100) {
  const stmt=(sql,...args)=>env.DB.prepare(sql).bind(...args);
  await stmt(`UPDATE media_references SET retired_at=? WHERE (source_type,source_id,asset_id) IN
    (SELECT source_type,source_id,asset_id FROM media_references
     WHERE retired_at IS NULL AND expires_at IS NOT NULL AND expires_at<=? ORDER BY expires_at LIMIT ?)
     AND retired_at IS NULL AND expires_at<=?`,now,now,limit,now).run();
  const due=(await stmt(`SELECT id FROM attachment_upload_generations
    WHERE fenced_at IS NULL AND released_at IS NULL AND expires_at<=? ORDER BY expires_at LIMIT ?`,now,limit).all()).results||[];
  for(const {id} of due)await env.DB.batch([
    stmt(`UPDATE attachment_upload_generations SET fenced_at=? WHERE id=? AND fenced_at IS NULL
      AND released_at IS NULL AND expires_at<=?`,now,id,now),
    stmt(`INSERT INTO media_temporary_deletions(object_key,created_at)
      SELECT object_key,? FROM attachment_upload_generations g WHERE id=? AND fenced_at IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM media_objects o WHERE o.object_key=g.object_key)
      ON CONFLICT(object_key) DO NOTHING`,now,id)
  ]);
}
// Use indexed logical pointers and independently retained usages. Unknown
// deadlines remain protected; time alone never converts unknown work to garbage.
export const unprotectedMediaSql = `
  NOT EXISTS(SELECT 1 FROM assets a JOIN media_references r ON r.asset_id=a.id
    WHERE a.media_object_id=media_objects.id AND r.retired_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM rich_text_attachments a JOIN media_references r ON r.asset_id=a.id
    WHERE a.media_object_id=media_objects.id AND r.retired_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM rich_text_attachments a JOIN attachment_upload_generations g ON g.id=a.id
    WHERE a.media_object_id=media_objects.id AND g.released_at IS NULL AND g.fenced_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM assets a JOIN media_workflows w ON w.asset_id=a.id OR w.expected_asset_id=a.id
    WHERE a.media_object_id=media_objects.id AND (w.status IN ('reserved','uploading','ready') OR (w.status='committed' AND w.released_at IS NULL)))`;

export async function processCanonicalMediaDeletions(env,now=Date.now(),limit=100) {
  if(!env.DB||!env.VIDEOS)return;
  const stmt=(sql,...args)=>env.DB.prepare(sql).bind(...args);
  // Reserve independent bounded budgets so failures cannot starve new work.
  const retries=(await stmt("SELECT id,object_key FROM media_objects WHERE state='deleting' ORDER BY updated_at,id LIMIT ?",limit).all()).results||[];
  const candidates=(await stmt(`SELECT id,object_key FROM media_objects WHERE state='ready' AND unreferenced_at IS NOT NULL AND unreferenced_at<=? AND ${unprotectedMediaSql} ORDER BY unreferenced_at,id LIMIT ?`,now-7*DAY,limit).all()).results||[];
  for(const object of [...retries,...candidates]){
    try{
      const claim=await stmt(`UPDATE media_objects SET state='deleting',updated_at=? WHERE id=?
        AND ((state='ready' AND unreferenced_at<=?) OR state='deleting') AND ${unprotectedMediaSql}`,
        now,object.id,now-7*DAY).run();
      if(!(claim.meta?.changes??claim.changes))continue;
      await env.VIDEOS.delete(object.object_key);
      // Guarded retirement triggers preserve IDs and all historical foreign keys.
      await env.DB.batch([
        stmt("UPDATE assets SET media_object_id=NULL,media_retired_at=? WHERE media_object_id=? AND EXISTS(SELECT 1 FROM media_objects WHERE id=? AND state='deleting')",now,object.id,object.id),
        stmt("UPDATE rich_text_attachments SET media_object_id=NULL,media_retired_at=? WHERE media_object_id=? AND EXISTS(SELECT 1 FROM media_objects WHERE id=? AND state='deleting')",now,object.id,object.id),
        stmt(`DELETE FROM media_objects WHERE id=? AND state='deleting' AND ${unprotectedMediaSql}`,object.id)
      ]);
      lifecycleLog('lifecycle.retention.deleted',{entity_id:object.id});
    }catch(error){lifecycleLog('lifecycle.retention.delete_failed',{entity_id:object.id,code:lifecycleErrorCode(error)});}
  }
}
