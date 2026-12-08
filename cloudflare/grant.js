const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});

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

// Read-only context for the future class-level CRM grant workflow.
// Account identity always comes from the existing server-authenticated session.
export async function handleGrant(req,db,user){
 if(!user)return json({error:'Sign in to open the grant application.'},401);
 if(req.method!=='GET')return json({error:'Grant application submission is not available yet.'},405);
 const classId=new URL(req.url).searchParams.get('class_id');
 if(!classId||classId.length>200)return json({error:'Open the grant page from a published class you own.'},400);
 const course=await db.prepare('SELECT class_id,student_data FROM class_blobs WHERE class_id=? AND teacher_id=? AND student_data IS NOT NULL AND marked_for_deletion=0').bind(classId,user.id).first();
 if(!course)return json({error:'Published class unavailable.'},404);
 const className=await readBlobTitle(course.student_data);
 return json({account_id:user.id,class_id:course.class_id,class_name:className});
}
