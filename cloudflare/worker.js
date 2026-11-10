import {handleLms, HttpError, scheduledCleanup, serveMedia} from './lms.js';

// Cloudflare D1 accounts and review metadata; private videos live in R2.
const routes = {'/':'/lms.html','/admin':'/lms.html','/teacher':'/lms.html','/login':'/lms.html','/setup':'/lms.html','/student':'/index.html','/studio':'/index.html','/quiz':'/quiz.html'};
const encoder = new TextEncoder();
const PBKDF2_ITERATIONS = 100000;
const hex = bytes => [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join('');
async function passwordHash(password,salt) {
  try {
    const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
    return hex(await crypto.subtle.deriveBits({name:'PBKDF2',salt:encoder.encode(salt),iterations:PBKDF2_ITERATIONS,hash:'SHA-256'},key,256));
  } catch (cause) {
    throw new PasswordHashError('Password hashing failed.',{cause});
  }
}
class PasswordHashError extends Error {}
const random=()=>crypto.randomUUID();
const json=(body,status=200,headers={})=>Response.json(body,{status,headers:{'Cache-Control':'no-store',...headers}});
const cookie=(token,maxAge)=>`still_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
function publicUser(u){return u&&{id:u.id,username:u.username,display_name:u.display_name,role:u.role,must_change_password:!!u.must_change_password};}
async function actorFor(req,db){
  const token=req.headers.get('Cookie')?.match(/(?:^|;\s*)still_session=([a-f0-9-]+)/)?.[1];
  if(!token)return null;
  const s=await db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?').bind(token,Date.now()).first();
  return s||null;
}
async function session(db,user){
  const token=random();
  await db.prepare('INSERT INTO sessions(id,user_id,expires_at) VALUES(?,?,?)').bind(token,user.id,Date.now()+7*86400000).run();
  return token;
}
async function handleApi(req,env,path){
  if(!env.DB)return json({error:'D1 binding DB is not configured. Apply migrations and bind a D1 database.'},503);
  const db=env.DB, method=req.method;
  try{
    const origin=req.headers.get('Origin');
    if(!['GET','HEAD'].includes(method)&&origin&&origin!==new URL(req.url).origin)return json({error:'Requests must come from this website.'},403);
    const user=await actorFor(req,db);
    if(path==='/api/auth/status'&&method==='GET'){
      const count=await db.prepare('SELECT COUNT(*) AS n FROM users').first();
      return json({setup_required:count.n===0,user:publicUser(user)});
    }
    if(path==='/api/auth/setup'&&method==='POST'){
      const b=await req.json(),username=String(b.username||'').trim(),name=String(b.display_name||'').trim(),password=String(b.password||'');
      if(!username||!name||password.length<10)return json({error:'Name, username and a password of at least 10 characters are required.'},400);
      const id=random(),salt=random(),hash=await passwordHash(password,salt),token=random(),expiresAt=Date.now()+7*86400000;
      // D1 batches are transactional. The changes() guards make the lock, user, and
      // session a single winner-takes-all operation during concurrent setup requests.
      const results=await db.batch([
        db.prepare('INSERT OR IGNORE INTO setup_lock(id) VALUES(1)'),
        db.prepare("INSERT INTO users(id,username,display_name,role,salt,password_hash,must_change_password) SELECT ?,?,?,?,?,?,0 WHERE changes()=1").bind(id,username,name,'admin',salt,hash),
        db.prepare('INSERT INTO sessions(id,user_id,expires_at) SELECT ?,?,? WHERE changes()=1').bind(token,id,expiresAt),
      ]);
      if(results[0].meta.changes!==1)return json({error:'Setup already completed.'},409);
      const u={id,username,display_name:name,role:'admin',must_change_password:0};
      return json({user:publicUser(u)},201,{'Set-Cookie':cookie(token,604800)});
    }
    if(path==='/api/auth/login'&&method==='POST'){
      const b=await req.json(),u=await db.prepare('SELECT * FROM users WHERE username=? COLLATE NOCASE').bind(String(b.username||'')).first();
      // Hash a dummy password when username is missing to reduce account enumeration timing.
      const hash=await passwordHash(String(b.password||''),u?.salt||'missing-user');
      if(!u||hash!==u.password_hash)return json({error:'Invalid username or password.'},401);
      return json({user:publicUser(u)},200,{'Set-Cookie':cookie(await session(db,u),604800)});
    }
    if(path==='/api/auth/logout'&&method==='POST'){
      const token=req.headers.get('Cookie')?.match(/(?:^|;\s*)still_session=([a-f0-9-]+)/)?.[1];
      if(token)await db.prepare('DELETE FROM sessions WHERE id=?').bind(token).run();
      return new Response(null,{status:204,headers:{'Set-Cookie':cookie('',0),'Cache-Control':'no-store'}});
    }
    if(!user)return json({error:'Sign in is required.'},401);
    if(path==='/api/auth/change-password'&&method==='POST'){
      const b=await req.json();
      if(String(b.password||'').length<10)return json({error:'Password must be at least 10 characters.'},400);
      if(await passwordHash(String(b.current_password||''),user.salt)!==user.password_hash)return json({error:'Current password is incorrect.'},403);
      const salt=random(),hash=await passwordHash(b.password,salt);
      await db.prepare('UPDATE users SET salt=?,password_hash=?,must_change_password=0 WHERE id=?').bind(salt,hash,user.id).run();
      return json({ok:true});
    }
    if(user.must_change_password)return json({error:'Change your temporary password first.'},403);
    if(path.startsWith('/media/'))return await serveMedia(req,env,user);
    if(path==='/api/lms/dashboard'&&method==='GET'&&user.role==='admin'){
      if(user.role==='admin'){
        const users=await db.prepare('SELECT id,username,display_name,role,must_change_password FROM users ORDER BY display_name').all();
        return json({user:publicUser(user),users:users.results,classes:[]});
      }
    }
    if(path==='/api/admin/users'&&method==='POST'){
      if(user.role!=='admin')return json({error:'Administrator required.'},403);
      const b=await req.json(),role=String(b.role||''),password=String(b.password||'');
      if(!['admin','teacher','student'].includes(role)||password.length<10||!String(b.username||'').trim()||!String(b.display_name||'').trim())return json({error:'Valid role, name, username and password of at least 10 characters required.'},400);
      const id=random(),salt=random(),hash=await passwordHash(password,salt);
      await db.prepare('INSERT INTO users(id,username,display_name,role,salt,password_hash,must_change_password) VALUES(?,?,?,?,?,?,1)').bind(id,b.username.trim(),b.display_name.trim(),role,salt,hash).run();
      return json({id},201);
    }
    if(path==='/api/admin/reset-password'&&method==='POST'){
      if(user.role!=='admin')return json({error:'Administrator required.'},403);
      const b=await req.json();
      if(String(b.password||'').length<10)return json({error:'Password must be at least 10 characters.'},400);
      const salt=random(),hash=await passwordHash(b.password,salt);
      const [r]=await db.batch([
        db.prepare('UPDATE users SET salt=?,password_hash=?,must_change_password=1 WHERE id=?').bind(salt,hash,b.user_id),
        db.prepare('DELETE FROM sessions WHERE user_id=?').bind(b.user_id),
      ]);
      return r.meta.changes?json({ok:true}):json({error:'User not found.'},404);
    }
    if(path==='/api/admin/roster'&&method==='POST'){
      if(user.role!=='admin')return json({error:'Administrator required.'},403);
      const b=await req.json(),password=String(b.temporary_password||'');
      if(password.length<10)return json({error:'Temporary password must be at least 10 characters.'},400);
      const lines=parseCSV(String(b.csv||''));
      if(lines.length>501)return json({error:'Import at most 500 accounts at a time.'},400);
      const headings=(lines.shift()||[]).map(value=>value.trim().toLowerCase()),created=[],errors=[];
      if(!['username','display_name','role'].every(key=>headings.includes(key)))return json({error:'CSV needs username, display_name, and role columns.'},400);
      for(const [index,line] of lines.entries()){
        if(line.every(value=>!value.trim()))continue;
        const row=Object.fromEntries(headings.map((key,column)=>[key,line[column]?.trim()||'']));
        if(!row.username||!row.display_name||!['student','teacher','admin'].includes(row.role||'student')){errors.push(`Row ${index+2}: invalid account.`);continue;}
        try{
          const rowPassword=String(row.password||password);
          if(rowPassword.length<10){errors.push({line:index+2,error:'Password must be at least 10 characters.'});continue;}
          const id=random(),salt=random(),hash=await passwordHash(rowPassword,salt);
          await db.prepare('INSERT INTO users(id,username,display_name,role,salt,password_hash,must_change_password) VALUES(?,?,?,?,?,?,1)').bind(id,row.username,row.display_name,row.role||'student',salt,hash).run();
          created.push({id,username:row.username});
        }catch(e){if(!String(e).includes('UNIQUE constraint'))throw e;errors.push(`Row ${index+2}: username already exists.`);}
      }
      return json({created,errors});
    }
    return await handleLms(req,env,user,path);
  }catch(e){
    if(e instanceof HttpError)return json({error:e.message},e.status);
    if(e instanceof SyntaxError)return json({error:'The request contains invalid JSON.'},400);
    if(String(e).includes('UNIQUE constraint'))return json({error:'Username already exists.'},409);
    if(e instanceof PasswordHashError){
      console.error('Password hashing failure',e);
      return json({error:'Password processing failed. Please try again.'},500);
    }
    if(/no such table|D1_ERROR.*table/i.test(String(e))){
      console.error('D1 schema failure',e);
      return json({error:'Database setup is incomplete. Apply the D1 migrations and try again.'},503);
    }
    console.error('API failure',e);
    return json({error:'Database request failed.'},500);
  }
}
export default {
  async fetch(request,env){
    const url=new URL(request.url);
    if(url.pathname.startsWith('/api/')||url.pathname.startsWith('/media/'))return handleApi(request,env,url.pathname);
    const path=routes[url.pathname.replace(/\/$/,'')||'/']||url.pathname;
    const assetUrl=new URL(request.url);assetUrl.pathname=path;
    return env.ASSETS.fetch(new Request(assetUrl,request));
  },
  async scheduled(_event,env,ctx){ctx.waitUntil(scheduledCleanup(env));}
};

function parseCSV(source){
  const result=[];let row=[],cell='',quoted=false;
  for(let index=0;index<source.length;index++){
    const char=source[index];
    if(char==='"'){if(quoted&&source[index+1]==='"'){cell+='"';index++;}else quoted=!quoted;}
    else if(char===','&&!quoted){row.push(cell);cell='';}
    else if((char==='\n'||char==='\r')&&!quoted){row.push(cell);result.push(row);row=[];cell='';if(char==='\r'&&source[index+1]==='\n')index++;}
    else cell+=char;
  }
  if(quoted)throw new HttpError('The CSV contains an unclosed quote.');
  if(cell||row.length){row.push(cell);result.push(row);}
  return result;
}
