import {deriveArchiveAccountKey,signArchiveManifest,verifyArchiveManifest,sealArchiveCompletion,verifyArchiveCompletion,MAX_ARCHIVE_MANIFEST_BYTES} from '../class-archive-signing.js';
import {loadClassArchiveManifest,verifyArchiveFinalizeMedia} from '../class-archive.js';
import {
  loadTeacherClassRevisions,loadTeacherSyncRevisions,loadTeacherClass,saveTeacherClass,deleteTeacherClass,
  loadEnrolledStudentClassRevisions,loadEnrolledStudentClass,loadEnrolledStudentAssets,loadTeacherPublishedAssets,
  loadTeacherClassInvitation,loadTeacherClassMembers,removeTeacherClassMembers,restoreTeacherClassMembers,
  loadTeacherAssignmentAccess,mutateTeacherAssignmentAccess,
  loadTeacherAssignmentAccommodations,saveTeacherAssignmentAccommodation,
  loadTeacherClassAssignmentActivity,loadTeacherWorkspaceActivity
} from '../class-blobs.js';
import {loadTeacherLibraryRevisions,loadTeacherLibraryEntry,saveTeacherLibraryEntry,deleteTeacherLibraryEntry} from '../library-blobs.js';
import {LIBRARY_TYPES} from '../../shared/classes-data/library-model.js';
import {
  markAssignmentStarted,loadStudentResponseRevisions,loadStudentResponseSyncRevision,loadStudentResponse,saveStudentResponse,
  loadStudentAssignmentAttempts,startStudentAssignmentAttempt,
  loadTeacherAssignmentResponses,loadTeacherStudentResponse,saveTeacherFeedback,refreshLibrary2Feedback,
  loadLessonCommentRevisions,loadLessonComments,saveStudentLessonComments,
  saveTeacherLessonComments,saveTeacherLessonReplies,setLessonCommentPrivacy,setStudentThreadReview
} from '../response-comment-blobs.js';
import {loadStudentPreferences,loadStudentPreferencesRevision,saveStudentPreferences} from '../student-preferences.js';
import {submissionDefaults} from '../submission-defaults.js';
import {MAX_PART_SIZE,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';

const PREFIX='/api/classes-data';
const CLASS_LIMIT=MAX_PART_SIZE;
const STUDENT_ASSETS_LIMIT=65_536;
const reply=(value,status=200,extraHeaders={})=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store',...extraHeaders}});
const error=(code,message,status)=>reply({error:{code,message}},status);
const escapeHtml=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const publicClassesUser=user=>({
  id:user.id,
  email:user.email,
  display_name:user.display_name,
  studio_view:user.studio_view,
  onboarding_pending:Boolean(user.onboarding_pending),
  ...submissionDefaults(user)
});
// The deployment's canonical HTTPS origin is authoritative for both environments.
export const isClassesHost=(req,env)=>{
  if(typeof env.APP_ORIGIN!=='string'||!env.APP_ORIGIN)return false;
  try{
    const configured=new URL(env.APP_ORIGIN);
    return configured.protocol==='https:'&&(configured.origin===env.APP_ORIGIN||configured.origin+'/'===env.APP_ORIGIN)&&new URL(req.url).origin===configured.origin;
  }catch{return false;}
};

export async function classesPage(req,env,resolveActor){
  if(!isClassesHost(req,env))return error('NOT_FOUND','Not found',404);
  if(!['GET','HEAD'].includes(req.method))return error('METHOD_NOT_ALLOWED','Method not allowed',405);
  if(!env.DB)return error('RETRYABLE','Database unavailable.',503);
  const url=new URL(req.url);
  const user=typeof resolveActor==='function'?await resolveActor(req,env.DB):null;
  if(!user)return Response.redirect(new URL('/login?next='+encodeURIComponent('/classes'+url.search),url.origin),302);
  if(user.onboarding_pending)return Response.redirect(new URL('/welcome',url.origin),302);
  const response=await env.ASSETS.fetch(new Request(new URL('/classes.html',req.url),req));
  const headers=new Headers(response.headers);headers.set('Cache-Control','private, no-store');
  // Embed the authenticated account identity in the shell so IndexedDB and the
  // shared account header hydrate before any workspace API request.
  if(req.method==='GET'&&response.ok){
    const html=(await response.text())
      .replace('name="classes-account" content=""',()=>'name="classes-account" content="'+escapeHtml(user.id)+'"')
      .replace('name="classes-user" content=""',()=>'name="classes-user" content="'+escapeHtml(JSON.stringify(publicClassesUser(user)))+'"');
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

import {loadParticipation} from '../assignment-sync.js';

function parseClassSaveHeaders(req){
  const sync_length=parseByteLengthHeader(req,'X-Sync-Ops-Byte-Length',{min:0,max:90000,optional:true});
  const rawActive=req.headers.get('X-Class-Active');
  if(rawActive!=='0'&&rawActive!=='1'){
    throw Object.assign(new Error('Invalid X-Class-Active header'),{status:400});
  }
  const teacher_length=parseByteLengthHeader(req,'X-Teacher-Byte-Length',{min:1,max:CLASS_LIMIT});
  const student_length=parseByteLengthHeader(req,'X-Student-Byte-Length',{min:0,max:CLASS_LIMIT});
  const assets_length=parseByteLengthHeader(req,'X-Student-Assets-Byte-Length',{min:0,max:STUDENT_ASSETS_LIMIT,optional:true});
  const student_asset_signature=req.headers.get('X-Student-Assets-Signature');
  if(student_asset_signature!==null&&!/^[0-9a-f]{64}$/.test(student_asset_signature)){
    throw Object.assign(new Error('Invalid student asset signature'),{status:400});
  }
  return {active:Number(rawActive),teacher_length,student_length,assets_length,sync_length,student_asset_signature};
}

const hasGzipHeader=bytes=>bytes.byteLength>=3&&bytes[0]===31&&bytes[1]===139&&bytes[2]===8;

async function readClassBlobs(req,teacherLength,studentLength,assetsLength=0,syncLength=0){
  if(!req.body)throw Object.assign(new Error('Missing request body'),{status:400});
  const totalLength=teacherLength+studentLength+assetsLength+syncLength;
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
      const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(teacherLength+studentLength,totalLength-syncLength)));
      if(!Array.isArray(parsed)||parsed.length>1000||parsed.some(id=>typeof id!=='string'||!id||id.length>128)){
        throw new Error('Invalid student asset IDs');
      }
      student_asset_ids=parsed;
    }catch{
      throw Object.assign(new Error('Invalid student asset ID list'),{status:400});
    }
  }
  let sync_ops=null;
  if(syncLength){
    try{
      sync_ops=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(totalLength-syncLength)));
      if(!Array.isArray(sync_ops)||!sync_ops.length)throw Error();
    }catch{throw Object.assign(Error('Invalid synchronization operations.'),{status:400});}
  }
  return {teacher_data,student_data,student_asset_ids,sync_ops};
}

function decodeClassId(segment){
  let id;
  try{id=decodeURIComponent(segment);}catch{return null;}
  if(!id||id.length>128||id.includes('/'))return null;
  return id;
}

function studioPollSeconds(env){
  const raw=env?.STUDIO_POLL_SECONDS;
  if(raw===undefined||raw===null||String(raw).trim()==='')return 30;
  const n=Number(raw);
  if(!Number.isFinite(n))return 30;
  if(n<=0)return 0;
  return Math.max(10,Math.min(3600,Math.floor(n)));
}

async function computeSyncEtag(payload){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(payload)));
  const hex=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  return `"${hex}"`;
}

function etagMatches(header,etag){
  if(!header||!etag)return false;
  const normalized=tag=>tag.trim().replace(/^W\//i,'');
  const target=normalized(etag);
  return header.split(',').some(part=>{
    const candidate=normalized(part);
    return candidate==='*'||candidate===target;
  });
}

function validateLibraryWriteHeaders(req,owner){
  if(req.headers.get('Content-Type')!=='application/octet-stream')return {err:error('INVALID_DOCUMENT','Expected binary gzip data',415)};
  const {base_revision,save_id}=parseRevisionHeaders(req,{minBase:0});
  const expectedAccount=req.headers.get('X-Expected-Account');
  if(expectedAccount!==null&&expectedAccount!==String(owner)){
    return {err:error('ACCOUNT_CHANGED','Sign back in to the original account to sync this Library copy.',401)};
  }
  const library_type=req.headers.get('X-Library-Type');
  if(!LIBRARY_TYPES.includes(library_type)){
    return {err:error('INVALID_DOCUMENT','Invalid X-Library-Type header',400)};
  }
  return {base_revision,save_id,library_type};
}

export async function handleClasses(req,env,user,path){
  if(!isClassesHost(req,env))return error('NOT_FOUND','Not found',404);
  if(!env.DB||env.CLASSES_DATA_ENABLED!=='1')return error('RETRYABLE','Classes data is not enabled.',503);
  if(!user?.id)return error('UNAUTHENTICATED','Sign in is required.',401);
  if(user.onboarding_pending)return error('FORBIDDEN','Complete account setup first.',403);
  const owner=user.id;
  const route=path.slice(PREFIX.length);
  if(route==='/status'&&req.method==='GET')return reply({account_id:owner,user:publicClassesUser(user),writes_available:true,initialized:true});

  if(route==='/studio/sync'){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const params=new URL(req.url).searchParams;
    const role=params.get('role');
    if(role!=='student'&&role!=='teacher'){
      return error('INVALID_REQUEST','role must be student or teacher.',400);
    }
    const classId=params.get('class_id');
    const itemId=params.get('item_id');
    if((classId&&!itemId)||(!classId&&itemId)){
      return error('INVALID_REQUEST','class_id and item_id must both be provided.',400);
    }
    const forcePrivate=params.get('private')==='1';
    const activeParam=params.get('active');
    const active=activeParam==='1'?1:activeParam==='0'?0:null;
    const readCommentManifest=classId&&itemId
      ? loadLessonCommentRevisions(env.DB,owner,itemId,classId,{forcePrivate})
          .then(meta=>({accessible:true,...meta}))
          .catch(e=>([401,403,404].includes(e?.status)?{accessible:false,status:e.status}:Promise.reject(e)))
      : Promise.resolve(null);
    try{
      let payload;
      if(role==='student'){
        const [classes,responsesSyncRevision,comments]=await Promise.all([
          loadEnrolledStudentClassRevisions(env.DB,owner,{includeAssetRevisions:true}),
          loadStudentResponseSyncRevision(env.DB,owner),
          readCommentManifest
        ]);
        payload={
          role:'student',
          classes:classes.map(c=>({
            class_id:c.class_id,
            active:c.active,
            revision:c.revision,
            assignment_access_revision:c.assignment_access_revision,
            assets_revision:c.assets_revision,
            updated_at:c.updated_at??null
          })),
          own_assets_revision:classes.own_assets_revision,
          responses_sync_revision:responsesSyncRevision,
          ...(comments?{comments}:{})
        };
      }else{
        // Capture teacher sync counters BEFORE reading class rows to preserve snapshot ordering.
        const syncRevs=await loadTeacherSyncRevisions(env.DB,owner);
        const [classes,comments]=await Promise.all([
          loadTeacherClassRevisions(env.DB,owner,{active}),
          readCommentManifest
        ]);
        payload={
          role:'teacher',
          classes:classes.map(c=>({
            class_id:c.class_id,
            active:c.active,
            revision:c.revision,
            student_revision:c.student_revision,
            updated_at:c.updated_at??null,
            member_count:c.member_count,
            activity:c.activity,
            assignment_access:c.assignment_access
          })),
          assets_revision:syncRevs.assets_revision,
          inactive_classes_revision:syncRevs.inactive_classes_revision,
          library_revision:syncRevs.library_revision,
          ...(comments?{comments}:{})
        };
      }
      const pollInterval=studioPollSeconds(env);
      const etag=await computeSyncEtag(payload);
      const headers={
        'Cache-Control':'private, no-store',
        'ETag':etag,
        'X-Poll-Interval':String(pollInterval)
      };
      if(etagMatches(req.headers.get('If-None-Match'),etag)){
        return new Response(null,{status:304,headers});
      }
      return reply({...payload,poll_interval:pollInterval},200,{'ETag':etag,'X-Poll-Interval':String(pollInterval)});
    }catch(e){
      if(e?.status===400)return error(e.code||'INVALID_REQUEST',e.message,400);
      console.error('Classes studio sync failed',e);
      return error('RETRYABLE','Studio sync failed.',503);
    }
  }

  if(route==='/teacher/classes/revisions'){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    try{
      const params=new URL(req.url).searchParams;
      const publishedOnly=params.get('published')==='1';
      const activeParam=params.get('active');
      const active=activeParam==='1'?1:activeParam==='0'?0:null;
      // Capture the counter BEFORE reading the class rows. Never acknowledge
      // a revision newer than the metadata snapshot used by the client.
      const syncRevs=await loadTeacherSyncRevisions(env.DB,owner);
      const classes=await loadTeacherClassRevisions(env.DB,owner,{publishedOnly,active});
      return reply({
        classes:classes.map(c=>({
          class_id:c.class_id,
          active:c.active,
          revision:c.revision,
          student_revision:c.student_revision,
          updated_at:c.updated_at,
          member_count:c.member_count,
          activity:c.activity,
          assignment_access:c.assignment_access
        })),
        assets_revision:syncRevs.assets_revision,
        inactive_classes_revision:syncRevs.inactive_classes_revision,
        library_revision:syncRevs.library_revision
      });
    }catch(e){
      console.error('Classes class revision check failed',e);
      return error('RETRYABLE','Class revision check failed.',503);
    }
  }

  if(route==='/teacher/assets'){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    try{
      const knownRaw=new URL(req.url).searchParams.get('known_revision');
      const knownRevision=knownRaw!==null&&/^\d+$/.test(knownRaw)?Number(knownRaw):null;
      const {assets_revision}=await loadTeacherSyncRevisions(env.DB,owner);
      if(knownRevision!==null&&knownRevision===assets_revision){
        return reply({assets_revision,unchanged:true});
      }
      const assets=await loadTeacherPublishedAssets(env.DB,owner);
      return reply({assets_revision,unchanged:false,assets});
    }catch(e){
      console.error('Classes teacher assets load failed',e);
      return error('RETRYABLE','Teacher asset metadata request failed.',503);
    }
  }

  if(route==='/teacher/activity'){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    try{
      const params=new URL(req.url).searchParams;
      const classId=params.get('class_id');
      if(classId){
        const activity=await loadTeacherClassAssignmentActivity(env.DB,owner,classId);
        if(!activity)return error('NOT_FOUND','Class not found.',404);
        return reply(activity);
      }
      const activeOnly=params.get('active')==='1';
      const publishedOnly=params.get('published')==='1';
      const classes=await loadTeacherWorkspaceActivity(env.DB,owner,{activeOnly,publishedOnly});
      return reply({classes});
    }catch(e){
      console.error('Classes teacher assignment activity load failed',e);
      return error('RETRYABLE','Assignment activity request failed.',503);
    }
  }

  if(route==='/student/classes/revisions'){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    try{
      const includeAssetRevisions=new URL(req.url).searchParams.get('asset_revisions')==='1';
      const classes=await loadEnrolledStudentClassRevisions(env.DB,owner,{includeAssetRevisions});
      return reply({classes,...(includeAssetRevisions?{own_assets_revision:classes.own_assets_revision}:{})});
    }catch(e){
      console.error('Classes student revision check failed',e);
      return error('RETRYABLE','Student class revision check failed.',503);
    }
  }

  if(route==='/student/assets'){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    try{
      const includeAssetRevisions=new URL(req.url).searchParams.get('asset_revisions')==='1';
      const result=await loadEnrolledStudentAssets(env.DB,owner,{includeAssetRevisions});
      return reply(includeAssetRevisions?result:{assets:result});
    }catch(e){
      console.error('Classes student assets load failed',e);
      return error('RETRYABLE','Student asset metadata request failed.',503);
    }
  }

  if(route==='/student/preferences'){
    if(req.method==='GET'){
      try{
        const metaOnly=new URL(req.url).searchParams.get('meta')==='1';
        const data=metaOnly
          ? await loadStudentPreferencesRevision(env.DB,owner)
          : await loadStudentPreferences(env.DB,owner);
        return reply(data);
      }catch(e){
        if(e?.status)return error(e.code||'INVALID_REQUEST',e.message,e.status);
        console.error('Classes student preferences load failed',e);
        return error('RETRYABLE','Student preferences request failed.',503);
      }
    }
    if(req.method==='PUT'){
      let body;
      try{body=await req.json();}
      catch{return error('INVALID_REQUEST','Invalid JSON body.',400);}
      const base_revision=Number.isSafeInteger(body?.base_revision)
        ? body.base_revision
        : req.headers.get('X-Base-Revision')!==null&&/^\d+$/.test(req.headers.get('X-Base-Revision'))
          ? Number(req.headers.get('X-Base-Revision'))
          : NaN;
      const save_id=typeof body?.save_id==='string'&&body.save_id
        ? body.save_id
        : req.headers.get('X-Save-Id')||'';
      try{
        const saved=await saveStudentPreferences(env.DB,owner,{
          base_revision,
          save_id,
          preferences:body?.preferences
        });
        return reply(saved);
      }catch(e){
        if(e?.status===409){
          return reply({error:{code:e.code||'PREFERENCES_CHANGED',message:e.message},revision:e.revision??0},409);
        }
        if(e?.status)return error(e.code||'INVALID_REQUEST',e.message,e.status);
        console.error('Classes student preferences save failed',e);
        return error('RETRYABLE','Student preferences save failed.',503);
      }
    }
    return error('METHOD_NOT_ALLOWED','Method not allowed',405);
  }

  // The deployment flag controls teacher content only, never personal-work exports.
  if(route==='/student/archives/policy'){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    return reply({teacher_content_enabled:env.CLASS_ARCHIVE_EXPORT_ENABLED==='1'});
  }

  // Original owners can verify old archives even when teacher-content exports are disabled.
  // Neither endpoint checks enrollment or reads archived class content from D1.
  if(route==='/student/archives/key'||route==='/student/archives/verify'||route==='/student/archives/finalize'){
    const keyRoute=route.endsWith('/key');
    if(req.method!==(keyRoute?'GET':'POST'))return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    try{
      if(keyRoute)return reply({account_id:owner,key:await deriveArchiveAccountKey(env.CLASS_ARCHIVE_SECRET,owner)});
      const raw=await readBounded(req.body,MAX_ARCHIVE_MANIFEST_BYTES);
      const signature=req.headers.get('X-Archive-Signature');
      const mediaDigest=req.headers.get('X-Archive-Media-Digest');
      const manifest=await verifyArchiveManifest(env.CLASS_ARCHIVE_SECRET,owner,new TextDecoder('utf-8',{fatal:true}).decode(raw),signature);
      if(route.endsWith('/finalize')){
        if(manifest.includes_instructional_content&&env.CLASS_ARCHIVE_EXPORT_ENABLED!=='1')return error('INSTRUCTION_EXPORT_DISABLED','Teacher instructional content export is disabled. Start a personal-work export instead.',403);
        const db=env.DB.withSession?.('first-primary')??env.DB;
        const latest=await db.prepare(`SELECT b.teacher_revision,m.assignment_access_revision FROM class_blob_memberships m
          JOIN class_blobs b ON b.class_id=m.class_id
          WHERE m.user_id=? AND b.class_id=? AND b.student_data IS NOT NULL AND b.marked_for_deletion=0`)
          .bind(owner,manifest.course.id).first();
        if(!latest)return error('NOT_FOUND','Published class not found.',404);
        if(latest.teacher_revision!==manifest.class_revision||Number(latest.assignment_access_revision||0)!==Number(manifest.assignment_access_revision||0)){
          return error('ARCHIVE_CLASS_CHANGED','Class changed during export. Start again.',409);
        }
        const serverMediaDigest=await verifyArchiveFinalizeMedia({...env,DB:db},user,manifest.asset_ids,mediaDigest);
        return reply({completion:await sealArchiveCompletion(env.CLASS_ARCHIVE_SECRET,signature,serverMediaDigest),media_digest:serverMediaDigest});
      }
      await verifyArchiveCompletion(env.CLASS_ARCHIVE_SECRET,signature,req.headers.get('X-Archive-Completion'),mediaDigest);
      return reply({valid:true,account_id:owner});
    }catch(e){
      if(e?.code==='CHUNK_TOO_LARGE')return error('INVALID_ARCHIVE','Archive metadata is too large.',413);
      if(e?.status)return error(e.code||'INVALID_ARCHIVE',e.message,e.status);
      return error('INVALID_ARCHIVE','Could not verify archive.',400);
    }
  }

  // Personal-work acquisition is independent of the teacher-content rollout flag.
  const archiveMatch=/^\/student\/classes\/([^/]+)\/archive-manifest$/.exec(route);
  if(archiveMatch){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const classId=decodeClassId(archiveMatch[1]);
    if(!classId)return error('INVALID_REQUEST','Invalid class ID.',400);
    const include=new URL(req.url).searchParams.get('instructions');
    if(include!==null&&include!=='0'&&include!=='1')return error('INVALID_REQUEST','Invalid instructions option.',400);
    if(include==='1'&&env.CLASS_ARCHIVE_EXPORT_ENABLED!=='1')return error('INSTRUCTION_EXPORT_DISABLED','Teacher instructional content export is disabled. Uncheck instructional content to export your own work.',403);
    try{
      const manifest=await loadClassArchiveManifest(env.DB,owner,classId,{includeInstructions:include==='1'});
      return reply(await signArchiveManifest(env.CLASS_ARCHIVE_SECRET,manifest));
    }catch(e){
      if(e?.status)return error(e.code||'INVALID_REQUEST',e.message,e.status);
      console.error('Class archive manifest failed',e);
      return error('RETRYABLE','Could not prepare the class archive.',503);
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
          'X-Assignment-Access-Revision':String(result.assignment_access_revision??0),
          'X-Class-Active':String(result.active)
        }
      });
    }catch(e){
      console.error('Classes student class load failed',e);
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
      console.error('Classes invitation load failed',e);
      return error('RETRYABLE','Invitation request failed.',503);
    }
  }

  const restoreMembersMatch=/^\/teacher\/classes\/([^/]+)\/members\/restore$/.exec(route);
  if(restoreMembersMatch){
    const classId=decodeClassId(restoreMembersMatch[1]);
    if(!classId)return error('INVALID_DOCUMENT','Invalid class ID',400);
    if(req.method!=='POST')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    if(req.headers.get('Origin')!==new URL(req.url).origin){
      return error('FORBIDDEN','Same-origin requests required.',403);
    }
    let body;
    try{body=await req.json();}catch{return error('INVALID_DOCUMENT','Invalid JSON body',400);}
    if(!Array.isArray(body?.user_ids))return error('INVALID_DOCUMENT','user_ids must be an array',400);
    try{
      const result=await restoreTeacherClassMembers(env.DB,owner,classId,body.user_ids);
      if(!result)return error('NOT_FOUND','Class not found.',404);
      return reply({
        class_id:classId,
        restored:result.restored,
        editable:result.editable,
        members:result.members,
        removed_members:result.removed_members
      });
    }catch(e){
      if(e?.status)return error(e.code||'INVALID_REQUEST',e.message,e.status);
      console.error('Classes class member restore failed',e);
      return error('RETRYABLE','Student restore failed.',503);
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
        return reply({
          class_id:classId,
          editable:result.editable,
          members:result.members,
          removed_members:result.removed_members
        });
      }catch(e){
        console.error('Classes class members load failed',e);
        return error('RETRYABLE','Student list request failed.',503);
      }
    }
    if(req.method==='DELETE'){
      if(req.headers.get('Origin')!==new URL(req.url).origin){
        return error('FORBIDDEN','Same-origin requests required.',403);
      }
      let body;
      try{body=await req.json();}catch{return error('INVALID_DOCUMENT','Invalid JSON body',400);}
      const hasMembershipIds=Array.isArray(body?.membership_ids);
      const hasUserIds=Array.isArray(body?.user_ids);
      if(!hasMembershipIds&&!hasUserIds)return error('INVALID_DOCUMENT','membership_ids or user_ids must be an array',400);
      try{
        const result=await removeTeacherClassMembers(env.DB,owner,classId,{
          membership_ids:hasMembershipIds?body.membership_ids:[],
          user_ids:hasUserIds?body.user_ids:[]
        });
        if(!result)return error('NOT_FOUND','Class not found.',404);
        return reply({
          class_id:classId,
          removed:result.removed,
          editable:result.editable,
          members:result.members,
          removed_members:result.removed_members,
          assignment_access:result.assignment_access
        });
      }catch(e){
        if(e?.status)return error(e.code||'INVALID_REQUEST',e.message,e.status);
        console.error('Classes class member removal failed',e);
        return error('RETRYABLE','Student removal failed.',503);
      }
    }
    return error('METHOD_NOT_ALLOWED','Method not allowed',405);
  }

  const participation=/^\/teacher\/classes\/([^/]+)\/participation$/.exec(route);
  if(participation){
    if(req.method!=='POST')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const id=decodeClassId(participation[1]);
    if(!id)return error('INVALID_REQUEST','Invalid class.',400);
    try{return reply(await loadParticipation(env.DB,owner,id,(await readJsonBody(req))?.ids));}
    catch(e){return handleBlobError(e,'Student participation lookup failed');}
  }

  const assignmentRouteReply=await handleTeacherAssignmentRoutes(req,env,owner,route);
  if(assignmentRouteReply)return assignmentRouteReply;

  if(route==='/teacher/library/revisions'){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const typeParam=new URL(req.url).searchParams.get('type');
    if(typeParam!==null&&!LIBRARY_TYPES.includes(typeParam)){
      return error('INVALID_REQUEST','Invalid library type.',400);
    }
    try{
      return reply(await loadTeacherLibraryRevisions(env.DB,owner,{libraryType:typeParam}));
    }catch(e){
      console.error('Classes library revision check failed',e);
      return error('RETRYABLE','Library revision check failed.',503);
    }
  }

  const libraryMatch=/^\/teacher\/library\/([^/]+)$/.exec(route);
  if(libraryMatch){
    const entryId=decodeClassId(libraryMatch[1]);
    if(!entryId)return error('INVALID_DOCUMENT','Invalid library entry ID',400);
    if((req.method==='PUT'||req.method==='POST'||req.method==='DELETE')&&req.headers.get('Origin')!==new URL(req.url).origin){
      return error('FORBIDDEN','Same-origin requests required.',403);
    }
    try{
      if(req.method==='GET'){
        const result=await loadTeacherLibraryEntry(env.DB,owner,entryId);
        if(!result)return error('NOT_FOUND','Library entry not found.',404);
        return new Response(result.data,{
          headers:{
            'Cache-Control':'private, no-store',
            'Content-Type':'application/octet-stream',
            'X-Library-Type':result.library_type,
            'X-Library-Revision':String(result.revision)
          }
        });
      }
      if(req.method==='PUT'||req.method==='POST'){
        const headers=validateLibraryWriteHeaders(req,owner);
        if(headers.err)return headers.err;
        const {base_revision,save_id,library_type}=headers;
        if(!req.body)return error('INVALID_DOCUMENT','Missing request body',400);
        const bytes=await readBounded(req.body,CLASS_LIMIT);
        if(!bytes.byteLength||!hasGzipHeader(bytes)){
          return error('INVALID_DOCUMENT','Invalid gzip library body',400);
        }
        const receipt=await saveTeacherLibraryEntry(env.DB,owner,entryId,{
          library_type,
          base_revision,
          save_id,
          data:bytes
        });
        if(library_type==='response'&&entryId.startsWith('l2-')&&base_revision>0){
          await refreshLibrary2Feedback(env.DB,owner,entryId).catch(e=>console.warn('Library2 refresh deferred',e.name));
        }
        return reply(receipt);
      }
      if(req.method==='DELETE'){
        const {base_revision,save_id}=parseRevisionHeaders(req,{minBase:1});
        return reply(await deleteTeacherLibraryEntry(env.DB,owner,entryId,{base_revision,save_id}));
      }
      return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    }catch(e){
      if(e.code==='WORKSPACE_CHANGED')return error(e.code,e.message,409);
      if(e.code==='FORBIDDEN'||e.status===403)return error(e.code||'FORBIDDEN',e.message,403);
      if(e.code==='CHUNK_TOO_LARGE'||e.status===413)return error('INVALID_DOCUMENT','Library entry exceeds maximum compressed size',413);
      if(e.status===400||e.status===409||e.status===422)return error(e.code||'INVALID_DOCUMENT',e.message,e.status);
      console.error('Classes library request failed',e);
      return error('RETRYABLE','Library request failed.',503);
    }
  }

  const blobResponse=await handleResponseAndCommentRoutes(req,env,owner,route);
  if(blobResponse)return blobResponse;

  const teacherMatch=/^\/teacher\/classes\/([^/]+)$/.exec(route);
  if(!teacherMatch)return error('NOT_FOUND','Classes endpoint unavailable.',404);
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
      const {active,teacher_length,student_length,assets_length,sync_length,student_asset_signature}=parseClassSaveHeaders(req);
      const {teacher_data,student_data,student_asset_ids,sync_ops}=await readClassBlobs(req,teacher_length,student_length,assets_length,sync_length);
      const receipt=await saveTeacherClass(env.DB,owner,classId,{
        base_revision,
        save_id,
        active,
        teacher_data,
        student_data,
        student_asset_ids,sync_ops,
        student_asset_signature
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
    if(e.code==='WORKSPACE_CHANGED'||e.code==='SPLIT_CONFLICT')return error(e.code,e.message,409);
    if(e.code==='ASSIGNMENT_LOCKED'){
      return reply({error:{code:e.code,message:e.message,locked_assignment_ids:e.locked_assignment_ids||[]}},409);
    }
    if(e.code==='INVALID_SCHEDULE')return reply({error:{code:e.code,message:e.message,entity_ids:e.details?.entity_ids||[]}},422);
    if(e.status===400||e.status===413)return error('INVALID_DOCUMENT',e.message,e.status);
    console.error('Classes class request failed',e);
    return error('RETRYABLE','Class request failed.',503);
  }
}

async function readJsonBody(req){
  if(req.headers.get('Origin')&&req.headers.get('Origin')!==new URL(req.url).origin){
    throw Object.assign(new Error('Same-origin requests required.'),{code:'FORBIDDEN',status:403});
  }
  try{return await req.json();}
  catch{throw Object.assign(new Error('Invalid JSON body.'),{code:'INVALID_REQUEST',status:400});}
}

function handleBlobError(e,label){
  if(e?.code&&Number.isInteger(e?.status)){
    const extra={};
    if(e.student_revision!==undefined)extra.student_revision=e.student_revision;
    if(e.teacher_revision!==undefined)extra.teacher_revision=e.teacher_revision;
    if(e.revision!==undefined)extra.revision=e.revision;
    if(e.server_assignment_version!==undefined)extra.server_assignment_version=e.server_assignment_version;
    return reply({error:{code:e.code,message:e.message,...extra}},e.status);
  }
  console.error(label,e);
  return error('RETRYABLE','Request failed.',503);
}

async function handleTeacherAssignmentAccessRoute(req,env,owner,match){
  const classId=decodeClassId(match[1]);
  const assignmentId=decodeClassId(match[2]);
  if(!classId||!assignmentId)return error('INVALID_REQUEST','Invalid class or assignment ID.',400);
  if(req.method==='GET'){
    try{
      const result=await loadTeacherAssignmentAccess(env.DB,owner,classId,assignmentId);
      return result?reply(result):error('NOT_FOUND','Class not found.',404);
    }catch(e){
      if(e?.status)return error(e.code||'INVALID_REQUEST',e.message,e.status);
      console.error('Classes assignment access load failed',e);
      return error('RETRYABLE','Assignment student access load failed.',503);
    }
  }
  if(req.method==='PUT'){
    if(req.headers.get('Origin')!==new URL(req.url).origin){
      return error('FORBIDDEN','Same-origin requests required.',403);
    }
    let body;
    try{body=await req.json();}catch{return error('INVALID_REQUEST','Invalid JSON body.',400);}
    try{
      const result=await mutateTeacherAssignmentAccess(env.DB,owner,classId,assignmentId,body);
      return result?reply(result):error('NOT_FOUND','Class not found.',404);
    }catch(e){
      if(e?.status)return error(e.code||'INVALID_REQUEST',e.message,e.status);
      console.error('Classes assignment access update failed',e);
      return error('RETRYABLE','Assignment student access update failed.',503);
    }
  }
  return error('METHOD_NOT_ALLOWED','Method not allowed',405);
}

async function handleTeacherAccommodationListRoute(req,env,owner,match){
  const classId=decodeClassId(match[1]);
  const assignmentId=decodeClassId(match[2]);
  if(!classId||!assignmentId)return error('INVALID_REQUEST','Invalid class or assignment ID.',400);
  if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
  try{
    const result=await loadTeacherAssignmentAccommodations(env.DB,owner,classId,assignmentId);
    return result?reply(result):error('NOT_FOUND','Class not found.',404);
  }catch(e){
    if(e?.status)return error(e.code||'INVALID_REQUEST',e.message,e.status);
    console.error('Classes assignment accommodations load failed',e);
    return error('RETRYABLE','Assignment accommodations load failed.',503);
  }
}

async function handleTeacherAccommodationSaveRoute(req,env,owner,match){
  const classId=decodeClassId(match[1]);
  const assignmentId=decodeClassId(match[2]);
  const studentId=decodeClassId(match[3]);
  if(!classId||!assignmentId||!studentId)return error('INVALID_REQUEST','Invalid class, assignment, or student ID.',400);
  if(req.method!=='PUT')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
  if(req.headers.get('Origin')!==new URL(req.url).origin){
    return error('FORBIDDEN','Same-origin requests required.',403);
  }
  let body;
  try{body=await req.json();}catch{return error('INVALID_REQUEST','Invalid JSON body.',400);}
  try{
    const result=await saveTeacherAssignmentAccommodation(env.DB,owner,{classId,assignmentId,userId:studentId,body});
    return result?reply(result):error('NOT_FOUND','Class not found.',404);
  }catch(e){
    if(e?.status)return error(e.code||'INVALID_REQUEST',e.message,e.status);
    console.error('Classes assignment accommodation save failed',e);
    return error('RETRYABLE','Assignment accommodation save failed.',503);
  }
}

async function handleTeacherAssignmentRoutes(req,env,owner,route){
  const accessMatch=/^\/teacher\/classes\/([^/]+)\/assignments\/([^/]+)\/access$/.exec(route);
  if(accessMatch)return handleTeacherAssignmentAccessRoute(req,env,owner,accessMatch);
  const accommodationsMatch=/^\/teacher\/classes\/([^/]+)\/assignments\/([^/]+)\/accommodations$/.exec(route);
  if(accommodationsMatch)return handleTeacherAccommodationListRoute(req,env,owner,accommodationsMatch);
  const studentAccommodationMatch=/^\/teacher\/classes\/([^/]+)\/assignments\/([^/]+)\/accommodations\/([^/]+)$/.exec(route);
  if(studentAccommodationMatch)return handleTeacherAccommodationSaveRoute(req,env,owner,studentAccommodationMatch);
  return null;
}

async function handleStudentStartAndAttemptRoutes(req,env,userId,route){
  // Student "started working" signal
  const startMatch=/^\/student\/responses\/([^/]+)\/start$/.exec(route);
  if(startMatch){
    if(req.method!=='POST')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const assignmentId=decodeClassId(startMatch[1]);
    if(!assignmentId)return error('INVALID_REQUEST','Invalid assignment ID',400);
    try{
      const body=await readJsonBody(req);
      const row=await markAssignmentStarted(env.DB,userId,{
        assignment_id:assignmentId,
        class_id:body?.class_id,
        assignment_version:body?.assignment_version
      });
      return reply({response:row});
    }catch(e){return handleBlobError(e,'Student response start failed');}
  }

  // Student assignment recording attempts GET / POST (server-enforced limits & accommodations #379)
  const attemptsMatch=/^\/student\/assignments\/([^/]+)\/attempts$/.exec(route);
  if(attemptsMatch){
    const assignmentId=decodeClassId(attemptsMatch[1]);
    if(!assignmentId)return error('INVALID_REQUEST','Invalid assignment ID',400);
    try{
      if(req.method==='GET'){
        const classId=new URL(req.url).searchParams.get('class_id');
        if(!classId)return error('INVALID_REQUEST','class_id is required.',400);
        return reply(await loadStudentAssignmentAttempts(env.DB,userId,assignmentId,classId));
      }
      if(req.method==='POST'){
        const body=await readJsonBody(req);
        return reply(await startStudentAssignmentAttempt(env.DB,userId,assignmentId,{
          class_id:body?.class_id,
          assignment_version:body?.assignment_version
        }),201);
      }
      return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    }catch(e){return handleBlobError(e,'Student assignment attempt failed');}
  }
  return null;
}

async function handleResponseAndCommentRoutes(req,env,userId,route){
  const url=new URL(req.url);

  // Student response revision list (zero BLOB reads)
  if(route==='/student/responses/revisions'){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    try{
      const classId=url.searchParams.get('class_id')||null;
      // Class-scoped and legacy callers keep the existing response shape.
      // The full-sync client opts in, including on its first request.
      const known=url.searchParams.get('known_revision');
      if(!classId&&known!==null&&/^(?:-1|\d+)$/.test(known)){
        const sync_revision=await loadStudentResponseSyncRevision(env.DB,userId);
        if(Number(known)===sync_revision)return reply({sync_revision,unchanged:true});
        const responses=await loadStudentResponseRevisions(env.DB,userId);
        return reply({sync_revision,unchanged:false,responses});
      }
      const responses=await loadStudentResponseRevisions(env.DB,userId,{class_id:classId});
      return reply({responses});
    }catch(e){return handleBlobError(e,'Student response revisions failed');}
  }

  // Student "started working" signal
  const startOrAttemptReply=await handleStudentStartAndAttemptRoutes(req,env,userId,route);
  if(startOrAttemptReply)return startOrAttemptReply;

  // Student single-assignment response GET / POST (written, video, or quiz checkpoint)
  const studentRespMatch=/^\/student\/responses\/([^/]+)$/.exec(route);
  if(studentRespMatch){
    const assignmentId=decodeClassId(studentRespMatch[1]);
    if(!assignmentId)return error('INVALID_REQUEST','Invalid assignment ID',400);
    try{
      if(req.method==='GET'){
        const response=await loadStudentResponse(env.DB,userId,assignmentId);
        return reply({response});
      }
      if(req.method==='POST'){
        const body=await readJsonBody(req);
        const receipt=await saveStudentResponse(env.DB,userId,assignmentId,{
          class_id:body?.class_id,
          assignment_version:body?.assignment_version,
          expected_student_revision:body?.expected_student_revision,
          client_request_id:body?.client_request_id,
          patch:body?.patch
        });
        return reply(receipt);
      }
      return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    }catch(e){return handleBlobError(e,'Student response route failed');}
  }

  // Teacher response list for an assignment (zero BLOB reads)
  const teacherRespListMatch=/^\/teacher\/responses\/([^/]+)$/.exec(route);
  if(teacherRespListMatch){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const assignmentId=decodeClassId(teacherRespListMatch[1]);
    const classId=url.searchParams.get('class_id');
    if(!assignmentId||!classId)return error('INVALID_REQUEST','assignment_id and class_id are required',400);
    try{
      const responses=await loadTeacherAssignmentResponses(env.DB,userId,assignmentId,classId);
      return reply({responses});
    }catch(e){return handleBlobError(e,'Teacher response list failed');}
  }

  // Teacher read student response + draft/published feedback
  const teacherRespItemMatch=/^\/teacher\/responses\/([^/]+)\/([^/]+)$/.exec(route);
  if(teacherRespItemMatch){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const assignmentId=decodeClassId(teacherRespItemMatch[1]);
    const studentId=decodeClassId(teacherRespItemMatch[2]);
    if(!assignmentId||!studentId)return error('INVALID_REQUEST','Invalid assignment or student ID',400);
    try{
      const response=await loadTeacherStudentResponse(env.DB,userId,assignmentId,studentId);
      if(!response)return error('NOT_FOUND','Student response not found.',404);
      return reply({response});
    }catch(e){return handleBlobError(e,'Teacher student response load failed');}
  }

  // Teacher save/publish feedback (sole writer of teacher_feedback_data & published_feedback_data)
  const teacherFeedbackMatch=/^\/teacher\/responses\/([^/]+)\/([^/]+)\/feedback$/.exec(route);
  if(teacherFeedbackMatch){
    if(req.method!=='POST')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const assignmentId=decodeClassId(teacherFeedbackMatch[1]);
    const studentId=decodeClassId(teacherFeedbackMatch[2]);
    if(!assignmentId||!studentId)return error('INVALID_REQUEST','Invalid assignment or student ID',400);
    try{
      const body=await readJsonBody(req);
      const receipt=await saveTeacherFeedback(env.DB,userId,assignmentId,studentId,{
        expected_teacher_revision:body?.expected_teacher_revision,
        client_request_id:body?.client_request_id,
        teacher_feedback:body?.teacher_feedback??null,
        publish:Boolean(body?.publish),
        publish_all:Boolean(body?.publish_all),
        publish_ids:Array.isArray(body?.publish_ids)?body.publish_ids:null
      });
      return reply(receipt);
    }catch(e){return handleBlobError(e,'Teacher feedback save failed');}
  }

  // Lesson comments: metadata revisions (zero BLOB reads)
  const lessonRevMatch=/^\/lessons\/([^/]+)\/comments\/revisions$/.exec(route);
  if(lessonRevMatch){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const lessonId=decodeClassId(lessonRevMatch[1]);
    const classId=url.searchParams.get('class_id');
    const forcePrivate=url.searchParams.get('private')==='1';
    if(!lessonId||!classId)return error('INVALID_REQUEST','lesson_id and class_id are required',400);
    try{
      return reply(await loadLessonCommentRevisions(env.DB,userId,lessonId,classId,{forcePrivate}));
    }catch(e){return handleBlobError(e,'Lesson comment revisions failed');}
  }

  // Lesson comments: read all authorized blobs for a lesson or assignment thread
  const lessonGetMatch=/^\/lessons\/([^/]+)\/comments$/.exec(route);
  if(lessonGetMatch){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const lessonId=decodeClassId(lessonGetMatch[1]);
    const classId=url.searchParams.get('class_id');
    const forcePrivate=url.searchParams.get('private')==='1';
    if(!lessonId||!classId)return error('INVALID_REQUEST','lesson_id and class_id are required',400);
    try{
      const studentIds=url.searchParams.has('student_ids')?(url.searchParams.get('student_ids')||'').split(',').filter(Boolean):null;
      return reply(await loadLessonComments(env.DB,userId,lessonId,classId,{forcePrivate,studentIds,includeTeacher:url.searchParams.get('teacher')!=='0'}));
    }catch(e){return handleBlobError(e,'Lesson comments load failed');}
  }

  // Lesson comments: student sole-writer save
  const studentCommentMatch=/^\/lessons\/([^/]+)\/student-comments$/.exec(route);
  if(studentCommentMatch){
    if(req.method!=='POST')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const lessonId=decodeClassId(studentCommentMatch[1]);
    if(!lessonId)return error('INVALID_REQUEST','Invalid lesson ID',400);
    try{
      const body=await readJsonBody(req);
      return reply(await saveStudentLessonComments(env.DB,userId,lessonId,{
        class_id:body?.class_id,
        expected_student_revision:body?.expected_student_revision,
        client_request_id:body?.client_request_id,
        comments:body?.comments
      }));
    }catch(e){return handleBlobError(e,'Student lesson comments save failed');}
  }

  // Lesson comments: teacher broadcast sole-writer save
  const teacherCommentMatch=/^\/lessons\/([^/]+)\/teacher-comments$/.exec(route);
  if(teacherCommentMatch){
    if(req.method!=='POST')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const lessonId=decodeClassId(teacherCommentMatch[1]);
    if(!lessonId)return error('INVALID_REQUEST','Invalid lesson ID',400);
    try{
      const body=await readJsonBody(req);
      return reply(await saveTeacherLessonComments(env.DB,userId,lessonId,{
        class_id:body?.class_id,
        expected_revision:body?.expected_revision,
        client_request_id:body?.client_request_id,
        comments:body?.comments,
        comments_private:body?.comments_private
      }));
    }catch(e){return handleBlobError(e,'Teacher lesson comments save failed');}
  }

  // Lesson comments: teacher attached replies to a specific student's comments
  const teacherRepliesMatch=/^\/lessons\/([^/]+)\/student-comments\/([^/]+)\/replies$/.exec(route);
  if(teacherRepliesMatch){
    if(req.method!=='POST')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const lessonId=decodeClassId(teacherRepliesMatch[1]);
    const studentId=decodeClassId(teacherRepliesMatch[2]);
    if(!lessonId||!studentId)return error('INVALID_REQUEST','Invalid lesson or student ID',400);
    try{
      const body=await readJsonBody(req);
      return reply(await saveTeacherLessonReplies(env.DB,userId,lessonId,studentId,{
        class_id:body?.class_id,
        expected_teacher_revision:body?.expected_teacher_revision,
        client_request_id:body?.client_request_id,
        replies:body?.replies
      }));
    }catch(e){return handleBlobError(e,'Teacher lesson replies save failed');}
  }

  // Explicit teacher-owned review status; independent of comments and replies.
  const threadReviewMatch=/^\/lessons\/([^/]+)\/student-comments\/([^/]+)\/review$/.exec(route);
  if(threadReviewMatch){
    if(req.method!=='POST')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const lessonId=decodeClassId(threadReviewMatch[1]);
    const studentId=decodeClassId(threadReviewMatch[2]);
    if(!lessonId||!studentId)return error('INVALID_REQUEST','Invalid lesson or student ID',400);
    try{
      const body=await readJsonBody(req);
      return reply(await setStudentThreadReview(env.DB,userId,lessonId,studentId,{
        class_id:body?.class_id,expected_student_revision:body?.expected_student_revision,done:body?.done
      }));
    }catch(e){return handleBlobError(e,'Student thread review failed');}
  }

  // Lesson comments: toggle privacy without data migration
  const privacyMatch=/^\/lessons\/([^/]+)\/privacy$/.exec(route);
  if(privacyMatch){
    if(req.method!=='POST')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    const lessonId=decodeClassId(privacyMatch[1]);
    if(!lessonId)return error('INVALID_REQUEST','Invalid lesson ID',400);
    try{
      const body=await readJsonBody(req);
      return reply(await setLessonCommentPrivacy(env.DB,userId,lessonId,body?.class_id,body?.comments_private));
    }catch(e){return handleBlobError(e,'Lesson privacy update failed');}
  }

  return null;
}

