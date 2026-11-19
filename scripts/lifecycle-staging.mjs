import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {lifecycleBackfillSql} from '../cloudflare/lifecycle-cutover.js';

const mode=process.argv[2]||'status';
if(!['activate','maintenance','status'].includes(mode))throw new Error('Use activate, maintenance or status.');
const config=JSON.parse(await readFile('.wrangler.deploy.jsonc','utf8'));
if(config.name!=='clipresponse-staging'||config.d1_databases?.[0]?.database_name!=='clipresponse-staging'||
  config.d1_databases[0].database_id!=='e0b812c4-fc75-44b8-9b90-0358877c88c9'||
  config.r2_buckets?.[0]?.bucket_name!=='clipresponse-videos-staging'||
  config.vars?.APP_ORIGIN!=='https://clipresponse-staging.michelle-boruah.workers.dev')
  throw new Error('Refusing lifecycle changes outside the isolated staging resources.');
if(mode==='activate') {
  // Verify the deployed v2 client actually includes the current local-first
  // review workflow. The former storage.lifecycle.done(active) marker was
  // removed when Done became an IndexedDB-only operation.
  const assets=[
    ['/runtime-config.js',['mediaModulesReady = true']],
    ['/review-local-store.js',['createLocalReviewStore']],
    ['/lifecycle-client.js',['createLifecycleClient','createLocalReviewStore']],
    ['/app.js',['storage.lifecycle.localDone(active)','storage.lifecycle.syncTile(selected)',
      'storage.lifecycle.saveCloud(item)','storage.lifecycle.publish(item)']]
  ];
  for(const [path,markers] of assets) {
    const response=await fetch(config.vars.APP_ORIGIN+path,{cache:'no-store'});
    const source=response.ok?await response.text():'';
    const missing=markers.filter(marker=>!source.includes(marker));
    if(!response.ok||missing.length)
      throw new Error('Deploy the complete lifecycle client before activation: '+path+
        (missing.length?' (missing: '+missing.join(', ')+')':' (HTTP '+response.status+')'));
  }
}
const stamp=Date.now();
function execute(sql) {
  const result=spawnSync(process.execPath,[resolve('node_modules/wrangler/bin/wrangler.js'),'d1','execute','clipresponse-staging',
    '--remote','--config','.wrangler.deploy.jsonc','--command',sql,'--json'],{encoding:'utf8',env:process.env});
  if(result.status!==0)throw new Error(result.stderr||result.stdout||'Could not update staging policy.');
  return JSON.parse(result.stdout);
}
if(mode==='activate') {
  execute(`UPDATE lifecycle_policy SET active_protocol=2,writes_available=0,activated_at=COALESCE(activated_at,${stamp}),updated_at=${stamp} WHERE singleton=1;`);
  execute(lifecycleBackfillSql);
  const check=execute(`SELECT COUNT(*) AS missing FROM submissions s WHERE NOT EXISTS(SELECT 1 FROM submission_intents i WHERE i.id=s.id);`);
  if(check.flatMap(x=>x.results||[])[0]?.missing!==0)throw new Error('Legacy backfill is incomplete; staging remains in maintenance.');
}
const sql=mode==='activate'?`UPDATE lifecycle_policy SET active_protocol=2,writes_available=1,
  activated_at=COALESCE(activated_at,${stamp}),updated_at=${stamp} WHERE singleton=1;`:
  mode==='maintenance'?`UPDATE lifecycle_policy SET writes_available=0,updated_at=${stamp} WHERE singleton=1;`:'';
const output=execute(sql+'SELECT active_protocol,writes_available,activated_at FROM lifecycle_policy WHERE singleton=1;');
const policy=output.flatMap(x=>x.results||[]).find(x=>x.active_protocol!==undefined);
if(!policy || mode==='activate'&&(policy.active_protocol!==2||policy.writes_available!==1)||
  mode==='maintenance'&&policy.writes_available!==0)throw new Error('Staging policy acknowledgement did not match the requested mode.');
console.log(JSON.stringify({mode,origin:config.vars.APP_ORIGIN,policy}));
