import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export const MIGRATION_NAME='0126_teacher_workspaces_active.sql';

const normalize=sql=>String(sql||'').replace(/\s+/g,' ').trim().toLowerCase();

export function hasExpectedActiveSchema(columns,triggers){
  const pkCols=columns.filter(col=>Number(col.pk)>0).sort((a,b)=>Number(a.pk)-Number(b.pk)).map(col=>col.name);
  if(JSON.stringify(pkCols)!==JSON.stringify(['teacher_id','active','part_number']))return false;
  const activeCol=columns.find(col=>col.name==='active');
  if(!activeCol||Number(activeCol.notnull)!==1)return false;
  const byName=new Map(triggers.map(row=>[row.name,normalize(row.sql)]));
  const first=byName.get('teacher_workspaces_first_revision')||'';
  const next=byName.get('teacher_workspaces_next_revision')||'';
  if(!first.includes('before insert on')||!first.includes('teacher_workspaces')||!/active\s*=\s*new\.active|new\.active\s*=\s*active/.test(first)||!first.includes('workspace_changed'))return false;
  if(!next.includes('before update on')||!next.includes('teacher_workspaces')||!next.includes('revision')||!next.includes('workspace_changed'))return false;
  return true;
}

export async function reconcileTeacherWorkspacesActiveMigration(execute){
  const ledgerTable=await execute("SELECT name FROM sqlite_master WHERE type='table' AND name='d1_migrations'");
  if(!ledgerTable.length)return {action:'skip',reason:'d1_migrations table not initialized yet'};
  const applied=await execute(`SELECT name FROM d1_migrations WHERE name='${MIGRATION_NAME}'`);
  if(applied.length)return {action:'skip',reason:'migration already recorded'};
  const columns=await execute('PRAGMA table_info(teacher_workspaces)');
  if(!columns.length||!columns.some(col=>col.name==='active')){
    return {action:'apply',reason:'active column absent; wrangler will apply migration 0126'};
  }
  const triggers=await execute("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name='teacher_workspaces'");
  if(!hasExpectedActiveSchema(columns,triggers)){
    throw new Error('teacher_workspaces already has an active column, but its primary key or revision triggers do not match 0126_teacher_workspaces_active.sql.');
  }
  await execute(`INSERT INTO d1_migrations (name) SELECT '${MIGRATION_NAME}' WHERE NOT EXISTS (SELECT 1 FROM d1_migrations WHERE name='${MIGRATION_NAME}')`);
  return {action:'reconciled',reason:'verified directly applied active schema and recorded 0126 in d1_migrations'};
}

async function main(){
  const token=process.env.CLOUDFLARE_API_TOKEN;
  const account=process.env.CLOUDFLARE_ACCOUNT_ID;
  if(!token||!/^[a-f0-9]{32}$/i.test(account||''))throw new Error('Staging Cloudflare credentials are required.');
  const config=JSON.parse(await readFile('.wrangler.deploy.jsonc','utf8'));
  const database=config.d1_databases?.[0];
  if(!database?.database_id)throw new Error('Missing D1 database_id in .wrangler.deploy.jsonc.');
  const execute=async sql=>{
    const response=await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${database.database_id}/query`,{
      method:'POST',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({sql}),
      signal:AbortSignal.timeout(30000)
    });
    const output=await response.json().catch(()=>null);
    if(!response.ok||!output?.success||!Array.isArray(output.result)||output.result.some(item=>item.success!==true)){
      throw new Error('D1 query failed: '+JSON.stringify(output?.errors||output?.result||response.status));
    }
    return output.result[0]?.results||[];
  };
  const result=await reconcileTeacherWorkspacesActiveMigration(execute);
  console.log(JSON.stringify({migration:MIGRATION_NAME,...result}));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await main();
