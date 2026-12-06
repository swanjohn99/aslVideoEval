import * as C from '../../shared/classes-data/contracts.js';
import {decodeDocument} from '../../shared/classes-data/codec.js';
import {classRecords,materializeClass} from '../../shared/classes-data/model.js';
import {createClassesDataStorage} from './storage/index.js';
import {database} from './storage/database.js';
import {createTeacherSave,readCommittedSnapshot} from './save/index.js';
import {buildClassView} from './views/projection.js';
import {handleBinaryWorkspace,binaryHead,binaryHeadValue} from './workspace-binary.js';

const ORIGIN='https://clipresponse-staging.michelle-boruah.workers.dev';
const PREFIX='/api/classes-data';
const reply=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
const error=(code,message,status)=>reply({error:{code,message}},status);
export const isClasses2Host=(req,env)=>new URL(req.url).origin===ORIGIN && env.APP_ORIGIN===ORIGIN;
// TEMPORARY synthetic staging-only identity. No session/ownership check is
// performed here; ignore user and all client-supplied owner IDs. Restore
// authentication and ownership checks before allowing real teacher data.
const publicActor=env=>String(env.CLASSES_DATA_TEACHER_IDS||'').trim();
export async function classes2Page(req,env,actorFor){
  if(!isClasses2Host(req,env))return error('NOT_FOUND','Not found',404);
  if(!['GET','HEAD'].includes(req.method))return error('METHOD_NOT_ALLOWED','Method not allowed',405);
  const asset=new URL('/classes2.html',req.url);
  const response=await env.ASSETS.fetch(new Request(asset,req));
  const headers=new Headers(response.headers);headers.set('Cache-Control','private, no-store');
  return new Response(response.body,{status:response.status,headers});
}
async function body(req,limit=2_500_000){
  const reader=req.body?.getReader();if(!reader)C.fail('Request body required');
  const chunks=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit){await reader.cancel();C.fail('Request body too large','CHUNK_TOO_LARGE');}chunks.push(value);}}finally{reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const part of chunks){bytes.set(part,offset);offset+=part.length;}
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}
async function snapshot(storage,actor,root){
  const source=await readCommittedSnapshot(storage,actor,root);
  const classes=[],archive_catalog=[];let count=0;
  for await(const entry of source.classes){
    if(++count>500)C.fail('Preview class limit exceeded','CHUNK_TOO_LARGE');
    (entry.scope==='working'?classes:archive_catalog).push(await materializeClass(entry.records));
  }
  return {...source.metadata,classes,archive_catalog};
}
async function bootstrap(storage,d,actor){
  const existing=await d.one('SELECT revision FROM teacher_heads WHERE teacher_id=?',actor.id);
  if(existing)return storage.readHead(actor);
  const clock=await d.one('SELECT now,clock_revision AS revision FROM experiment_clock');
  const request={protocol_version:1,save_id:'classes2-bootstrap-v1',base_revision:0,reviewed_revision:null,root_descriptor:{doc_id:'bootstrap',kind:'manifest',raw_bytes:0,raw_sha256:await C.sha256(new Uint8Array()),generation_id:'bootstrap',pages:[]},actions:[],request_hash:'0'.repeat(64)};
  request.request_hash=await C.requestHash(request);
  const fences={revision:0,activity_epoch:0,policy_epoch:0,clock_revision:clock.revision};
  try{
    const id=await storage.stageCandidate(actor,request.save_id,{request,workspace:{schema_version:1,teacher_id:actor.id,revision:1,archive_catalog_revision:0},fences,classes:{async *[Symbol.asyncIterator](){}}});
    const info=await storage.readCandidate(actor,id);
    await storage.sealCandidate(actor,id,{fences,root_hash:info.root.raw_sha256,document_count:info.document_count});
    const receipt=await storage.commitPlan(actor,{save_id:request.save_id,request_hash:request.request_hash,candidate_id:id,expected_revision:0,reconciliations:[]});
    if(receipt.code && !await d.one('SELECT revision FROM teacher_heads WHERE teacher_id=?',actor.id))C.fail('Bootstrap conflict','STATE_CHANGED');
  }catch(e){if(!await d.one('SELECT revision FROM teacher_heads WHERE teacher_id=?',actor.id))throw e;}
  return storage.readHead(actor);
}
// The client supplies only descriptor metadata here. Actual compressed bytes are
// read through the authenticated teacher/save join, and exhaustively hash-verified.
export function stagedReader(d,actor,request,pages){
  if(!Array.isArray(pages)||pages.length>2000)C.fail('Invalid staged pages');
  const map=new Map();
  for(const entry of pages){C.validatePageReference(entry.ref);C.validateDescriptorPage(entry.page);
    if(map.has(entry.ref.page_id))C.fail('Duplicate staged page');map.set(entry.ref.page_id,entry.page);}
  return readCommittedSnapshot({
    async readPage(a,doc,ref){const p=map.get(ref.page_id);if(!p||p.doc_id!==doc)C.fail('Missing staged page');return p;},
    async readDocument(a,descriptor){
      return decodeDocument(descriptor,async ch=>{
        const row=await d.one("SELECT c.gzip FROM staging_chunks sc JOIN chunks c USING(teacher_id,chunk_id) JOIN save_staging s USING(teacher_id,save_id) WHERE sc.teacher_id=? AND sc.save_id=? AND sc.chunk_id=? AND s.state='staging' AND (s.request_hash IS NULL OR s.request_hash=?)",actor.id,request.save_id,ch.chunk_id,request.request_hash);
        if(!row)C.fail('Missing authorized staged chunk');return new Uint8Array(row.gzip);
      },{maxRawBytes:8_000_000,maxChunks:64});
    }
  },actor,request.root_descriptor);
}
export async function handleClasses2(req,env,user,path){
  if(!isClasses2Host(req,env))return error('NOT_FOUND','Not found',404);
  const owner=publicActor(env);
  if(!owner||owner.includes(','))return error('RETRYABLE','Single synthetic workspace required.',503);
  if(env.CLASSES_DATA_ENABLED!=='1'||!env.CLASSES_DATA_DB||env.CLASSES_DATA_DB===env.DB)return error('RETRYABLE','The isolated Classes2 database is not configured or enabled.',503);
  if(!['GET','HEAD'].includes(req.method)&&req.headers.get('Origin')!==ORIGIN)return error('FORBIDDEN','Same-origin requests required.',403);
  try{
    const d=database(env),storage=createClassesDataStorage(env),actor={id:owner,role:'teacher'};
    const state=await d.one('SELECT lifecycle_mode,writes_available FROM experiment_state WHERE singleton=1');
    if(!state)return error('RETRYABLE','Classes2 migration is missing.',503);
    const route=path.slice(PREFIX.length);
    const binaryEnabled=env.CLASSES_DATA_BINARY_ENABLED==='1'&&state.lifecycle_mode==='preview';
    if(route.startsWith('/workspace-v2/')){
      if(!binaryEnabled)return error('NOT_FOUND','Binary workspace path not enabled.',404);
      if(req.method==='POST'&&state.writes_available!==1)return error('RETRYABLE','Experiment writes disabled.',503);
      return await handleBinaryWorkspace(req,route,d,storage,actor);
    }
    if(route==='/status'&&req.method==='GET')return reply({account_id:owner,initialized:Boolean(await d.one('SELECT revision FROM teacher_heads WHERE teacher_id=?',actor.id)),writes_available:state.writes_available===1,lifecycle_mode:state.lifecycle_mode,binary_workspace:binaryEnabled});
    if(req.method==='POST'&&state.writes_available!==1)return error('RETRYABLE','Experiment writes disabled.',503);
    if(binaryEnabled&&req.method==='POST'&&(route==='/teacher/commit'||route.endsWith('/chunk'))){
      const current=await binaryHead(d,actor.id);
      if(current){
        const h=binaryHeadValue(current);
        return reply({error:{code:'WORKSPACE_CHANGED',message:'Reload to use the binary workspace protocol.',current_revision:h.revision,generation_id:h.generation_id}},409);
      }
    }
    if(route==='/bootstrap'&&req.method==='POST')return reply(await bootstrap(storage,d,actor));
    if(route==='/teacher/manifest'&&req.method==='GET')return reply(await storage.readHead(actor));
    const generation=/^\/teacher\/generation\/([^/]+)$/.exec(route);
    if(generation&&req.method==='GET'){
      const root=await storage.readRoot(actor,decodeURIComponent(generation[1]));
      const ws=await snapshot(storage,actor,root);
      const head=await d.one("SELECT revision,candidate_id AS generation_id,manifest_root_id,archive_catalog_revision,expected_activity AS activity_epoch,expected_policy+policy_changed AS policy_epoch FROM generation_candidates WHERE teacher_id=? AND candidate_id=? AND state='committed'",actor.id,root.generation_id);
      return reply({head,workspace:ws});
    }
    const save=/^\/teacher\/save\/([^/]+)$/.exec(route);
    if(save&&req.method==='GET')return reply(await storage.readSave(actor,decodeURIComponent(save[1])));
    const chunk=/^\/teacher\/save\/([^/]+)\/chunk$/.exec(route);
    if(chunk&&req.method==='POST'){
      const input=await body(req);if(typeof input.gzip!=='string')C.fail('Missing gzip');
      const gzip=Uint8Array.from(atob(input.gzip),c=>c.charCodeAt(0));
      return reply(await storage.stageChunk(actor,decodeURIComponent(chunk[1]),{descriptor:input.descriptor,gzip}));
    }
    if(route==='/teacher/commit'&&req.method==='POST'){
      const {request,pages}=await body(req);await C.verifyCommitRequest(request);
      const service=createTeacherSave({storage,views:{buildClassView},
        readSubmittedSnapshot:(a,r)=>stagedReader(d,a,r,pages),
        readMembership:async(a,classId)=>(await d.all('SELECT student_id FROM memberships WHERE teacher_id=? AND class_id=? AND active=1 ORDER BY student_id',a.id,classId)).map(r=>r.student_id)});
      const result=await service.save(actor,request);
      if(result.code)return reply({error:result},409);
      return reply(result);
    }
    return error('NOT_FOUND','Classes2 endpoint unavailable.',404);
  }catch(e){if(e instanceof SyntaxError)return error('INVALID_DOCUMENT','Invalid JSON.',400);
    if(e.code&&C.ERROR_STATUS[e.code])return reply({error:{code:e.code,message:e.message,...e.details}},C.ERROR_STATUS[e.code]);
    console.error('classes2 preview request failed',e);return error('RETRYABLE','Classes2 request failed; check the isolated configuration and Worker logs.',503);}
}
