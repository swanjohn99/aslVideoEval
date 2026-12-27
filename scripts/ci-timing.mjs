import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const elapsed = (start,end) => Date.parse(end)>=Date.parse(start) ? Date.parse(end)-Date.parse(start) : null;
const total = (items,key) => items.reduce((sum,item)=>sum+(item[key]??0),0);
const revision = value => /^[a-f0-9]{40}$/.test(value) ? value : null;
const categories = ['docs','help','mixed','code','vpi','prototype'];
function metadata(run,route) {
  return {route,id:Number(run.id),head:revision(run.head_sha),base:revision(run.base_sha),
    policy:revision(run.policy),category:categories.includes(run.category)?run.category:'unknown',
    machine:route==='local'?process.platform+'-'+process.arch:'github-hosted',
    fallback:['offline','stale','untrusted','unavailable'].includes(run.fallback)?run.fallback:null,
    reuse:['verified','none','receipt'].includes(run.reuse)?run.reuse:null};
}

function group(job) {
  const steps = job.steps?.filter(step=>/setup|install|npm ci/i.test(step.name))??[];
  const setup = steps.map(step=>elapsed(step.started_at,step.completed_at));
  return {id:job.id,name:/^[a-z0-9 ()_-]{1,90}$/i.test(job.name)?job.name:'other',
    result:job.conclusion,queueMs:elapsed(job.created_at,job.started_at),
    durationMs:job.conclusion==='skipped'?0:elapsed(job.started_at,job.completed_at),
    setupMs:setup.length && !setup.includes(null)?setup.reduce((a,b)=>a+b):null};
}

export async function collect(run,fetchPage) {
  const rows=[];
  for(let attempt=1;attempt<=run.run_attempt;attempt++) {
    const jobs=new Map();
    let expected;
    for(let page=1;;page++) {
      const data=await fetchPage(attempt,page);
      expected??=data.total_count;
      if(data.total_count!==expected) { expected=-1; break; }
      const size=jobs.size;
      for(const job of data.jobs) jobs.set(job.id,job);
      if(jobs.size>=expected || size===jobs.size || data.jobs.length<100) break;
    }
    const list=[...jobs.values()];
    // GitHub can reissue a completed job under a new ID on partial reruns.
    const groups=list.map(job=>{
      const item=group(job);
      if(attempt>1 && Date.parse(job.completed_at)<Date.parse(job.created_at))
        return {...item,carried:true,durationMs:0,setupMs:null};
      return item;
    });
    const times=list.filter(j=>j.conclusion!=='skipped').map(j=>elapsed(run.created_at,j.completed_at));
    const failures=list.filter(j=>j.conclusion==='failure').map(j=>elapsed(run.created_at,j.completed_at));
    const wallMs=times.length && !times.includes(null)?Math.max(...times):null;
    const result=groups.some(g=>g.result==='failure')?'failure':
      groups.some(g=>g.result==='cancelled')?'cancelled':
      groups.every(g=>['success','skipped'].includes(g.result))?'success':'unknown';
    rows.push({...metadata(run,'hosted'),attempt,groups,wallMs,result,
      firstFailureMs:failures.length && !failures.includes(null)?Math.min(...failures):null,
      runnerMs:total(groups,'durationMs'),setupMs:groups.some(g=>g.setupMs!==null)?total(groups,'setupMs'):null,
      heavyAvoided:result==='success' && groups.some(g=>g.name==='PR acceptance' && g.result==='success') &&
        groups.some(g=>g.name==='Browserless acceptance' && g.result==='skipped'),
      skipped:groups.filter(g=>g.result==='skipped').length,
      carried:groups.filter(g=>g.carried).length,
      missingQueue:groups.filter(g=>!g.carried && g.queueMs===null).length,
      complete:jobs.size===expected && wallMs!==null && result!=='unknown' &&
        groups.every(g=>g.durationMs!==null && g.result)});
  }
  return rows;
}

export function localRun(run) {
  const groups=Object.entries(run.checks).map(([name,check],id)=>group({id,name,
    conclusion:check.passed===true?'success':'failure',started_at:new Date(0).toISOString(),
    completed_at:Number.isFinite(check.durationMs)?new Date(check.durationMs).toISOString():null}));
  return {...metadata(run,'local'),attempt:1,groups,wallMs:run.wallMs,runnerMs:total(groups,'durationMs'),
    result:groups.every(g=>g.result==='success')?'success':'failure',
    complete:groups.length>0 && groups.every(g=>g.durationMs!==null) && Number.isFinite(run.wallMs) && run.wallMs>=0};
}

function percentile(values,p) {
  return values.sort((a,b)=>a-b)[Math.ceil(values.length*p)-1]??null;
}

export function summarize(rows) {
  const buckets=Map.groupBy(rows,row=>[row.category,row.route,row.machine,row.policy].join('/'));
  return Array.from(buckets,([key,items])=>{
    const runs=Map.groupBy(items,row=>row.id);
    const samples=[];
    let retries=0,failures=0;
    for(const attempts of runs.values()) {
      const unique=new Map(attempts.map(row=>[row.attempt,row]));
      const last=unique.get(unique.size);
      retries+=unique.size-1;
      if(!last || !['success','failure'].includes(last.result) || ![...unique.values()].every(row=>row.complete)) continue;
      if(last.result==='failure') failures++;
      samples.push({wall:last.wallMs,runner:total([...unique.values()],'runnerMs')});
    }
    const recent=samples.slice(-30);
    const wall=recent.map(s=>s.wall);
    const baseline=percentile(wall.slice(0,-1),0.95);
    return {key,samples:recent.length,retries,failures,excluded:runs.size-samples.length,
      median:percentile([...wall],0.5),p95:percentile([...wall],0.95),
      runnerMedian:percentile(recent.map(s=>s.runner),0.5),
      advisory:wall.length>=6 && wall.at(-1)>baseline?'above prior p95':null};
  });
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [source,category,output,...history]=process.argv.slice(2);
  const read=file=>JSON.parse(readFileSync(file,'utf8'));
  const api=path=>JSON.parse(execFileSync('gh',['api','repos/swanjohn99/aslVideoEval/actions/runs/'+path],
    {encoding:'utf8',maxBuffer:32*1024*1024}));
  let rows;
  if(/^\d+$/.test(source)) {
    const run=api(source);
    const base=run.pull_requests?.[0]?.base?.sha;
    rows=await collect({...run,category,base_sha:base,policy:base},(a,p)=>
      api(source+'/attempts/'+a+'/jobs?per_page=100&page='+p));
  } else rows=[localRun({...read(source),category})];
  const summary=summarize([...history.flatMap(file=>read(file).rows),...rows]);
  writeFileSync(output,JSON.stringify({rows,summary},null,2)+'\n');
  console.table(summary);
}
