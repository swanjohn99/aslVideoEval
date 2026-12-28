import {execFileSync,spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {controls} from './ci-wiring-mutations.mjs';

const [checkout,reportPath]=process.argv.slice(2);
if(!checkout||!reportPath)throw Error('Usage: node scripts/ci-wiring-probe.mjs <pinned-application-checkout> <report.json>');
const app=resolve(checkout);
const git=(path,...args)=>execFileSync('git',args,{cwd:path,encoding:'utf8'}).trim();
const pinned=git(app,'rev-parse','HEAD');
function cleanInput(){
  if(git(app,'status','--porcelain')||git(app,'branch','--show-current')||git(app,'rev-parse','HEAD')!==pinned)
    throw Error('Use a clean detached application checkout pinned throughout the probe');
}
cleanInput();
const rows=[];
const args=['--test','tests/ci-wiring.test.js'];
function run(key){
  const attach=key?.endsWith('-choose');
  const criterion=key==='authoring-back'?'659-authoring-back':attach?'659-library-attach':'659-library-save';
  const expected=key==='authoring-back'?'Approved Back restores the parent instead of remaining in Authoring':attach?'Add opens the actual Library dialog on first click':'Save opens the actual Library dialog on first click';
  const started=performance.now();
  const env={...process.env,CI_WIRING_APP:app};
  delete env.CI_WIRING_MUTATION;
  if(key)env.CI_WIRING_MUTATION=key;
  const child=spawnSync(process.execPath,key?['--test','--test-name-pattern',criterion,args[1]]:args,
    {env,encoding:'utf8',timeout:90000,maxBuffer:2*1024*1024});
  const output=String(child.stdout),failure=output.match(/^not ok .*$/gm)||[];
  const counters=Object.fromEntries([...output.matchAll(/^# (tests|pass|fail|skipped|cancelled) (\d+)$/gm)].map(([,name,count])=>[name,Number(count)]));
  const expectedFailure=child.status===1&&output.includes('#659 mutation applied once: '+key)&&failure.length===1&&
    failure[0].includes('['+criterion+']')&&output.includes(expected)&&output.includes('ERR_ASSERTION')&&counters.fail===1&&!counters.skipped&&!counters.cancelled;
  const ok=(!key ? child.status===0&&Boolean(counters.pass)&&counters.pass===counters.tests&&!counters.skipped&&!counters.cancelled : expectedFailure);
  const row={key,wallMs:Math.round(performance.now()-started),status:child.status,...counters,ok,
    diagnostics:ok ? failure : (output+child.stderr).slice(-5000)};
  rows.push(row);
  console.log(JSON.stringify({key,wallMs:row.wallMs,status:row.status,ok}));
  return ok;
}
if(run(null)){
  for(const key of Object.keys(controls))run(key);
  run(null);
}
cleanInput();
const baseline=rows.filter(row=>!row.key&&row.ok);
const report={appHead:pinned,toolingHead:git(process.cwd(),'rev-parse','HEAD'),node:process.version,
  platform:process.platform,arch:process.arch,setup:'Excluded. Inputs unchanged between green runs and mutations.',rows,
  completed:rows.length===Object.keys(controls).length+2&&rows.every(row=>row.ok),
  baseline:{n:baseline.length,wallMs:baseline.map(row=>row.wallMs)}};
writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
if(!report.completed)process.exitCode=1;
