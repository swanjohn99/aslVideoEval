// Reproduce the fixed #659 audit inventory outside the rapid acceptance runner.
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';

const folders={
  tests:'quiz-core teacher-feedback-timestamp response-library-adapter teacher-feedback-controller studio-draft-state assignment-quiz-controls',
  'tests/classes-data/integration':'library-model library-workspace scheduling',
  'tests/functional-sync':'authoring-quizzes-protection quiz-transitions',
  'tests/functional-domain':'evaluation-media-recovery authoring-back authoring-history-teardown authoring-history authoring-instructions authoring-item-instructions authoring-lifetime authoring-return classes-library-actions library-authoring-source library-catalog-ownership library-copy-model library-import-duplicates library-reader-controls studio-authoring-shared-shell studio-authoring dialog-save-locks library-zip-rejection-matrix library-zip prototype-cycle2-coverage rich-text-pending-save-guard vpi-prototype-coverage'
};

function git(cwd,args) {
  return execFileSync('git',args,{cwd,encoding:'utf8'}).trim();
}

function sample(cwd,args) {
  const start=performance.now();
  const result=spawnSync(process.execPath,args,{cwd,encoding:'utf8',timeout:180000,maxBuffer:8*1024*1024});
  const counters=Object.fromEntries([...String(result.stdout).matchAll(/^# (tests|pass|fail|skipped|cancelled) (\d+)$/gm)].map(([,key,count])=>[key,Number(count)]));
  return {wallMs:Math.round(performance.now()-start),status:result.status,signal:result.signal,...counters,
    failures:String(result.stdout).split(/\r?\n/).filter(line=>line.startsWith('not ok ')),
    ...(result.error?{runnerError:result.error.message}:{})};
}

function describe(rows) {
  if(rows.some(row=>row.status!==0||!row.tests||row.skipped||row.cancelled))return null;
  const durations=rows.map(row=>row.wallMs).toSorted((a,b)=>a-b);
  return {n:durations.length,medianMs:durations[Math.ceil(durations.length*.5)-1],p95Ms:durations[Math.ceil(durations.length*.95)-1]};
}

const [checkout,output]=process.argv.slice(2);
if(!checkout||!output)throw Error('Usage: node scripts/ci-wiring-audit.mjs <pinned-application-checkout> <report.json>');
const app=resolve(checkout);
const status=()=>git(app,['status','--porcelain']);
if(status()||git(app,['branch','--show-current']))throw Error('Use an independently prepared, clean detached application checkout');
const appHead=git(app,['rev-parse','HEAD']);
const files=Object.entries(folders).flatMap(([folder,names])=>names.split(' ').map(name=>folder+'/'+name+'.test.js'));
const selected=files.filter(file=>existsSync(resolve(app,file)));
const missing=files.filter(file=>!selected.includes(file));
if(!selected.length)throw Error('No audited paths resolved');
const args=['--test',...selected];
const first=sample(app,args);
const warm=Array.from({length:3},()=>sample(app,args));
if(status()||git(app,['rev-parse','HEAD'])!==appHead)throw Error('Application input changed during measurement');
const report={appHead,toolingHead:git(process.cwd(),['rev-parse','HEAD']),node:process.version,platform:process.platform,arch:process.arch,
  setup:'Dependencies prepared separately. First-run sample has no OS cache reset.',command:[process.execPath,...args],selected,missing,
  first,warm,summary:describe(warm)};
writeFileSync(output,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({appHead,selected:selected.length,missing,first,summary:report.summary}));
if(!report.summary||first.status!==0||first.skipped||first.cancelled||missing.length)process.exitCode=1;
