import {grantPlans} from '../web/grant-plans.js';
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
export async function handleGrant(req,db,user){
 if(!user)return json({error:'Sign in to submit your application.'},401);
 if(req.method==='GET'){
 const application=await db.prepare('SELECT plan_id,status,created_at FROM independent_educator_grants WHERE user_id=?').bind(user.id).first();
 return json({application});
 }
 if(req.method!=='POST')return json({error:'Method not allowed.'},405);
 if(req.headers.get('Origin')!==new URL(req.url).origin)return json({error:'Invalid origin.'},403);
 const raw=await req.text();
 if(raw.length>16000)return json({error:'Application is too long.'},413);
 const body=JSON.parse(raw);
 const clean=(v)=>typeof v==='string'?v.trim():'';
 const name=clean(body?.business_name),website=clean(body?.website),statement=clean(body?.statement);
 const plan=grantPlans.find(p=>p.id===body?.plan_id);
 if(!plan||!name||name.length>150||statement.length<30||statement.length>5000||website.length>500||body?.agree!==true)return json({error:'Complete all required fields and accept the eligibility terms.'},400);
 if(website){try{if(!['https:','http:'].includes(new URL(website).protocol))throw Error();}catch{return json({error:'Enter a valid website URL.'},400);}}
 const result=await db.prepare("INSERT INTO independent_educator_grants(user_id,business_name,website,statement,plan_id,monthly_price,student_limit,storage_gb,retention_days,created_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id) DO NOTHING").bind(user.id,name,website,statement,plan.id,plan.price,plan.students,plan.gb,plan.days,Date.now()).run();
 if(!result.meta.changes)return json({error:'An application already exists for this account.'},409);
 return json({application:{plan_id:plan.id,status:'pending'}},201);
}