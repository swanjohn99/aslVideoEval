// The invitation code is a credential, not a class ID. Only this route reads it.
// Use the physical D1 binding: the normal student projection intentionally hides
// classes before membership. Never expose the physical class row to the client.
const respond=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}});
const error=(message,status)=>respond({error:message},status);
const first=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
const codePattern=/^[0-9a-f]{32}$/;
async function readBlobTitle(bytes){
  if(!bytes)return 'Class';
  try{
    const data=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
    const parsed=await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
    return String(parsed?.title||parsed?.name||'').trim()||'Class';
  }catch{
    return 'Class';
  }
}
async function lookup(db,code,user){
  const legacy=await first(db,`SELECT c.id,c.name,c.publication_state,c.owner_id,
    EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?) AS member,
    EXISTS(SELECT 1 FROM class_invitation_removals r WHERE r.class_id=c.id AND r.user_id=?) AS removed
    FROM class_invitations i JOIN classes c ON c.id=i.class_id
    WHERE i.code=? AND c.deleted_at IS NULL`,user.id,user.id,code);
  if(legacy)return {...legacy,source:'legacy'};
  const blob=await first(db,`SELECT b.class_id AS id,b.teacher_id AS owner_id,b.student_data,b.teacher_data,
    CASE WHEN b.student_data IS NOT NULL THEN 'published' ELSE 'draft' END AS publication_state,
    EXISTS(SELECT 1 FROM class_blob_memberships m WHERE m.class_id=b.class_id AND m.user_id=?) AS member,
    EXISTS(SELECT 1 FROM class_blob_invitation_removals r WHERE r.class_id=b.class_id AND r.user_id=?) AS removed
    FROM class_blob_invitations i JOIN class_blobs b ON b.class_id=i.class_id
    WHERE i.code=? AND b.marked_for_deletion=0`,user.id,user.id,code);
  if(!blob)return null;
  const name=await readBlobTitle(blob.student_data||blob.teacher_data);
  return {id:blob.id,name,publication_state:blob.publication_state,owner_id:blob.owner_id,member:blob.member,removed:blob.removed,source:'class_blobs'};
}
function state(row,user){
  if(!row)return 'unavailable';
  if(row.publication_state!=='published')return 'draft';
  if(row.owner_id===user.id)return 'owner';
  if(row.removed)return 'removed';
  if(row.member)return 'member';
  return 'enroll';
}
function projection(row,user){
  const status=state(row,user);
  if(status==='unavailable')return error('This class invitation is unavailable.',404);
  return respond({state:status,class_name:row.name,...(status==='member'?{class_id:row.id}:{})});
}
// Keep the publication, removal, account and maintenance predicates IN the
// membership write. D1 serializes this batch with Part 3's removal transaction.
// Pending email invitations may be linked, but never stolen from another user.
const eligibility=`c.deleted_at IS NULL AND c.publication_state='published'
  AND c.owner_id<>? AND NOT EXISTS(SELECT 1 FROM class_invitation_removals r WHERE r.class_id=c.id AND r.user_id=?)
  AND EXISTS(SELECT 1 FROM lifecycle_policy WHERE singleton=1 AND active_protocol=2 AND writes_available=1)
  AND NOT EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?)`;
const blobEligibility=`b.marked_for_deletion=0 AND b.student_data IS NOT NULL
  AND b.teacher_id<>? AND NOT EXISTS(SELECT 1 FROM class_blob_invitation_removals r WHERE r.class_id=b.class_id AND r.user_id=?)
  AND EXISTS(SELECT 1 FROM lifecycle_policy WHERE singleton=1 AND active_protocol=2 AND writes_available=1)
  AND NOT EXISTS(SELECT 1 FROM class_blob_memberships m WHERE m.class_id=b.class_id AND m.user_id=?)`;
export async function classInvitationRoute(req,env,user,path){
  const ownerMatch=/^\/api\/classes\/([^/]+)\/invitation$/.exec(path);
  if(ownerMatch){
    if(req.method!=='GET')return error('Method not allowed.',405);
    if(!user)return error('Sign in is required.',401);
    const db=env.lifecycleDB||env.contentSystemEnv?.rawContentDB||env.DB;
    const row=await first(db,`SELECT i.code FROM class_invitations i JOIN classes c ON c.id=i.class_id
      WHERE c.id=? AND c.owner_id=? AND c.deleted_at IS NULL`,decodeURIComponent(ownerMatch[1]),user.id);
    if(!row)return error('This class invitation is unavailable.',404);
    const url=new URL('/invite',req.url);
    url.searchParams.set('code',row.code);
    return respond({url:url.href});
  }
  const match=/^\/api\/class-invitations\/([^/]+)$/.exec(path);
  if(!match)return null;
  if(!['GET','POST'].includes(req.method))return error('Method not allowed.',405);
  const code=match[1];
  if(!codePattern.test(code))return error('This class invitation is unavailable.',404);
  if(!user)return error('Sign in is required.',401);
  const db=env.lifecycleDB||env.contentSystemEnv?.rawContentDB||env.DB;
  const read=()=>lookup(db,code,user);
  let row=await read();
  if(req.method==='GET')return projection(row,user);
  const policy=await first(db,'SELECT active_protocol,writes_available FROM lifecycle_policy WHERE singleton=1');
  if(Number(policy?.active_protocol)!==2||Number(policy?.writes_available)!==1)return error('Class enrollment is temporarily unavailable. Please try again later.',503);
  if(user.onboarding_pending)return error('Complete account setup before joining a class.',409);
  const before=state(row,user);
  if(before!=='enroll')return projection(row,user);
  const body=await req.json();
  if(body?.coupon!=='123')return error('That coupon code is not valid.',400);
  const email=String(user.email||'').trim().toLowerCase();
  if(!email)return error('Your account does not have an email address.',409);
  const eligibleArgs=[user.id,user.id,user.id];
  if(row.source==='class_blobs'){
    await db.prepare(`INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at)
      SELECT ?,b.class_id,?,?,? FROM class_blob_invitations i JOIN class_blobs b ON b.class_id=i.class_id
      WHERE i.code=? AND ${blobEligibility}
      AND NOT EXISTS(SELECT 1 FROM class_blob_memberships m WHERE m.class_id=b.class_id AND m.email=? COLLATE NOCASE)
      ON CONFLICT DO NOTHING`).bind(crypto.randomUUID(),email,user.id,Date.now(),code,...eligibleArgs,email).run();
  }else{
    const link=db.prepare(`UPDATE class_memberships SET user_id=?
      WHERE user_id IS NULL AND email=? COLLATE NOCASE
      AND class_id IN (SELECT c.id FROM class_invitations i JOIN classes c ON c.id=i.class_id
        WHERE i.code=? AND ${eligibility})`).bind(user.id,email,code,...eligibleArgs);
    const insert=db.prepare(`INSERT INTO class_memberships(id,class_id,email,user_id,created_at)
      SELECT ?,c.id,?,?,? FROM class_invitations i JOIN classes c ON c.id=i.class_id
      WHERE i.code=? AND ${eligibility}
      AND NOT EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.email=? COLLATE NOCASE)
      ON CONFLICT DO NOTHING`).bind(crypto.randomUUID(),email,user.id,Date.now(),code,...eligibleArgs,email);
    await db.batch([link,insert]);
  }
  row=await read();
  const after=state(row,user);
  if(after==='enroll'){
    const current=await first(db,'SELECT active_protocol,writes_available FROM lifecycle_policy WHERE singleton=1');
    if(Number(current?.active_protocol)!==2||Number(current?.writes_available)!==1)return error('Class enrollment is temporarily unavailable. Please try again later.',503);
    return error('Enrollment could not be completed. Contact your class creator or try again.',409);
  }
  return projection(row,user);
}
