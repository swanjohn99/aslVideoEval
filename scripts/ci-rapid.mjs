import {spawnSync,execFileSync} from 'node:child_process';
import {readFileSync,lstatSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {validationPlan} from './preflight-plan.mjs';

const trackedPath = /^(?!\/)(?!.*\.\.(?:\/|$))[a-z\d_.-]+(?:\/[a-z\d_.-]+)*$/i;
const testPath = /^tests\/(?:[a-z\d_-]+\/)*[a-z\d_.-]+\.test\.[cm]?js$/i;
const manifestPath = /^config\/rapid\/[1-9]\d*\.json$/;
const fields = ['given','when','then','preserve','evidence'];
const nonempty = value => typeof value === 'string' && value.trim().length>0;
const pathList = (paths,pattern) => Array.isArray(paths) && paths.length>0 &&
  paths.every(p=>typeof p==='string' && pattern.test(p)) && new Set(paths).size===paths.length;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function readManifest(value) {
  if(value?.version!==1 || !Number.isSafeInteger(value.ticket) || value.ticket<1 || !Array.isArray(value.criteria))
    throw Error('Expected a version 1 ticket manifest');
  const ids = new Set();
  for(const criterion of value.criteria) {
    const {id,method,paths,tests,defer}=criterion;
    if(typeof id!=='string' || !new RegExp('^'+value.ticket+'-[a-z][a-z0-9-]*$').test(id) || ids.has(id))
      throw Error('Invalid or duplicate criterion '+id);
    ids.add(id);
    if(fields.some(key=>!nonempty(criterion[key])) || !pathList(paths,trackedPath) ||
       !['node','chromium'].includes(method) ||
       (defer ? !nonempty(defer.reason) || !nonempty(defer.tracking) : !pathList(tests,testPath)))
      throw Error('Invalid criterion '+id);
  }
  return value;
}

export function review(approved,candidate) {
  if(!approved) return ['missing reviewed manifest '+candidate.ticket];
  if(!candidate) return ['removed manifest '+approved.ticket];
  const current = new Map(candidate.criteria.map(c=>[c.id,c]));
  return [...approved.criteria.flatMap(c=>!current.has(c.id)?['removed '+c.id]:
    !isDeepStrictEqual(c,current.get(c.id))?['changed '+c.id]:[]),
  ...candidate.criteria.filter(c=>!approved.criteria.some(old=>old.id===c.id)).map(c=>'unreviewed '+c.id)];
}

export function select(manifests,changes) {
  const criteria=manifests.flatMap(m=>m.criteria);
  const required=criteria.filter(c=>!c.defer);
  const mapped=new Set(required.flatMap(c=>[...c.paths,...c.tests]));
  const uncovered=changes.filter(p=>p.checks.includes('full') && !mapped.has(p.path)).map(p=>p.path);
  return {required,uncovered,deferred:criteria.filter(c=>c.defer).map(c=>c.id)};
}

export function verdict(criterion,runs) {
  if(!runs.length || runs.some(r=>r.missing)) return 'missing';
  if(runs.some(r=>r.unavailable)) return 'unavailable-runtime';
  if(runs.some(r=>r.timedOut)) return 'timed-out';
  const events=runs.flatMap(r=>r.events);
  const named=events.filter(e=>e.data?.name?.startsWith('['+criterion.id+'] '));
  if(named.some(e=>e.type==='test:fail' && e.data.details?.error?.failureType==='testTimeoutFailure')) return 'timed-out';
  if(named.some(e=>e.type==='test:fail') || runs.some(r=>r.code!==0)) return 'failed';
  if(named.some(e=>e.type==='test:pass' && e.data.skip)) return 'skipped';
  if(named.some(e=>e.type==='test:pass' && e.data.todo)) return 'pending';
  if(!named.some(e=>e.type==='test:pass')) return 'filtered';
  if(!events.some(e=>e.type==='test:diagnostic' && e.data.message?.startsWith('rapid outcome:'+criterion.id+':')))
    return 'zero-assertion';
  return 'passed';
}

function git(...args) {
  return execFileSync('git',['--no-replace-objects',...args],{
    encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:16*1024*1024
  }).trimEnd();
}
const list = value => value.split('\0').filter(Boolean);
function identity(ref) {
  if(!nonempty(ref)) throw Error('Missing Git revision');
  return git('rev-parse','--verify','--end-of-options',ref+'^{commit}');
}
function treeFiles(ref,prefix) {
  return list(git('ls-tree','-rz','--full-tree',ref,'--',prefix)).filter(line=>line.startsWith('100644 blob '))
    .map(line=>line.slice(line.indexOf('\t')+1));
}
function manifestsAt(ref, files) {
  return new Map(files.filter(p=>manifestPath.test(p)).map(file=>{
    const value=readManifest(JSON.parse(git('show',ref+':'+file)));
    if(file!=='config/rapid/'+value.ticket+'.json') throw Error('Ticket does not match '+file);
    return [file,value];
  }));
}
function discover(head,criterion,tracked) {
  const match=spawnSync('git',['--no-replace-objects','grep','-l','-z','-F','-e','['+criterion.id+']',head,'--','tests/'],
    {encoding:'utf8',maxBuffer:4*1024*1024});
  if(![0,1].includes(match.status)) throw Error('Test discovery failed for '+criterion.id);
  const filenames=list(match.stdout).map(p=>p.slice(head.length+1)).filter(p=>testPath.test(p) && tracked.has(p));
  return [...new Set([...criterion.tests,...filenames])].sort();
}
function regular(path) {
  try { return lstatSync(path).isFile(); }
  catch(error) { if(error.code==='ENOENT') return false; throw error; }
}
function chromiumAvailable() {
  const probe=spawnSync(process.execPath,['--input-type=module','-e',
    "import {chromium} from 'playwright'; const browser=await chromium.launch(); await browser.close()"],
    {stdio:'ignore',timeout:25000});
  return probe.status===0;
}
function execute(file,tracked,available) {
  if(!tracked.has(file) || !regular(file)) return {file,missing:true,events:[]};
  if(!available) return {file,unavailable:true,events:[]};
  const reporter=fileURLToPath(new URL('./ci-rapid-reporter.mjs',import.meta.url));
  const args=['--test','--test-reporter',pathToFileURL(reporter).href,file];
  const started=performance.now();
  const env={...process.env,HEADED:process.env.HEADED==='1'?'1':'0'};
  delete env.NODE_TEST_CONTEXT;
  const result=spawnSync(process.execPath,args,{encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024,env});
  const events=(result.stdout??'').split('\n').filter(Boolean).map(line=>JSON.parse(line));
  return {file,args,durationMs:Math.round(performance.now()-started),code:result.status,events,
    timedOut:result.error?.code==='ETIMEDOUT',diagnostic:result.error?.message??(result.stderr??'').slice(0,1200)};
}

export function runRapid(baseRef,reviewedRef) {
  if(Number(process.versions.node.split('.')[0])!==22) throw Error('Rapid pilot requires Node 22');
  if(git('rev-parse','--show-prefix') || git('status','--porcelain','--untracked-files=all'))
    throw Error('Run in a clean candidate checkout at the repository root');
  const base=identity(baseRef),reviewed=identity(reviewedRef),head=identity('HEAD');
  const changes=validationPlan(base,head);
  const approved=manifestsAt(reviewed,treeFiles(reviewed,'config/rapid'));
  const tracked=new Set(treeFiles(head,'tests'));
  const current=manifestsAt(head,treeFiles(head,'config/rapid'));
  const reviewRequired=[...new Set([...approved.keys(),...current.keys()])].flatMap(file=>review(approved.get(file),current.get(file)));
  const selection=select([...current.values()],changes.paths);
  const tests=new Map(selection.required.map(c=>[c.id,discover(head,c,tracked)]));
  const mustUseChromium=new Set(selection.required.filter(c=>c.method==='chromium').flatMap(c=>tests.get(c.id)));
  const hasChromium=!mustUseChromium.size || chromiumAvailable();
  const results=new Map([...new Set([...tests.values()].flat())].sort()
    .map(file=>[file,execute(file,tracked,hasChromium || !mustUseChromium.has(file))]));
  const criteria=selection.required.map(c=>({id:c.id,status:verdict(c,tests.get(c.id).map(f=>results.get(f))),tests:tests.get(c.id)}));
  if(identity('HEAD')!==head || git('status','--porcelain','--untracked-files=all')) throw Error('Candidate changed during execution');
  return {classification:changes.checks,base,reviewed,head,profile:'local-report-only',
    manifestDigest:digest([...current]),runner:git('rev-parse',head+':scripts/ci-rapid.mjs'),
    lock:git('rev-parse',head+':package-lock.json'),node:process.version,platform:process.platform,arch:process.arch,
    reviewRequired,uncovered:selection.uncovered,deferred:selection.deferred,criteria,results:[...results.values()],
    complete:reviewRequired.length===0 && selection.uncovered.length===0 && criteria.length>0 &&
      criteria.every(c=>c.status==='passed')};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    if(process.argv.length!==4) throw Error('Usage: node scripts/ci-rapid.mjs <diff-base> <reviewed-manifest-ref>');
    console.log(JSON.stringify(runRapid(process.argv[2],process.argv[3]),null,2));
  } catch(error) {
    console.log(JSON.stringify({profile:'local-report-only',complete:false,error:error.message},null,2));
    process.exitCode=1;
  }
}
