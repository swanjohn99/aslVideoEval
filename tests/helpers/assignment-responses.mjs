import {lifecycleMiniflareFixture} from './lifecycle-miniflare.mjs';
import {handleLms} from '../../cloudflare/lms.js';
export async function responseFixture(t,assignmentSettings={}){
 const app=await lifecycleMiniflareFixture({sharedContent:true});t.after(()=>app.close());const db=app.db;
 const run=(q,...a)=>db.prepare(q).bind(...a).run();
 for(const id of ['teacher','student','newcomer','other'])await run('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)',id,id+'@example.test',id,'s','h',1,1);
 await run("INSERT INTO classes(id,name,owner_id,created_at,starts_at,ends_at,schedule_timezone,submission_deadline_time,submission_settings_configured) VALUES('c','Class','teacher',1,1,?,'UTC','17:00',1)",Date.now()+864000000);
 await run("INSERT INTO units(id,class_id,title,position) VALUES('u','c','Unit',0)");
 for(const id of ['student','newcomer'])await run('INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,1)',id,'c',id+'@example.test',id);
 const env={DB:db},teacher={id:'teacher'},student={id:'student'},newcomer={id:'newcomer'};
 const send=async(method,path,body,actor=student)=>{const response=await handleLms(new Request('https://test.example'+path,{method,...(body?{body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}:{})}),env,actor,path);const result=await response.json();if(!response.ok)throw Object.assign(new Error(result.error?.message||result.error),{status:response.status});return result;};
 const assignment=await send('POST','/api/assignments',{unit_id:'u',client_creation_id:'original',content:{title:'Writing',description:[{type:'text',text:'Original instructions'}],asset_id:null,assignment:{text_response_required:true,video_response_required:false,...assignmentSettings}}},teacher);
 await send('POST','/api/assignments/'+assignment.id+'/release',{expected_timing_revision:0},teacher);
 const path='/api/student/assignments/'+assignment.id+'/written-response';
 const save=(text,revision=0,extra={})=>send('PUT',path,{text,expected_draft_revision:revision,content_revision_id:assignment.content_revision_id,client_request_id:crypto.randomUUID(),...extra});
 return {app,db,run,env,teacher,student,newcomer,send,assignment,path,save};
}
