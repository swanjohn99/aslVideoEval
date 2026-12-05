import {readFile,writeFile} from 'node:fs/promises';
import {handleClasses2} from '../cloudflare/classes-data/routes.js';
import {preparePreviewSave} from '../web/classes-data/preview-transport.js';
import {definitionRevision} from '../shared/classes-data/model.js';
import {assertStaging,resourceNames} from './select-staging-schema.mjs';
const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
const expectedAccount='4aa8f0c855aa339832e00e74ca576b8d';
const id='c328f590-25c9-4497-9eac-c57f86f40d4f',name='clipresponse-classes-data-staging-data';
const owner='6362dc12-1eb7-46ed-96bd-1ba7cc472cb9';
const token=process.env.CLOUDFLARE_API_TOKEN,account=process.env.CLOUDFLARE_ACCOUNT_ID;
if(!token||account!==expectedAccount)throw Error('Unexpected staging account');
const path='/accounts/'+account;
async function cf(endpoint,body){
  const r=await fetch('https://api.cloudflare.com/client/v4'+path+endpoint,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(60000)});
  const j=await r.json();if(!r.ok||!j.success)throw Error('Cloudflare request failed: '+r.status+' '+(j.errors??[]).map(e=>e.message).join('; '));return j.result;
}
const cfgPath='.wrangler.deploy.jsonc',cfg=JSON.parse(await readFile(cfgPath,'utf8'));
assertStaging(cfg,resourceNames(cfg.vars.LIFECYCLE_RESOURCE_FINGERPRINT));
const authId=cfg.d1_databases[0].database_id;
if(authId===id)throw Error('Experimental database aliases auth database');
const meta=await cf('/d1/database/'+id);
if(meta.uuid!==id||meta.name!==name)throw Error('Unexpected Classes2 D1 identity');
const query=async(db,body)=>{const result=await cf('/d1/database/'+db+'/query',body);if(!Array.isArray(result)||result.some(x=>x.success!==true))throw Error('D1 query failed');return result;};
const status=async()=>(await query(id,{sql:'SELECT lifecycle_mode,writes_available FROM experiment_state WHERE singleton=1'}))[0].results[0];
const state=await status();
if(state?.lifecycle_mode!=='preview')throw Error('Expected initialized preview database');
const teacher=(await query(authId,{sql:'SELECT id,studio_view,onboarding_pending FROM users WHERE id=?',params:[owner]}))[0].results[0];
if(!teacher||teacher.studio_view!=='teaching'||teacher.onboarding_pending)throw Error('Expected existing staging teacher login');
if(process.argv[2]==='configure'){
  // Existing pre-v2 staging tables may already have the six original columns.
  // Only alter the verified isolated DB, and only if the column is absent.
  const columns=(await query(id,{sql:'PRAGMA table_info(teacher_workspaces)'}))[0].results;
  if(columns.length&&!columns.some(c=>c.name==='last_save_id')){
    const rows=(await query(id,{sql:'SELECT COUNT(*) AS n FROM teacher_workspaces'}))[0].results[0].n;
    if(rows!==0)throw Error('Existing binary rows without save IDs require explicit migration');
    await query(id,{sql:'ALTER TABLE teacher_workspaces ADD COLUMN last_save_id TEXT'});
  }
  cfg.d1_databases=cfg.d1_databases.slice(0,1);
  cfg.d1_databases.push({binding:'CLASSES_DATA_DB',database_name:name,database_id:id,migrations_dir:'migrations-classes-data'});
  cfg.vars.CLASSES_DATA_ENABLED='1';cfg.vars.CLASSES_DATA_TEACHER_IDS=owner;cfg.vars.CLASSES_DATA_BINARY_ENABLED='1';
  assertStaging(cfg,resourceNames(cfg.vars.LIFECYCLE_RESOURCE_FINGERPRINT));
  await writeFile(cfgPath,JSON.stringify(cfg,null,2)+'\n');
  console.log('Verified isolated Classes2 binding and existing staging teacher.');
}else if(process.argv[2]==='activate'){
  const settings=await cf('/workers/scripts/clipresponse-staging/settings');
  const binding=n=>settings.bindings?.find(b=>b.name===n);
  if((binding('DB')?.id??binding('DB')?.database_id)!==authId||(binding('CLASSES_DATA_DB')?.id??binding('CLASSES_DATA_DB')?.database_id)!==id||
    binding('CLASSES_DATA_ENABLED')?.text!=='1'||binding('CLASSES_DATA_BINARY_ENABLED')?.text!=='1'||binding('CLASSES_DATA_TEACHER_IDS')?.text!==owner)throw Error('Deployed binding differs from verified configuration');
  const page=await fetch(origin+'/classes2',{redirect:'manual',signal:AbortSignal.timeout(15000)});
  if(page.status!==200)throw Error('Public Classes2 page unavailable');
  const denied=await fetch(origin+'/api/classes-data/status',{signal:AbortSignal.timeout(15000)});
  const deployedStatus=await denied.json();
  if(denied.status!==200||deployedStatus.account_id!==owner||deployedStatus.binary_workspace!==true)throw Error('Public Classes2 API unavailable');
  // Direct D1 administration adapter: only the verified new database is used.
  // Serialize values as SQLite literals, including BLOBs; no credentials or
  // untrusted SQL are taken from requests. Batch uses D1's atomic API.
  const literal=v=>{
    if(v===null)return 'NULL';
    if(v instanceof ArrayBuffer||ArrayBuffer.isView(v))return "X'"+Buffer.from(v instanceof ArrayBuffer?v:new Uint8Array(v.buffer,v.byteOffset,v.byteLength)).toString('hex')+"'";
    if(typeof v==='string')return "'"+v.replaceAll("'","''")+"'";
    if(typeof v==='number'&&Number.isFinite(v))return String(v);
    throw Error('Unsupported D1 bind value');
  };
  const statement=(sql,args=[])=>{
    let i=0;
    const rendered=()=>{i=0;const s=sql.replace(/\?/g,()=>literal(args[i++]));if(i!==args.length)throw Error('D1 parameter mismatch');return s;};
    return {bind:(...v)=>statement(sql,v),rendered,
      async all(){const [r]=await query(id,{sql:rendered()});return r;},
      async first(){return (await this.all()).results[0]??null;},
      async run(){return this.all();}};
  };
  const db={prepare:statement,async batch(statements){return query(id,{batch:statements.map(s=>({sql:s.rendered()}))});}};
  const env={APP_ORIGIN:origin,DB:{},CLASSES_DATA_DB:db,CLASSES_DATA_ENABLED:'1',CLASSES_DATA_TEACHER_IDS:owner};
  async function call(route,body){
    const req=new Request(origin+'/api/classes-data'+route,body===undefined?{}:{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const r=await handleClasses2(req,env,{id:owner},'/api/classes-data'+route);const j=await r.json();if(!r.ok)throw Error(route+': '+JSON.stringify(j));return j;
  }
  const wasWritable=state.writes_available===1;let returnFromActivation=false;
  try{
    if(!wasWritable)await query(id,{sql:"UPDATE experiment_state SET writes_available=1 WHERE singleton=1 AND lifecycle_mode='preview'"});
    let s=await call('/status');
    if(!s.initialized)await call('/bootstrap',{});
    // The activation adapter uses the legacy fixture seed only before any
    // binary save. Never seed or replace a workspace after binary cutover.
    const binary=await query(id,{sql:'SELECT revision FROM teacher_workspaces WHERE teacher_id=? AND part_number=0',params:[owner]});
    if(binary[0].results.length){
      const head=await fetch(origin+'/api/classes-data/workspace-v2/manifest',{signal:AbortSignal.timeout(15000)});
      const value=await head.json();
      if(!head.ok||value.binary_v2!==true||value.revision!==binary[0].results[0].revision)throw Error('Binary workspace head verification failed');
      console.log('Existing binary workspace retained and verified.');
      returnFromActivation=true;
    }
    if(!returnFromActivation){
    const head=await call('/teacher/manifest');
    const current=await call('/teacher/generation/'+head.generation_id);
    if(current.workspace.classes.length===0&&current.workspace.archive_catalog.length===0&&head.revision===1){
      const base={publication_state:'draft',starts_at:null,ends_at:null};
      const lesson={...base,id:'classes2-fixture-lesson',type:'lesson',title:'Introductions — practice',description:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Synthetic ASL practice instructions'}]}]},asset_id:null};
      const assignment={...base,id:'classes2-fixture-assignment',type:'assignment',title:'Record a short introduction',description:null,asset_id:null,group_id:'classes2-fixture-assignment',version:1,predecessor_id:null,due_at:null,grace_days:0,closes_at:null,close_origin:null,submission_student_ids:[]};
      assignment.definition_revision=await definitionRevision(assignment);
      current.workspace.classes.push({...base,id:'classes2-fixture-course',title:'ASL 101 — Synthetic test class',revision:0,timezone:'America/New_York',deadline_time:'16:00',tags:['Synthetic'],favorite:false,units:[{...base,id:'classes2-fixture-unit',title:'Unit 1: Introductions',items:[lesson,assignment]}]});
      const frozen=await preparePreviewSave(current.workspace,{base_revision:head.revision,reviewed_revision:null,actions:[]});
      const {pages,...request}=frozen.request;
      for(const ch of frozen.chunks)await call('/teacher/save/'+request.save_id+'/chunk',{descriptor:ch.descriptor,gzip:Buffer.from(ch.gzip).toString('base64')});
      const receipt=await call('/teacher/commit',{request,pages});
      const replay=await call('/teacher/commit',{request,pages});
      if(receipt.save_id!==replay.save_id||receipt.generation_id!==replay.generation_id)throw Error('Receipt replay mismatch');
      const saved=await call('/teacher/generation/'+receipt.generation_id);
      if(saved.workspace.classes[0]?.id!=='classes2-fixture-course')throw Error('Synthetic fixture was not committed');
      console.log('Synthetic class, unit, lesson and assignment committed; verified receipt replay.');
    }else console.log('Existing workspace retained; no fixture overwrite.');
    }
    const final=await status();if(final.writes_available!==1)throw Error('Write activation not acknowledged');
    console.log('Classes2 route, authorization boundary, D1 binding and teacher workspace verified.');
  }catch(e){if(!wasWritable)await query(id,{sql:"UPDATE experiment_state SET writes_available=0 WHERE singleton=1"});throw e;}
}else throw Error('Use configure or activate');
