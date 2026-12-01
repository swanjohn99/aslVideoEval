import {readFile,readdir,appendFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {assertStaging,resourceNames} from './select-staging-schema.mjs';
import {releaseManifest,sha256} from './lifecycle-release.mjs';

const {positionals,values}=parseArgs({allowPositionals:true,options:{environment:{type:'string'},acceptance:{type:'string'}}});
const mode=positionals[0]||'status',environment=values.environment;
if(positionals.length>1||!['prepare','status','verify','preview','activate','maintenance','resume'].includes(mode)||!['staging','production'].includes(environment))
  throw new Error('Use prepare|status|verify|preview|activate|maintenance|resume --environment staging|production [--acceptance path].');
const configPath='.wrangler.deploy.jsonc';
const config=JSON.parse(await readFile(configPath,'utf8'));
const database=config.d1_databases?.[0],bucket=config.r2_buckets?.[0];
const account=process.env.CLOUDFLARE_ACCOUNT_ID,token=process.env.CLOUDFLARE_API_TOKEN;
if(!token||!/^[a-f0-9]{32}$/i.test(account||''))throw new Error('Configured Cloudflare account and credentials are required.');
if(config.d1_databases?.length!==1||database?.binding!=='DB'||database.migrations_dir!=='migrations-personal'||
  config.r2_buckets?.length!==1||bucket?.binding!=='VIDEOS'||!/^[a-f0-9-]{36}$/i.test(database.database_id))throw new Error('Unexpected deployment bindings.');
const origin=new URL(config.vars.APP_ORIGIN);
if(origin.protocol!=='https:'||origin.origin!==config.vars.APP_ORIGIN)throw new Error('Expected an exact HTTPS application origin.');
if(environment==='staging')assertStaging(config,resourceNames(config.vars.LIFECYCLE_RESOURCE_FINGERPRINT));
else{
  // Production has no guessed identifiers: require the existing deployment vars.
  const expected={name:process.env.CLOUDFLARE_WORKER_NAME,database_id:process.env.CLOUDFLARE_D1_DATABASE_ID,
    database_name:process.env.CLOUDFLARE_D1_DATABASE_NAME,bucket:process.env.CLOUDFLARE_R2_BUCKET_NAME,origin:process.env.CLIPRESPONSE_APP_ORIGIN};
  const actual={name:config.name,database_id:database.database_id,database_name:database.database_name,bucket:bucket.bucket_name,origin:origin.origin};
  if(Object.entries(expected).some(([key,value])=>!value||value!==actual[key])||Object.values(actual).some(value=>/staging/i.test(value)))
    throw new Error('Production target must exactly match the configured production deployment variables.');
}
const target={account_id:account,worker:config.name,database_id:database.database_id,database_name:database.database_name,bucket:bucket.bucket_name,origin:origin.origin};
const metadataResponse=await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${database.database_id}`,{
  headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(15000)});
const metadata=await metadataResponse.json();
if(!metadataResponse.ok||!metadata.success||metadata.result?.uuid!==database.database_id||metadata.result?.name!==database.database_name)
  throw new Error('Configured D1 identity could not be verified in the authenticated account. No policy was changed.');
function report(result){
  const record={mode,environment,target,...result,
    ...(process.env.GITHUB_RUN_ID?{workflow_run:`${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`,commit:process.env.GITHUB_SHA}:{})};
  console.log(JSON.stringify(record));
  if(process.env.GITHUB_STEP_SUMMARY)return appendFile(process.env.GITHUB_STEP_SUMMARY,'```json\n'+JSON.stringify(record,null,2)+'\n```\n');
}
function execute(sql){
  const result=spawnSync(process.execPath,[resolve('node_modules/wrangler/bin/wrangler.js'),'d1','execute',database.database_name,
    '--remote','--config',configPath,'--command',sql,'--json'],{encoding:'utf8',env:process.env,maxBuffer:8*1024*1024});
  if(result.status!==0)throw new Error('D1 operation failed; the target remains in its last acknowledged policy. '+(result.stderr||'Inspect Wrangler output.'));
  const output=JSON.parse(result.stdout);
  if(output.some(item=>item.success===false))throw new Error('D1 did not acknowledge the operation.');
  return output.flatMap(item=>item.results||[]);
}
const literal=value=>"'"+String(value).replaceAll("'","''")+"'";
function policy(){
  return execute(`SELECT p.active_protocol,p.writes_available,c.active AS content_active,o.active AS submission_active,r.*
    FROM lifecycle_policy p JOIN content_lifecycle_policy c USING(singleton) JOIN ordinary_submission_policy o USING(singleton)
    JOIN lifecycle_rollout r USING(singleton) WHERE p.singleton=1`)[0];
}
function maintenance(){
  // Migration 0104 enables old media-v2 writes. Hold maintenance across that
  // historical migration without rewriting the applied migration itself.
  execute(`CREATE TRIGGER IF NOT EXISTS lifecycle_initialization_hold AFTER UPDATE OF writes_available ON lifecycle_policy
    WHEN NEW.writes_available=1 BEGIN UPDATE lifecycle_policy SET writes_available=0 WHERE singleton=1; END`);
  execute(`UPDATE lifecycle_policy SET writes_available=0,updated_at=${Date.now()} WHERE singleton=1`);
  if(execute('SELECT writes_available FROM lifecycle_policy WHERE singleton=1')[0]?.writes_available!==0)throw new Error('Maintenance acknowledgement failed.');
}
async function verifySchema(){
  const expected=(await readdir('migrations-personal')).filter(name=>name.endsWith('.sql')).sort();
  const actual=execute('SELECT name FROM d1_migrations ORDER BY name').map(row=>row.name).sort();
  if(JSON.stringify(expected)!==JSON.stringify(actual))throw new Error('Applied migration identifiers differ from this release. Keep maintenance enabled.');
  if(execute('PRAGMA foreign_key_check').length)throw new Error('Foreign key violations require repair in maintenance.');
  for(const view of ['effective_assignments','effective_unit_lessons','assignment_retained_sources','assignment_student_targets','content_assignment_participation','assignment_frozen_submissions'])
    execute('SELECT * FROM '+view+' LIMIT 0');
  for(const table of ['content_schedule_guards','content_transition_guards','content_schedule_conflicts'])
    if(execute('SELECT COUNT(*) AS count FROM '+table)[0].count)throw new Error('Unresolved lifecycle guards or schedule conflicts: '+table);
  const state=policy();
  if(!state||state.active_protocol!==2||state.content_active!==state.submission_active||!!state.content_active!==(state.stage!=='inactive'))
    throw new Error('Lifecycle policies are incomplete or inconsistent.');
  return {state,migrations:expected};
}
async function verifyRelease(){
  const manifest=JSON.parse(await readFile('dist/lifecycle-release.json','utf8'));
  if(manifest.release_id!==(await releaseManifest()).release_id||manifest.release_id!==config.vars.LIFECYCLE_RELEASE_ID||
    manifest.schema_fingerprint!==config.vars.LIFECYCLE_SCHEMA_FINGERPRINT||!manifest.media_modules_ready)
    throw new Error('Build and prepare the complete compatible browser/Worker with media modules enabled.');
  const get=async path=>{
    const response=await fetch(origin.origin+path,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw new Error('Deployed release asset unavailable: '+path);
    return response;
  };
  const worker=await (await get('/api/lifecycle/release')).json();
  const browser=await (await get('/lifecycle-release.json')).json();
  if(worker.release_id!==manifest.release_id||worker.schema_fingerprint!==manifest.schema_fingerprint||
    JSON.stringify(worker.contracts)!==JSON.stringify(manifest.contracts)||JSON.stringify(browser)!==JSON.stringify(manifest))
    throw new Error('Deployed Worker and browser do not match the reviewed release.');
  const entries=Object.entries(manifest.assets);
  for(let index=0;index<entries.length;index+=6)await Promise.all(entries.slice(index,index+6).map(async([path,hash])=>{
    if(path==='/library.html'){
      if(worker.protected_assets?.[path]!==hash)throw new Error('Protected library asset differs.');
      return;
    }
    if(sha256(Buffer.from(await (await get(path)).arrayBuffer()))!==hash)throw new Error('Deployed asset differs: '+path);
  }));
  return manifest;
}
const scenarios=['hierarchy_publication','saved_access_paths','dst_schedules','independent_assignment','atomic_submit_evaluation_race',
  'accepted_media_after_cutoff','late_offline_recovery','repeated_extensions','quiz_student_cohorts','timed_reset_history',
  'organization_labels_deletion','retention_shared_cache','stale_tab_queue','folder_feedback_regression','accessibility_layout'];
async function ownerAcceptance(manifest){
  if(!values.acceptance)throw new Error('Production activation requires --acceptance with the completed owner staging record.');
  const source=await readFile(values.acceptance,'utf8'),record=JSON.parse(source),staging=record.staging;
  const validDate=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value&&Date.parse(value)<=Date.now();
  if(!record.owner?.trim()||!validDate(record.accepted_at)||record.release_id!==manifest.release_id||record.schema_fingerprint!==manifest.schema_fingerprint||
    staging?.status!=='passed'||staging.target?.worker!=='clipresponse-staging'||
    !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(staging.worker_version||'')||
    !/^https:\/\/github\.com\/swanjohn99\/aslVideoEval\/actions\/runs\/[0-9]+$/.test(staging.deployment_run||'')||
    !staging.initialization_result?.trim()||staging.initialization_result==='Not performed'||
    staging.target?.origin!=='https://clipresponse-staging.michelle-boruah.workers.dev'||
    !/^clipresponse-staging-[a-f0-9]{24}$/.test(staging.target?.database_name||'')||
    !/^[a-f0-9-]{36}$/i.test(staging.target?.database_id||'')||
    staging.target?.bucket!==staging.target.database_name.replace('clipresponse-staging-','clipresponse-videos-staging-')||
    !/^[a-f0-9]{32}$/i.test(staging.target?.account_id||'')||
    Object.entries(target).some(([key,value])=>record.production_target?.[key]!==value)||
    scenarios.some(id=>staging.scenarios?.[id]?.result!=='passed'||!staging.scenarios[id].evidence?.trim())||
    [1,2,3,4,5,6].some(number=>staging.prerequisites?.['prd_'+number]?.result!=='passed'||!staging.prerequisites['prd_'+number].evidence?.trim()))
    throw new Error('Owner acceptance is pending, incomplete, or belongs to another release/schema/target. No activation performed.');
  return sha256(source);
}

if(mode==='prepare'){
  if(!execute("SELECT 1 FROM sqlite_master WHERE name='lifecycle_policy'").length){
    if(execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name<>'d1_migrations'").length)
      throw new Error('Unrecognized populated schema. Establish maintenance with its compatible release before migration.');
    // Match migration 0102, but start unavailable. Its INSERT OR IGNORE preserves
    // this row so there is no accepting interval part way through initialization.
    execute(`CREATE TABLE lifecycle_policy(singleton INTEGER PRIMARY KEY CHECK(singleton=1),active_protocol INTEGER NOT NULL DEFAULT 2 CHECK(active_protocol=2),writes_available INTEGER NOT NULL DEFAULT 1 CHECK(writes_available IN (0,1)),activated_at INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,CHECK(activated_at IS NOT NULL));
      INSERT INTO lifecycle_policy VALUES(1,2,0,${Date.now()},${Date.now()},${Date.now()});`);
  }
  maintenance();await report({writes_available:0,result:'Prepared before schema application; no data or R2 objects deleted.'});
}else if(mode==='maintenance'){
  maintenance();await report({writes_available:0});
}else if(mode==='status'){
  await report({policy:policy(),monitor:execute(`SELECT
    (SELECT COUNT(*) FROM submission_intents WHERE status='pending_media') AS pending_media,
    (SELECT COUNT(*) FROM assignment_submission_revisions r JOIN media_workflows w ON w.id=r.workflow_id AND w.generation=r.workflow_generation WHERE w.status NOT IN ('committed')) AS unfinished_accepted_sources,
    (SELECT COUNT(*) FROM assignments a WHERE deleted_at IS NULL AND archived_at IS NULL AND closes_at<=${Date.now()} AND NOT EXISTS(SELECT 1 FROM assignment_closures c WHERE c.assignment_id=a.id AND c.window_generation=a.window_generation)) AS unmaterialized_closures,
    (SELECT COUNT(*) FROM review_publications WHERE status='blocked') AS blocked_publications,
    (SELECT COUNT(*) FROM object_deletions) AS queued_deletions`)[0]});
}else{
  if(mode==='activate'&&environment!=='production')throw new Error('Use preview for owner acceptance on isolated staging.');
  if(mode==='preview'&&environment!=='staging')throw new Error('Preview activation is restricted to isolated staging.');
  if(mode!=='verify'&&policy()?.writes_available!==0)throw new Error('Enter maintenance before changing or resuming the rollout.');
  const schema=await verifySchema(),manifest=await verifyRelease();
  if(mode==='verify')await report({policy:schema.state,migrations:schema.migrations,release_id:manifest.release_id,result:'Schema and deployed artifacts verified; manual acceptance unchanged.'});
  else{
    let acceptance=null;
    if(mode==='activate'||environment==='production')acceptance=await ownerAcceptance(manifest);
    if(mode==='resume'){
      if(schema.state.stage==='inactive'||schema.state.release_id!==manifest.release_id||schema.state.schema_fingerprint!==manifest.schema_fingerprint)
        throw new Error('Resume requires the same previously activated release. Use preview/activate for a new release.');
    }else{
      const stage=mode==='preview'?'preview':'active';
      execute(`UPDATE lifecycle_rollout SET stage=${literal(stage)},release_id=${literal(manifest.release_id)},schema_fingerprint=${literal(manifest.schema_fingerprint)},acceptance_sha256=${acceptance?literal(acceptance):'NULL'},updated_at=${Date.now()} WHERE singleton=1`);
    }
    const ready=policy();
    if(ready.content_active!==1||ready.submission_active!==1||ready.release_id!==manifest.release_id)throw new Error('Activation acknowledgement mismatch; maintenance remains enabled.');
    execute(`DROP TRIGGER IF EXISTS lifecycle_initialization_hold; UPDATE lifecycle_policy SET writes_available=1,updated_at=${Date.now()} WHERE singleton=1`);
    const active=policy();if(active.writes_available!==1)throw new Error('Write availability acknowledgement failed.');
    await report({policy:active,migrations:schema.migrations,release_id:manifest.release_id,owner_acceptance_sha256:acceptance,
      result:mode==='preview'?'Staging ready for owner manual acceptance.':'Verified release accepting work.'});
  }
}
