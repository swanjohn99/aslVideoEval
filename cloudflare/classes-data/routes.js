import {loadTeacherWorkspace,loadTeacherWorkspaceRevisions,saveTeacherWorkspace} from '../teacher-workspaces.js';
import {MAX_PART_SIZE,MAX_COMPRESSED_WORKSPACE_BYTES} from '../../shared/classes-data/workspace-binary-limits.js';

const ORIGIN='https://clipresponse-staging.michelle-boruah.workers.dev';
const PREFIX='/api/classes-data';
const PART_LIMIT=MAX_PART_SIZE, TOTAL_LIMIT=MAX_COMPRESSED_WORKSPACE_BYTES;
const reply=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
const error=(code,message,status)=>reply({error:{code,message}},status);
const publicOwner=env=>String(env.CLASSES_DATA_TEACHER_IDS||'').trim();
const escapeHtml=value=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const isClasses2Host=(req,env)=>new URL(req.url).origin===ORIGIN&&env.APP_ORIGIN===ORIGIN;
export async function classes2Page(req,env){
  if(!isClasses2Host(req,env))return error('NOT_FOUND','Not found',404);
  if(!['GET','HEAD'].includes(req.method))return error('METHOD_NOT_ALLOWED','Method not allowed',405);
  const response=await env.ASSETS.fetch(new Request(new URL('/classes2.html',req.url),req));
  const headers=new Headers(response.headers);headers.set('Cache-Control','private, no-store');
  // Embed the configured synthetic staging owner in the cacheable shell so
  // IndexedDB hydrates before any server request (no D1 read).
  if(req.method==='GET'&&response.ok){
    const owner=publicOwner(env);
    const value=owner&&!owner.includes(',')?escapeHtml(owner):'';
    const html=(await response.text()).replace('name="classes2-account" content=""',()=>'name="classes2-account" content="'+value+'"');
    for(const name of ['Content-Length','Content-Encoding','ETag','Last-Modified'])headers.delete(name);
    return new Response(html,{status:response.status,headers});
  }
  return new Response(response.body,{status:response.status,headers});
}
function parseActiveScope(req){
  const raw=new URL(req.url).searchParams.get('active');
  if(raw===null||raw==='1')return 1;
  if(raw==='0')return 0;
  throw Object.assign(new Error('Invalid workspace active scope'),{status:400});
}
async function readParts(req){
  const sizes=(req.headers.get('X-Workspace-Part-Sizes')||'').split(',').map(Number);
  if(!sizes.length||sizes.length>Math.ceil(TOTAL_LIMIT/PART_LIMIT)||sizes.some(n=>!Number.isSafeInteger(n)||n<1||n>PART_LIMIT))
    throw Object.assign(new Error('Invalid workspace part sizes'),{status:400});
  const total=sizes.reduce((a,b)=>a+b,0);
  if(total>TOTAL_LIMIT)throw Object.assign(new Error('Workspace too large'),{status:413});
  const bytes=new Uint8Array(total),reader=req.body?.getReader();
  if(!reader)throw Object.assign(new Error('Missing request body'),{status:400});
  let offset=0;
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;
      if(offset+value.byteLength>total){await reader.cancel();throw Object.assign(new Error('Workspace length mismatch'),{status:400});}
      bytes.set(value,offset);offset+=value.byteLength;
    }
  }finally{reader.releaseLock();}
  if(offset!==total||bytes[0]!==31||bytes[1]!==139||bytes[2]!==8)throw Object.assign(new Error('Invalid gzip workspace body'),{status:400});
  offset=0;return sizes.map(size=>{const part=bytes.slice(offset,offset+size);offset+=size;return part;});
}
export async function handleClasses2(req,env,user,path){
  if(!isClasses2Host(req,env))return error('NOT_FOUND','Not found',404);
  // Public synthetic staging only. Authentication must replace this fixed ID before production.
  const owner=publicOwner(env);
  if(!owner||owner.includes(',')||!env.DB||env.CLASSES_DATA_ENABLED!=='1')return error('RETRYABLE','Classes2 staging is not enabled.',503);
  const route=path.slice(PREFIX.length);
  if(route==='/status'&&req.method==='GET')return reply({account_id:owner,writes_available:true,initialized:true});
  if(route==='/teacher/workspace/revisions'){
    if(req.method!=='GET')return error('METHOD_NOT_ALLOWED','Method not allowed',405);
    try{
      const revisions=await loadTeacherWorkspaceRevisions(env.DB,owner);
      return reply({
        active:{revision:revisions.active.revision,updated_at:revisions.active.updated_at},
        inactive:{revision:revisions.inactive.revision,updated_at:revisions.inactive.updated_at}
      });
    }catch(e){
      console.error('Classes2 workspace revision check failed',e);
      return error('RETRYABLE','Workspace revision check failed.',503);
    }
  }
  if(route!=='/teacher/workspace')return error('NOT_FOUND','Classes2 endpoint unavailable.',404);
  if(req.method==='POST'&&req.headers.get('Origin')!==ORIGIN)return error('FORBIDDEN','Same-origin requests required.',403);
  try{
    const active=parseActiveScope(req);
    if(req.method==='GET'){
      const result=await loadTeacherWorkspace(env.DB,owner,active);
      const headers={'Cache-Control':'private, no-store','X-Workspace-Revision':String(result.revision),'X-Workspace-Active':String(active)};
      if(!result.parts.length)return new Response(null,{status:204,headers});
      return new Response(new Blob(result.parts),{headers:{...headers,'Content-Type':'application/octet-stream'}});
    }
    if(req.method==='POST'){
      if(req.headers.get('Content-Type')!=='application/octet-stream')return error('INVALID_DOCUMENT','Expected binary gzip data',415);
      const raw=req.headers.get('X-Base-Revision'),save_id=req.headers.get('X-Save-Id');
      if(raw===null||!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw))||Number(raw)>=Number.MAX_SAFE_INTEGER||!save_id||!/^[a-zA-Z0-9_-]{1,128}$/.test(save_id))return error('INVALID_DOCUMENT','Invalid revision or save ID',400);
      const parts=await readParts(req);
      return reply(await saveTeacherWorkspace(env.DB,owner,active,{base_revision:Number(raw),save_id,parts}));
    }
    return error('METHOD_NOT_ALLOWED','Method not allowed',405);
  }catch(e){
    if(e.code==='WORKSPACE_CHANGED')return error(e.code,e.message,409);
    if(e.status===400||e.status===413)return error('INVALID_DOCUMENT',e.message,e.status);
    console.error('Classes2 workspace request failed',e);return error('RETRYABLE','Workspace request failed.',503);
  }
}
