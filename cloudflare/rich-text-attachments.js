import {liveMediaUsageSql} from './media-access.js';
import {ATTACHMENT_MAX_BYTES,isAttachmentId,attachmentNameFailure,attachmentBytesFailure,blobPictureReader,IMAGE_MAX_BYTES} from '../shared/classes-data/rich-text-attachment.js';
import {issueOfflineMediaGrant} from './offline-media-grants.js';
import {authorizeLessonReader} from './response-comment-blobs.js';
import {hasAuthorizedStudentClassAsset} from './class-blobs.js';
import {readVerifiedAttachment} from './media-verification.js';
import {canonicalResolutionStatements} from './media-canonical-resolution.js';

const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
const error=(message,status)=>json({error:message},status);
const first=(env,sql,...values)=>env.DB.prepare(sql).bind(...values).first();
const run=(env,sql,...values)=>env.DB.prepare(sql).bind(...values).run();

// The author can access their own drafts. A learner can only download an
// attachment referenced by published class_blobs content owned by its uploader.
// A copied/guessed ID from a different account grants no access.
export async function authorizedAttachment(env,user,id,{allowExpired=false}={}){
  if(!isAttachmentId(id))return null;
  const liveClassRef=`${allowExpired?'':"mr.retired_at IS NULL AND (mr.expires_at IS NULL OR mr.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AND "}mr.source_type='class' AND mr.asset_id=f.id`;
  const direct=await first(env,`SELECT f.*,o.object_key,o.digest_alg AS digestAlg,o.digest,${liveMediaUsageSql('f.id')} AS usage_live,
    EXISTS(
      SELECT 1 FROM media_references mr
      JOIN class_blobs b ON b.class_id=mr.source_id
      JOIN class_blob_memberships m ON m.class_id=b.class_id AND m.user_id=?
      WHERE ${liveClassRef} AND b.teacher_id=f.owner_id AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
        AND NOT EXISTS(
          SELECT 1 FROM class_blob_assignment_restrictions ar
          WHERE ar.class_id=b.class_id
            AND NOT EXISTS(
              SELECT 1 FROM class_blob_assignment_grants ag
              WHERE ag.class_id=b.class_id AND ag.assignment_id=ar.assignment_id AND ag.user_id=m.user_id
            )
        )
    ) AS unrestricted_class_access
    FROM rich_text_attachments f
    ${allowExpired?'LEFT JOIN':'JOIN'} media_objects o ON o.id=f.media_object_id AND o.state='ready'
    WHERE f.id=? AND ${allowExpired?'':"f.media_retired_at IS NULL AND "+liveMediaUsageSql('f.id')+' AND '}f.ready=1`,user.id,id);
  if(direct&&(direct.owner_id===user.id||Number(direct.unrestricted_class_access)===1||await hasAuthorizedStudentClassAsset(env.DB,user.id,id,{allowExpired,requiredOwnerId:direct.owner_id}))){
    return direct;
  }
  // Comment scopes are indexed by the same atomic write that changes the BLOB.
  // Recheck actual class membership, ownership, publication and privacy at read time.
  const db=env.DB.withSession?.('first-primary')??env.DB;
  const candidates=(await db.prepare(`
    SELECT f.*,o.object_key,o.digest_alg AS digestAlg,o.digest,${liveMediaUsageSql('f.id')} AS usage_live,r.class_id,r.lesson_id,r.scope,r.student_id,b.teacher_id,
           COALESCE(t.comments_private,0) AS comments_private
    FROM lesson_comment_attachment_refs r
    JOIN rich_text_attachments f ON f.id=r.asset_id AND f.ready=1
    ${allowExpired?'LEFT JOIN':'JOIN'} media_objects o ON o.id=f.media_object_id AND o.state='ready'
    JOIN class_blobs b ON b.class_id=r.class_id AND b.marked_for_deletion=0
    LEFT JOIN class_blob_memberships m ON m.class_id=r.class_id AND m.user_id=?
    LEFT JOIN lesson_teacher_comment_blobs t ON t.class_id=r.class_id AND t.lesson_id=r.lesson_id
    WHERE (? OR EXISTS(SELECT 1 FROM media_references live WHERE live.asset_id=r.asset_id AND live.source_type=CASE r.scope WHEN 'teacher' THEN 'lesson_teacher_comment' WHEN 'reply' THEN 'lesson_teacher_reply' ELSE 'lesson_student_comment' END AND live.source_id=CASE r.scope WHEN 'teacher' THEN r.lesson_id ELSE json_array(r.lesson_id,r.student_id) END AND live.retired_at IS NULL AND (live.expires_at IS NULL OR live.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)))) AND r.asset_id=? AND ${allowExpired?'':"f.media_retired_at IS NULL AND "+liveMediaUsageSql('f.id')+' AND '}(b.teacher_id=? OR (m.user_id IS NOT NULL AND b.student_data IS NOT NULL))
      AND ((r.scope='student' AND f.owner_id=r.student_id)
        OR (r.scope IN ('teacher','reply') AND f.owner_id=b.teacher_id))
  `).bind(user.id,allowExpired?1:0,id,user.id).all()).results||[];
  for(const row of candidates){
    if(row.teacher_id===user.id)return row;
    try{
      const access=await authorizeLessonReader(db,user.id,row.class_id,row.lesson_id);
      const privateThread=access.assignment||access.commentsPrivate||Boolean(row.comments_private);
      if(row.scope==='teacher'||!privateThread||row.student_id===user.id)return row;
    }catch(error){if(error?.status!==403)throw error;}
  }
  return null;
}

export async function uploadRichTextAttachment(req,env,user,id){
  if(req.method!=='PUT')return error('Unsupported attachment action.',405);
  if(!env.VIDEOS)return error('R2 storage is unavailable.',503);
  if(!isAttachmentId(id))return error('Invalid attachment ID.',400);
  // An old tab must not accidentally upload an earlier account's local file.
  if(req.headers.get('X-Attachment-Owner')!==String(user.id))return error('Account changed.',403);
  let name;
  try{name=decodeURIComponent(req.headers.get('X-Attachment-Name')||'');}catch{return error('Invalid attachment name.',400);}
  if(!name||name.length>255||/[\x00-\x1f\x7f]/.test(name))return error('Invalid attachment name.',400);
  const size=Number(req.headers.get('X-Attachment-Size'));
  if(!Number.isSafeInteger(size)||size<1||size>ATTACHMENT_MAX_BYTES)return error('Attachment must be between 1 byte and 50 MB.',413);
  const policy=attachmentNameFailure(name,size);
  if(policy)return json({error:policy.message,code:policy.code},policy.status);
  const suppliedLength=req.headers.get('Content-Length');
  if(suppliedLength!==null&&Number(suppliedLength)!==size)return error('Attachment length does not match.',400);
  let verified;
  try {verified=await readVerifiedAttachment(req.body,size,ATTACHMENT_MAX_BYTES);}
  catch(e){if(e instanceof TypeError)return error('Attachment length does not match.',400);throw e;}
  const {blob,digest,digestAlg}=verified;
  const bytesPolicy=await attachmentBytesFailure(name,size,blobPictureReader(blob));
  if(bytesPolicy)return json({error:bytesPolicy.message,code:bytesPolicy.code},bytesPolicy.status);
  // Reserve identity only after all bytes have been hashed. Same-ID retries
  // must match the original verified content, filename and account exactly.
  const proposedKey='objects/'+crypto.randomUUID(),now=Date.now();
  await run(env,'INSERT INTO attachment_upload_generations(id,owner_id,filename,size,digest,object_key,created_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING',id,user.id,name,size,digest,proposedKey,now);
  const reserved=await first(env,'SELECT * FROM attachment_upload_generations WHERE id=? AND owner_id=?',id,user.id);
  if(!reserved||reserved.filename!==name||reserved.size!==size||reserved.digest!==digest)
    return error('Attachment identity is already reserved.',409);
  const completed=()=>first(env,"SELECT f.id FROM rich_text_attachments f JOIN media_objects o ON o.id=f.media_object_id AND o.state='ready' WHERE f.id=? AND f.owner_id=? AND f.ready=1 AND o.digest_alg=? AND o.digest=? AND o.size=?",id,user.id,digestAlg,digest,size);
  if(reserved.fenced_at!==null || (reserved.released_at===null && reserved.expires_at<=Date.now()))return error('Attachment upload expired. Save a new copy from your local source.',409);
  if(reserved.completed_at!==null)
    return await completed()?json({id,ready:true}):error('Attachment no longer available.',404);
  const key=reserved.object_key;
  // Immutable conditional PUT permits retry after R2 success / D1 failure.
  let object=await env.VIDEOS.put(key,blob,{
    onlyIf:new Headers({'If-None-Match':'*'}),
    customMetadata:{attachmentId:id,digest}
  });
  if(!object)object=await env.VIDEOS.head(key);
  if(!object||object.key!==key||object.size!==size||
    object.customMetadata?.attachmentId!==id||object.customMetadata?.digest!==digest)
    return error('Attachment could not be verified.',503);
  const authority={
    sql:"EXISTS(SELECT 1 FROM attachment_upload_generations WHERE id=? AND owner_id=? AND object_key=? AND digest=? AND size=? AND completed_at IS NULL AND fenced_at IS NULL AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))",
    args:[id,user.id,key,digest,size]
  };
  const generation={id:key.slice('objects/'.length),key,digestAlg,digest,size,now:Date.now()};
  await env.DB.batch(canonicalResolutionStatements(env.DB,generation,{
    authority,
    attach:({stmt,canonical,guard})=>[stmt(
      "INSERT INTO rich_text_attachments(id,owner_id,media_object_id,filename,size,created_at,ready) SELECT ?,?,("+canonical.sql+"),?,?,?,1 WHERE "+guard.sql+" AND EXISTS("+canonical.sql+")",
      id,user.id,...canonical.args,name,size,now,...guard.args,...canonical.args)],
    attached:canonical=>({sql:"EXISTS(SELECT 1 FROM rich_text_attachments WHERE id=? AND owner_id=? AND ready=1 AND media_object_id=("+canonical.sql+"))",args:[id,user.id,...canonical.args]}),
    finish:({stmt,guard})=>[stmt("UPDATE attachment_upload_generations SET completed_at=? WHERE id=? AND "+guard.sql,Date.now(),id,...guard.args)]
  }));
  return await completed()?json({id,ready:true}):error('Attachment could not be finalized.',503);
}
async function unavailable(env,id){
  const row=await first(env,'SELECT ready FROM rich_text_attachments WHERE id=?',id);
  return row?.ready?error('This attachment is unavailable to this account.',403):
    error('Attachment is not yet synchronized.',409);
}
export async function attachmentPermission(req,env,user,id){
  if(req.method!=='GET')return error('Unsupported attachment action.',405);
  if(!isAttachmentId(id))return error('Invalid attachment ID.',400);
  const row=await authorizedAttachment(env,user,id,{allowExpired:true});
  if(!row)return unavailable(env,id);
  const version=new URL(req.url).searchParams.get('version');
  let grant=null;
  if(version===id)try{grant=await issueOfflineMediaGrant(env.DB,{accountId:String(user.id),assetId:id,version:id});}
  catch(e){console.error('Attachment offline grant unavailable:',e);}
  return json({allowed:true,asset_id:id,download_available:!!(row.usage_live && row.object_key && await env.VIDEOS?.head(row.object_key)),digestAlg:row.digestAlg,digest:row.digest,size:row.size,mime:'application/octet-stream',...(grant?{grant}:{})});
}
export async function serveRichTextAttachment(req,env,user,id){
  if(!['GET','HEAD'].includes(req.method))return error('Unsupported attachment action.',405);
  if(!env.VIDEOS)return error('R2 storage is unavailable.',503);
  if(!isAttachmentId(id))return error('Invalid attachment ID.',400);
  const row=await authorizedAttachment(env,user,id);
  if(!row)return unavailable(env,id);
  const object=req.method==='HEAD'?await env.VIDEOS.head(row.object_key):await env.VIDEOS.get(row.object_key);
  if(!object)return error('Attachment no longer available.',404);
  const name=encodeURIComponent(row.filename).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
  return new Response(req.method==='HEAD'?null:object.body,{headers:{
    'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+name,
    'Content-Length':String(object.size),'Cache-Control':'private, no-store',
    'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"
  }});
}

 // Canonical reuse must not bypass the direct PUT rules. Read a bounded
 // prefix, and at most 10 MiB for a PNG's animation chunk inspection.
export async function canonicalAttachmentFailure(env,item,objectKey){
  const named=attachmentNameFailure(item.filename,item.size);
  if(named)return named;
  const prefixObject=await env.VIDEOS.get(objectKey,{range:{offset:0,length:Math.min(32,item.size)}});
  if(!prefixObject)throw Error('Canonical attachment bytes unavailable.');
  const prefix=new Uint8Array(await new Response(prefixObject.body).arrayBuffer());
  let pngBlob;
  const read=async(offset,length)=>{
    if(offset+length<=prefix.length)return prefix.slice(offset,offset+length);
    if(!pngBlob){
      if(item.size>IMAGE_MAX_BYTES)throw Error('Unexpected attachment inspection range.');
      const object=await env.VIDEOS.get(objectKey);
      if(!object||object.size!==item.size)throw Error('Canonical attachment bytes unavailable.');
      pngBlob=await new Response(object.body).blob();
    }
    return blobPictureReader(pngBlob)(offset,length);
  };
  return attachmentBytesFailure(item.filename,item.size,read);
}
