import {sharedContentEnvironment} from './shared-content.js';
import {ATTACHMENT_MAX_BYTES,isAttachmentId} from '../web/rich-text-attachment.js';
import {issueOfflineMediaGrant} from './offline-media-grants.js';

const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
const error=(message,status)=>json({error:message},status);
const first=(env,sql,...values)=>env.DB.prepare(sql).bind(...values).first();
const run=(env,sql,...values)=>env.DB.prepare(sql).bind(...values).run();
const contains=(column)=>"EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid("+column+") THEN "+column+" ELSE '[]' END) j WHERE j.type='object' AND json_extract(j.value,'$.type')='attachment' AND json_extract(j.value,'$.id')=f.id)";

// The author can access their own drafts. A learner can only download an
// attachment referenced by currently released class content owned by its uploader.
// A copied/guessed ID from a different account grants no access.
export async function authorizedAttachment(env,user,id){
  env=await sharedContentEnvironment(env,user);
  if(!isAttachmentId(id))return null;
  const now=Date.now();
  if(env.contentLifecycle){
    const historical=await first(env,`SELECT f.* FROM rich_text_attachments f WHERE f.id=? AND f.ready=1 AND EXISTS(
      SELECT 1 FROM assignment_frozen_submissions s JOIN assignment_submission_revisions r ON r.id=s.submission_revision_id
      JOIN authored_revisions d ON d.id=r.content_revision_id JOIN rich_text_documents doc ON doc.id=d.rich_text_document_id
      JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id
      JOIN class_memberships m ON m.class_id=c.id WHERE s.student_id=? AND m.user_id=? AND c.owner_id=f.owner_id AND ${contains('doc.content_json')})`,id,user.id,user.id);
    if(historical)return historical;
  }
  const legacy=await first(env,"SELECT f.* FROM rich_text_attachments f WHERE f.id=? AND f.ready=1 AND (f.owner_id=? OR "+
    "EXISTS(SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id "+
    "JOIN class_memberships m ON m.class_id=c.id WHERE c.owner_id=f.owner_id AND m.user_id=? AND a.archived_at IS NULL "+
    "AND a.release_at IS NOT NULL AND MAX(a.release_at,COALESCE(u.starts_at,0),COALESCE(c.starts_at,0))<=? AND "+contains('a.description_json')+") OR "+
    "EXISTS(SELECT 1 FROM unit_lessons l JOIN units u ON u.id=l.unit_id JOIN classes c ON c.id=u.class_id "+
    "JOIN class_memberships m ON m.class_id=c.id LEFT JOIN teaching_library_entries t ON t.id=l.source_library_id AND t.owner_id=c.owner_id "+
    "WHERE c.owner_id=f.owner_id AND m.user_id=? AND l.hidden=0 AND l.archived_at IS NULL "+
    (env.contentLifecycle?"AND ? IS NOT NULL AND ":"AND MAX(COALESCE(c.starts_at,0),COALESCE(u.starts_at,0),COALESCE(l.starts_at,0))<=? AND ")+
    contains('COALESCE(l.description_override_json,t.description_json,l.base_description_json)')+"))",
    id,user.id,user.id,now,user.id,now);
  if(legacy)return legacy;
  try{
    return await first(env,`SELECT f.* FROM rich_text_attachments f
      WHERE f.id=? AND f.ready=1 AND EXISTS(
        SELECT 1 FROM class_blob_assets ba
        JOIN class_blob_memberships m ON m.class_id=ba.class_id
        JOIN class_blobs b ON b.class_id=ba.class_id
        WHERE ba.asset_id=f.id AND m.user_id=? AND b.teacher_id=f.owner_id
          AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
      )`,id,user.id);
  }catch(e){
    if(/no such table/i.test(String(e)))return null;
    throw e;
  }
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
  const suppliedLength=req.headers.get('Content-Length');
  if(suppliedLength!==null&&Number(suppliedLength)!==size)return error('Attachment length does not match.',400);
  const key='attachments/'+user.id+'/'+id.slice('attachment:'.length);
  await run(env,'INSERT OR IGNORE INTO rich_text_attachments(id,owner_id,object_key,filename,size,created_at,ready) VALUES(?,?,?,?,?,?,0)',id,user.id,key,name,size,Date.now());
  const row=await first(env,'SELECT * FROM rich_text_attachments WHERE id=? AND owner_id=?',id,user.id);
  if(!row||row.filename!==name||row.size!==size)return error('Attachment identity is already reserved.',409);
  if(row.ready&&await env.VIDEOS.head(row.object_key))return json({id,ready:true});
  // Bound actual bytes independently of the caller's declared size. Store the
  // original file without interpreting it as HTML, image, audio or video.
  const reader=req.body?.getReader();
  if(!reader)return error('Attachment body is missing.',400);
  let bytes=0;const chunks=[];
  while(true){
    const {done,value}=await reader.read();if(done)break;
    bytes+=value.byteLength;
    if(bytes>size){await reader.cancel();return error('Attachment length does not match.',400);}
    chunks.push(value);
  }
  if(bytes!==size)return error('Attachment length does not match.',400);
  // Conditional create makes the ID immutable, including concurrent retries.
  await env.VIDEOS.put(key,new Blob(chunks),{
    onlyIf:new Headers({'If-None-Match':'*'}),
    httpMetadata:{contentType:'application/octet-stream'}
  });
  const object=await env.VIDEOS.head(key);
  if(!object||object.size!==size)return error('Attachment could not be verified.',503);
  await run(env,'UPDATE rich_text_attachments SET ready=1 WHERE id=? AND owner_id=?',id,user.id);
  return json({id,ready:true});
}
async function unavailable(env,id){
  const row=await first(env,'SELECT ready FROM rich_text_attachments WHERE id=?',id);
  return row?.ready?error('This attachment is unavailable to this account.',403):
    error('Attachment is not yet synchronized.',409);
}
export async function attachmentPermission(req,env,user,id){
  if(req.method!=='GET')return error('Unsupported attachment action.',405);
  if(!isAttachmentId(id))return error('Invalid attachment ID.',400);
  const row=await authorizedAttachment(env,user,id);
  if(!row)return unavailable(env,id);
  const version=new URL(req.url).searchParams.get('version');
  let grant=null;
  if(version===id)try{grant=await issueOfflineMediaGrant(env.DB,{accountId:String(user.id),assetId:id,version:id});}
  catch(e){console.error('Attachment offline grant unavailable:',e);}
  return json({allowed:true,asset_id:id,download_available:!!await env.VIDEOS?.head(row.object_key),...(grant?{grant}:{})});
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
