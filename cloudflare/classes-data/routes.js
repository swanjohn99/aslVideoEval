import {loadTeacherClassRevisions,loadTeacherClass,saveTeacherClass,deleteTeacherClass,loadEnrolledStudentClassRevisions,loadEnrolledStudentClass,loadEnrolledStudentAssets,loadTeacherPublishedAssets,loadTeacherClassInvitation,loadTeacherClassMembers,removeTeacherClassMembers} from '../class-blobs.js';
import {submissionDefaults} from '../submission-defaults.js';
import {MAX_PART_SIZE,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';

const ORIGIN='https://clipresponse-staging.michelle-boruah.workers.dev';
const PREFIX='/api/classes-data';
const CLASS_LIMIT=MAX_PART_SIZE;
const STUDENT_ASSETS_LIMIT=65_536;
const reply=(value,status=200,extraHeaders={})=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store',...extraHeaders}});
const error=(code,message,status)=>reply({error:{code,message}},status);
const escapeHtml=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const publicClasses2User=user=>({
  id:user.id,
  email:user.email,
  display_name:user.display_name,
  studio_view:user.studio_view,
  onboarding_pending:Boolean(user.onboarding_pending),
  ...submissionDefaults(user)
});
export const isClasses2Host=(req,env)=>new URL(req.url).origin===ORIGIN&&env.APP_ORIGIN===ORIGIN;

export async function classes2Page(req,env,resolveActor){
  if(!isClasses2Host(req,env))return error('NOT_FOUND','Not found',404);
  if(!['GET','HEAD'].includes(req.method))return error('METHOD_NOT_ALLOWED','Method not allowed',405);
  if(!env.DB)return error('RETRYABLE','Database unavailable.',503);
  const url=new URL(req.url);
  const user=typeof resolveActor==='function'?await resolveActor(req,env.DB):null;
  if(!user)return Response.redirect(new URL('/login?next='+encodeURIComponent('/classes2'+url.search),url.origin),302);
  if(user.onboarding_pending)return Response.redirect(new URL('/welcome',url.origin),302);
  const response=await env.ASSETS.fetch(new Request(new URL('/classes2.html',req.url),req));
  const headers=new Headers(response.headers);headers.set('Cache-Control','private, no-store');
  // Embed the authenticated account identity in the shell so IndexedDB and the
  // shared account header hydrate before any workspace API request.
  if(req.method==='GET'&&response.ok){
    const html=(await response.text())
      .replace('name="classes2-account" content=""',()=>'name="classes2-account" content="'+escapeHtml(user.id)+'"')
      .replace('name="classes2-user" content=""',()=>'name="classes2-user" content="'+escapeHtml(JSON.stringify(publicClasses2User(user)))+'"');
    for(const name of ['Content-Length','Content-Encoding','ETag','Last-Modified'])headers.delete(name);
    return new Response(html,{status:response.status,headers});
  }
  return new Response(response.body,{status:response.status,headers});
}

function parseRevisionHeaders(req,{minBase=0}={}){
  const raw=req.headers.get('X-Base-Revision'),save_id=req.headers.get('X-Save-Id');
  if(raw===null||!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw))||Number(raw)<minBase||Number(raw)>=Number.MAX_SAFE_INTEGER||
    !save_id||!/^[a-zA-Z0-9_-]{1,128}$/.test(save_id)){
    throw Object.assign(new Error('Invalid revision or save ID'),{status:400});
  }
  return {base_revision:Number(raw),save_id};
}

function parseByteLengthHeader(req,name,{min=0,max=CLASS_LIMIT,optional=false}={}){
  const raw=req.headers.get(name);
  if(raw===null){
    if(optional)return 0;
    throw Object.assign(new Error(`Invalid ${name} header`),{status:400});
  }
  if(!/^\d+$/.test(raw)){
    throw Object.assign(new Error(`Invalid ${name} header`),{status:400});
  }
  const value=Number(raw);
  if(!Number.isSafeInteger(value)||value<min){
    throw Object.assign(new Error(`Invalid ${name} header`),{status:400});
  }
  if(value>max){
    throw Object.assign(new Error('Class exceeds maximum compressed size'),{status:413});
  }
  return value;
}

function parseClassSaveHeaders(req){
  const rawActive=req.headers.get('X-Class-Active');
  if(rawActive!=='0'&&rawActive!=='1'){
    throw Object.assign(new Error('Invalid X-Class-Active header'),{status:400});
  }
  const teacher_length=parseByteLengthHeader(req,'X-Teacher-Byte-Length',{min:1,max:CLASS_LIMIT});
  const student_length=parseByteLengthHeader(req,'X-Student-Byte-Length',{min:0,max:CLASS_LIMIT});
  const assets_length=parseByteLengthHeader(req,'X-Student-Assets-Byte-Length',{min:0,max:STUDENT_ASSETS_LIMIT,optional:true});
  return {active:Number(rawActive),teacher_length,student_length,assets_length};
}

const hasGzipHeader=bytes=>bytes.byteLength>=3&&bytes[0]===31&&bytes[1]===139&&bytes[2]===8;

async function readClassBlobs(req,teacherLength,studentLength,assetsLength=0){
  if(!req.body)throw Object.assign(new Error('Missing request body'),{status:400});
  const totalLength=teacherLength+studentLength+assetsLength;
  let bytes;
  try{
    bytes=await readBounded(req.body,totalLength);
  }catch(e){
    if(e?.code==='CHUNK_TOO_LARGE')throw Object.assign(new Error('Request body exceeds declared byte lengths'),{status:400});
    throw Object.assign(new Error('Invalid request body'),{status:400});
  }
  if(bytes.byteLength!==totalLength){
    throw Object.assign(new Error('Request body length does not match declared byte lengths'),{status:400});
  }
  const teacher_data=bytes.subarray(0,teacherLength);
  if(!hasGzipHeader(teacher_data)){
    throw Object.assign(new Error('Invalid gzip teacher class body'),{status:400});
  }
  const student_data=studentLength>0?bytes.subarray(teacherLength,teacherLength+studentLength):null;
  if(student_data&&!hasGzipHeader(student_data)){
    throw Object.assign(new Error('Invalid gzip student class body'),{status:400});
  }
  let student_asset_ids=[];
  if(assetsLength>0){
    try{
      const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(teacherLength+studentLength)));
      if(!Array.isArray(parsed)||parsed.length>1000||parsed.some(id=>typeof id!=='string'||!id||id.length>128)){
        throw new Error('Invalid student asset IDs');
      }
      student_asset_ids=parsed;
    }catch{
      throw Object.assign(new Error('Invalid student asset ID list'),{status:400});
    }
  }
  return {teacher_data,student_data,student_asset_ids};
}

function decodeClassId(segment){
  let id;
  try{id=decodeURIComponent(segment);}catch{return null;}
  if(!id||id.length>128||id.includes('/'))return null;
  return id;
}

export async function handleClasses2(req,env,user,path){
  if(!isClasses2Host(req,env))return error('NOT_FOUND','Not found',404);
  if(!env.DB||env.CLASSES_DATA_ENABLED!=='1')return error('RETRYABLE','Classes2 staging is not enabled.',503);
  if(!user?.id)return error('UNAUTHENTICATED','Sign in is required.',401);
  if(user.onboarding_pending)return error('FORBIDDEN','Complete account setup first.',403);
  const owner=user.id;
  const route=path.slice(PREFIX.length);
  if(route==='/status'&&req.method==='GET')return reply({account_id:owner,user:publicClasses2User(user),writes_available:true,initialized:true});

  if(route==='/teacher/classes/revisions'){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    try{
      const publishedOnly=new URL(req.url).searchParams.get('published')==='1';
      const classes=await loadTeacherClassRevisions(env.DB,owner,{publishedOnly});
      return reply({
        classes:classes.map(c=>({
          class_id:c.class_id,
          active:c.active,
          revision:c.revision,
          student_revision:c.student_revision,
          updated_at:c.updated_at,
          member_count:c.member_count
        }))
      });
    }catch(e){
      console.error('Classes2 class revision check failed',e);
      return error('RETRYABLE','Class revision check failed.',503);
    }
  }

  if(route==='/teacher/assets'){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    try{
      const assets=await loadTeacherPublishedAssets(env.DB,owner);
      return reply({assets});
    }catch(e){
      console.error('Classes2 teacher assets load failed',e);
      return error('RETRYABLE','Teacher asset metadata request failed.',503);
    }
  }

  if(route==='/student/classes/revisions'){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    try{
      const classes=await loadEnrolledStudentClassRevisions(env.DB,owner);
      return reply({classes});
    }catch(e){
      console.error('Classes2 student revision check failed',e);
      return error('RETRYABLE','Student class revision check failed.',503);
    }
  }

  if(route==='/student/assets'){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    try{
      const assets=await loadEnrolledStudentAssets(env.DB,owner);
      return reply({assets});
    }catch(e){
      console.error('Classes2 student assets load failed',e);
      return error('RETRYABLE','Student asset metadata request failed.',503);
    }
  }

  const studentMatch=/^\/student\/classes\/([^/]+)$/.exec(route);
  if(studentMatch){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const classId=decodeClassId(studentMatch[1]);
    if(!classId)return error('INVALID_DOCUMENT','Invalid class ID',400);
    try{
      const result=await loadEnrolledStudentClass(env.DB,owner,classId);
      if(!result)return error('NOT_FOUND','Published class not found.',404);
      return new Response(result.data,{
        headers:{
          'Cache-Control':'private, no-store',
          'Content-Type':'application/octet-stream',
          'X-Student-Revision':String(result.revision),
          'X-Class-Active':String(result.active)
        }
      });
    }catch(e){
      console.error('Classes2 student class load failed',e);
      return error('RETRYABLE','Student class request failed.',503);
    }
  }

  const invitationMatch=/^\/teacher\/classes\/([^/]+)\/invitation$/.exec(route);
  if(invitationMatch){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const classId=decodeClassId(invitationMatch[1]);
    if(!classId)return error('INVALID_DOCUMENT','Invalid class ID',400);
    try{
      const code=await loadTeacherClassInvitation(env.DB,owner,classId);
      if(!code)return error('NOT_FOUND','This class invitation is unavailable.',404);
      // Derive the invitation URL from the incoming request origin rather than
      // hardcoding a worker hostname.
      const invitePath='/invite?'+new URLSearchParams({code});
      const inviteUrl=new URL(invitePath,req.url).href;
      return reply({url:inviteUrl,path:invitePath},200,{'Referrer-Policy':'no-referrer'});
    }catch(e){
      console.error('Classes2 invitation load failed',e);
      return error('RETRYABLE','Invitation request failed.',503);
    }
  }

  const membersMatch=/^\/teacher\/classes\/([^/]+)\/members$/.exec(route);
  if(membersMatch){
    const classId=decodeClassId(membersMatch[1]);
    if(!classId)return error('INVALID_DOCUMENT','Invalid class ID',400);
    if(req.method==='GET'){
      try{
        const result=await loadTeacherClassMembers(env.DB,owner,classId);
        if(!result)return error('NOT_FOUND','Class not found.',404);
        return reply({class_id:classId,members:result.members});
      }catch(e){
        console.error('Classes2 class members load failed',e);
        return error('RETRYABLE','Student list request failed.',503);
      }
    }
    if(req.method==='DELETE'){
      if(req.headers.get('Origin')!==new URL(req.url).origin){
        return error('FORBIDDEN','Same-origin requests required.',403);
      }
      let body;
      try{body=await req.json();}catch{return error('INVALID_DOCUMENT','Invalid JSON body',400);}
      if(!Array.isArray(body?.membership_ids))return error('INVALID_DOCUMENT','membership_ids must be an array',400);
      try{
        const result=await removeTeacherClassMembers(env.DB,owner,classId,body.membership_ids);
        if(!result)return error('NOT_FOUND','Class not found.',404);
        return reply({class_id:classId,removed:result.removed,members:result.members});
      }catch(e){
        console.error('Classes2 class member removal failed',e);
        return error('RETRYABLE','Student removal failed.',503);
      }
    }
    return error('METHOD_NOT_ALLOWED','Method not allowed',405);
  }

  const teacherMatch=/^\/teacher\/classes\/([^/]+)$/.exec(route);
  if(!teacherMatch)return error('NOT_FOUND','Classes2 endpoint unavailable.',404);
  const classId=decodeClassId(teacherMatch[1]);
  if(!classId)return error('INVALID_DOCUMENT','Invalid class ID',400);

  if((req.method==='POST'||req.method==='DELETE')&&req.headers.get('Origin')!==new URL(req.url).origin){
    return error('FORBIDDEN','Same-origin requests required.',403);
  }

  try{
    if(req.method==='GET'){
      const result=await loadTeacherClass(env.DB,owner,classId);
      if(!result)return error('NOT_FOUND','Class not found.',404);
      return new Response(result.data,{
        headers:{
          'Cache-Control':'private, no-store',
          'Content-Type':'application/octet-stream',
          'X-Class-Revision':String(result.revision),
          'X-Class-Active':String(result.active),
          'X-Student-Revision':String(result.student_revision)
        }
      });
    }

    if(req.method==='POST'){
      if(req.headers.get('Content-Type')!=='application/octet-stream')return error('INVALID_DOCUMENT','Expected binary gzip data',415);
      const {base_revision,save_id}=parseRevisionHeaders(req,{minBase:0});
      const {active,teacher_length,student_length,assets_length}=parseClassSaveHeaders(req);
      const {teacher_data,student_data,student_asset_ids}=await readClassBlobs(req,teacher_length,student_length,assets_length);
      const receipt=await saveTeacherClass(env.DB,owner,classId,{
        base_revision,
        save_id,
        active,
        teacher_data,
        student_data,
        student_asset_ids
      });
      return reply(receipt);
    }

    if(req.method==='DELETE'){
      const {base_revision,save_id}=parseRevisionHeaders(req,{minBase:1});
      const receipt=await deleteTeacherClass(env.DB,owner,classId,{base_revision,save_id});
      return reply(receipt);
    }

    return error('METHOD_NOT_ALLOWED','Method not allowed',405);
  }catch(e){
    if(e.code==='WORKSPACE_CHANGED')return error(e.code,e.message,409);
    if(e.status===400||e.status===413)return error('INVALID_DOCUMENT',e.message,e.status);
    console.error('Classes2 class request failed',e);
    return error('RETRYABLE','Class request failed.',503);
  }
}
