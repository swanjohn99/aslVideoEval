// Only durable race-loser or aborted-session fences may be
// physically removed here. Canonical collection belongs exclusively to PR 4.
export async function processTemporaryMediaDeletions(env, now=Date.now(), limit=100) {
  // Revisit permanent fences after successful deletion too: an in-flight PUT
  // can settle after DELETE. This keeps late bytes durably eligible for cleanup.
  // Queue rows are permanent promotion fences during this rollout.
  const {results=[]}=await env.DB.prepare("SELECT q.object_key FROM media_temporary_deletions q WHERE COALESCE(q.deleted_at,q.created_at)<=? AND NOT EXISTS(SELECT 1 FROM media_objects WHERE object_key=q.object_key) ORDER BY COALESCE(q.deleted_at,q.created_at) LIMIT ?").bind(now-86400000,limit).all();
  for(const {object_key:key} of results){
    if(!/^objects\/[0-9a-f-]{36}$/.test(key))continue;
    // The queue fence disallows promotion even while R2 deletion is in flight.
    const fence=await env.DB.prepare("SELECT 1 AS safe FROM media_temporary_deletions q WHERE q.object_key=? AND NOT EXISTS(SELECT 1 FROM media_objects WHERE object_key=q.object_key)").bind(key).first();
    if(!fence)continue;
    try{
      await env.VIDEOS.delete(key);
      await env.DB.prepare('UPDATE media_temporary_deletions SET deleted_at=? WHERE object_key=?').bind(now,key).run();
    }catch(error){console.error('Temporary media cleanup failed:',error);}
  }
}
