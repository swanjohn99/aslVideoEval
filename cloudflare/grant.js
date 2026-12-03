const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});

// Read-only context for the future class-level CRM grant workflow.
// Account identity always comes from the existing server-authenticated session.
const ownedClass=async(db,user,id)=>id?db.prepare('SELECT id,name FROM classes WHERE id=? AND owner_id=? AND deleted_at IS NULL').bind(id,user.id).first():null;
const classId=value=>typeof value==='string'&&value.trim()&&value.length<=200?value.trim():null;
export async function handleGrant(req,db,user){
 if(!user)return json({error:'Sign in to open the grant application.'},401);
 if(req.method!=='GET')return json({error:'Grant application submission is not available yet.'},405);
 const classId=new URL(req.url).searchParams.get('class_id');
 if(!classId||classId.length>200)return json({error:'Open the grant page from a published class you own.'},400);
 const course=await db.prepare("SELECT id,name FROM classes WHERE id=? AND owner_id=? AND publication_state='published' AND deleted_at IS NULL").bind(classId,user.id).first();
 if(!course)return json({error:'Published class unavailable.'},404);
 return json({account_id:user.id,class_id:course.id,class_name:course.name});
}
